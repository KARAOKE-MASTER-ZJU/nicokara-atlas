import type {IncomingHttpHeaders} from 'node:http';
import {gunzip} from 'node:zlib';
import {promisify} from 'node:util';

interface RequestBodyStream extends AsyncIterable<Uint8Array> {
  headers: IncomingHttpHeaders;
  iterator?(options: {destroyOnReturn: boolean}): AsyncIterable<Uint8Array>;
  resume?(): unknown;
}

export const requestLimits={wire:8*1024*1024, decoded:64*1024*1024};
const unzip=promisify(gunzip);
const tooLarge=()=>Object.assign(new Error('本次修改超过同步大小限制，请减少单次操作或拆分导入'),{status:413, code:'REQUEST_TOO_LARGE'});

export async function readRequestBody(incoming: RequestBodyStream) {
  const chunks: Uint8Array[]=[];let size=0;
  try {
    for await (const chunk of incoming.iterator?.({destroyOnReturn:false}) || incoming) {
      size+=chunk.length;
      if(size>requestLimits.wire)throw tooLarge();
      chunks.push(chunk);
    }
  } catch (error) { incoming.resume?.(); throw error; }
  const input=Buffer.concat(chunks), encoding=String(incoming.headers['content-encoding']||'identity').toLowerCase().trim();
  if(encoding==='identity')return input;
  if(encoding!=='gzip')throw Object.assign(new Error('不支持此请求压缩格式'),{status:415});
  try {return await unzip(input,{maxOutputLength:requestLimits.decoded});}
  catch(error){
    if((error as NodeJS.ErrnoException).code==='ERR_BUFFER_TOO_LARGE')throw tooLarge();
    throw Object.assign(new Error('压缩请求损坏，请刷新后重试'),{status:400});
  }
}
