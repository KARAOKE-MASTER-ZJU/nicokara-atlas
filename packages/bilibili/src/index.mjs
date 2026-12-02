import {createMemorySearchStorage} from './cache.mjs';
import {readCollection} from './collection.mjs';
import {toResponse} from './result.mjs';
import {createSearch,searchCacheKey} from './search.mjs';
import {AdaptiveSearchPolicy} from './search-policy.mjs';
import {readSourcePage} from './source-import.mjs';

export {createSearchCache} from './cache.mjs';
export {toResponse} from './result.mjs';
export {enrichVideoDuration,waitForNextSearchPage,searchCacheKey} from './search.mjs';
export {AdaptiveSearchPolicy,abortableSleep,rejectionTier} from './search-policy.mjs';
export {readSearchPage} from './search-results.mjs';
export {detectImportSource,parseImportSource,signSourceQuery} from './source-import.mjs';
export {fetchUpstream} from './upstream.mjs';
export {createVideoReader} from './video-details.mjs';
export {applyVideoWeight,calculateVideoWeight,countCollectionSongs,WEIGHT_VERSION} from './video-weight.mjs';
export {buildVisitorCookie} from './visitor-session.mjs';
export const searchPreflightHeaders={
 'Access-Control-Allow-Origin':'*','Access-Control-Allow-Methods':'GET, OPTIONS','Access-Control-Allow-Headers':'Content-Type'
};

export function createBilibiliClient({policy=new AdaptiveSearchPolicy(),storage=createMemorySearchStorage()}={}){
 const search=createSearch({policy,storage});
 const collection=(input,fetcher,{policy:ratePolicy=policy}={})=>readCollection(input,fetcher,{policy:ratePolicy});
 const source=(input,{fetcher,policy:ratePolicy=policy}={})=>readSourcePage(input,{fetcher,policy:ratePolicy});
 return {
  policy,
  search:search.run,
  readCollection:collection,
  readSourcePage:source,
  enrichSearchCandidate:search.enrichSearchCandidate,
  async fetch(request,io){
   const url=new URL(request.url),query=url.searchParams,{signal,method}=request;
   if(url.pathname==='/api/bilibili-collection'&&method==='GET')return toResponse(await collection({
    url:query.get('url'),bulk:query.get('bulk')==='1',manual:query.get('manual')==='1',signal
   }));
   if(url.pathname==='/api/bilibili-source'&&method==='GET')return toResponse(await source({
    kind:query.get('kind'),input:query.get('input'),page:query.get('page'),after:query.get('after')??undefined,
    metadata:query.get('metadata')==='1',signal
   }));
   if(url.pathname!=='/api/bilibili-search')return null;
   if(method==='OPTIONS')return new Response(null,{status:204,headers:searchPreflightHeaders});
   return toResponse(await search.run({keyword:query.get('keyword'),refresh:query.get('refresh')==='1',cacheKey:searchCacheKey(url),signal},io));
  }
 };
}
