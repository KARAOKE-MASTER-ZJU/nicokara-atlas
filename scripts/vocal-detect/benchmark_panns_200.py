"""Fresh 100 On + 100 Off, four download workers and one streaming model."""
from concurrent.futures import ThreadPoolExecutor
import csv
import hashlib
import json
from pathlib import Path
import random
import subprocess
import sys
import time
import benchmark_panns_100 as previous
from workflow import fetch_library, atomic
from panns_policy import predict, POLICY
from try_panns_combinations import temporal_features, score_predictions

ROOT = Path(__file__).resolve().parents[2]
OUT = ROOT/'outputs/panns-benchmark-200'


def candidates(snapshot):
    data = snapshot['data']
    versions = {v['id']:v for v in data['versions']}
    tracks = {t['id']:t for t in data['tracks']}
    tags = {t['id']:t['name'] for t in data['tags']}
    excluded_tracks, excluded_urls = set(), set()
    for size in [20,100]:
        for row in json.loads((ROOT/f'outputs/panns-benchmark-{size}/samples.json').read_text(encoding='utf-8'))['samples']:
            excluded_urls.add(row['url'])
            track = row.get('trackId') or versions.get(row.get('songVersionId'),{}).get('trackId')
            if track:
                excluded_tracks.add(track)
    pools = {'on':[],'off':[]}
    for video in data['videos']:
        labels = set(video.get('tagIds',[])) & {'on','off'}
        if len(labels)!=1 or 'pending-review' in video.get('tagIds',[]) or not video.get('available',True) or video['url'] in excluded_urls:
            continue
        version = versions.get(video.get('songVersionId'),{})
        track = tracks.get(version.get('trackId'),{})
        if not track or track['id'] in excluded_tracks or video.get('weightMetadata',{}).get('songCount',1)!=1:
            continue
        all_tags=video.get('tagIds',[])+version.get('tagIds',[])+track.get('tagIds',[])
        text=' '.join(str(x or '') for x in [video.get('title'),video.get('note'),video.get('sourceTitle'),video.get('sourcePartTitle'),version.get('note'),track.get('note'),*video.get('sourceTags',[]),*[tags.get(t,'') for t in all_tags]])
        if previous.harmony(text):
            continue
        label=next(iter(labels))
        pools[label].append((dict(video,artist=version.get('displayName') or 'unknown'),dict(trackId=track['id'],trackTitle=track['title'],project=next((t for t in track.get('tagIds',[]) if 'project' in t),'unclassified'))))
    rng=random.Random(2026101102)
    for pool in pools.values():
        rng.shuffle(pool)
    return pools


def download(item,label):
    start=time.perf_counter()
    row=previous.download(item[0],label,item[1])
    row.update(downloadSeconds=time.perf_counter()-start,split='fresh-test',referenceVerified=False)
    row['sha256']=hashlib.sha256(Path(row['file']).read_bytes()).hexdigest()
    return row


def evaluate(samples):
    report=json.loads((OUT/'report.json').read_text(encoding='utf-8'))
    by_file={r['audio']:r for r in report['files']}
    results=[]
    for sample in samples:
        r=by_file[sample['file']]
        features=temporal_features(r['windows'],r['durationSeconds'],POLICY['secondSingingThreshold'])
        mean=r['summary']['Singing']['mean']
        results.append(dict(sample,mean=mean,coverage=features['coverage'],prediction=predict(mean,features['coverage']),
            durationSeconds=r['durationSeconds'],processingSeconds=r['processingSeconds'],listenSeconds=r['listenSeconds']))
    atomic(OUT/'results.json',results)
    disagreement=[r for r in results if r['prediction']!='review' and r['prediction']!=r['referenceTag']]
    review=[r for r in results if r['prediction']=='review']
    atomic(OUT/'disagreements.json',disagreement)
    atomic(OUT/'review.json',review)
    for name,rows in [('results',results),('disagreements',disagreement),('review',review)]:
        with (OUT/(name+'.csv')).open('w',newline='',encoding='utf-8-sig') as handle:
            writer=csv.DictWriter(handle,fieldnames=list(results[0]))
            writer.writeheader();writer.writerows(rows)
    summary=dict(metrics=score_predictions(results,[r['prediction'] for r in results]),policy=POLICY,
        modelLoadSeconds=report['loadAndImportsSeconds'],peakPythonMemoryMiB=report['peakProcessMemoryMiB'],
        processingSeconds=sum(r['processingSeconds'] for r in results),
        reference='Site labels, not human-verified; disagreements require listening, not established wrong tags')
    atomic(OUT/'summary.json',summary)
    print(json.dumps(summary,ensure_ascii=False,indent=2),flush=True)


