"""Compare feature values with official Essentia C++ via WASM."""
import json
from pathlib import Path
import subprocess
import numpy as np
import librosa
import imageio_ffmpeg

ROOT=Path(__file__).resolve().parents[2]
OUT=ROOT/'outputs/voice-frontend-audit'
OUT.mkdir(parents=True,exist_ok=True)
source=ROOT/'outputs/voice-instrumental-reference/off.m4a'
ffmpeg=imageio_ffmpeg.get_ffmpeg_exe()
def decode(channels):
    result=subprocess.run([ffmpeg,'-v','error','-i',str(source),'-ac',str(channels),'-ar','16000','-f','f32le','pipe:1'],check=True,stdout=subprocess.PIPE)
    return np.frombuffer(result.stdout,dtype='<f4').copy()
stereo=decode(2).reshape(-1,2)
mean=stereo.mean(axis=1)
old=decode(1)
gain=float(np.sqrt(np.mean(old**2)/np.mean(mean**2)))
rng=np.random.default_rng(20261011)
frames=[np.zeros(512,dtype='float32'),np.ones(512,dtype='float32')*.01,
        (.3*np.sin(2*np.pi*440*np.arange(512)/16000)).astype('float32'),
        rng.normal(0,.1,512).astype('float32')]
for index in np.linspace(512,len(mean)-1024,24,dtype=int):
    frames.append(mean[index:index+512])
inputs=OUT/'frames.json';outputs=OUT/'essentia-features.json'
inputs.write_text(json.dumps([f.tolist() for f in frames]))
subprocess.run(['node',str(ROOT/'scripts/vocal-detect/audit_frontend.mjs'),str(inputs),str(outputs)],check=True)
native=np.array(json.loads(outputs.read_text()),dtype='float32')
ours=np.array([np.log10(1+10000*librosa.feature.melspectrogram(y=f,sr=16000,n_fft=512,hop_length=256,
             n_mels=96,window=np.hanning(512),center=False,power=2,htk=False,norm='slaney')[:,0]) for f in frames])
delta=np.abs(native-ours)
report={'reference':'Essentia.js 0.1.3 native TensorflowInputMusiCNN WASM',
        'frames':len(frames),'bands':96,'maximumAbsoluteDifference':float(delta.max()),
        'meanAbsoluteDifference':float(delta.mean()),'equivalentWithin1eMinus4':bool(delta.max()<1e-4),
        'oldFfmpegMonoAmplitudeGain':gain,'oldFfmpegMonoExtraDb':float(20*np.log10(gain)),
        'scope':'Frame feature values only. Audio resampler and streaming frame cutter are not native-validated.'}
(OUT/'report.json').write_text(json.dumps(report,indent=2))
print(json.dumps(report,indent=2))
