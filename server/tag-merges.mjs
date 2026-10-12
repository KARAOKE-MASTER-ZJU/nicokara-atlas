export function resolveMergedTagReferences(data){
 const redirects=new Map(data.tags.filter(t=>t.mergedInto).map(t=>[t.id,t.mergedInto]));
 for(const item of [...(data.tracks||[]),...(data.versions||[]),...data.videos])item.tagIds=[...new Set((item.tagIds||[]).map(id=>{const seen=new Set();while(redirects.has(id)&&!seen.has(id)){seen.add(id);id=redirects.get(id);}return id;}))];
}
