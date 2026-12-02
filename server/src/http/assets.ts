import {readFile,stat} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {json} from './response.js';

const root=fileURLToPath(new URL('../../../dist/',import.meta.url));
const types: Record<string, string>={'.html':'text/html; charset=utf-8','.js':'application/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.json':'application/json; charset=utf-8','.svg':'image/svg+xml','.png':'image/png'};
export async function fetchAsset(request: Request){
  if(!['GET','HEAD'].includes(request.method)) return json({message:'Method not allowed'},405);
  const pathname=decodeURIComponent(new URL(request.url).pathname);
  let target=path.resolve(root,'.'+pathname);
  const relative=path.relative(root,target);
  if(relative.startsWith('..')||path.isAbsolute(relative)) return json({message:'Forbidden'},403);
  try{
    if((await stat(target)).isDirectory())target=path.join(target,'index.html');
    const data=request.method==='HEAD'?null:await readFile(target);
    // Keep the wire framing of a GET of an existing, zero-byte file.
    const body=data?.length===0?new ReadableStream({start(stream){stream.enqueue(data);stream.close();}}):data;
    return new Response(body,{headers:{'Content-Type':types[path.extname(target)]||'application/octet-stream','Cache-Control':'no-store'}});
  }catch{return json({message:'Not found'},404);}
}
