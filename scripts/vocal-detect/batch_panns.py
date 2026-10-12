"""Download ten site-labelled examples per class, then test locally."""
import hashlib
import json
from pathlib import Path
import subprocess
import sys
from workflow import fetch_library

ROOT = Path(__file__).resolve().parents[2]
OUT = ROOT / 'outputs/panns-benchmark-20'


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    snapshot = fetch_library('https://47.114.43.254')
    (OUT/'library-snapshot.json').write_text(json.dumps(snapshot, ensure_ascii=False), encoding='utf-8')
    samples = []
    failures = []
    for label in ['on', 'off']:
        seen = set()
        candidates = [v for v in snapshot['data']['videos']
                      if label in v.get('tagIds', []) and v.get('available', True)
                      and not set(v.get('tagIds', [])).intersection({'pending-review', 'off' if label=='on' else 'on'})]
        count = 0
        for video in candidates:
            identity = video.get('songVersionId') or video['url']
            if identity in seen:
                continue
            key = hashlib.sha256(video['url'].encode()).hexdigest()[:16]
            directory = OUT/'audio'/key
            directory.mkdir(parents=True, exist_ok=True)
            path_file = directory/'download-path.txt'
            try:
                if not path_file.exists() or not Path(path_file.read_text(encoding='utf-8').splitlines()[-1]).exists():
                    print(f'Downloading {label} {count+1}/10: {video["title"]}', flush=True)
                    with (directory/'download.log').open('w', encoding='utf-8') as log:
                        subprocess.run([sys.executable, '-m', 'yt_dlp', '--ignore-config', '--no-playlist',
                                        '--socket-timeout', '30', '--retries', '2', '--fragment-retries', '2',
                                        '-f', 'bestaudio/best', '-o', str(directory/'source.%(ext)s'),
                                        '--print-to-file', 'after_move:filepath', str(path_file), '--', video['url']],
                                       stdout=log, stderr=log, check=True, timeout=600)
                source = path_file.read_text(encoding='utf-8').splitlines()[-1]
                samples.append({'referenceTag': label, 'file': source, **{k:video.get(k) for k in ['id','title','url','songVersionId']}})
                seen.add(identity)
                count += 1
            except Exception as error:
                failures.append({'url':video['url'], 'error':str(error)})
                print(f'Download failed, selecting replacement: {error}', flush=True)
            (OUT/'samples.json').write_text(json.dumps({'selection':'API order, distinct songVersionId within each class; replacements for download failures',
                'groundTruth':'Site labels, not independently human-verified', 'samples':samples,'failures':failures},ensure_ascii=False,indent=2),encoding='utf-8')
            if count == 10:
                break
        if count != 10:
            raise RuntimeError(f'Only {count} downloadable {label} examples')
    subprocess.run([sys.executable,str(Path(__file__).with_name('try_panns.py')),
                    *[row['file'] for row in samples], '--output', str(OUT/'report.json')], check=True)


if __name__ == '__main__':
    main()
