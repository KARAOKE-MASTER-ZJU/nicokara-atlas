"""Fit conservative thresholds on calibration only; evaluate frozen holdout."""
import csv
import hashlib
import json
import math
from pathlib import Path
import sys

OUT=Path(__file__).resolve().parents[2]/'outputs/panns-benchmark-100'


def read(name):
    return json.loads((OUT/name).read_text(encoding='utf-8'))


def save(name,value):
    (OUT/name).write_text(json.dumps(value,ensure_ascii=False,indent=2),encoding='utf-8')


def geometric(a,b,fraction=.5):
    if a>0 and b>0:
        return math.exp(math.log(a)*(1-fraction)+math.log(b)*fraction)
    return a+(b-a)*fraction


def predict(score,parameters):
    if score is None:
        return 'review'
    if score<=parameters['offThreshold']:
        return 'off'
    if score>=parameters['onThreshold']:
        return 'on'
    return 'review'


def rows_for(split):
    samples=[s for s in read('samples.json')['samples'] if s['split']==split]
    report=read(f'{split}-report.json')
    results={r['audio']:r for r in report['files']}
    if len(results)!=len(samples):
        raise RuntimeError(f'Incomplete {split} inference')
    rows=[]
    for sample in samples:
        result=results[sample['file']]
        rows.append({**sample,'mean':result['summary']['Singing']['mean'],
            'p90':result['summary']['Singing']['p90'], 'processingSeconds':result['processingSeconds'],
            'durationSeconds':result['durationSeconds'],'listenSeconds':result['listenSeconds']})
    return rows,report


def metrics(rows,parameters):
    confusion={label:{prediction:0 for prediction in ['on','off','review']} for label in ['on','off']}
    for row in rows:
        confusion[row['referenceTag']][predict(row[parameters['feature']],parameters)]+=1
    correct=sum(confusion[label][label] for label in ['on','off'])
    errors=confusion['on']['off']+confusion['off']['on']
    reviewed=sum(confusion[label]['review'] for label in ['on','off'])
    on=[r[parameters['feature']] for r in rows if r['referenceTag']=='on' and r[parameters['feature']] is not None]
    off=[r[parameters['feature']] for r in rows if r['referenceTag']=='off' and r[parameters['feature']] is not None]
    automatic=correct+errors
    interval=None
    if automatic:
        proportion=correct/automatic
        z=1.959963984540054
        denominator=1+z*z/automatic
        center=(proportion+z*z/(2*automatic))/denominator
        radius=z*math.sqrt(proportion*(1-proportion)/automatic+z*z/(4*automatic**2))/denominator
        interval=[max(0,center-radius),min(1,center+radius)]
    return {'count':len(rows),'confusion':confusion,'automaticCount':correct+errors,
        'reviewCount':reviewed,'coverage':(correct+errors)/len(rows),
        'automaticAgreement':correct/(correct+errors) if correct+errors else None,
        'automaticAgreementWilson95':interval,
        'intervalNotice':'Descriptive interval assumes independent samples; paired songs and unverified labels limit interpretation',
        'wrongAutomaticCount':errors,'onMisses':confusion['on']['off'],'offFalseOns':confusion['off']['on'],
        'onRange':[min(on),max(on)] if on else None,'offRange':[min(off),max(off)] if off else None,
        'rankingAuc':sum((a>b)+.5*(a==b) for a in on for b in off)/(len(on)*len(off)) if on and off else None,
        'meanProcessingSeconds':sum(r['processingSeconds'] for r in rows)/len(rows)}


def fit(rows,feature):
    on=sorted(r[feature] for r in rows if r['referenceTag']=='on' and r[feature] is not None)
    off=sorted(r[feature] for r in rows if r['referenceTag']=='off' and r[feature] is not None)
    if not on or not off:
        raise RuntimeError('Both classes require non-silent calibration examples')
    if max(off)<min(on):
        lower=geometric(max(off),min(on),.25)
        upper=geometric(max(off),min(on),.75)
    else:
        safe_off=[score for score in off if score<min(on)]
        safe_on=[score for score in on if score>max(off)]
        lower=geometric(max(safe_off),min(on)) if safe_off else -1
        upper=geometric(max(off),min(safe_on)) if safe_on else 2
    parameters={'feature':feature,'offThreshold':lower,'onThreshold':upper}
    return parameters,metrics(rows,parameters)


