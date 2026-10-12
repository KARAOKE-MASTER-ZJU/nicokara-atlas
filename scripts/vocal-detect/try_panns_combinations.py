"""Explore conservative review-resolution rules using saved per-second scores."""
import csv
import hashlib
import json
from pathlib import Path
import time
import numpy as np
from evaluate_panns_100 import predict as baseline_predict

ROOT=Path(__file__).resolve().parents[2]
SOURCE=ROOT/'outputs/panns-benchmark-100'
OUT=ROOT/'outputs/panns-benchmark-100-combinations'
SECOND_THRESHOLDS=[.005,.01,.015,.02,.03,.05,.08,.1,.15,.2,.3,.5]
RATIOS=[0,.01,.03,.05,.1,.15,.2,.3,.4,.5,.6,.7,.8]
RUNS=[0,2,3,5,8,10,15,20,30,45,60,90]
MIN_SUPPORT=3


def read(path):
    return json.loads(path.read_text(encoding='utf-8'))


def save(name,value):
    (OUT/name).write_text(json.dumps(value,ensure_ascii=False,indent=2),encoding='utf-8')


def temporal_features(windows,duration,threshold):
    active_seconds=0.
    singing_seconds=0.
    longest=0.
    current=0.
    previous_end=None
    for window in sorted(windows,key=lambda w:w['seconds']):
        start=window['seconds']
        length=max(0,min(1.,duration-start))
        active=window['rmsDb']>-50 and length>0
        if active:
            active_seconds+=length
        positive=active and window['Singing']>=threshold
        if positive:
            if previous_end is None or abs(start-previous_end)>1e-6:
                current=0.
            singing_seconds+=length
            current+=length
            longest=max(longest,current)
            previous_end=start+length
        else:
            current=0.
            previous_end=None
    return {'activeSeconds':active_seconds,'singingSeconds':singing_seconds,
            'coverage':singing_seconds/active_seconds if active_seconds else 0.,'longestRunSeconds':longest}


def score_predictions(rows,predictions):
    confusion={label:{p:0 for p in ['on','off','review']} for label in ['on','off']}
    for row,prediction in zip(rows,predictions):
        confusion[row['referenceTag']][prediction]+=1
    errors=confusion['on']['off']+confusion['off']['on']
    review=confusion['on']['review']+confusion['off']['review']
    automatic=len(rows)-review
    return {'count':len(rows),'automaticCount':automatic,'reviewCount':review,
            'coverage':automatic/len(rows),'wrongAutomaticCount':errors,
            'automaticAgreement':(automatic-errors)/automatic if automatic else None,
            'onMisses':confusion['on']['off'],'offFalseOns':confusion['off']['on'],'confusion':confusion}


def find_rule(rows,t_index,label,baseline):
    # Only unresolved samples are eligible; existing mean decisions stay fixed.
    unresolved=[r for r in rows if r['baseline']=='review' and r['mean'] is not None]
    if not unresolved:
        return None,0
    means=np.array([r['mean'] for r in unresolved])
    ratios=np.array([r['temporal'][t_index]['coverage'] for r in unresolved])
    runs=np.array([r['temporal'][t_index]['longestRunSeconds'] for r in unresolved])
    target=np.array([r['referenceTag']==label for r in unresolved])
    # Zero disagreements cannot establish a boundary without opposing examples.
    if not np.any(~target):
        return None,0
    if label=='on':
        mean_grid=sorted(set([baseline['offThreshold'],.005,.0075,.01,.015,.02,.025,baseline['onThreshold']]))
    else:
        mean_grid=sorted(set([baseline['offThreshold'],.005,.0075,.01,.015,.02,.025,baseline['onThreshold']]))
    choices=[]
    for mean in mean_grid:
        for ratio in RATIOS:
            for run in RUNS:
                if label=='on':
                    mask=(means>=mean)&(ratios>=ratio)&(runs>=run)
                else:
                    mask=(means<=mean)&(ratios<=ratio)&(runs<=run)
                support=int(np.sum(mask&target))
                if support<MIN_SUPPORT or np.any(mask&~target):
                    continue
                # Require both temporal factors to impose an actual condition.
                if label=='on' and (ratio==0 or run==0):
                    continue
                if label=='off' and (ratio>=.8 or run>=90):
                    continue
                # Among equal coverage, prefer stricter temporal evidence.
                tie=(support,ratio,run,mean) if label=='on' else (support,-ratio,-run,-mean)
                choices.append((tie,{'label':label,'meanThreshold':mean,'coverageThreshold':ratio,
                    'runThresholdSeconds':run,'calibrationSupport':support}))
    if not choices:
        return None,0
    _,rule=max(choices,key=lambda choice:choice[0])
    return rule,rule['calibrationSupport']


