"""Whole-song constant-gain loudness experiment on four weak on/four strong off samples."""
import csv
import json
import math
from pathlib import Path
import re
import subprocess
import sys
import numpy as np
import soundfile as sf
import imageio_ffmpeg
from evaluate_panns_100 import predict as predict_mean
from try_panns_combinations import temporal_features,apply,SECOND_THRESHOLDS

ROOT=Path(__file__).resolve().parents[2]
SOURCE=ROOT/'outputs/panns-benchmark-100'
OUT=ROOT/'outputs/panns-loudness-test'
TARGET_I=-18.
TARGET_TP=-1.


def read(path):
    return json.loads(path.read_text(encoding='utf-8'))


def save(name,value):
    (OUT/name).write_text(json.dumps(value,ensure_ascii=False,indent=2),encoding='utf-8')


def measure(path):
    command=[imageio_ffmpeg.get_ffmpeg_exe(),'-nostdin','-hide_banner','-i',str(path),
        '-af',f'loudnorm=I={TARGET_I}:TP={TARGET_TP}:LRA=11:print_format=json','-f','null','-']
    result=subprocess.run(command,stdout=subprocess.DEVNULL,stderr=subprocess.PIPE,check=True,timeout=240)
    text=result.stderr.decode('utf-8',errors='replace')
    blocks=re.findall(r'\{\s*"input_i".*?\}',text,re.S)
    if not blocks:
        raise RuntimeError('FFmpeg loudness measurement missing')
    measurement=json.loads(blocks[-1])
    if not math.isfinite(float(measurement['input_i'])) or not math.isfinite(float(measurement['input_tp'])):
        raise ValueError('Silent/nonfinite loudness cannot be normalized')
    return {key:float(measurement[key]) for key in ['input_i','input_tp','input_lra']}


def classify(result,mean_parameters,combo_parameters):
    mean=result['summary']['Singing']['mean']
    base=predict_mean(mean,mean_parameters)
    features=[temporal_features(result['windows'],result['durationSeconds'],t) for t in SECOND_THRESHOLDS]
    combo=apply([{'mean':mean,'baseline':base,'temporal':features}],combo_parameters)[0]
    selected=features[combo_parameters['thresholdIndex']]
    return {'mean':mean,'single0.01':'on' if mean>=.01 else 'off','dualMean':base,'combination':combo,
            'singingCoverage':selected['coverage'],'longestRunSeconds':selected['longestRunSeconds']}


