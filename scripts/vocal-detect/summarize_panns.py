"""Summarize the 20-song local benchmark against site reference labels."""
import csv
import json
from pathlib import Path

OUT = Path(__file__).resolve().parents[2]/'outputs/panns-benchmark-20'


def main():
    samples = json.loads((OUT/'samples.json').read_text(encoding='utf-8'))['samples']
    report = json.loads((OUT/'report.json').read_text(encoding='utf-8'))
    by_file = {row['audio']:row for row in report['files']}
    rows=[]
    for sample in samples:
        result=by_file[sample['file']]
        singing=result['summary']['Singing']
        rows.append({**sample,'singingMean':singing['mean'],'singingP90':singing['p90'],
                     'processingSeconds':result['processingSeconds'],'durationSeconds':result['durationSeconds'],
                     'exploratoryResult':'on' if singing['mean']>=.01 else 'off'})
    on=[r['singingMean'] for r in rows if r['referenceTag']=='on']
    off=[r['singingMean'] for r in rows if r['referenceTag']=='off']
    confusion={label:{prediction:sum(r['referenceTag']==label and r['exploratoryResult']==prediction for r in rows)
                      for prediction in ['on','off']} for label in ['on','off']}
    summary={'reference':'Site labels; not independently human-verified', 'sampleCount':len(rows),
             'selectionBias':'First downloadable distinct versions in API order; mostly BanG Dream music',
             'rankingAuc':sum((a>b)+.5*(a==b) for a in on for b in off)/(len(on)*len(off)),
             'onRange':[min(on),max(on)],'offRange':[min(off),max(off)],
             'exploratoryThreshold':.01,'thresholdNotice':'Exploratory threshold suggested by earlier four samples; not production calibration',
             'confusion':confusion,'default0.5Agreement':sum((r['singingMean']>=.5)==(r['referenceTag']=='on') for r in rows),
             'meanProcessingSeconds':sum(r['processingSeconds'] for r in rows)/len(rows),
             'peakProcessMemoryMiB':report['peakProcessMemoryMiB'], 'rows':rows}
    (OUT/'summary.json').write_text(json.dumps(summary,ensure_ascii=False,indent=2),encoding='utf-8')
    with (OUT/'results.csv').open('w',newline='',encoding='utf-8-sig') as handle:
        writer=csv.DictWriter(handle,fieldnames=list(rows[0]))
        writer.writeheader(); writer.writerows(rows)
    print(json.dumps({k:v for k,v in summary.items() if k!='rows'},ensure_ascii=False,indent=2))


if __name__=='__main__':
    main()
