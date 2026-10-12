"""Windows experiment: official frozen MusiCNN + voice_instrumental head.

Librosa preprocessing follows MusiCNN's published frontend parameters.
This is not a bit-for-bit validation against native Essentia.
"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import subprocess
import time

os.environ.setdefault('TF_CPP_MIN_LOG_LEVEL', '2')
ROOT = Path(__file__).resolve().parents[2]
MODELS = ROOT / '.tools/voice-instrumental-models'


def graph_session(tf, filename, output):
    graph = tf.Graph()
    definition = tf.compat.v1.GraphDef()
    definition.ParseFromString(filename.read_bytes())
    with graph.as_default():
        tf.import_graph_def(definition, name='')
    config = tf.compat.v1.ConfigProto(intra_op_parallelism_threads=2, inter_op_parallelism_threads=2)
    session = tf.compat.v1.Session(graph=graph, config=config)
    return session, graph.get_tensor_by_name('model/Placeholder:0'), graph.get_tensor_by_name(output + ':0')


def main():
    start = time.perf_counter()
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('audio', nargs='*')
    parser.add_argument('--output', default=str(ROOT / 'outputs/voice-instrumental-test.json'))
    parser.add_argument('--profile', choices=['official-defaults', 'legacy'], default='official-defaults')
    args = parser.parse_args()
    import numpy as np
    import librosa
    import imageio_ffmpeg
    import tensorflow as tf
    files = [Path(p) for p in args.audio] or sorted((ROOT / 'outputs/vocal-detection/audio').glob('*/source.*'))
    if not files:
        raise ValueError('No local audio files found')
    embedding, embed_input, embed_output = graph_session(tf, MODELS / 'msd-musicnn-1.pb', 'model/dense/BiasAdd')
    head, head_input, head_output = graph_session(tf, MODELS / 'voice_instrumental-msd-musicnn-1.pb', 'model/Softmax')
    classes = json.loads((MODELS / 'voice_instrumental-msd-musicnn-1.json').read_text())['classes']
    voice_index = classes.index('voice')
    model_ready = time.perf_counter()
    report = {'model': 'voice_instrumental-msd-musicnn-1', 'classes': classes,
              'runtime': 'TensorFlow CPU, 2 threads; Windows',
              'frontend': 'librosa Slaney mel, 16kHz mono, FFT512, hop256, 96 bands, symmetric Hann, log10(1+10000*power)',
              'profile': args.profile,
              'patchHopFrames': 93 if args.profile == 'official-defaults' else 187,
              'lastPatchMode': 'discard' if args.profile == 'official-defaults' else 'zero-pad',
              'limitations': ['Not bit-for-bit validated against native Essentia',
                              'Scores are not calibrated accuracy; backing vocals may count as voice',
                              'Song aggregation threshold is provisional'],
              'modelLoadAndImportsSeconds': model_ready - start,
              'modelHashes': {p.name: hashlib.sha256(p.read_bytes()).hexdigest() for p in MODELS.glob('*.pb')},
              'files': []}
    try:
        for path in files:
            file_start = time.perf_counter()
            channels = 2 if args.profile == 'official-defaults' else 1
            decoded = subprocess.run([imageio_ffmpeg.get_ffmpeg_exe(), '-nostdin', '-v', 'error', '-i', str(path),
                                      '-vn', '-ac', str(channels), '-ar', '16000', '-f', 'f32le', 'pipe:1'],
                                     check=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=600)
            audio = np.frombuffer(decoded.stdout, dtype='<f4').copy()
            if channels == 2:
                audio = audio.reshape(-1, 2).mean(axis=1)
            if len(audio) < 512 or not np.isfinite(audio).all():
                raise ValueError('Invalid or too short audio')
            decoded_at = time.perf_counter()
            mel = librosa.feature.melspectrogram(y=audio, sr=16000, n_fft=512, hop_length=256,
                                                n_mels=96, window=np.hanning(512), center=True,
                                                pad_mode='constant', power=2, htk=False, norm='slaney').T
            mel = np.log10(1 + 10000 * mel).astype('float32')
            # Contiguous 187-frame windows, including a padded final window.
            patch_frames = 187
            if args.profile == 'official-defaults':
                positions = list(range(0, len(mel)-patch_frames+1, 93))
                if not positions:
                    raise ValueError('Audio too short for the official 187-frame patch')
                patches = np.stack([mel[p:p+patch_frames] for p in positions])
            else:
                positions = list(range(0, len(mel), patch_frames))
                padded = np.pad(mel, ((0, (-len(mel)) % patch_frames), (0, 0)))
                patches = padded.reshape(-1, patch_frames, 96)
            features_at = time.perf_counter()
            scores = []
            batch_size = 64 if args.profile == 'official-defaults' else 16
            for offset in range(0, len(patches), batch_size):
                feed = {embed_input: patches[offset:offset+batch_size]}
                for operation in embedding.graph.get_operations():
                    if operation.type == 'Placeholder' and operation.outputs[0].dtype == tf.bool:
                        feed[operation.outputs[0]] = False
                vectors = embedding.run(embed_output, feed_dict=feed)
                probabilities = head.run(head_output, feed_dict={head_input: vectors})
                scores.extend(np.asarray(probabilities)[:, voice_index].tolist())
            windows = []
            for frame_start, score in zip(positions, scores):
                sample_start = frame_start * 256
                segment = audio[sample_start:min(len(audio), sample_start + patch_frames*256)]
                rms_db = float(10*np.log10(max(float(np.mean(segment**2)), 1e-12)))
                windows.append({'startSeconds': sample_start/16000,
                                'endSeconds': min(len(audio), sample_start+patch_frames*256)/16000,
                                'voiceScore': score, 'rmsDb': rms_db})
            active = [w for w in windows if w['rmsDb'] > -50]
            active_mean = float(np.mean([w['voiceScore'] for w in active])) if active else None
            mean = float(np.mean(scores)) if args.profile == 'official-defaults' else active_mean
            coverage = sum(w['voiceScore'] >= .8 for w in active)/len(active) if active else None
            row = {'audio': str(path), 'durationSeconds': len(audio)/16000, 'windowCount': len(windows),
                   'meanVoiceScore': mean, 'activeMeanVoiceScore': active_mean, 'strongVoiceWindowFraction': coverage,
                   'suggestion': ('on' if mean >= .5 else 'off') if active else None,
                   'needsListening': not active or .2 < mean < .8,
                   'decodeSeconds': decoded_at-file_start, 'featureSeconds': features_at-decoded_at,
                   'inferenceSeconds': time.perf_counter()-features_at,
                   'processingSeconds': time.perf_counter()-file_start, 'windows': windows}
            report['files'].append(row)
            print(json.dumps({k:v for k,v in row.items() if k != 'windows'}, ensure_ascii=False), flush=True)
    finally:
        embedding.close()
        head.close()
        report['totalSeconds'] = time.perf_counter()-start
        target = Path(args.output)
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding='utf-8')
        print('Report: ' + str(target), flush=True)


if __name__ == '__main__':
    main()
