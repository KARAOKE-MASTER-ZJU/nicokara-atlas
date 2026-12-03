"""Whole-song PANNs sound event detection in bounded 10-second blocks."""
import argparse
import csv
import hashlib
import json
import os
from pathlib import Path
import subprocess
import time
import sys
import types
import tempfile


# 按块读取 FFmpeg 解码出的单声道音频。32 kHz 的 float32 每个样本占 4 字节，每块最多 10 秒，最后一块保留实际长度。
def stream_blocks(command):
    """Bounded PCM reader; stderr goes to disk to avoid pipe deadlocks."""
    import numpy as np
    with tempfile.TemporaryFile() as errors:
        process = subprocess.Popen(command, stdout=subprocess.PIPE, stderr=errors)
        try:
            while True:
                raw = process.stdout.read(320000 * 4)
                if not raw:
                    break
                if len(raw) % 4:
                    raise ValueError('Incomplete float32 PCM sample')
                yield np.frombuffer(raw, dtype='<f4')
            code = process.wait(timeout=30)
            if code:
                errors.seek(0)
                raise RuntimeError(errors.read().decode('utf-8', errors='replace')[-2000:])
        finally:
            process.stdout.close()
            if process.poll() is None:
                process.kill()
            process.wait()

ROOT = Path(os.environ.get('PANN_ROOT', Path(__file__).resolve().parents[2]))
os.environ.setdefault('MPLCONFIGDIR', str(ROOT / '.tools/panns-matplotlib'))


def file_digest(path, algorithm):
    with path.open('rb') as handle:
        return hashlib.file_digest(handle, algorithm).hexdigest()


def peak_memory_mib():
    if os.name != 'nt':
        import resource
        return resource.getrusage(resource.RUSAGE_SELF).ru_maxrss / 1024
    import ctypes
    from ctypes import wintypes
    class Counters(ctypes.Structure):
        _fields_ = [('cb', wintypes.DWORD), ('PageFaultCount', wintypes.DWORD)] + [
            (name, ctypes.c_size_t) for name in ['PeakWorkingSetSize', 'WorkingSetSize',
             'QuotaPeakPagedPoolUsage', 'QuotaPagedPoolUsage', 'QuotaPeakNonPagedPoolUsage',
             'QuotaNonPagedPoolUsage', 'PagefileUsage', 'PeakPagefileUsage']]
    counters = Counters()
    counters.cb = ctypes.sizeof(counters)
    kernel = ctypes.WinDLL('kernel32')
    kernel.GetCurrentProcess.restype = wintypes.HANDLE
    get_info = ctypes.WinDLL('psapi').GetProcessMemoryInfo
    get_info.argtypes = [wintypes.HANDLE, ctypes.POINTER(Counters), wintypes.DWORD]
    if not get_info(kernel.GetCurrentProcess(), ctypes.byref(counters), counters.cb):
        raise ctypes.WinError()
    return counters.PeakWorkingSetSize / 1024**2


