import http from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import worker from '../worker/index.js';
import {proxyLocalApi} from './local-api-proxy.mjs';
import {localUpstream as upstream} from './local-config.mjs';
import {readRequestBody} from '../server/request-body.mjs';
import {loadPublicLibrary} from './public-library-preview.mjs';

const root = fileURLToPath(new URL('../dist/', import.meta.url));
const revueCandidates = fileURLToPath(new URL('../data/revue-starlight-candidates.json', import.meta.url));
const revueEnrichment = fileURLToPath(new URL('../data/revue-starlight-enrichment.json', import.meta.url));
const revueResources = fileURLToPath(new URL('../data/revue-starlight-resources.json', import.meta.url));
const previewPublicLibrary = !upstream && process.env.NICOKARA_PREVIEW_PUBLIC_LIBRARY === 'true';
let publicLibraryPromise;
const entries = new Map();
globalThis.caches = { default: {
  async match(request) {
    const entry = entries.get(request.url);
    if (!entry || entry.expires <= Date.now()) { entries.delete(request.url); return undefined; }
    return entry.response.clone();
  },
  async put(request, response) {
    const seconds = Number(/max-age=(\d+)/.exec(response.headers.get('Cache-Control') || '')?.[1] || 600);
    for (const [key, entry] of entries) if (entry.expires <= Date.now()) entries.delete(key);
    if (entries.size >= 100) entries.delete(entries.keys().next().value);
    entries.set(request.url, { response: new Response(await response.arrayBuffer(), response), expires: Date.now() + seconds * 1000 });
  },
} };
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon' };
const assets = { async fetch(request) {
  if (!['GET', 'HEAD'].includes(request.method)) return new Response('Method not allowed', { status: 405 });
  const pathname = decodeURIComponent(new URL(request.url).pathname);
  if(pathname==='/src/cloud-config.js')return new Response('window.NICOKARA_CLOUD_CONFIG = '+JSON.stringify(upstream?{provider:'ecs',apiBase:''}:{})+';', {headers:{'Content-Type':'text/javascript; charset=utf-8','Cache-Control':'no-store'}});
  if (previewPublicLibrary && pathname === '/src/preview-public-library.js') {
    try {
      publicLibraryPromise ||= loadPublicLibrary();
      const library = await publicLibraryPromise;
      const script = `window.NICOKARA_LOCAL_PUBLIC_LIBRARY=${JSON.stringify(library).replace(/</g, '\\u003c')};`;
      return new Response(request.method === 'HEAD' ? null : script, {headers: {'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'no-store'}});
    } catch (error) {
      publicLibraryPromise = undefined;
      console.error('Public library preview unavailable:', error.message);
      return new Response('window.NICOKARA_LOCAL_PUBLIC_LIBRARY_ERROR=true;', {headers: {'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'no-store'}});
    }
  }
  let target = path.resolve(root, '.' + pathname);
  const relative = path.relative(root, target);
  if (relative.startsWith('..') || path.isAbsolute(relative)) return new Response('Forbidden', { status: 403 });
  try {
    if ((await stat(target)).isDirectory()) target = path.join(target, 'index.html');
    let body = await readFile(target);
    if (!upstream && (pathname === '/' || pathname === '/index.html')) {
      const catalog = JSON.parse(await readFile(revueCandidates, 'utf8'));
      const metadata = JSON.parse(await readFile(revueEnrichment, 'utf8'));
      const resources = JSON.parse(await readFile(revueResources, 'utf8'));
      const preview = catalog.map(song => ({
        ...song,
        ...(!song.performerConfirmed ? {metadata: metadata[song.title] || null} : {}),
        resources: resources.songs[song.title]?.resources || [],
      }));
      const script = `${previewPublicLibrary ? '<script src="./src/preview-public-library.js"></script>' : ''}<script>window.NICOKARA_LOCAL_REVUE=${JSON.stringify(preview).replace(/</g, '\\u003c')};</script>`;
      body = Buffer.from(body.toString('utf8').replace('<script src="./src/standalone.js', `${script}<script src="./src/standalone.js`));
    }
    return new Response(request.method === 'HEAD' ? null : body, { headers: { 'Content-Type': types[path.extname(target)] || 'application/octet-stream', 'Cache-Control': 'no-store' } });
  } catch { return new Response('Not found', { status: 404 }); }
} };
const server = http.createServer(async (incoming, outgoing) => {
  try {
    const url=new URL(incoming.url,'http://'+(incoming.headers.host||'127.0.0.1:8787'));
    if(!['127.0.0.1','localhost','[::1]'].includes(url.hostname)){outgoing.writeHead(403);outgoing.end('Invalid host');return;}
    if(url.pathname==='/api/health'){
      outgoing.writeHead(200,{'Content-Type':'application/json','Cache-Control':'no-store'});
      outgoing.end(JSON.stringify({service:'nicokara-atlas',success:true,localMode:upstream?'proxy':'isolated',apiOrigin:upstream}));return;
    }
    const headers=new Headers(incoming.headers),data=await readRequestBody(incoming);
    headers.delete('content-encoding');headers.delete('content-length');
    // Recompress large library payloads before forwarding through the upstream 8 MiB gateway.
    let body=data;
    if(data.length>1024*1024){const {gzipSync}=await import('node:zlib');body=gzipSync(data);headers.set('Content-Encoding','gzip');}
    const request = new Request(url, { method: incoming.method, headers,...(!['GET','HEAD'].includes(incoming.method)?{body}:{}) });
    const localSearch=!upstream&&['/api/bilibili-search','/api/bilibili-collection','/api/bilibili-source'].includes(url.pathname);
    const response = url.pathname.startsWith('/api/')&&url.pathname!=='/api/health'&&!localSearch
      ? await proxyLocalApi(request,{upstream})
      : await worker.fetch(request, { ASSETS: assets }, { waitUntil(promise) { promise.catch(console.error); } });
    outgoing.writeHead(response.status, Object.fromEntries(response.headers));
    outgoing.end(Buffer.from(await response.arrayBuffer()));
  } catch (error) {
    console.error(error);
    outgoing.writeHead(error.status||502, { 'Content-Type': 'application/json; charset=utf-8' });
    outgoing.end(JSON.stringify({message:error.status?error.message:'本地代理暂时无法连接服务器',code:error.code}));
  }
});
const port=Number(process.env.NICOKARA_LOCAL_PORT??8787);
if(!Number.isInteger(port)||port<0||port>65535)throw new Error('Invalid NICOKARA_LOCAL_PORT');
server.listen(port, '127.0.0.1', () => console.log('NICOKARA ATLAS ready: http://127.0.0.1:'+server.address().port+' ('+(upstream?'explicit API proxy':'isolated local mode')+')'));
