import {createMemorySearchStorage} from './cache.mjs';
import {readCollection} from './collection.mjs';
import {createSearch} from './search.mjs';
import {AdaptiveSearchPolicy} from './search-policy.mjs';
import {readSourcePage} from './source-import.mjs';

export {createResponseCache} from './cache.mjs';
export {enrichVideoDuration,waitForNextSearchPage} from './search.mjs';
export {AdaptiveSearchPolicy,abortableSleep,rejectionTier} from './search-policy.mjs';
export {readSearchPage} from './search-results.mjs';
export {detectImportSource,parseImportSource,signSourceQuery} from './source-import.mjs';
export {fetchUpstream} from './upstream.mjs';
export {createVideoReader} from './video-details.mjs';
export {applyVideoWeight,calculateVideoWeight,countCollectionSongs,WEIGHT_VERSION} from './video-weight.mjs';
export {buildVisitorCookie} from './visitor-session.mjs';

export function createBilibiliClient({policy=new AdaptiveSearchPolicy(),storage=createMemorySearchStorage()}={}){
 const search=createSearch({policy,storage});
 const collection=(request,fetcher,{policy:ratePolicy=policy}={})=>readCollection(request,fetcher,{policy:ratePolicy});
 const source=(request,{fetcher,policy:ratePolicy=policy}={})=>readSourcePage(request,{fetcher,policy:ratePolicy});
 return {
  policy,
  readCollection:collection,
  readSourcePage:source,
  enrichSearchCandidate:search.enrichSearchCandidate,
  async fetch(request,io){
   const {pathname}=new URL(request.url);
   if(request.method==='OPTIONS'&&pathname==='/api/bilibili-search')return new Response(null,{status:204,headers:{'Access-Control-Allow-Origin':'*','Access-Control-Allow-Methods':'GET, OPTIONS','Access-Control-Allow-Headers':'Content-Type'}});
   if(pathname==='/api/bilibili-collection'&&request.method==='GET')return collection(request);
   if(pathname==='/api/bilibili-source'&&request.method==='GET')return source(request);
   if(pathname==='/api/bilibili-search')return search.handleSearch(request,io);
   return null;
  }
 };
}
