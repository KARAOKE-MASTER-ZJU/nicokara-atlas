"""Local grouped 50+50 benchmark; calibration is frozen before holdout inference."""
import hashlib
import json
from pathlib import Path
import random
import re
import subprocess
import sys
import time
from workflow import fetch_library

ROOT = Path(__file__).resolve().parents[2]
OUT = ROOT/'outputs/panns-benchmark-100'
SEED = 20261011
POSITIVE = re.compile(r'和[声聲]|ハモリ|コーラス|バック(?:ボーカル|ヴォーカル)|backing\s+vocals?|with\s+(?:chorus|harmon(?:y|ies))|harmonies', re.I)
NEGATIVE = re.compile(r'(?:无|無|没有|不带|不含)[和聲声]+|(?:ハモリ|コーラス)(?:なし|無し|無)|(?:no|without)\s+(?:backing\s+vocals?|chorus|harmon(?:y|ies))', re.I)


def save(name, value):
    destination=OUT/name
    temporary=destination.with_suffix(destination.suffix+'.tmp')
    temporary.write_text(json.dumps(value,ensure_ascii=False,indent=2),encoding='utf-8')
    temporary.replace(destination)


def harmony(text):
    return bool(POSITIVE.search(NEGATIVE.sub('', text or '')))


def digest(value):
    return hashlib.sha256(value.encode()).hexdigest()


def collect_candidates(snapshot):
    data=snapshot['data']
    versions={v['id']:v for v in data['versions']}
    tracks={t['id']:t for t in data['tracks']}
    tags={t['id']:t['name'] for t in data['tags']}
    previous=json.loads((ROOT/'outputs/panns-benchmark-20/samples.json').read_text(encoding='utf-8'))['samples']
    prior_tracks={versions.get(s.get('songVersionId'),{}).get('trackId') for s in previous}
    grouped={}
    excluded=[]
    for video in data['videos']:
        labels=set(video.get('tagIds',[])) & {'on','off'}
        if len(labels)!=1 or 'pending-review' in video.get('tagIds',[]) or not video.get('available',True):
            continue
        version=versions.get(video.get('songVersionId'),{})
        track=tracks.get(version.get('trackId'),{})
        if not track or track['id'] in prior_tracks:
            continue
        if video.get('weightMetadata',{}).get('songCount',1)!=1:
            continue
        all_tags=video.get('tagIds',[])+version.get('tagIds',[])+track.get('tagIds',[])
        text=' '.join(str(x or '') for x in [video.get('title'), video.get('note'),video.get('sourceTitle'),
            video.get('sourcePartTitle'),version.get('note'),track.get('note'),*video.get('sourceTags',[]),
            *[tags.get(t,'') for t in all_tags]])
        if harmony(text):
            excluded.append({'id':video['id'],'url':video['url'],'reason':'Explicit harmony in existing metadata'})
            continue
        label=next(iter(labels))
        projects=[t for t in track.get('tagIds',[]) if 'project' in t]
        artist=version.get('displayName') or 'unknown'
        group=grouped.setdefault(track['id'],{'trackId':track['id'],'trackTitle':track['title'],
            'project':projects[0] if projects else 'unclassified','on':[],'off':[]})
        group[label].append({**video,'artist':artist})
    paired=[g for g in grouped.values() if g['on'] and g['off']]
    randomizer=random.Random(SEED)
    buckets={}
    for g in sorted(paired,key=lambda g:g['trackId']):
        buckets.setdefault(g['project'],[]).append(g)
    for values in buckets.values():
        randomizer.shuffle(values)
    projects=sorted(buckets)
    randomizer.shuffle(projects)
    ordered=[]
    while any(buckets.values()):
        for project in projects:
            if buckets[project]:
                ordered.append(buckets[project].pop())
    return ordered,excluded


def download(video, label, group):
    key=digest(video['url'])[:16]
    directory=OUT/'audio'/key
    directory.mkdir(parents=True,exist_ok=True)
    path_file=directory/'download-path.txt'
    if not path_file.exists() or not Path(path_file.read_text(encoding='utf-8').splitlines()[-1]).exists():
        with (directory/'download.log').open('w',encoding='utf-8') as log:
            subprocess.run([sys.executable,'-m','yt_dlp','--ignore-config','--no-playlist','--write-info-json',
                '--socket-timeout','25','--retries','1','--fragment-retries','1','-f','bestaudio/best',
                '-o',str(directory/'source.%(ext)s'),'--print-to-file','after_move:filepath',str(path_file),
                '--',video['url']],stdout=log,stderr=log,check=True,timeout=360)
    info_files=list(directory.glob('*.info.json'))
    if info_files:
        info=json.loads(info_files[0].read_text(encoding='utf-8'))
        if harmony(' '.join(str(info.get(k) or '') for k in ['title','description'])):
            raise ValueError('Explicit harmony in downloaded source title/description')
        if info.get('duration',0)<45 or info.get('duration',0)>720:
            raise ValueError('Duration outside fixed benchmark range 45–720 seconds')
    return {'referenceTag':label,'file':path_file.read_text(encoding='utf-8').splitlines()[-1],
            **{k:video.get(k) for k in ['id','title','url','songVersionId','uploaderId','artist']},
            **{k:group[k] for k in ['trackId','trackTitle','project']},
            'harmonyStatus':'No explicit marker found; absence not human-verified',
            'referenceVerified':False}


