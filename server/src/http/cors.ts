type Handler = (request: Request) => Promise<Response | null>;

export function assertWriteOrigin(request: Request, url: URL, allowedOrigins: string[]) {
  const origin=request.headers.get('Origin');
  if(origin && origin !== url.origin && !allowedOrigins.includes(origin))
    throw Object.assign(new Error('不允许跨站修改'),{status:403});
}

export function withCors(handle: Handler, allowedOrigins: string[]): Handler {
  return async request => {
    const origin=request.headers.get('Origin');
    const permitted=origin && allowedOrigins.includes(origin);
    if(request.method === 'OPTIONS' && permitted) return new Response(null,{status:204,headers:{'Access-Control-Allow-Origin':origin,'Access-Control-Allow-Methods':'GET, POST, PUT, PATCH, OPTIONS','Access-Control-Allow-Headers':'Content-Type, Authorization, Content-Encoding','Access-Control-Allow-Credentials':'true','Vary':'Origin'}});
    const response=await handle(request);
    if(!response||!permitted)return response;
    response.headers.set('Access-Control-Allow-Origin',origin);
    response.headers.set('Access-Control-Allow-Credentials','true');
    response.headers.set('Vary','Origin');
    return response;
  };
}
