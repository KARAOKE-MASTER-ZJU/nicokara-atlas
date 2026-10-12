import fs from 'node:fs/promises';
import {createRequire} from 'node:module';
import {pathToFileURL} from 'node:url';
const require=createRequire(import.meta.url);
// CSV export has no external runtime dependency. Preview rendering is optional.
const {Workbook}=process.env.NICOKARA_ARTIFACT_MODULE
 ? await import(pathToFileURL(require.resolve(process.env.NICOKARA_ARTIFACT_MODULE)).href) : {};
const {summary,review,all}=JSON.parse(await fs.readFile('outputs/library-audit-20261010-analysis.json','utf8'));
const headers=['序号','确认操作（删除/保留/待定）','歌曲名','歌曲版本或歌手','检查结果','建议操作','判断依据','资源标题','源视频标题','分P标题','资源URL','资源ID','歌曲ID','版本ID','歌曲别名','其他关联或重复保留项','可能正确的歌曲（线索）','原备注','曲库快照版本','来源','快照时间'];
const sort=rows=>rows.toSorted((a,b)=>a.song.localeCompare(b.song,'zh')||a.url.localeCompare(b.url)||a.id.localeCompare(b.id));
const sets=[['曲库_待确认删除_20261010.csv',sort(review.filter(r=>r.action.startsWith('建议')))],['曲库_其他待复核_20261010.csv',sort(review.filter(r=>!r.action.startsWith('建议')))],['曲库_全部资源关联检查_20261010.csv',sort(all)]];
const wb=Workbook?.create();
for(let i=0;i<sets.length;i++){
 const [filename,rows]=sets[i],sh=wb?.worksheets.add(['待确认删除','其他待复核','全部关联'][i]);
 const matrix=[headers,...rows.map((r,n)=>[n+1,'',r.song,r.version,r.status,r.action,r.reason,r.title,r.sourceTitle,r.part,r.url,r.id,r.trackId,r.versionId,r.aliases,r.related,r.candidate,r.note,summary.version,summary.source,summary.capturedAt])];
 if(sh){
 sh.getRangeByIndexes(0,0,matrix.length,headers.length).values=matrix;
 sh.getRange('A1:U1').format={fill:'#334155',font:{bold:true,color:'#FFFFFF',name:'Arial',size:10}};
 sh.getRange('A1:U8').format.rowHeight=24;
 sh.getRange('A1:A8').format.columnWidth=8;sh.getRange('B1:B8').format.columnWidth=30;sh.getRange('C1:C8').format.columnWidth=24;
 sh.freezePanes.freezeRows(1);sh.showGridLines=false;
 }
 const values=sh?sh.getRangeByIndexes(0,0,matrix.length,headers.length).values:matrix;
 if(values.length!==matrix.length||values[1]?.[11]!==matrix[1]?.[11])throw Error('Artifact range mismatch');
 const csv='\uFEFF'+values.map(row=>row.map(v=>'"'+String(v??'').replace(/"/g,'""')+'"').join(',')).join('\r\n')+'\r\n';
 await fs.writeFile(`outputs/${filename}`,csv,'utf8');
 console.log(JSON.stringify({file:filename,rows:rows.length,columns:headers.length}));
}
if(wb){
wb.recalculate();
console.log((await wb.inspect({kind:'table',range:'待确认删除!A1:G4',tableMaxRows:4,tableMaxCols:7,maxChars:1400})).ndjson);
const preview=await wb.render({sheetName:'待确认删除',range:'A1:C8',scale:1,format:'png'});
await fs.writeFile('outputs/library-audit-csv-preview.png',new Uint8Array(await preview.arrayBuffer()));
}
await fs.writeFile('outputs/library-audit-20261010-summary.json',JSON.stringify(summary,null,2));