def run_model(samples, output):
    command=[sys.executable,str(Path(__file__).with_name('try_panns.py')),
             *[sample['file'] for sample in samples],'--output',str(OUT/output)]
    subprocess.run(command,check=True)


def main():
    OUT.mkdir(parents=True,exist_ok=True)
    protocol={'seed':SEED,'classes':{'on':50,'off':50},'split':{'calibration':{'on':30,'off':30},
        'test':{'on':20,'off':20}},'grouping':'Same trackId and normalized trackTitle stay in same split; paired on/off per song',
        'selection':'Seeded project round-robin; maximum 4 tracks per artist, 8 samples per uploader per class',
        'exclude':'Known previous 20-song tracks; pending-review, contradictory tags, unavailable, compilations, explicit harmony markers',
        'preprocessing':{'sampleRate':32000,'mono':'Arithmetic channel mean','chunkSeconds':10,
            'normalization':'None','activeRmsDb':-50},
        'features':['Singing active-second mean','Singing active-second p90'],
        'selectionObjective':'Zero automatic calibration disagreements; maximize automatic coverage, tie prefers mean',
        'holdoutPolicy':'Freeze parameters before running test set; no retuning after holdout',
        'reference':'Site labels only; not independently human-verified. Report agreement, not proven accuracy',
        'harmony':'Existing and downloaded source text filtering only; no import changes',
        'createdAt':time.strftime('%Y-%m-%dT%H:%M:%S')}
    if not (OUT/'samples.json').exists():
        save('protocol.json',protocol)
        snapshot=fetch_library('https://47.114.43.254')
        save('library-snapshot.json',snapshot)
        candidates,excluded=collect_candidates(snapshot)
        save('candidates.json',candidates)
        save('exclusions.json',excluded)
    else:
        candidates=json.loads((OUT/'candidates.json').read_text(encoding='utf-8'))
    progress=json.loads((OUT/'download-progress.json').read_text(encoding='utf-8')) if (OUT/'download-progress.json').exists() else {'groups':[],'failures':[],'attempted':[]}
    groups=progress['groups']
    upload_counts={}
    artist_counts={}
    canonical_titles=set()
    for pair in groups:
        canonical_titles.add(re.sub(r'\W+','',pair[0]['trackTitle']).casefold())
        for artist in set(r['artist'] for r in pair):
            artist_counts[artist]=artist_counts.get(artist,0)+1
        for row in pair:
            key=(row['referenceTag'],row['uploaderId'])
            upload_counts[key]=upload_counts.get(key,0)+1
    for group in candidates:
        if len(groups)==50:
            break
        if group['trackId'] in progress['attempted']:
            continue
        canonical=re.sub(r'\W+','',group['trackTitle']).casefold()
        if canonical in canonical_titles:
            continue
        pair=[]
        for label in ['on','off']:
            videos=sorted(group[label],key=lambda v:digest(str(SEED)+v['url']))
            for video in videos:
                if upload_counts.get((label,video.get('uploaderId')),0)>=8 or artist_counts.get(video['artist'],0)>=4:
                    continue
                print(f'Download song {len(groups)+1}/50 {label}: {video["title"]}',flush=True)
                try:
                    pair.append(download(video,label,group))
                    break
                except Exception as error:
                    progress['failures'].append({'id':video['id'],'url':video['url'],'reason':str(error)})
                    print(f'Replacement needed: {error}',flush=True)
            if len(pair)!=(1 if label=='on' else 2):
                break
        progress['attempted'].append(group['trackId'])
        if len(pair)==2:
            groups.append(pair)
            canonical_titles.add(canonical)
            for artist in set(r['artist'] for r in pair):
                artist_counts[artist]=artist_counts.get(artist,0)+1
            for row in pair:
                key=(row['referenceTag'],row['uploaderId'])
                upload_counts[key]=upload_counts.get(key,0)+1
        save('download-progress.json',progress)
    if len(groups)!=50:
        raise RuntimeError(f'Only {len(groups)} paired songs satisfy predeclared selection constraints')
    # Random split is fixed before any new model scores are inspected.
    split_groups=sorted(groups,key=lambda pair:digest('split'+str(SEED)+pair[0]['trackId']))
    samples=[]
    for index,pair in enumerate(split_groups):
        for sample in pair:
            sample['split']='calibration' if index<30 else 'test'
            samples.append(sample)
    save('samples.json',{'reference':protocol['reference'],'samples':samples})
    calibration=[s for s in samples if s['split']=='calibration']
    test=[s for s in samples if s['split']=='test']
    if not (OUT/'parameters.json').exists():
        if not (OUT/'calibration-report.json').exists() or len(json.loads((OUT/'calibration-report.json').read_text(encoding='utf-8'))['files'])!=len(calibration):
            run_model(calibration,'calibration-report.json')
        subprocess.run([sys.executable,str(Path(__file__).with_name('evaluate_panns_100.py')),'calibrate'],check=True)
    if not (OUT/'test-report.json').exists() or len(json.loads((OUT/'test-report.json').read_text(encoding='utf-8'))['files'])!=len(test):
        run_model(test,'test-report.json')
    subprocess.run([sys.executable,str(Path(__file__).with_name('evaluate_panns_100.py')),'evaluate'],check=True)


if __name__=='__main__':
    main()
