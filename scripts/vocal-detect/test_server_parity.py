"""Compare Python decisions against actual server JavaScript, without DB access."""
import json
import random
import subprocess
import unittest

from local_upload import ROOT, harmony, needs_review
from panns_policy import predict


class ServerParity(unittest.TestCase):
    def test_decisions_and_duration_against_production_functions(self):
        rng = random.Random(20261021)
        means = [None, 0, .004 - 1e-12, .004, .004 + 1e-12, .01 - 1e-12,
                 .01, .01 + 1e-12, .03 - 1e-12, .03, .03 + 1e-12, 1]
        coverages = [0, .6 - 1e-12, .6, .6 + 1e-12, 1]
        scores = [[m, c] for m in means for c in coverages]
        scores += [[rng.random() * .05, rng.random()] for _ in range(10000)]
        texts = ['', '和声', '和聲', '无和声', '無和聲', '没有和声', '不带和声',
                 'ハモリ', 'ハモリなし', 'コーラス無し', 'with chorus', 'without chorus',
                 'backing vocals', 'no backing vocals', 'with harmony', 'no harmony',
                 'with harmonies', 'WITH CHORUS', 'カラオケ', '纯伴奏']
        infos = [{'title': title, 'description': description, 'duration': duration}
                 for title in texts for description in ['', '和声', 'without chorus']
                 for duration in [None, 0, 9.99, 10, 720, 720.01]]
        # Exercise the compiled production policy without DB or subprocess setup.
        script = r"""
import fs from 'node:fs';
import {classifyVocal, harmony, needsReviewDuration} from './apps/server/dist/modules/vocal/classification.js';
const input=JSON.parse(fs.readFileSync(0,'utf8'));
process.stdout.write(JSON.stringify({labels:input.scores.map(([m,c])=>classifyVocal(m,c)),
  harmony:input.texts.map(t=>harmony(t)),review:input.infos.map(i=>needsReviewDuration(i.duration))}));
"""
        result = subprocess.run(['node', '--input-type=module', '-e', script], cwd=ROOT,
                                input=json.dumps({'scores': scores, 'texts': texts, 'infos': infos}),
                                text=True, encoding='utf-8', capture_output=True, check=True)
        server = json.loads(result.stdout)
        self.assertEqual(server['labels'], [predict(*score) for score in scores])
        self.assertEqual(server['harmony'], [harmony(text) for text in texts])
        self.assertEqual(server['review'], [needs_review(info) for info in infos])
        print(f'Parity OK: {len(scores)} decisions, {len(infos)} duration cases; metadata harmony does not bypass local inference')

    def test_unmarked_audio_always_runs_model_despite_harmony_metadata(self):
        for text in ('和声', 'ハモリ', 'コーラス', 'with chorus', '有on vocal,off vocal和ハモリ和声三种版本'):
            self.assertFalse(needs_review({'title': text, 'description': text, 'duration': 275}))

if __name__ == '__main__':
    unittest.main()
