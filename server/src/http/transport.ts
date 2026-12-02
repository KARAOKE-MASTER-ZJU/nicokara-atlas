import type {IncomingHttpHeaders, IncomingMessage} from 'node:http';
import type {FastifyInstance, FastifyReply, FastifyRequest} from 'fastify';
import {readRequestBody} from './request-body.js';

function requestUrl(target: string, headers: IncomingHttpHeaders) {
  const protocol=headers['x-forwarded-proto']==='https'?'https':'http';
  return new URL(target,`${protocol}://${headers.host||'127.0.0.1'}`);
}

export function routingPath(request: IncomingMessage) {
  try {
    // The Fetch router matched the exact WHATWG pathname, not a percent-decoded route.
    return requestUrl(request.url!,request.headers).pathname.replaceAll('%','%25');
  }catch{
    // Keep malformed URLs on the same body-first error path.
    return '/';
  }
}

declare module 'fastify' {
  interface FastifyRequest { atlasRequest: Request | null }
}

export function configureRequestParser(app: FastifyInstance) {
  app.decorateRequest('atlasRequest',null);
  app.removeAllContentTypeParsers();
  // preParsing consumes the wire stream even for methods Fastify treats as bodyless.
  app.addContentTypeParser('*',(request,_unused,done)=>done(null,request.atlasRequest));
  app.addHook('preParsing',async (request,reply)=>{
    const incoming=request.raw;
    const body=await readRequestBody(incoming);
    const controller=new AbortController();
    reply.raw.on('close',()=>{if(!reply.raw.writableEnded)controller.abort();});
    request.atlasRequest=new Request(requestUrl(request.originalUrl,incoming.headers),{
      signal:controller.signal, method:incoming.method, headers:incoming.headers as RequestInit['headers'],
      ...(!['GET','HEAD'].includes(incoming.method!)?{body}:{})
    });
    // Fastify's parser selection must not impose a MIME policy. The Fetch
    // request retains the real header for CORS, read-only and JSON validation.
    request.headers={'content-type':'application/octet-stream'};
  });
}

export function fetchRequest(request: FastifyRequest) {
  // The preParsing hook builds a request before any route can run.
  if(!request.atlasRequest)throw Error('HTTP request was not prepared');
  return request.atlasRequest;
}

export function sendResponse(reply: FastifyReply, response: Response) {
  return reply.send(response);
}
