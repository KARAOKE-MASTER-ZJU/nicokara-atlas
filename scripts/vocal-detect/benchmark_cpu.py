"""Compare CPU thread counts on the same real audio, without downloading or uploading."""
import argparse
import json
from pathlib import Path
import statistics
import subprocess
import sys

from local_upload import ROOT, atomic, available_cpus
from panns_policy import predict


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('audio', type=Path)
    parser.add_argument('--threads', type=int, nargs='+', default=[1, 2, 4, 8, 12, 16])
    parser.add_argument('--repeats', type=int, default=3)
    parser.add_argument('--output', type=Path, default=ROOT / 'outputs/local-vocal-cpu')
    args = parser.parse_args()
    if args.repeats < 1 or any(t < 1 for t in args.threads) or 1 not in args.threads:
        parser.error('Include baseline thread count 1; all values must be positive')
    out = args.output.resolve()
    out.mkdir(parents=True, exist_ok=True)
    audio = str(args.audio.resolve())
    results = []
    for threads in sorted(t for t in set(args.threads) if t <= available_cpus()):
        with (out / f'threads-{threads}.log').open('w', encoding='utf-8') as log:
            subprocess.run([sys.executable, '-u', str(Path(__file__).with_name('try_panns.py')),
                            '--stdin', '--events', '--stream', '--threads', str(threads),
                            '--output', str(out / f'threads-{threads}.json')],
                           input=(audio + '\n') * args.repeats, text=True, encoding='utf-8',
                           stdout=log, stderr=log, check=True, timeout=900)
        events = [json.loads(line[11:]) for line in (out / f'threads-{threads}.log').read_text(encoding='utf-8').splitlines()
                  if line.startswith('PANNSEVENT ') and json.loads(line[11:]).get('type') == 'result']
        if len(events) != args.repeats:
            raise ValueError('Incomplete model results')
        result = {'threads': threads, 'medianSeconds': statistics.median(e['processingSeconds'] for e in events),
                  'events': events, 'labels': [predict(e['mean'], e['coverage']) for e in events]}
        baseline = results[0]['events'][0] if results else events[0]
        result['maxMeanDifference'] = max(abs(e['mean'] - baseline['mean']) for e in events)
        result['maxCoverageDifference'] = max(abs(e['coverage'] - baseline['coverage']) for e in events)
        result['sameLabels'] = all(label == predict(baseline['mean'], baseline['coverage']) for label in result['labels'])
        results.append(result)
        atomic(out / 'comparison.json', results)
        print(json.dumps({k: v for k, v in result.items() if k != 'events'}, ensure_ascii=False), flush=True)


if __name__ == '__main__':
    main()
