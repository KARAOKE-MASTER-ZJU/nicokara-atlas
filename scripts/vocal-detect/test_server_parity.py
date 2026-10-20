"""Compare Python decisions against actual server JavaScript, without DB access."""
import json
from pathlib import Path
import random
import subprocess
import unittest

from local_upload import METHOD, ROOT, harmony, needs_review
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
        # Load the actual server function bodies. No copied threshold logic,
        # dependencies, database or request handlers are executed by this test.
        script = r"""
import fs from 'node:fs';
const input=JSON.parse(fs.readFileSync(0,'utf8'));
const jobs=fs.readFileSync('server/vocal/vocal-jobs.mjs','utf8');
const worker=fs.readFileSync('server/vocal-worker.mjs','utf8');
const vocalPolicy=JSON.parse(fs.readFileSync('scripts/vocal-detect/panns-policy.json','utf8'));
const classifier=jobs.slice(jobs.indexOf('export function classifyVocal('),jobs.indexOf('export function vocalEligible(')).replace('export ','');
const harmonyCode=worker.slice(worker.indexOf('function harmony('),worker.indexOf('async function prepareAudio('));
const review=worker.match(/needsReview:(.*)};/)[1];
const classify=eval('('+classifier+')');
const harmony=eval('('+harmonyCode+')');
const needsReview=new Function('info','harmony','return '+review);
process.stdout.write(JSON.stringify({labels:input.scores.map(([m,c])=>classify(m,c)),
  harmony:input.texts.map(t=>harmony(t)),review:input.infos.map(i=>needsReview({...i,title:'',description:''},harmony))}));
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

    def test_both_use_same_inference_script_and_verified_weights(self):
        worker = (ROOT / 'server/vocal-worker.mjs').read_text(encoding='utf-8')
        client = Path(__file__).with_name('local_upload.py').read_text(encoding='utf-8')
        inference = Path(__file__).with_name('try_panns.py').read_text(encoding='utf-8')
        self.assertIn("scripts/vocal-detect/try_panns.py", worker)
        self.assertIn("with_name('try_panns.py')", client)
        self.assertIn("'--stdin','--events','--stream','--threads','1'", worker)
        self.assertIn('70539c43c18b6a289b3199c503a82c5a', inference)
        self.assertEqual(METHOD['sampleRate'], 32000)
        self.assertEqual(METHOD['chunkSeconds'], 10)


if __name__ == '__main__':
    unittest.main()
