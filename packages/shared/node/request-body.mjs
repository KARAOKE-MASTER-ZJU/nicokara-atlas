import {PassThrough, Transform, pipeline} from 'node:stream';
import {createGunzip} from 'node:zlib';

export const requestLimits={wire:8*1024*1024, decoded:64*1024*1024};
const tooLarge=()=>Object.assign(Error('本次修改超过同步大小限制，请减少单次操作或拆分导入'),{status:413,code:'REQUEST_TOO_LARGE'});

export function bodyError(cause){
 if(cause?.status===413||cause?.code==='FST_ERR_CTP_BODY_TOO_LARGE')return tooLarge();
 if(typeof cause?.code==='string'&&cause.code.startsWith('Z_'))return Object.assign(Error('压缩请求损坏，请刷新后重试'),{status:400});
 return cause;
}

export function decodePayload(incoming,contentEncoding){
 const encoding=String(contentEncoding||'identity').trim().toLowerCase();
 if(encoding!=='identity'&&encoding!=='gzip')throw Object.assign(Error('不支持此请求压缩格式'),{status:415});

 let bytes=0;
 const wire=new Transform({
  transform(chunk,_encoding,done){
   bytes+=chunk.length;
   if(bytes>requestLimits.wire)done(tooLarge());
   else done(null,chunk);
  }
 });
 const decoded=new PassThrough();
 Object.defineProperty(decoded,'receivedEncodedLength',{get:()=>bytes});
 const failed=error=>wire.destroy(error);
 incoming.once('error',failed);
 // Own the transforms, not the socket. A failed decoder must still allow a
 // 400/413 to be sent and the remaining raw bytes to be drained.
 pipeline([wire,...(encoding==='gzip'?[createGunzip()]:[]),decoded],()=>{
  incoming.off('error',failed);
  incoming.unpipe(wire);
  if(!incoming.destroyed&&!incoming.readableEnded)incoming.resume();
 });
 incoming.pipe(wire);
 return decoded;
}

export async function readRequestBody(incoming){
 const decoded=decodePayload(incoming,incoming.headers['content-encoding']);
 const chunks=[];let bytes=0;
 try{
  for await(const chunk of decoded){
   bytes+=chunk.length;
   if(bytes>requestLimits.decoded)throw tooLarge();
   chunks.push(chunk);
  }
  return Buffer.concat(chunks,bytes);
 }catch(error){throw bodyError(error);}
}
