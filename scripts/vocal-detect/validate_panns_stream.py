"""Compare local original/streaming runs without changing site data."""
import json
from pathlib import Path
from panns_policy import predict
from try_panns_combinations import temporal_features

ROOT = Path(__file__).resolve().parents[2]


def main():
    reports = {mode:json.loads((ROOT/f'outputs/panns-{mode}-validation.json').read_text(encoding='utf-8')) for mode in ['normal','stream-2','stream-1']}
    comparisons = []
    for index, original in enumerate(reports['normal']['files']):
        reference_windows = [{key:w[key] for key in ['seconds','rmsDb','Singing']} for w in original['windows']]
        reference_coverage = temporal_features(reference_windows,original['durationSeconds'],.005)['coverage']
        reference_prediction = predict(original['summary']['Singing']['mean'],reference_coverage)
        for mode in ['stream-2','stream-1']:
            row = reports[mode]['files'][index]
            assert row['audio'] == original['audio'] and row['durationSeconds'] == original['durationSeconds']
            assert len(row['windows']) == len(reference_windows)
            differences = [abs(a[key]-b[key]) for a,b in zip(reference_windows,row['windows']) for key in ['seconds','rmsDb','Singing']]
            coverage = temporal_features(row['windows'],row['durationSeconds'],.005)['coverage']
            prediction = predict(row['summary']['Singing']['mean'],coverage)
            assert max(differences) <= 1e-6
            assert prediction == reference_prediction and abs(coverage-reference_coverage)<1e-9
            comparisons.append(dict(audio=row['audio'], mode=mode, maxWindowDifference=max(differences),
                meanDifference=abs(row['summary']['Singing']['mean']-original['summary']['Singing']['mean']),
                coverage=coverage, prediction=prediction))
    summary = dict(comparisons=comparisons, performance={mode:dict(peakProcessMemoryMiB=report['peakProcessMemoryMiB'],
        loadSeconds=report['loadAndImportsSeconds'], processingSeconds=sum(r['processingSeconds'] for r in report['files']),
        perFileSeconds=[r['processingSeconds'] for r in report['files']]) for mode,report in reports.items()},
        note='Local Windows 4-song comparison; not a server capacity guarantee. Timing includes streaming pipe waits. CPU thread counts may cause small floating-point differences.')
    (ROOT/'outputs/panns-stream-validation-summary.json').write_text(json.dumps(summary,ensure_ascii=False,indent=2),encoding='utf-8')
    print(json.dumps(summary,ensure_ascii=False,indent=2))


if __name__ == '__main__':
    main()