def fit(rows,baseline):
    options=[]
    for index,threshold in enumerate(SECOND_THRESHOLDS):
        on,on_support=find_rule(rows,index,'on',baseline)
        off,off_support=find_rule(rows,index,'off',baseline)
        options.append({'secondThreshold':threshold,'thresholdIndex':index,'onRule':on,'offRule':off,
                        'resolvedCalibrationCount':on_support+off_support})
    # Fixed order resolves ties; it does not inspect test scores.
    selected=max(options,key=lambda option:option['resolvedCalibrationCount'])
    return selected,options


def apply(rows,parameters):
    predictions=[]
    for row in rows:
        prediction=row['baseline']
        if prediction=='review' and row['mean'] is not None:
            temporal=row['temporal'][parameters['thresholdIndex']]
            hits=[]
            for label,key in [('on','onRule'),('off','offRule')]:
                rule=parameters[key]
                if rule is None:
                    continue
                if label=='on':
                    match=row['mean']>=rule['meanThreshold'] and temporal['coverage']>=rule['coverageThreshold'] and temporal['longestRunSeconds']>=rule['runThresholdSeconds']
                else:
                    match=row['mean']<=rule['meanThreshold'] and temporal['coverage']<=rule['coverageThreshold'] and temporal['longestRunSeconds']<=rule['runThresholdSeconds']
                if match:
                    hits.append(label)
            if len(hits)==1:
                prediction=hits[0]
        predictions.append(prediction)
    return predictions