def calibrate():
    if (OUT/'test-report.json').exists():
        raise RuntimeError('Holdout already exists; refusing to retune parameters')
    if (OUT/'parameters.json').exists():
        raise RuntimeError('Parameters already frozen')
    rows,report=rows_for('calibration')
    options=[fit(rows,feature) for feature in ['mean','p90']]
    options.sort(key=lambda item:(item[1]['wrongAutomaticCount'],-item[1]['coverage'],item[0]['feature']!='mean'))
    selected,calibration_metrics=options[0]
    selected.update({'model':report['model'],'checkpointSha256':report['checkpointSha256'],
        'preprocessing':read('protocol.json')['preprocessing'],
        'calibrationReportSha256':hashlib.sha256((OUT/'calibration-report.json').read_bytes()).hexdigest(),
        'reference':'Site-labelled calibration set; no independent human confirmation',
        'status':'Frozen before holdout inference; provisional for future validation'})
    save('parameters.json',selected)
    save('calibration-summary.json',{'selected':selected,'metrics':calibration_metrics,
        'options':[{'parameters':p,'metrics':m} for p,m in options]})
    print(json.dumps({'parameters':selected,'calibration':calibration_metrics},ensure_ascii=False,indent=2),flush=True)


def evaluate():
    parameters=read('parameters.json')
    calibration,cal_report=rows_for('calibration')
    test,test_report=rows_for('test')
    if hashlib.sha256((OUT/'calibration-report.json').read_bytes()).hexdigest()!=parameters['calibrationReportSha256']:
        raise RuntimeError('Calibration results changed after parameter freeze')
    if test_report['checkpointSha256']!=parameters['checkpointSha256']:
        raise RuntimeError('Holdout model differs from calibration model')
    if {r['trackId'] for r in calibration} & {r['trackId'] for r in test}:
        raise RuntimeError('Track leakage between calibration and test')
    all_rows=calibration+test
    for row in all_rows:
        row['prediction']=predict(row[parameters['feature']],parameters)
        row['agreement']=row['prediction']==row['referenceTag'] if row['prediction']!='review' else None
    summary={'parameters':parameters,'calibration':metrics(calibration,parameters),
        'test':metrics(test,parameters),'overall':metrics(all_rows,parameters),
        'previous0.01BaselineTest':metrics(test,{'feature':'mean','offThreshold':math.nextafter(.01,-math.inf),'onThreshold':.01}),
        'previous0.01BaselineCalibration':metrics(calibration,{'feature':'mean','offThreshold':math.nextafter(.01,-math.inf),'onThreshold':.01}),
        'previous0.01BaselineOverall':metrics(all_rows,{'feature':'mean','offThreshold':math.nextafter(.01,-math.inf),'onThreshold':.01}),
        'peakProcessMemoryMiB':max(cal_report['peakProcessMemoryMiB'],test_report['peakProcessMemoryMiB']),
        'limitations':['Site labels are not independently human-verified ground truth',
            'No explicit harmony marker does not establish absence of harmony',
            'Dataset is selected from tracks having both on and off examples',
            'Only two score summaries evaluated; preprocessing fixed; no holdout retuning',
            'Prior 20-song tracks excluded; inferred parameter confidence remains limited'],
        'projects':{project:sum(r['project']==project for r in all_rows) for project in sorted({r['project'] for r in all_rows})},
        'uploaderCount':len({r['uploaderId'] for r in all_rows}),
        'artistCount':len({r['artist'] for r in all_rows})}
    if (OUT/'audio-hash-audit.json').exists():
        summary['exactAudioDuplicateAudit']=read('audio-hash-audit.json')
    save('summary.json',summary)
    save('results.json',all_rows)
    with (OUT/'results.csv').open('w',newline='',encoding='utf-8-sig') as handle:
        writer=csv.DictWriter(handle,fieldnames=list(all_rows[0]))
        writer.writeheader();writer.writerows(all_rows)
    with (OUT/'manual-review.csv').open('w',newline='',encoding='utf-8-sig') as handle:
        fields=['trackTitle','title','split','referenceTag','prediction','mean','p90','file','url',
                'listenSeconds','humanVocalLabel','humanHarmonyPresent','reviewNote']
        writer=csv.DictWriter(handle,fieldnames=fields,extrasaction='ignore')
        writer.writeheader()
        writer.writerows([{**row,'humanVocalLabel':'','humanHarmonyPresent':'','reviewNote':''} for row in all_rows])
    flagged=[r for r in all_rows if r['prediction']=='review' or not r['agreement']]
    save('review.json',{'notice':'Suggested manual review; labels are not automatically changed','samples':flagged})
    lines=['# PANNs 本机 50 On / 50 Off 基准测试','',
        '参考标签来自曲库，尚未独立人工确认；以下为标签一致率，不是已证明的真实准确率。',
        '无明确和声标记不代表确实无和声。没有修改歌曲导入、网站标签或后台队列。','',
        f'固定特征：Singing {parameters["feature"]}；Off ≤ {parameters["offThreshold"]:.8f}，On ≥ {parameters["onThreshold"]:.8f}，中间待复核。',
        '参数在校准集上确定并保存，之后才运行测试集，未用测试集调参。','',
        '| 数据集 | On / Off | 自动覆盖 | 自动结果与标签一致 | 错判 | 待复核 |',
        '|---|---|---:|---:|---:|---:|']
    for split,label in [('calibration','校准集'),('test','独立测试集'),('overall','全部')]:
        m=summary[split]
        agreement=f'{m["automaticAgreement"]:.1%}' if m['automaticAgreement'] is not None else '无自动结果'
        lines.append(f'| {label} | {m["count"]//2} / {m["count"]//2} | {m["coverage"]:.1%} | {agreement} | {m["wrongAutomaticCount"]} | {m["reviewCount"]} |')
    lines+=['',f'平均单首处理 {summary["overall"]["meanProcessingSeconds"]:.2f} 秒，峰值进程内存 {summary["peakProcessMemoryMiB"]:.1f} MiB。',
        f'覆盖 {summary["artistCount"]} 个版本演唱者标识、{summary["uploaderCount"]} 个上传者。',
        '歌曲分组无交叉；压缩音频精确重复检查见 audio-hash-audit.json（不能排除重编码或近似重复）。',
        '', '详细结果：results.csv；需试听条目：review.json；全部人工核验表：manual-review.csv；固定参数：parameters.json；筛选及失败记录：download-progress.json / exclusions.json。',
        '', '参数适合作为后续验证起点，尚不适合未经人工抽查就覆盖全曲库标签。']
    baseline=summary['previous0.01BaselineOverall']
    lines+=['',f'之前的 0.01 单阈值在全部 100 首中产生 {baseline["wrongAutomaticCount"]} 个标签分歧（On 判 Off {baseline["onMisses"]}、Off 判 On {baseline["offFalseOns"]}）；其中校准集 {summary["previous0.01BaselineCalibration"]["wrongAutomaticCount"]} 个，测试集 {summary["previous0.01BaselineTest"]["wrongAutomaticCount"]} 个。没有据此重新调参数。']
    disagreements=[r for r in test if r['prediction']!='review' and not r['agreement']]
    if disagreements:
        lines+=['','## 测试集自动结果与标签不一致','']
        for row in disagreements:
            score=row[parameters['feature']]
            lines.append(f'- {row["title"]}：曲库 {row["referenceTag"]}，模型 {row["prediction"]}，分数 {score:.6f}；[原音频](<{Path(row["file"]).as_posix()}>)，建议试听秒数 {row["listenSeconds"]}。')
        lines+=['','以上分歧尚未人工确认，可能是模型错误、人声类型/和声影响或参考标签问题；未据此改动参数或移除样本。']
    (OUT/'REPORT.md').write_text('\n'.join(lines)+'\n',encoding='utf-8')
    print(json.dumps(summary,ensure_ascii=False,indent=2),flush=True)


if __name__=='__main__':
    {'calibrate':calibrate,'evaluate':evaluate}[sys.argv[1]]()
