"""Sequential local vocal audit. Never writes website tags."""
import argparse
import csv
import hashlib
import json
import os
from pathlib import Path
import subprocess
import shutil
import sys
import time
import urllib.request

ROOT = Path(__file__).resolve().parents[2]
OUT = ROOT / 'outputs/vocal-detection'
os.environ.setdefault('TORCH_HOME', str(ROOT / '.tools/vocal-models'))


def eligible(video):
    tags = set(video.get('tagIds', []))
    return 'vocal-unmarked' in tags and not tags.intersection({'on', 'off', 'pending-review'})


def atomic(path, value):
    temp = path.with_suffix(path.suffix + '.tmp')
    temp.write_text(json.dumps(value, ensure_ascii=False, indent=2), encoding='utf-8')
    temp.replace(path)


def fetch_library(url):
    with urllib.request.urlopen(url.rstrip('/') + '/api/library', timeout=60) as response:
        snapshot = json.load(response)
    data = snapshot.get('data')
    if not isinstance(data, dict) or not isinstance(data.get('videos'), list):
        raise ValueError('Unexpected library response')
    return snapshot


def classify(frames, threshold):
    # Frame energy is evidence, not a calibrated probability of lead singing.
    active = [f for f in frames if f['mixDb'] > -50]
    if len(active) < 5:
        raise ValueError('Audio too short or silent to classify')
    ratios = sorted(f['vocalRatioDb'] for f in active)
    p75 = ratios[int((len(ratios) - 1) * .75)]
    coverage = sum(f['vocalRatioDb'] >= threshold for f in active) / len(active)
    label = 'on' if p75 >= threshold and coverage >= .2 else 'off'
    return {'result': label, 'vocalP75Db': p75, 'vocalCoverage': coverage,
            'needsListening': abs(p75 - threshold) < 4 or .05 < coverage < .35,
            'thresholdDb': threshold, 'method': 'htdemucs-frame-energy-v1',
            'notice': 'Uncalibrated heuristic; backing vocals and instrument leakage may affect results.'}


def listening_points(frames):
    listen = []
    for frame in sorted((f for f in frames if f['mixDb'] > -50), key=lambda f: f['mixDb'] + f['vocalRatioDb'], reverse=True):
        if all(abs(frame['seconds'] - second) >= 10 for second in listen):
            listen.append(frame['seconds'])
        if len(listen) == 5:
            break
    return listen


def analyze(wav, directory, args):
    import numpy as np
    import soundfile as sf
    import torch
    from demucs.pretrained import get_model
    from demucs.apply import apply_model
    torch.set_num_threads(args.threads)
    device = 'cuda' if args.device == 'auto' and torch.cuda.is_available() else ('cpu' if args.device == 'auto' else args.device)
    model = get_model('htdemucs').to(device).eval()
    vocal_path = directory / 'vocals.wav'
    frames = []
    with sf.SoundFile(wav) as source, sf.SoundFile(vocal_path, 'w', samplerate=44100, channels=2, subtype='PCM_16') as sink:
        if source.samplerate != 44100 or source.channels != 2:
            raise ValueError('Expected stereo 44100 Hz WAV')
        offset = 0
        # Bounded RAM: separate 30-second chunks instead of loading entire songs.
        while True:
            mix = source.read(44100 * 30, dtype='float32', always_2d=True)
            if not len(mix):
                break
            tensor = torch.from_numpy(mix.T.copy())
            ref = tensor.mean(0)
            mean, std = ref.mean(), ref.std().clamp_min(1e-6)
            with torch.no_grad():
                stems = apply_model(model, ((tensor - mean) / std)[None], device=device, shifts=0,
                                    split=True, overlap=.25, progress=False, num_workers=0)[0]
            vocals = (stems[model.sources.index('vocals')].cpu() * std + mean).numpy().T
            sink.write(vocals)
            for start in range(0, len(mix), 44100):
                m = float(np.mean(mix[start:start+44100] ** 2))
                v = float(np.mean(vocals[start:start+44100] ** 2))
                frames.append({'seconds': offset + start / 44100,
                               'mixDb': float(10 * np.log10(max(m, 1e-12))),
                               'vocalRatioDb': float(10 * np.log10(max(v, 1e-12) / max(m, 1e-12)))})
            offset += len(mix) / 44100
            print(f'  separated {offset:.0f}s ({device})', flush=True)
    result = classify(frames, args.threshold)
    result.update(durationSeconds=offset, device=device,
                  listenSeconds=listening_points(frames),
                  frames=frames, vocalFile=str(vocal_path))
    return result


