"""Current user-selected PANNs decision policy, independent of experiments."""
import json
import math
from pathlib import Path

POLICY = json.loads(Path(__file__).with_name('panns-policy.json').read_text(encoding='utf-8'))


def predict(mean, coverage):
    if mean is None or not math.isfinite(mean):
        return 'review'
    if mean <= POLICY['offThreshold']:
        return 'off'
    if mean >= POLICY['onThreshold']:
        return 'on'
    if mean >= POLICY['reviewOnMeanThreshold'] and coverage is not None and math.isfinite(coverage) and coverage > POLICY['reviewOnCoverageThreshold']:
        return 'on'
    return 'review'
