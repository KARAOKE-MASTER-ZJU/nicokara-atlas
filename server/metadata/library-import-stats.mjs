// Count the committed business result, not temporary tag ordering during merge.
function normalized(value,key=''){
 if(Array.isArray(value)){const items=value.map(item=>normalized(item));return ['tagIds','additionalIds','aliases'].includes(key)?items.sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b))):items;}
 if(value&&typeof value==='object')return Object.fromEntries(Object.keys(value).sort().map(key=>[key,normalized(value[key],key)]));
 return value;
}
export function finalImportUpdates(before,after){
 const changes=kind=>{const old=new Map(before[kind].map(item=>[item.id,item]));return after[kind].flatMap(item=>{
  const prior=old.get(item.id);if(!prior)return [];
  const fields=[...new Set([...Object.keys(prior),...Object.keys(item)])].filter(key=>JSON.stringify(normalized(prior[key],key))!==JSON.stringify(normalized(item[key],key)));
  return fields.length?[{id:item.id,fields}]:[];
 });};
 const trackChanges=changes('tracks'),versionChanges=changes('versions');
 return {updatedTracks:trackChanges.length,updatedVersions:versionChanges.length,trackChanges,versionChanges};
}
