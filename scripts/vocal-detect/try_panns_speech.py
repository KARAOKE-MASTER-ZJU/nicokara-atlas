"""Offline Speech experiments on saved 100-song scores; never changes policy."""
import csv
import json
from pathlib import Path
import numpy as np
from panns_policy import predict, POLICY

ROOT=Path(__file__).resolve().parents[2]
SOURCE=ROOT/'outputs/panns-benchmark-100'
OUT=ROOT/'outputs/panns-speech-experiment-100'

def metrics(rows,key):
    matrix={label:{p:0 for p in ['on','off','review']} for label in ['on','off']}
    for r in rows: matrix[r['referenceTag']][r[key]]+=1
    return dict(matrix=matrix,errors=matrix['on']['off']+matrix['off']['on'],reviews=sum(m['review'] for m in matrix.values()))

def main():
    OUT.mkdir(parents=True,exist_ok=True)
    samples=json.loads((SOURCE/'samples.json').read_text(encoding='utf8'))['samples']
    reports={s:json.loads((SOURCE/f'{s}-report.json').read_text(encoding='utf8')) for s in ['calibration','test']}
    files={r['audio']:r for report in reports.values() for r in report['files']}
    rows=[]
    for sample in samples:
        r=files[sample['file']]
        active=[w for w in r['windows'] if w['rmsDb']>POLICY['activeRmsDb'] and w['seconds']<r['durationSeconds']]
        lengths=np.array([min(1,r['durationSeconds']-w['seconds']) for w in active])
        singing=np.array([w['Singing'] for w in active]);speech=np.array([w['Speech'] for w in active])
        coverage=lambda values,threshold:float(lengths[values>=threshold].sum()/lengths.sum()) if len(lengths) else 0
        mean=float(singing.mean()) if len(singing) else 0
        sm=float(speech.mean()) if len(speech) else 0
        union=np.maximum(singing,speech)
        row={**sample,'singingMean':mean,'speechMean':sm,'speechP90':float(np.percentile(speech,90)) if len(speech) else 0,'speechCoverage005':coverage(speech,.005),'speechCoverage03':coverage(speech,.03),'singingCoverage':coverage(singing,.005),'baseline':predict(mean,coverage(singing,.005)),'combined':predict(float(union.mean()) if len(union) else 0,coverage(union,.005))}
        row['_speech']=speech;row['_lengths']=lengths
        rows.append(row)
    assert len(rows)==100
    calibration=[r for r in rows if r['split']=='calibration']
    test=[r for r in rows if r['split']=='test']
    candidates=[]
    for threshold in [.01,.03,.05,.1,.2,.3]:
        for mean in [.003,.005,.01,.02,.03,.05,.1]:
            for ratio in [.1,.2,.3,.4,.5,.6]:
                for r in rows:
                    length=r['_lengths'];speech=r['_speech']
                    c=float(length[speech>=threshold].sum()/length.sum()) if len(length) else 0
                    r['candidate']='on' if r['baseline']!='on' and r['speechMean']>=mean and c>=ratio else r['baseline']
                rescued=sum(r['referenceTag']=='on' and r['baseline']!='on' and r['candidate']=='on' for r in calibration)
                new_false=sum(r['referenceTag']=='off' and r['baseline']!='on' and r['candidate']=='on' for r in calibration)
                if rescued and new_false==0:candidates.append(dict(secondThreshold=threshold,meanThreshold=mean,coverageThreshold=ratio,rescuedCalibration=rescued))
    chosen=sorted(candidates,key=lambda c:(-c['rescuedCalibration'],-c['secondThreshold'],-c['meanThreshold'],-c['coverageThreshold']))[0] if candidates else None
    for r in rows:
        r['rescue']=r['baseline']
        if chosen:
            length=r['_lengths'];speech=r['_speech'];c=float(length[speech>=chosen['secondThreshold']].sum()/length.sum()) if len(length) else 0
            if r['baseline']!='on' and r['speechMean']>=chosen['meanThreshold'] and c>=chosen['coverageThreshold']:r['rescue']='on'
        del r['_speech'];del r['_lengths']
    summary={'policy':POLICY,'chosenRescue':chosen,'candidateCount':len(candidates),'counts':{s:{key:metrics(group,key) for key in ['baseline','combined','rescue']} for s,group in [('all',rows),('calibration',calibration),('test',test)]},'limitations':'Site tags are unverified reference labels. Old test set has been inspected previously; exploratory, not independent accuracy validation. No listening-based rap/spoken-word attribution. Speech thresholds selected only on 60 calibration songs; 40 test songs evaluated after selection.'}
    (OUT/'summary.json').write_text(json.dumps(summary,ensure_ascii=False,indent=2),encoding='utf8')
    (OUT/'results.json').write_text(json.dumps(rows,ensure_ascii=False,indent=2),encoding='utf8')
    for name,items in [('results',rows),('changed',[r for r in rows if r['baseline']!=r['combined'] or r['baseline']!=r['rescue']])]:
        with (OUT/f'{name}.csv').open('w',encoding='utf-8-sig',newline='') as handle:
            fields=['split','referenceTag','trackTitle','title','url','singingMean','singingCoverage','speechMean','speechP90','speechCoverage005','speechCoverage03','baseline','combined','rescue']
            writer=csv.DictWriter(handle,fieldnames=fields,extrasaction='ignore');writer.writeheader();writer.writerows(items)
    print(json.dumps(summary,ensure_ascii=False,indent=2))
    for r in rows:
        if r['baseline']!=r['combined'] or r['baseline']!=r['rescue']: print(json.dumps({k:r.get(k) for k in ['split','trackTitle','referenceTag','baseline','combined','rescue','speechMean','speechCoverage03']},ensure_ascii=False))

if __name__=='__main__':main()
