"""Compare serial and concurrent whole-song inference without website writes."""
import argparse
from concurrent.futures import ThreadPoolExecutor
import json
from pathlib import Path
import shutil
import statistics
import threading
import time

from local_upload import Model, ROOT, atomic, resolve_threads, resolve_workers
from panns_policy import predict


def run(sources, out, workers, budget, repeats):
    local, models, lock = threading.local(), [], threading.Lock()
    threads = max(1, budget // workers)
    def infer(source):
        if not hasattr(local, 'model'):
            directory = out / f'{workers}-workers' / str(threading.get_ident())
            directory.mkdir(parents=True, exist_ok=True)
            local.model = Model(directory, 'cpu', threads)
            with lock:
                models.append(local.model)
        return local.model.infer(source)
    pool = ThreadPoolExecutor(max_workers=workers)
    rounds = []
    try:
        for _ in range(repeats):
            start = time.perf_counter()
            events = list(pool.map(infer, sources))
            rounds.append({'wallSeconds': time.perf_counter() - start, 'events': events})
    finally:
        pool.shutdown(wait=True)
        for model in models:
            model.close()
    return {'workers': workers, 'threadsPerWorker': threads, 'rounds': rounds,
            'warmMedianSeconds': statistics.median(r['wallSeconds'] for r in rounds[1:] or rounds)}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('audio', type=Path, nargs='+')
    parser.add_argument('--threads', type=int, default=12)
    parser.add_argument('--workers', type=int, default=2)
    parser.add_argument('--repeats', type=int, default=3)
    parser.add_argument('--output', type=Path, default=ROOT / 'outputs/local-vocal-multisong')
    args = parser.parse_args()
    if args.repeats < 2 or len(args.audio) < 2 or args.threads < 1 or args.workers < 2:
        parser.error('Use at least two audio files, two workers, two repeats and a positive CPU budget')
    budget = resolve_threads(args.threads)
    workers = resolve_workers(args.workers, budget)
    if workers < 2:
        parser.error('Insufficient available memory/CPU for two models')
    out = args.output.resolve()
    out.mkdir(parents=True, exist_ok=True)
    sources = []
    try:
        for index, audio in enumerate(args.audio):
            copy = out / f'test-audio-{index}{audio.suffix}'
            shutil.copyfile(audio, copy)
            sources.append(copy)
        serial = run(sources, out, 1, budget, args.repeats)
        print(f"Serial warm median: {serial['warmMedianSeconds']:.3f}s", flush=True)
        parallel = run(sources, out, workers, budget, args.repeats)
        baseline = serial['rounds'][0]['events']
        comparisons = []
        for mode in (serial, parallel):
            for round_ in mode['rounds']:
                for original, actual in zip(baseline, round_['events']):
                    comparisons.append({'sameLabel': predict(original['mean'], original['coverage']) == predict(actual['mean'], actual['coverage']),
                                        'meanDifference': abs(original['mean']-actual['mean']),
                                        'coverageDifference': abs(original['coverage']-actual['coverage'])})
        summary = {'serial': serial, 'parallel': parallel,
                   'speedup': serial['warmMedianSeconds'] / parallel['warmMedianSeconds'],
                   'sameLabels': all(c['sameLabel'] for c in comparisons),
                   'maxMeanDifference': max(c['meanDifference'] for c in comparisons),
                   'maxCoverageDifference': max(c['coverageDifference'] for c in comparisons)}
        atomic(out / 'comparison.json', summary)
        print(json.dumps({k: v for k, v in summary.items() if k not in ('serial', 'parallel')}, ensure_ascii=False), flush=True)
        print(f"Parallel warm median: {parallel['warmMedianSeconds']:.3f}s", flush=True)
    finally:
        for copy in sources:
            if copy.resolve().parent == out:
                copy.unlink(missing_ok=True)


if __name__ == '__main__':
    main()
