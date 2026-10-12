"""Download a targeted MyGO sample and compare fixed offline Speech rules."""
from concurrent.futures import ThreadPoolExecutor,as_completed
import csv,json,subprocess,sys,time
from pathlib import Path
import numpy as np
import benchmark_panns_100 as benchmark
from panns_policy import predict

ROOT=Path(__file__).resolve().parents[2]
OUT=ROOT/'outputs/panns-mygo-speech'
TITLES=['詩超絆','無路矢','名無声','処救生','碧天伴走','壱雫空','迷星叫','輪符雨','影色舞','証命讃歌','焚音打','砂寸奏','歩拾道','過惰幻']

def main():
 OUT.mkdir(parents=True,exist_ok=True);benchmark.OUT=OUT
 lib=json.loads((ROOT/'outputs/bandori-moegirl-audit-20261011/online-after.json').read_text(encoding='utf8'))['data']
 candidates=[]
 for title in TITLES:
  for v in lib['versions']:
   t=next(t for t in lib['tracks'] if t['id']==v['trackId'])
   if t['title']!=title or 'mygo' not in v['displayName'].lower():continue
   for label in ['on','off']:
    videos=[x for x in lib['videos'] if x['songVersionId']==v['id'] and x.get('available',True) and set(x['tagIds'])&{'on','off'}=={label} and 'pending-review' not in x['tagIds'] and x.get('weightMetadata',{}).get('songCount',1)==1 and not benchmark.harmony(' '.join([x['title'],x.get('note',''),*x.get('sourceTags',[])]))]
    videos.sort(key=lambda x:-float(x.get('priority',0)))
    if videos:candidates.append((videos,label,dict(trackId=t['id'],trackTitle=title,project='MyGO!!!!!')))
 def download(item):
  videos,label,group=item
  for v in videos:
   try:return benchmark.download(dict(v,artist='MyGO!!!!!'),label,group)
   except Exception as e:print('Download failed '+v['url']+' '+str(e),flush=True)
  return None
 start=time.perf_counter();samples=[]
 with ThreadPoolExecutor(max_workers=4) as executor:
  for f in as_completed([executor.submit(download,c) for c in candidates]):
   row=f.result()
   if row:samples.append(row);print('Downloaded '+row['trackTitle']+' '+row['referenceTag'],flush=True)
 samples.sort(key=lambda r:(TITLES.index(r['trackTitle']),r['referenceTag']))
 (OUT/'samples.json').write_text(json.dumps(samples,ensure_ascii=False,indent=2),encoding='utf8')
 if not samples:raise RuntimeError('No samples downloaded')
 subprocess.run([sys.executable,str(Path(__file__).with_name('try_panns.py')),*[s['file'] for s in samples],'--threads','4','--output',str(OUT/'report.json')],check=True,stdout=(OUT/'model.log').open('w',encoding='utf8'),stderr=subprocess.STDOUT)
 report=json.loads((OUT/'report.json').read_text(encoding='utf8'));by_file={r['audio']:r for r in report['files']};rows=[]
 for sample in samples:
  r=by_file[sample['file']];w=[w for w in r['windows'] if w['rmsDb']>-50];length=np.array([min(1,r['durationSeconds']-w['seconds']) for w in w]);s=np.array([w['Singing'] for w in w]);p=np.array([w['Speech'] for w in w]);u=np.maximum(s,p)
  ratio=lambda a,t:float(length[a>=t].sum()/length.sum()) if len(length) else 0
  mean=lambda a:float(a.mean()) if len(a) else 0
  baseline=predict(mean(s),ratio(s,.005));rescue='on' if baseline!='on' and mean(p)>=.03 and ratio(p,.1)>=.1 else baseline
  rows.append({**sample,'singingMean':mean(s),'singingCoverage':ratio(s,.005),'speechMean':mean(p),'speechCoverage01':ratio(p,.1),'baseline':baseline,'speechRescue':rescue,'reviewOnlyRescue':rescue if baseline=='review' else baseline,'combined':predict(mean(u),ratio(u,.005)),'durationSeconds':r['durationSeconds'],'processingSeconds':r['processingSeconds']})
 metrics={key:{label:{p:sum(r['referenceTag']==label and r[key]==p for r in rows) for p in ['on','off','review']} for label in ['on','off']} for key in ['baseline','speechRescue','combined','reviewOnlyRescue']}
 summary={'samples':len(rows),'tracks':len(set(r['trackTitle'] for r in rows)),'metrics':metrics,'seconds':time.perf_counter()-start,'speechRule':{'mean':.03,'secondThreshold':.1,'coverage':.1},'reference':'Site labels, not human-confirmed. Targeted artist subset, not random accuracy benchmark. Fixed rules reused without tuning on this subset.'}
 for name,data in [('results',rows),('summary',summary)]: (OUT/(name+'.json')).write_text(json.dumps(data,ensure_ascii=False,indent=2),encoding='utf8')
 with (OUT/'results.csv').open('w',encoding='utf-8-sig',newline='') as f:
  keys=['trackTitle','referenceTag','singingMean','singingCoverage','speechMean','speechCoverage01','baseline','speechRescue','combined','url'];writer=csv.DictWriter(f,fieldnames=keys,extrasaction='ignore');writer.writeheader();writer.writerows(rows)
 print(json.dumps(summary,ensure_ascii=False),flush=True)
 for r in rows:print(json.dumps({k:r[k] for k in ['trackTitle','referenceTag','singingMean','speechMean','baseline','speechRescue','combined']},ensure_ascii=False),flush=True)

if __name__=='__main__':main()