# 加载 PANNs 的 Cnn14_DecisionLevelMax 模型，为每段音频计算歌声分数。后台进程从标准输入逐条传入音频路径，共用已加载的模型。
def main():
    started = time.perf_counter()
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('audio', nargs='*')
    parser.add_argument('--stdin', action='store_true', help='Read successive audio paths from stdin; reuse one model')
    parser.add_argument('--events', action='store_true', help='Emit bounded progress/result events for the background worker')
    parser.add_argument('--device', choices=['cpu', 'cuda'], default='cpu')
    parser.add_argument('--whole-song', action='store_true', help='One model call per song, without padding or splitting')
    parser.add_argument('--stream', action='store_true', help='Read bounded 10-second PCM blocks; retain Singing and RMS only')
    parser.add_argument('--threads', type=int, default=2)
    parser.add_argument('--output', default=str(ROOT / 'outputs/panns-test.json'))
    args = parser.parse_args()
    if not args.audio and not args.stdin:
        parser.error('Provide audio paths or --stdin')
    if args.threads < 1 or (args.stream and args.whole_song):
        parser.error('threads must be positive; stream cannot use whole-song')
    Path(args.output).parent.mkdir(parents=True, exist_ok=True)
    import numpy as np
    import torch
    import imageio_ffmpeg
    # PANNs 默认会自行下载标签表。这里读取随项目发布的同一份官方标签，确保模型输出的列能对应到正确的声音类别。
    with Path(__file__).with_name('panns-class-labels.csv').open(encoding='utf-8') as handle:
        label_rows = list(csv.reader(handle))[1:]
    config = types.ModuleType('panns_inference.config')
    config.sample_rate = 32000
    config.labels = [row[2] for row in label_rows]
    config.ids = [row[1] for row in label_rows]
    config.classes_num = len(config.labels)
    for prefix, values in [('lb', config.labels), ('id', config.ids)]:
        setattr(config, prefix+'_to_ix', {value: i for i, value in enumerate(values)})
        setattr(config, 'ix_to_'+prefix, dict(enumerate(values)))
    sys.modules['panns_inference.config'] = config
    from panns_inference import SoundEventDetection, labels
    torch.set_num_threads(args.threads)
    if args.device == 'cuda' and not torch.cuda.is_available():
        raise RuntimeError('CUDA requested but unavailable')
    checkpoint = ROOT / '.tools/panns-models/Cnn14_DecisionLevelMax_mAP-0.385.pth'
    if not checkpoint.exists() or checkpoint.stat().st_size < 300_000_000:
        raise RuntimeError('Download the official PANNs SED checkpoint first')
    if file_digest(checkpoint, 'md5') != '70539c43c18b6a289b3199c503a82c5a':
        raise RuntimeError('Official checkpoint checksum mismatch')
    model = SoundEventDetection(checkpoint_path=str(checkpoint), device=args.device)
    names = ['Singing', 'Male singing', 'Female singing', 'Child singing', 'Choir',
             'Chant', 'Speech', 'Music', 'Vocal music', 'A capella', 'Humming',
             'Rapping', 'Synthetic singing']
    indices = {name: labels.index(name) for name in names if name in labels}
    if args.stream:
        indices = {'Singing': labels.index('Singing')}
    report = {'model': 'Cnn14_DecisionLevelMax_mAP=0.385', 'device': args.device,
              'threads': args.threads, 'streaming': args.stream, 'sampleRate': 32000, 'chunkSeconds': None if args.whole_song else 10,
              'inputMode': 'whole-song' if args.whole_song else '10-second-chunks',
              'classes': list(indices), 'checkpointSha256': file_digest(checkpoint, 'sha256'),
              'loadAndImportsSeconds': time.perf_counter()-started,
              'limitations': ['Whole-song scores require separate threshold validation' if args.whole_song else '10-second chunk boundaries may affect event scores',
                              'Singing includes backing vocals; no calibrated on/off threshold',
                              'Reference on/off labels are not human-verified ground truth'], 'files': []}
    try:
        sources = (line.strip() for line in sys.stdin if line.strip()) if args.stdin else args.audio
        for source in sources:
            start = time.perf_counter()
            command = [imageio_ffmpeg.get_ffmpeg_exe(), '-nostdin', '-v', 'error', '-i', source,
                                  '-vn', '-af',
                                  'aformat=sample_fmts=flt:sample_rates=32000:channel_layouts=stereo,pan=mono|c0=0.5*c0+0.5*c1',
                                  '-f', 'f32le', 'pipe:1']
            if args.stream:
                blocks = stream_blocks(command)
                audio = None
            else:
                pcm = subprocess.run(command, check=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=600)
                audio = np.frombuffer(pcm.stdout, dtype='<f4')
                block_size = len(audio) if args.whole_song else 320000
                if not block_size:
                    raise ValueError('Empty audio')
                blocks = (audio[p:p+block_size] for p in range(0, len(audio), block_size))
            # FFmpeg 先重采样到 32 kHz，再把左右声道取平均。模型只用单声道，管道也只需传一份样本。
            decode_done = time.perf_counter()
            windows = []
            class_sum = None
            class_count = 0
            position = 0
            inference_seconds = 0.
            for original_block in blocks:
                block = original_block
                true_length = len(block)
                if not args.whole_song and true_length < 320000:
                    block = np.pad(block, (0, 320000-true_length))
                inference_start = time.perf_counter()
                scores = model.inference(block[None])[0]
                inference_seconds += time.perf_counter() - inference_start
                # 模型每 320 个样本给出一次预测。最后一块可能为推理补过零，汇总时只取真实音频覆盖的帧。
                valid = min(len(scores), int(np.ceil(true_length/320)))
                if not args.stream:
                    total = scores[:valid].sum(axis=0)
                    class_sum = total if class_sum is None else class_sum + total
                    class_count += valid
                for offset in range(0, valid, 100):
                    chunk = scores[offset:min(offset+100, valid)]
                    segment = original_block[offset*320:(offset+100)*320]
                    if not len(segment):
                        continue
                    windows.append({'seconds': (position+offset*320)/32000,
                                    'rmsDb': float(10*np.log10(max(float(np.mean(segment**2)),1e-12))),
                                    **{name: float(chunk[:,index].mean()) for name,index in indices.items()}})
                position += true_length
                del chunk
                del scores
                print(f'{Path(source).name}: processed {position/32000:.0f}s',flush=True)
                if args.events:
                    print('PANNSEVENT '+json.dumps({'type':'progress','audio':source,'seconds':position/32000}),flush=True)
            if not position:
                raise ValueError('Empty audio')
            # 每个窗口约一秒。剔除静音后再算歌声均分，片头片尾的留白不会压低这个分数。
            active = [w for w in windows if w['rmsDb'] > -50]
            summary = {}
            for name in indices:
                values = np.array([w[name] for w in active])
                summary[name] = {'mean': float(values.mean()) if len(values) else None,
                                 'p90': float(np.quantile(values,.9)) if len(values) else None,
                                 'fractionAbove0.5': float((values >= .5).mean()) if len(values) else None}
            listen = []
            for window in sorted(active, key=lambda w:w.get('Singing',0), reverse=True):
                if all(abs(window['seconds']-second)>=10 for second in listen):
                    listen.append(window['seconds'])
                if len(listen)==5:
                    break
            row={'audio':source,'durationSeconds':position/32000,'decodeSeconds':None if args.stream else decode_done-start,
                 'inferenceSeconds':inference_seconds,'processingSeconds':time.perf_counter()-start,
                 'summary':summary,'listenSeconds':listen,'windows':windows}
            all_means = class_sum / class_count if class_count else None
            row['topClasses'] = [{'label': labels[int(i)], 'mean': float(all_means[i])}
                                 for i in np.argsort(all_means)[-10:][::-1]] if all_means is not None else []
            if args.stream:
                row['topClasses'] = []
            if args.events:
                # coverage 按时长计算。最后一窗可能不足一秒，只计实际播放时长。
                active_duration = sum(max(0,min(1,position/32000-w['seconds'])) for w in active)
                singing_duration = sum(max(0,min(1,position/32000-w['seconds'])) for w in active if w['Singing']>=.005)
                event={'type':'result','audio':source,'durationSeconds':position/32000,
                       'mean':summary['Singing']['mean'],'coverage':singing_duration/active_duration if active_duration else 0,
                       'processingSeconds':row['processingSeconds']}
                print('PANNSEVENT '+json.dumps(event),flush=True)
                report['files'] = [{k:v for k,v in row.items() if k!='windows'}]
            else:
                report['files'].append(row)
            print(json.dumps({k:v for k,v in row.items() if k!='windows'},ensure_ascii=False),flush=True)
            Path(args.output).write_text(json.dumps(report,ensure_ascii=False,indent=2),encoding='utf-8')
    finally:
        report['totalSeconds']=time.perf_counter()-started
        report['peakProcessMemoryMiB']=peak_memory_mib()
        Path(args.output).parent.mkdir(parents=True,exist_ok=True)
        Path(args.output).write_text(json.dumps(report,ensure_ascii=False,indent=2),encoding='utf-8')
    print('Report: '+args.output,flush=True)


if __name__ == '__main__':
    main()