def main():
    OUT.mkdir(parents=True,exist_ok=True)
    previous.OUT=OUT
    started=time.perf_counter()
    snapshot=fetch_library('https://47.114.43.254')
    atomic(OUT/'library-snapshot.json',snapshot)
    pools=candidates(snapshot)
    atomic(OUT/'protocol.json',dict(targetPerClass=100,downloadWorkers=4,prefetchLimit=8,inferenceProcesses=1,inferenceThreads=4,
        exclusions='Previous 20/100 tracks and URLs, pending-review, dual labels, unavailable, compilations, explicit harmony; unique track within each class',
        seed=2026101102,policy=POLICY,candidateCounts={k:len(v) for k,v in pools.items()},reference='Unverified site tags'))
    print('Candidate counts '+str({k:len(v) for k,v in pools.items()}),flush=True)
    samples=[]; failures=[]; hashes=set()
    with (OUT/'model.log').open('w',encoding='utf-8') as log:
        model=subprocess.Popen([sys.executable,str(ROOT/'scripts/vocal-detect/try_panns.py'),'--stdin','--stream','--threads','4','--output',str(OUT/'report.json')],
            stdin=subprocess.PIPE,stdout=log,stderr=log,text=True,encoding='utf-8')
        try:
            with ThreadPoolExecutor(max_workers=4) as workers:
                for label in ['on','off']:
                    count=0; tracks=set(); pending=[]; index=0
                    while count<100:
                        while len(pending)<min(8,100-count) and index<len(pools[label]):
                            item=pools[label][index];index+=1
                            if item[1]['trackId'] in tracks:
                                continue
                            tracks.add(item[1]['trackId'])
                            pending.append((item,workers.submit(download,item,label)))
                        if not pending:
                            raise RuntimeError(f'Not enough eligible {label} tracks: {count}')
                        item,future=pending.pop(0)
                        try:
                            row=future.result()
                            if row['sha256'] in hashes:
                                raise ValueError('Duplicate compressed audio hash')
                            hashes.add(row['sha256'])
                            samples.append(row);count+=1
                            atomic(OUT/'samples.json',dict(samples=samples,failures=failures))
                            model.stdin.write(row['file']+'\n');model.stdin.flush()
                            print(f'{label} {count}/100 downloaded and queued: {row["title"]}',flush=True)
                        except BrokenPipeError:
                            raise RuntimeError('Model worker failed; inspect model.log')
                        except Exception as error:
                            failures.append(dict(url=item[0]['url'],label=label,error=str(error)))
                            tracks.discard(item[1]['trackId'])
                            atomic(OUT/'samples.json',dict(samples=samples,failures=failures))
                            print('Download excluded/failed: '+str(error),flush=True)
            model.stdin.close()
            if model.wait()!=0:
                raise RuntimeError('Model worker failed; inspect model.log')
        finally:
            if model.poll() is None:
                model.terminate();model.wait()
    evaluate(samples)
    atomic(OUT/'timing.json',dict(pipelineWallSeconds=time.perf_counter()-started))


if __name__=='__main__':
    main()