def main():
    OUT.mkdir(parents=True,exist_ok=True)
    reference=read(SOURCE/'results.json')
    selected=[]
    for label in ['on','off']:
        candidates=sorted([row for row in reference if row['referenceTag']==label],
                          key=lambda row:row['mean'],reverse=label=='off')[:4]
        for row in candidates:
            mismatch=(row['mean']>=.01)!=(label=='on')
            selected.append({**row,'selectionType':'Actual 0.01-threshold disagreement' if mismatch else 'Boundary supplement; not a misclassification'})
    save('protocol.json',{'targetMonoIntegratedLufs':TARGET_I,'maxMonoTruePeakDbtp':TARGET_TP,
        'method':'Measure the exact 32k arithmetic-mean mono model input, apply one fixed whole-song gain, cap gain by true peak; no compression or per-chunk normalization',
        'output':'Float32 WAV, duplicated mono into two channels to avoid FFmpeg mono-to-stereo attenuation on re-decoding',
        'inference':'Existing PANNs settings, 10-second chunks, original thresholds unchanged',
        'selection':'Lowest four on / highest four off means; actual 0.01 disagreements only two per class; other two per class clearly marked supplements',
        'reference':'Site labels, not independently verified; target loudness is exploratory, not model-required'})
    measurement_rows=[]
    for index,row in enumerate(selected):
        directory=OUT/'audio'/str(index+1)
        directory.mkdir(parents=True,exist_ok=True)
        pcm=subprocess.run([imageio_ffmpeg.get_ffmpeg_exe(),'-nostdin','-v','error','-i',row['file'],
            '-vn','-ac','2','-ar','32000','-f','f32le','pipe:1'],check=True,stdout=subprocess.PIPE,stderr=subprocess.PIPE,timeout=240)
        mono=np.frombuffer(pcm.stdout,dtype='<f4').reshape(-1,2).mean(axis=1)
        original_mono=directory/'model-input-original.wav'
        sf.write(original_mono,mono,32000,subtype='FLOAT')
        before=measure(original_mono)
        requested_gain=TARGET_I-before['input_i']
        gain=min(requested_gain,TARGET_TP-before['input_tp'])
        normalized=(mono*10**(gain/20)).astype(np.float32)
        normalized_mono=directory/'model-input-normalized.wav'
        sf.write(normalized_mono,normalized,32000,subtype='FLOAT')
        after=measure(normalized_mono)
        normalized_file=directory/'normalized.wav'
        sf.write(normalized_file,np.column_stack([normalized,normalized]),32000,subtype='FLOAT')
        measurement_rows.append({**row,'normalizedFile':str(normalized_file),
            'beforeLufs':before['input_i'],'afterLufs':after['input_i'],'beforeTruePeak':before['input_tp'],
            'afterTruePeak':after['input_tp'],'gainDb':gain,'peakLimited':gain<requested_gain-1e-9})
        print(f'{index+1}/8 {row["title"]}: {before["input_i"]:.2f} -> {after["input_i"]:.2f} LUFS, gain {gain:.2f} dB',flush=True)
        save('samples.json',measurement_rows)
    subprocess.run([sys.executable,str(Path(__file__).with_name('try_panns.py')),
        *[row['normalizedFile'] for row in measurement_rows],'--output',str(OUT/'normalized-report.json')],check=True)
    parameters=read(SOURCE/'parameters.json')
    combination=read(ROOT/'outputs/panns-benchmark-100-combinations/parameters.json')
    original_reports=[read(SOURCE/f'{split}-report.json') for split in ['calibration','test']]
    original={r['audio']:r for report in original_reports for r in report['files']}
    normalized={r['audio']:r for r in read(OUT/'normalized-report.json')['files']}
    results=[]
    for row in measurement_rows:
        before=classify(original[row['file']],parameters,combination)
        after=classify(normalized[row['normalizedFile']],parameters,combination)
        results.append({**{key:row[key] for key in ['title','referenceTag','selectionType','file','normalizedFile','beforeLufs','afterLufs','gainDb','peakLimited','afterTruePeak']},
            **{'before'+key[0].upper()+key[1:]:value for key,value in before.items()},
            **{'after'+key[0].upper()+key[1:]:value for key,value in after.items()},
            'meanChangePercent':(after['mean']/before['mean']-1)*100})
    save('results.json',results)
    with (OUT/'results.csv').open('w',newline='',encoding='utf-8-sig') as handle:
        writer=csv.DictWriter(handle,fieldnames=list(results[0]))
        writer.writeheader();writer.writerows(results)
    actual=[r for r in results if r['selectionType'].startswith('Actual')]
    summary={'count':8,'actualDisagreements':len(actual),'supplements':8-len(actual),
        'actualCorrected':sum(r['afterSingle0.01']==r['referenceTag'] for r in actual),
        'singleBeforeDisagreements':sum(r['beforeSingle0.01']!=r['referenceTag'] for r in results),
        'singleAfterDisagreements':sum(r['afterSingle0.01']!=r['referenceTag'] for r in results),
        'dualBeforeReview':sum(r['beforeDualMean']=='review' for r in results),
        'dualAfterReview':sum(r['afterDualMean']=='review' for r in results),
        'dualAfterDisagreements':sum(r['afterDualMean'] not in [r['referenceTag'],'review'] for r in results),
        'comboBeforeReview':sum(r['beforeCombination']=='review' for r in results),
        'comboAfterReview':sum(r['afterCombination']=='review' for r in results),
        'comboAfterDisagreements':sum(r['afterCombination'] not in [r['referenceTag'],'review'] for r in results),
        'notice':'Selected difficult samples only; fixed -18 LUFS exploratory target. Changed preprocessing needs broader recalibration and new-song validation; original thresholds are for comparison only.'}
    save('summary.json',summary)
    lines=['# 整首固定增益响度归一化实验','',
        '各组仅有 2 首真实的旧 0.01 单阈值标签分歧，另外各补 2 首临界样本，共 8 首。参考标签未经独立人工核验。',
        '对 32 kHz 单声道模型输入做整首固定增益，目标 -18 LUFS、真峰值上限 -1 dBTP；无动态压缩。推理继续使用 10 秒分块。','',
        '| 歌曲 | 参考 | 样本类型 | 响度 LUFS 前→后 | mean 前→后 | 旧单阈值前→后 | 双阈值前→后 | 组合前→后 |',
        '|---|---|---|---:|---:|---|---|---|']
    for r in results:
        kind='旧单阈值分歧' if r['selectionType'].startswith('Actual') else '临界补充'
        lines.append(f'| {r["title"].replace("|","/")} | {r["referenceTag"]} | {kind} | {r["beforeLufs"]:.2f}→{r["afterLufs"]:.2f} | {r["beforeMean"]:.6f}→{r["afterMean"]:.6f} | {r["beforeSingle0.01"]}→{r["afterSingle0.01"]} | {r["beforeDualMean"]}→{r["afterDualMean"]} | {r["beforeCombination"]}→{r["afterCombination"]} |')
    lines+=['',f'4 个原单阈值分歧中有 {summary["actualCorrected"]} 个归一化后与标签一致；8 首单阈值分歧 {summary["singleBeforeDisagreements"]}→{summary["singleAfterDisagreements"]}。',
        f'双阈值复核 {summary["dualBeforeReview"]}→{summary["dualAfterReview"]}，归一化后自动标签分歧 {summary["dualAfterDisagreements"]}；组合复核 {summary["comboBeforeReview"]}→{summary["comboAfterReview"]}，归一化后自动标签分歧 {summary["comboAfterDisagreements"]}。',
        '', '原音频、原基准参数和网站标签未修改。此为困难样本小范围探索，不代表整个曲库效果；采用新预处理前应重新校准并验证新歌曲。']
    (OUT/'REPORT.md').write_text('\n'.join(lines)+'\n',encoding='utf-8')
    print(json.dumps(summary,ensure_ascii=False,indent=2),flush=True)


if __name__=='__main__':
    main()
