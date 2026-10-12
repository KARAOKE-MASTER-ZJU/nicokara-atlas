"""One-shot ECS trial monitor; records host memory and health during inference."""
import json
import os
from pathlib import Path
import subprocess
import time
import urllib.request

ROOT = Path(__file__).resolve().parents[2]


def snapshot():
    memory = {}
    for line in Path('/proc/meminfo').read_text().splitlines():
        key, value = line.split(':', 1)
        if key in ['MemAvailable','SwapTotal','SwapFree']:
            memory[key+'KiB'] = int(value.split()[0])
    vm = dict(line.split() for line in Path('/proc/vmstat').read_text().splitlines())
    started = time.monotonic()
    try:
        with urllib.request.urlopen('http://127.0.0.1:8788/api/health',timeout=3) as response:
            health = response.status == 200 and json.load(response).get('success') is True
    except Exception:
        health = False
    return dict(time=time.time(), **memory, swapInPages=int(vm['pswpin']),swapOutPages=int(vm['pswpout']),
        healthy=health, healthSeconds=time.monotonic()-started)


def main():
    output = ROOT/'outputs/server-trial-2threads'
    output.mkdir(parents=True,exist_ok=True)
    baseline = snapshot()
    environment = dict(os.environ, OMP_NUM_THREADS='2', OPENBLAS_NUM_THREADS='1', MKL_NUM_THREADS='2')
    command = [str(ROOT/'env/bin/python'),str(ROOT/'scripts/vocal-detect/try_panns.py'),
        str(ROOT/'outputs/panns-server-transfer/sample.m4a'),'--stream','--threads','2','--output',str(output/'report.json')]
    with (output/'inference.log').open('w') as log:
        started = time.monotonic()
        process = subprocess.Popen(command,stdout=log,stderr=log,env=environment)
        samples = [baseline]
        while process.poll() is None:
            samples.append(snapshot())
            (output/'monitor.json').write_text(json.dumps(samples,indent=2))
            if time.monotonic()-started>570:
                process.terminate()
                try:
                    process.wait(timeout=10)
                except subprocess.TimeoutExpired:
                    process.kill()
                break
            time.sleep(1)
        code = process.wait()
    samples.append(snapshot())
    (output/'monitor.json').write_text(json.dumps(samples,indent=2))
    summary = dict(exitCode=code,wallSeconds=time.monotonic()-started, baseline=baseline,after=samples[-1],
        minAvailableMiB=min(s['MemAvailableKiB'] for s in samples)/1024,
        maxSwapUsedMiB=max((s['SwapTotalKiB']-s['SwapFreeKiB'])/1024 for s in samples),
        healthFailures=sum(not s['healthy'] for s in samples),maxHealthSeconds=max(s['healthSeconds'] for s in samples),
        swapInPagesDelta=samples[-1]['swapInPages']-baseline['swapInPages'],swapOutPagesDelta=samples[-1]['swapOutPages']-baseline['swapOutPages'])
    (output/'summary.json').write_text(json.dumps(summary,indent=2))
    print(json.dumps(summary,indent=2),flush=True)
    raise SystemExit(code)


if __name__ == '__main__':
    main()
