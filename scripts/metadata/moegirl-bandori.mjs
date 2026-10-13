import {parse} from 'parse5';
import {HttpClient} from './http.mjs';

export const moegirlPages={list:'https://zh.moegirl.org.cn/BanG_Dream!%E7%BF%BB%E5%94%B1%E6%9B%B2%E5%88%97%E8%A1%A8',extra:'https://zh.moegirl.org.cn/BanG_Dream!%E9%A2%9D%E5%A4%96%E6%AD%8C%E6%9B%B2'};
const attr=(node,name)=>node.attrs?.find(a=>a.name===name)?.value;
const children=node=>node.content?.childNodes||node.childNodes||[];
const walk=node=>[node,...children(node).flatMap(walk)];
const text=node=>['script','style','sup'].includes(node.tagName)?'':node.nodeName==='#text'?node.value:node.tagName==='br'?' ':children(node).map(text).join('');
const clean=node=>text(node).replace(/\s+/g,' ').trim();
const nearest=(node,tag)=>node.parentNode?.tagName===tag?node.parentNode:node.parentNode?nearest(node.parentNode,tag):null;

function rows(table){
 const spans=new Map();
 return walk(table).filter(n=>n.tagName==='tr'&&nearest(n,'table')===table).map(row=>{
  const result=[];let col=0;
  const inherit=()=>{while(spans.has(col)){const item=spans.get(col);result.push(item.cell);if(--item.left===0)spans.delete(col);col++;}};
  for(const cell of children(row).filter(n=>['th','td'].includes(n.tagName))){
   inherit();const width=Number(attr(cell,'colspan')||1),height=Number(attr(cell,'rowspan')||1);
   if(!Number.isInteger(width)||!Number.isInteger(height)||width<1||height<1||width>30||height>30)throw Error('Invalid source table spans');
   for(let i=0;i<width;i++){result.push(cell);if(height>1)spans.set(col,{cell,left:height-1});col++;}
  }
  inherit();return result;
 });
}

// Explicit 原唱 columns only. Album/live 演唱 fields never provide originals.
export function parseMoegirlList(html,url=moegirlPages.list){
 const records=[];
 for(const table of walk(parse(html)).filter(n=>n.tagName==='table')){
  const grid=rows(table),headers=grid[0]?.map(clean)||[];
  if(!['ID','歌曲名称','原唱'].every(name=>headers.includes(name)))continue;
  const [id,title,credit]=['ID','歌曲名称','原唱'].map(name=>headers.indexOf(name));
  for(const row of grid.slice(1)){
   const sourceSongId=clean(row[id]||{}).match(/^\d+/)?.[0];
   if(!sourceSongId||!row[title]||!row[credit])continue;
   const sourceTitle=clean(row[title]),sourceCredit=clean(row[credit]);
   if(sourceTitle&&sourceCredit)records.push({sourceSongId,sourceTitle,sourceCredit,sourceUrl:url});
  }
 }
 return records;
}

export function parseMoegirlExtra(html,url=moegirlPages.extra){
 const records=[];
 for(const box of walk(parse(html)).filter(n=>attr(n,'class')?.split(/\s+/).includes('moe-infobox'))){
  const fields=new Map();
  for(const row of children(box).filter(n=>n.tagName==='div')){
   const cells=children(row).filter(n=>n.tagName==='div');
   if(cells.length===2)fields.set(clean(cells[0]),clean(cells[1]));
  }
  const sourceTitle=fields.get('曲名'),sourceCredit=fields.get('原唱');
  if(!sourceTitle||!sourceCredit)continue;
  let heading=box;
  while(heading&&!walk(heading).some(n=>n.tagName==='h2')){const siblings=children(heading.parentNode||{});heading=siblings[siblings.indexOf(heading)-1];}
  const anchor=heading&&walk(heading).find(n=>n.tagName==='h2')?.attrs?.find(a=>a.name==='id')?.value;
  records.push({sourceTitle,sourceCredit,sourceUrl:url+(anchor?'#'+encodeURIComponent(anchor):'')});
 }
 return records;
}

export async function collectMoegirlBandori(directory,{client=new HttpClient(directory),now=()=>new Date().toISOString()}={}){
 const result={records:[],failures:[],collectedAt:now()};
 try{await client.verifyPolicy('https://zh.moegirl.org.cn');}
 catch(error){result.failures.push({source:'robots',message:error.message});return result;}
 for(const [name,url] of Object.entries(moegirlPages)){
  try{
   const response=await client.request(url,{json:false});
   const records=(name==='list'?parseMoegirlList:parseMoegirlExtra)(response.data,url);
   if(!records.length)throw Error('No explicit original-credit fields; source layout or access changed');
   result.records.push(...records.map(record=>({...record,collectedAt:response.collectedAt})));
  }catch(error){result.failures.push({source:name,message:error.message});}
 }
 return result;
}
