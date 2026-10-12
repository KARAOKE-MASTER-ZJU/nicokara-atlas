"""Re-evaluate saved scores without any continuous-duration condition."""
import hashlib
import json
from pathlib import Path
from try_panns_combinations import SECOND_THRESHOLDS, RATIOS, score_predictions

ROOT = Path(__file__).resolve().parents[2]
OUT = ROOT / 'outputs/panns-mean-coverage'


def fit(rows, baseline):
    unresolved = [r for r in rows if r['baseline'] == 'review' and r['mean'] is not None]
    choices = []
    means = sorted(set([baseline['offThreshold'], .005, .0075, .01, .015, .02, .025, baseline['onThreshold']]))
    for index, threshold in enumerate(SECOND_THRESHOLDS):
        rules = {}
        for label in ['on', 'off']:
            candidates = []
            if any(r['referenceTag'] != label for r in unresolved):
                for mean in means:
                    for ratio in RATIOS:
                        if (label == 'on' and ratio == 0) or (label == 'off' and ratio >= .8):
                            continue
                        hits = [r for r in unresolved if
                            (r['mean'] >= mean and r['temporal'][index]['coverage'] >= ratio if label == 'on'
                             else r['mean'] <= mean and r['temporal'][index]['coverage'] <= ratio)]
                        if len(hits) >= 3 and all(r['referenceTag'] == label for r in hits):
                            tie = (len(hits), ratio, mean) if label == 'on' else (len(hits), -ratio, -mean)
                            candidates.append((tie, dict(meanThreshold=mean, coverageThreshold=ratio, calibrationSupport=len(hits))))
            rules[label+'Rule'] = max(candidates, key=lambda c:c[0])[1] if candidates else None
        support = sum(rule['calibrationSupport'] for rule in rules.values() if rule)
        choices.append(dict(secondThreshold=threshold, thresholdIndex=index, **rules, resolvedCalibrationCount=support))
    return max(choices, key=lambda c:c['resolvedCalibrationCount']), choices


def apply(rows, parameters):
    predictions = []
    for row in rows:
        prediction = row['baseline']
        if prediction == 'review' and row['mean'] is not None:
            coverage = row['temporal'][parameters['thresholdIndex']]['coverage']
            hits = []
            for label in ['on', 'off']:
                rule = parameters[label+'Rule']
                if rule and (row['mean'] >= rule['meanThreshold'] and coverage >= rule['coverageThreshold'] if label == 'on'
                             else row['mean'] <= rule['meanThreshold'] and coverage <= rule['coverageThreshold']):
                    hits.append(label)
            if len(hits) == 1:
                prediction = hits[0]
        predictions.append(prediction)
    return predictions


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    read = lambda path: json.loads(path.read_text(encoding='utf-8'))
    rows = read(ROOT/'outputs/panns-benchmark-100-combinations/features-all-thresholds.json')
    baseline = read(ROOT/'outputs/panns-benchmark-100/parameters.json')
    calibration = [r for r in rows if r['split'] == 'calibration']
    parameters, options = fit(calibration, baseline)
    parameters.update(baseline=baseline, continuousDurationCondition=False, loudnessNormalization=False)
    tracks = sorted({r['trackId'] for r in calibration}, key=lambda t:hashlib.sha256(('combo-cv-20261011'+t).encode()).hexdigest())
    groups = {t:i%5 for i,t in enumerate(tracks)}
    folds, oof_rows, oof_predictions = [], [], []
    for fold in range(5):
        train = [r for r in calibration if groups[r['trackId']] != fold]
        validation = [r for r in calibration if groups[r['trackId']] == fold]
        fitted, _ = fit(train, baseline)
        predictions = apply(validation, fitted)
        folds.append(dict(fold=fold, parameters=fitted, metrics=score_predictions(validation, predictions)))
        oof_rows.extend(validation)
        oof_predictions.extend(predictions)
    summary = dict(parameters=parameters, baseline={}, combination={}, calibrationOutOfFold=score_predictions(oof_rows, oof_predictions),
        notice='Exploratory: site labels unverified; test set previously inspected; original mean baseline fitted on all calibration data. No new independent validation.')
    for split in ['calibration', 'test', 'overall']:
        group = rows if split == 'overall' else [r for r in rows if r['split'] == split]
        summary['baseline'][split] = score_predictions(group, [r['baseline'] for r in group])
        summary['combination'][split] = score_predictions(group, apply(group, parameters))
    results = [dict(title=r['title'], referenceTag=r['referenceTag'], mean=r['mean'], coverage=r['temporal'][parameters['thresholdIndex']]['coverage'], baseline=r['baseline'], prediction=p) for r,p in zip(rows,apply(rows, parameters))]
    for name,value in [('parameters',parameters),('summary',summary),('calibration-options',options),('folds',folds),('results',results)]:
        (OUT/(name+'.json')).write_text(json.dumps(value,ensure_ascii=False,indent=2),encoding='utf-8')
    print(json.dumps(summary,ensure_ascii=False,indent=2))


if __name__ == '__main__':
    main()