def export_results(rows):
    atomic(OUT / 'results.json', rows)
    columns = ['id', 'title', 'url', 'status', 'result', 'needsListening', 'vocalP75Db', 'vocalCoverage', 'listenSeconds', 'error']
    with (OUT / 'results.csv').open('w', newline='', encoding='utf-8-sig') as stream:
        writer = csv.DictWriter(stream, fieldnames=columns, extrasaction='ignore')
        writer.writeheader()
        writer.writerows(rows)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--site', default='https://47.114.43.254')
    parser.add_argument('--limit', type=int, default=0, help='0 = all eligible entries')
    parser.add_argument('--plan', action='store_true')
    parser.add_argument('--retry-errors', action='store_true')
    parser.add_argument('--device', choices=['auto', 'cpu', 'cuda'], default='auto')
    parser.add_argument('--threads', type=int, default=2)
    parser.add_argument('--threshold', type=float, default=-18)
    parser.add_argument('--cookies', help='Netscape cookies file for yt-dlp')
    args = parser.parse_args()
    OUT.mkdir(parents=True, exist_ok=True)
    lock = OUT / 'run.lock'
    try:
        handle = os.open(lock, os.O_CREAT | os.O_EXCL | os.O_WRONLY)
    except FileExistsError:
        raise SystemExit('Another run is active. If it crashed, verify no workflow process is running before removing run.lock.')
    os.write(handle, str(os.getpid()).encode('ascii'))
    os.close(handle)
    try:
        print('Reading online library...', flush=True)
        snapshot = fetch_library(args.site)
        atomic(OUT / 'library-snapshot.json', snapshot)
        queue = [v for v in snapshot['data']['videos'] if eligible(v)]
        atomic(OUT / 'queue.json', {'version': snapshot.get('version'), 'order': 'API videos array order', 'videos': queue})
        print(f'Eligible videos: {len(queue)}', flush=True)
        if args.plan:
            return
        if args.limit < 0 or args.threads < 1:
            raise ValueError('limit must be >= 0 and threads must be >= 1')
        import imageio_ffmpeg
        ffmpeg = imageio_ffmpeg.get_ffmpeg_exe()
        rows = json.loads((OUT / 'results.json').read_text(encoding='utf-8')) if (OUT / 'results.json').exists() else []
        previous = {(r['id'], r['url']): r for r in rows}
        count = 0
        for index, video in enumerate(queue):
            if (OUT / 'stop.request').exists():
                print('Stop requested; resume by removing stop.request and running again.', flush=True)
                break
            if shutil.disk_usage(OUT).free < 3 * 1024 ** 3:
                raise RuntimeError('Less than 3 GiB disk free; stopping before the next download')
            identity = (video['id'], video['url'])
            prior = previous.get(identity)
            if prior and (prior['status'] == 'done' or not args.retry_errors):
                continue
            if args.limit and count >= args.limit:
                break
            # Refresh before downloading: edited/review-pending resources are skipped.
            print(f'Checking current tags for queue entry {index+1}...', flush=True)
            fresh = next((v for v in fetch_library(args.site)['data']['videos'] if v['id'] == video['id']), None)
            if not fresh or not eligible(fresh) or fresh['url'] != video['url']:
                continue
            count += 1
            key = hashlib.sha256((video['id'] + '\n' + video['url']).encode()).hexdigest()[:20]
            directory = OUT / 'audio' / key
            directory.mkdir(parents=True, exist_ok=True)
            row = {k: video.get(k, '') for k in ['id', 'title', 'url']}
            print(f'[{index+1}/{len(queue)}] {row["title"]} {row["url"]}', flush=True)
            atomic(OUT / 'progress.json', {'status': 'processing', 'index': index+1, 'total': len(queue), **row})
            try:
                wav = directory / 'input.wav'
                if not wav.exists():
                    command = [sys.executable, '-m', 'yt_dlp', '--ignore-config', '--no-playlist', '--no-overwrites', '--no-simulate', '--socket-timeout', '30',
                               '--retries', '3', '--fragment-retries', '3', '-f', 'bestaudio/best',
                               '-o', str(directory / 'source.%(ext)s'), '--print-to-file', 'after_move:filepath',
                               str(directory / 'download-path.txt')]
                    if args.cookies:
                        command += ['--cookies', args.cookies]
                    with (directory / 'download.log').open('a', encoding='utf-8') as log:
                        subprocess.run(command + ['--', video['url']], check=True, timeout=1800, stdout=log, stderr=log)
                    source = Path((directory / 'download-path.txt').read_text(encoding='utf-8').splitlines()[-1])
                    partial = directory / 'input.partial.wav'
                    subprocess.run([ffmpeg, '-nostdin', '-y', '-i', str(source), '-vn', '-ar', '44100', '-ac', '2', str(partial)],
                                   check=True, timeout=600, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
                    partial.replace(wav)
                details = analyze(wav, directory, args)
                compressed = directory / 'vocals.mp3'
                subprocess.run([ffmpeg, '-nostdin', '-y', '-i', details['vocalFile'], '-codec:a', 'libmp3lame', '-b:a', '128k', str(compressed)],
                               check=True, timeout=600, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
                Path(details['vocalFile']).unlink()
                details['vocalFile'] = str(compressed)
                atomic(directory / 'analysis.json', details)
                row.update({k: v for k, v in details.items() if k != 'frames'}, status='done')
                print(f'  => {row["result"]} vocal; needsListening={row["needsListening"]}', flush=True)
            except Exception as error:
                detail = error.stderr.decode('utf-8', errors='replace')[-2000:] if isinstance(error, subprocess.CalledProcessError) and isinstance(error.stderr, bytes) else ''
                row.update(status='error', result='', error=str(error) + detail)
                print(f'  ERROR: {error}', flush=True)
            row['updatedAt'] = time.strftime('%Y-%m-%dT%H:%M:%S%z')
            if prior:
                rows.remove(prior)
            rows.append(row)
            previous[identity] = row
            export_results(rows)
            atomic(OUT / 'progress.json', {'status': row['status'], 'index': index+1, 'total': len(queue), **row})
            if row['status'] == 'done':
                wav.unlink(missing_ok=True)
    finally:
        lock.unlink(missing_ok=True)


if __name__ == '__main__':
    main()