def main():
    started=time.perf_counter()
    OUT.mkdir(parents=True,exist_ok=True)
    baseline=read(SOURCE/'parameters.json')
    baseline_hash=hashlib.sha256((SOURCE/'parameters.json').read_bytes()).hexdigest()
    save('protocol.json',{'secondThresholds':SECOND_THRESHOLDS,'coverageGrid':RATIOS,'runSecondsGrid':RUNS,
        'minimumNewCalibrationSupportPerRule':MIN_SUPPORT,'policy':'Preserve original mean-based on/off decisions; resolve review only using mean AND ratio AND longest run',
        'opposingClassGuard':'At least one opposing-labelled unresolved training sample required before fitting a rescue rule',
        'objective':'Zero additional calibration disagreements, maximum resolved reviews; tie prefers stricter temporal rule, then earlier second threshold',
        'validation':'Five song-grouped out-of-fold fits on calibration, plus exploratory comparison on previously seen test set',
        'reference':'Unverified site labels; this is exploratory agreement evaluation, not independent accuracy validation',
        'baselineParametersSha256':baseline_hash,'reprocessing':'None: read existing per-second results only'})
    samples=read(SOURCE/'samples.json')['samples']
    reports={split:read(SOURCE/f'{split}-report.json') for split in ['calibration','test']}
    rows=[]
    for sample in samples:
        result=next(r for r in reports[sample['split']]['files'] if r['audio']==sample['file'])
        mean=result['summary']['Singing']['mean']
        rows.append({**sample,'mean':mean,'baseline':baseline_predict(mean,baseline),
            'temporal':[temporal_features(result['windows'],result['durationSeconds'],t) for t in SECOND_THRESHOLDS]})
    calibration=[r for r in rows if r['split']=='calibration']
    test=[r for r in rows if r['split']=='test']
    parameters,options=fit(calibration,baseline)
    parameters.update({'baselineParametersSha256':baseline_hash,'status':'Exploratory; not replacing original frozen thresholds'})
    save('parameters.json',parameters)
    save('calibration-options.json',options)
    # Every fold refits seconds threshold and conjunction rules on training songs only.
    tracks=sorted({r['trackId'] for r in calibration},key=lambda t:hashlib.sha256(('combo-cv-20261011'+t).encode()).hexdigest())
    fold_by_track={track:index%5 for index,track in enumerate(tracks)}
    oof_predictions=[]
    oof_rows=[]
    folds=[]
    for fold in range(5):
        train=[r for r in calibration if fold_by_track[r['trackId']]!=fold]
        validation=[r for r in calibration if fold_by_track[r['trackId']]==fold]
        fitted,_=fit(train,baseline)
        predictions=apply(validation,fitted)
        oof_rows+=validation
        oof_predictions+=predictions
        folds.append({'fold':fold,'parameters':fitted,'metrics':score_predictions(validation,predictions),
                      'trainTracks':[r for r in tracks if fold_by_track[r]!=fold],
                      'validationTracks':[r for r in tracks if fold_by_track[r]==fold]})
    summary={'parameters':parameters,'baseline':{},'combination':{},
        'calibrationOutOfFold':score_predictions(oof_rows,oof_predictions),
        'outOfFoldBaseline':score_predictions(oof_rows,[r['baseline'] for r in oof_rows]),
        'validationNotice':'Original mean thresholds were fitted on all calibration songs; CV refits only the new rescue rules. Test set was already inspected previously.',
        'limitations':['Reference labels are not human-verified','No marker does not prove absence of harmony',
            'Grid search may overfit this small calibration sample','Estimated singing seconds are model-defined, not real annotated singing duration',
            'Minimum 3 supporting calibration reviews required; scarce off reviews may prevent fitting an off rescue rule']}
    if (OUT/'initial-ungated-summary.json').exists():
        summary['initialUngatedOutOfFold']=read(OUT/'initial-ungated-summary.json')['calibrationOutOfFold']
        summary['guardChangeNotice']='After observing a calibration CV fold lacking opposing review examples, added fail-closed fitting guard; this is iterative exploratory calibration, not independent validation'
    predictions=apply(rows,parameters)
    for split,group in [('calibration',calibration),('test',test),('overall',rows)]:
        summary['baseline'][split]=score_predictions(group,[r['baseline'] for r in group])
        summary['combination'][split]=score_predictions(group,apply(group,parameters))
    exported=[]
    for row,prediction in zip(rows,predictions):
        exported.append({**{key:value for key,value in row.items() if key!='temporal'},
            **row['temporal'][parameters['thresholdIndex']],'secondThreshold':parameters['secondThreshold'],
            'prediction':prediction,'changed':prediction!=row['baseline'],
            'agreement':prediction==row['referenceTag'] if prediction!='review' else None})
    save('folds.json',folds)
    save('features-all-thresholds.json',rows)
    save('results.json',exported)
    with (OUT/'results.csv').open('w',newline='',encoding='utf-8-sig') as handle:
        writer=csv.DictWriter(handle,fieldnames=list(exported[0]))
        writer.writeheader();writer.writerows(exported)
    summary['analysisSeconds']=time.perf_counter()-started
    save('summary.json',summary)
    lines=['# PANNs 平均分、演唱占比和连续时长组合探索','',
        '复用已有 100 首逐秒结果，没有重新下载或运行模型。原始冻结参数和原报告保持原样。',
        '参考为未经人工核验的曲库标签；原测试集之前已经看过，本次结果属于探索性对照。','',
        '| 数据集 | 原自动判定 / 待复核 | 组合自动判定 / 待复核 | 原标签分歧 | 组合标签分歧 |',
        '|---|---:|---:|---:|---:|']
    for split,label in [('calibration','校准 60 首'),('test','原测试 40 首（已见）'),('overall','全部 100 首')]:
        before=summary['baseline'][split];after=summary['combination'][split]
        lines.append(f'| {label} | {before["automaticCount"]} / {before["reviewCount"]} | {after["automaticCount"]} / {after["reviewCount"]} | {before["wrongAutomaticCount"]} | {after["wrongAutomaticCount"]} |')
    lines+=['',f'选定秒级 Singing 门槛：{parameters["secondThreshold"]}。演唱占比以 RMS > -50 dB 的活跃音频秒数为分母；最长连续段遇到低分、静音或时间缺口即中断，不跨空隙拼接。尾秒按实际长度计时。',
        '', '原平均分规则先执行；只有待复核条目才尝试新增组合规则。']
    for label,key in [('On','onRule'),('Off','offRule')]:
        rule=parameters[key]
        if rule:
            direction='≥' if label=='On' else '≤'
            lines.append(f'- 新增 {label}：mean {direction} {rule["meanThreshold"]:.8f}，占比 {direction} {rule["coverageThreshold"]:.0%}，最长连续段 {direction} {rule["runThresholdSeconds"]} 秒，三项同时满足；校准支持 {rule["calibrationSupport"]} 首。')
        else:
            lines.append(f'- 未拟合额外 {label} 规则：没有满足零标签分歧且至少 3 首支持的候选。')
    oof=summary['calibrationOutOfFold'];oof_base=summary['outOfFoldBaseline']
    lines+=['',f'校准集按歌曲分组的 5 折补充检查：原规则自动 {oof_base["automaticCount"]}、标签分歧 {oof_base["wrongAutomaticCount"]}；逐折重拟合新增规则后自动 {oof["automaticCount"]}、待复核 {oof["reviewCount"]}、标签分歧 {oof["wrongAutomaticCount"]}。',
        '原 mean 基线使用全校准集拟合，因此这是新增规则的稳定性检查，并非整个流程的完全独立交叉验证。',
        '', '需要在一批新歌曲上验证后，才能决定是否采用组合规则。results.csv 列出每首的原结果、组合结果、占比、疑似演唱秒数和最长连续秒数。']
    if 'initialUngatedOutOfFold' in summary:
        initial=summary['initialUngatedOutOfFold']
        lines+=['',f'初始未加对照保护的交叉检查自动 {initial["automaticCount"]}、标签分歧 {initial["wrongAutomaticCount"]}（2 个 Off→On）。两个边界 Off 恰在同一验证折，训练灰区缺少 Off 对照。新增“无相反类别待复核对照则不拟合补判规则”的保护后再次检查。初始结果保存在 initial-ungated-summary.json / initial-ungated-folds.json；这属于迭代探索，不是新的独立验证。']
    (OUT/'REPORT.md').write_text('\n'.join(lines)+'\n',encoding='utf-8')
    print(json.dumps(summary,ensure_ascii=False,indent=2))


if __name__=='__main__':
    main()
