"""Transport, concurrency and classification checks; no live writes or model needed."""
import copy
import contextlib
import gzip
import io
import json
import subprocess
from pathlib import Path
import tempfile
import threading
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from unittest.mock import Mock, patch
from types import SimpleNamespace

from local_upload import Api, ApiError, METHOD, Model, atomic, audio_directory, build_upload, canonical_url, detect, download, eligible, infer_with_guard, near_boundary, public_audio, read_rows, resolve_threads, resolve_workers, run_download, run_lock, upload, valid_result
from panns_policy import predict


def fixture():
    video = {'id': 'v1', 'url': 'https://www.bilibili.com/video/BV123/?p=2', 'title': 'test', 'tagIds': ['vocal-unmarked', 'custom', 'uploader-123']}
    state = {'version': 'one', 'data': {'videos': [video], 'tags': [], 'tracks': [], 'versions': []}}
    row = {'videoId': video['id'], 'url': video['url'], 'expectedTags': sorted(video['tagIds']), 'method': METHOD,
           'status': 'done', 'result': {'mean': .04, 'coverage': .8}, 'label': 'on'}
    return state, row


class LocalTests(unittest.TestCase):
    def test_resources_without_vocal_tags_detect_upload_and_cleanup(self):
        state, _ = fixture()
        state['data']['videos'][0]['tagIds'] = ['pending-review', 'uploader-123', 'custom']
        self.assertTrue(eligible(state['data']['videos'][0]))
        self.assertTrue(eligible({**state['data']['videos'][0], 'tagIds': []}))
        for marker in ('on', 'off', 'vocal-pending-confirmation', 'resource-unavailable'):
            self.assertFalse(eligible({**state['data']['videos'][0], 'tagIds': [marker]}))
        args = SimpleNamespace(ids=None, command='detect', limit=1, device='cpu', threads=12, workers=1, retry_errors=False, cookies=None)
        api = SimpleNamespace(site='https://fixture.example', library=Mock(side_effect=lambda: copy.deepcopy(state)),
                              request=Mock(side_effect=lambda route, method, body: {'version': 'two', 'data': body['data']}))
        with tempfile.TemporaryDirectory() as folder:
            out = Path(folder)
            _, previous = fixture()
            atomic(out / 'results.json', {'site': api.site, 'rows': [previous]})
            def fake_download(video, directory, cookies, stop=None):
                directory.mkdir(parents=True, exist_ok=True)
                media = directory / 'source.m4a'
                media.write_bytes(b'test audio')
                return media, {'duration': 30}
            with patch('local_upload.download', side_effect=fake_download), patch('local_upload.Model') as model:
                model.return_value.infer.return_value = {'mean': .04, 'coverage': .8, 'durationSeconds': 30}
                detect(api, out, args)
                model.return_value.infer.assert_called_once()
            rows = read_rows(out, api.site)
            self.assertEqual(rows[0]['expectedTags'], ['custom', 'pending-review', 'uploader-123'])
            media = audio_directory(out, rows[0]) / 'source.m4a'
            self.assertTrue(media.exists())
            upload(api, out)
            body = api.request.call_args.args[2]
            self.assertEqual(set(body['data']['videos'][0]['tagIds']), {'pending-review', 'uploader-123', 'custom', 'on'})
            self.assertFalse(media.exists())

    def test_cancelled_download_is_terminated_and_old_metadata_cache_is_recomputed(self):
        stop = threading.Event()
        stop.set()
        child = Mock()
        child.poll.return_value = None
        with patch('local_upload.subprocess.Popen', return_value=child):
            with self.assertRaises(RuntimeError):
                run_download(['test-downloader'], io.StringIO(), stop)
        child.kill.assert_called_once()
        child.wait.assert_called_once()
        state, row = fixture()
        state['data']['videos'][0]['tagIds'].append('pending-review')
        row['expectedTags'].append('pending-review')
        row.update(label='review', result={'mean': None, 'coverage': 0}, reviewReason='和声、时长或音频不完整，需试听')
        row['method'] = {**METHOD, 'reviewPolicy': 'server-source-metadata-v1'}
        args = SimpleNamespace(ids=None, command='detect', limit=1, device='cpu', threads=12, workers=1, retry_errors=False, cookies=None)
        with tempfile.TemporaryDirectory() as folder:
            out = Path(folder)
            atomic(out / 'results.json', {'site': 'https://fixture.example', 'rows': [row]})
            api = SimpleNamespace(site='https://fixture.example', library=lambda: copy.deepcopy(state))
            with patch('local_upload.download', return_value=(out / 'source.m4a', {'duration': 30, 'description': '和声'})), patch('local_upload.Model') as model:
                model.return_value.infer.return_value = {'mean': .04, 'coverage': .8, 'durationSeconds': 30}
                detect(api, out, args)
                model.return_value.infer.assert_called_once()
            self.assertEqual(read_rows(out, api.site)[0]['label'], 'on')

    def test_downloads_continue_while_single_model_is_computing(self):
        state, _ = fixture()
        state['data']['videos'].append({**state['data']['videos'][0], 'id': 'v2', 'url': 'https://www.bilibili.com/video/BV456/'})
        inference_started, second_downloaded = threading.Event(), threading.Event()
        class FakeModel:
            def __init__(self, out, device, threads):
                self.out, self.device, self.threads = out, device, threads
            def infer(self, source):
                if source.name == 'v1':
                    inference_started.set()
                    if not second_downloaded.wait(5):
                        raise RuntimeError('Download did not overlap inference')
                return {'mean': .04, 'coverage': .4, 'durationSeconds': 30}
            def close(self):
                pass
        def fake_download(video, directory, cookies, stop=None):
            if video['id'] == 'v2':
                if not inference_started.wait(5):
                    raise RuntimeError('Inference was blocked by another download')
                second_downloaded.set()
            return directory / video['id'], {'duration': 30}
        with tempfile.TemporaryDirectory() as folder:
            out = Path(folder)
            args = SimpleNamespace(ids=None, command='detect', limit=2, device='cpu', threads=12, workers=1, downloads=2, prefetch=2, retry_errors=False, cookies=None)
            api = SimpleNamespace(site='https://fixture.example', library=lambda: copy.deepcopy(state))
            with patch('local_upload.Model', FakeModel), patch('local_upload.download', side_effect=fake_download):
                detect(api, out, args)
            self.assertTrue(second_downloaded.is_set())
            self.assertTrue(all(r['status'] == 'done' for r in read_rows(out, api.site)))

    def test_parallel_songs_have_independent_models_and_saved_results(self):
        state, _ = fixture()
        state['data']['videos'].append({**state['data']['videos'][0], 'id': 'v2', 'url': 'https://www.bilibili.com/video/BV456/', 'tagIds': ['vocal-unmarked', 'pending-review']})
        barrier = threading.Barrier(2)
        instances = []
        class FakeModel:
            def __init__(self, out, device, threads):
                self.out, self.device, self.threads = out, device, threads
                instances.append(self)
            def infer(self, source):
                barrier.wait(timeout=5)
                return {'mean': .04 if source.name == 'v1' else .001, 'coverage': .4, 'durationSeconds': 30}
            def close(self):
                pass
        def fake_download(video, directory, cookies, stop=None):
            return directory / video['id'], {'duration': 30, 'description': '有on vocal,off vocal和ハモリ和声三种版本'}
        with tempfile.TemporaryDirectory() as folder:
            out = Path(folder)
            args = SimpleNamespace(ids=None, command='detect', limit=2, device='cpu', threads=12, workers=2, retry_errors=False, cookies=None)
            api = SimpleNamespace(site='https://fixture.example', library=lambda: copy.deepcopy(state))
            with (
                patch('local_upload.available_cpus', return_value=12),
                patch('local_upload.resolve_workers', return_value=2),
                patch('local_upload.Model', FakeModel),
                patch('local_upload.download', side_effect=fake_download),
            ):
                with contextlib.redirect_stdout(io.StringIO()) as output:
                    detect(api, out, args)
            self.assertNotIn('已检测', output.getvalue())
            rows = {r['videoId']: r for r in read_rows(out, api.site)}
            self.assertEqual(rows['v1']['label'], 'on')
            self.assertEqual(rows['v2']['label'], 'off')
            self.assertIn('pending-review', rows['v2']['expectedTags'])
            self.assertEqual(len(instances), 2)
            self.assertTrue(all(model.threads == 6 for model in instances))
            self.assertNotEqual(instances[0].out, instances[1].out)

    def test_model_progress_is_silent_and_memory_caps_parallelism(self):
        result = {'type': 'result', 'audio': 'audio.m4a', 'mean': .04, 'coverage': .4}
        model = Model(Path('.'), 'cpu', 6)
        model.child = SimpleNamespace(stdin=io.StringIO(), stdout=io.StringIO(
            'PANNSEVENT ' + json.dumps({'type': 'progress', 'audio': 'audio.m4a', 'seconds': 10}) + '\nPANNSEVENT ' + json.dumps(result) + '\n'))
        with contextlib.redirect_stdout(io.StringIO()) as output:
            self.assertEqual(model.infer(Path('audio.m4a')), result)
        self.assertEqual(output.getvalue(), '')
        self.assertEqual(resolve_workers(0, 12, 16 * 1024**3), 1)
        self.assertEqual(resolve_workers(2, 12, 16 * 1024**3), 2)
        self.assertEqual(resolve_workers(4, 12, 6 * 1024**3), 1)
        self.assertEqual(resolve_workers(4, 1, 16 * 1024**3), 1)

    def prepare_cached_audio(self, out, row, site='https://fixture.example'):
        directory = audio_directory(out, row)
        directory.mkdir(parents=True)
        media = directory / 'source.m4a'
        media.write_bytes(b'test audio')
        (directory / 'source.info.json').write_text('{}')
        (directory / 'result.json').write_text('{}')
        (directory / 'download.log').write_text('saved evidence')
        atomic(out / 'results.json', {'site': site, 'rows': [row]})
        return media

    def test_audio_deleted_only_after_confirmed_on_off_or_review_upload(self):
        for mean in (.04, .001, .02, None):
            with self.subTest(mean=mean), tempfile.TemporaryDirectory() as folder:
                out = Path(folder)
                state, row = fixture()
                row['result'].update(mean=mean, coverage=.4)
                if mean is None:
                    row['reviewReason'] = '需试听'
                media = self.prepare_cached_audio(out, row)
                outside = out / 'keep.m4a'
                outside.write_bytes(b'unrelated audio')
                row['result']['audio'] = str(outside)
                atomic(out / 'results.json', {'site': 'https://fixture.example', 'rows': [row]})
                def save(route, method, body):
                    self.assertTrue(media.exists(), 'Must keep audio until upload acknowledges success')
                    return {'version': 'two', 'data': body['data']}
                api = SimpleNamespace(site='https://fixture.example', library=Mock(side_effect=lambda: copy.deepcopy(state)), request=Mock(side_effect=save))
                upload(api, out, True)
                self.assertTrue(media.exists())
                api.request.assert_not_called()
                upload(api, out)
                self.assertFalse(media.exists())
                self.assertTrue(outside.exists())
                for name in ('source.info.json', 'result.json', 'download.log'):
                    self.assertTrue((media.parent / name).exists())
                self.assertTrue((out / 'results.json').exists())
                receipt = json.loads((out / 'upload-receipt.json').read_text(encoding='utf-8'))
                self.assertEqual(receipt['cleanup'][0]['removed'], ['source.m4a'])

    def test_detection_error_and_edited_resources_retain_audio(self):
        for mode in ('error', 'legacy-error', 'edited'):
            with self.subTest(mode=mode), tempfile.TemporaryDirectory() as folder:
                out = Path(folder)
                state, row = fixture()
                if mode == 'error':
                    row.update(status='error', error='download failed')
                elif mode == 'legacy-error':
                    row['error'] = 'result file write failed'
                else:
                    state['data']['videos'][0]['tagIds'] = ['off']
                media = self.prepare_cached_audio(out, row)
                api = SimpleNamespace(site='https://fixture.example', library=Mock(return_value=state),
                                      request=Mock(side_effect=lambda route, method, body: {'version': 'two', 'data': body['data']}))
                upload(api, out)
                self.assertTrue(media.exists())

    def test_upload_failure_or_unconfirmed_response_retain_audio(self):
        for failure in (ApiError(401, 'login required'), TimeoutError('response lost'), None):
            with self.subTest(failure=failure), tempfile.TemporaryDirectory() as folder:
                out = Path(folder)
                state, row = fixture()
                media = self.prepare_cached_audio(out, row)
                request = Mock(side_effect=failure) if failure else Mock(return_value=copy.deepcopy(state))
                api = SimpleNamespace(site='https://fixture.example', library=Mock(return_value=copy.deepcopy(state)), request=request)
                if failure:
                    with self.assertRaises(type(failure)):
                        upload(api, out)
                else:
                    upload(api, out)
                self.assertTrue(media.exists())

    def test_confirmed_existing_label_cleans_after_lost_upload_response(self):
        with tempfile.TemporaryDirectory() as folder:
            out = Path(folder)
            state, row = fixture()
            media = self.prepare_cached_audio(out, row)
            build_upload(state, [row])
            api = SimpleNamespace(site='https://fixture.example', library=Mock(return_value=state), request=Mock())
            upload(api, out)
            api.request.assert_not_called()
            self.assertFalse(media.exists())

    def test_old_url_and_linked_directory_are_not_cleaned(self):
        with tempfile.TemporaryDirectory() as folder:
            out = Path(folder)
            state, row = fixture()
            old = {**copy.deepcopy(row), 'url': 'https://www.bilibili.com/video/BVold/'}
            old_media = self.prepare_cached_audio(out, old)
            media = self.prepare_cached_audio(out, row)
            atomic(out / 'results.json', {'site': 'https://fixture.example', 'rows': [old, row]})
            build_upload(state, [row])
            api = SimpleNamespace(site='https://fixture.example', library=Mock(return_value=state), request=Mock())
            if hasattr(Path, 'is_junction'):
                with patch.object(Path, 'is_junction', return_value=True):
                    upload(api, out)
                self.assertTrue(media.exists())
            upload(api, out)
            self.assertFalse(media.exists())
            self.assertTrue(old_media.exists())

    def test_audio_cleanup_failure_does_not_fail_saved_upload(self):
        with tempfile.TemporaryDirectory() as folder:
            out = Path(folder)
            state, row = fixture()
            media = self.prepare_cached_audio(out, row)
            api = SimpleNamespace(site='https://fixture.example', library=Mock(return_value=state),
                                  request=Mock(side_effect=lambda route, method, body: {'version': 'two', 'data': body['data']}))
            with patch.object(Path, 'unlink', side_effect=PermissionError('audio in use')):
                upload(api, out)
            self.assertTrue(media.exists())
            receipt = json.loads((out / 'upload-receipt.json').read_text(encoding='utf-8'))
            self.assertIn('error', receipt['cleanup'][0])

    def test_thread_selection_respects_available_cpus(self):
        self.assertEqual(resolve_threads(0, 32), 12)
        self.assertEqual(resolve_threads(0, 8), 4)
        self.assertEqual(resolve_threads(0, 1), 1)
        self.assertEqual(resolve_threads(12, 4), 4)
        self.assertEqual(resolve_threads(1, 32), 1)

    def test_multicore_borderline_uses_single_thread_result(self):
        parallel = {'mean': .004000001, 'coverage': .1, 'durationSeconds': 30}
        single = {'mean': .003999999, 'coverage': .1, 'durationSeconds': 30}
        model = SimpleNamespace(device='cpu', threads=8, infer=Mock(return_value=parallel))
        with tempfile.TemporaryDirectory() as folder, patch('local_upload.Model') as baseline:
            baseline.return_value.infer.return_value = single
            result = infer_with_guard(model, Path('audio.m4a'), Path(folder))
            self.assertTrue(result['singleThreadFallback'])
            self.assertEqual(predict(result['mean'], result['coverage']), 'off')
            self.assertEqual(baseline.call_args.args[1:], ('cpu', 1))
            baseline.return_value.close.assert_called_once()
        self.assertTrue(near_boundary({'mean': .02, 'coverage': .600000001}))
        self.assertFalse(near_boundary({'mean': .02, 'coverage': .4}))
        self.assertFalse(near_boundary({'mean': None, 'coverage': 0}))

    def test_labels_and_boundaries(self):
        self.assertEqual(predict(.004, 0), 'off')
        self.assertEqual(predict(.03, 0), 'on')
        self.assertEqual(predict(.01, .6), 'review')
        self.assertEqual(predict(.01, .60001), 'on')
        self.assertFalse(valid_result({'mean': float('nan'), 'coverage': .5}))
        self.assertFalse(valid_result({'mean': True, 'coverage': .5}))

    def test_eligibility_and_parts(self):
        state, _ = fixture()
        video = state['data']['videos'][0]
        self.assertTrue(eligible(video))
        self.assertTrue(canonical_url(video['url']).endswith('?p=2'))
        for url in ['https://evil.test/video/BV123', 'https://www.bilibili.com/video/BV123/?p=0', 'file:///video/BV123']:
            self.assertIsNone(canonical_url(url))
        self.assertTrue(eligible({**video, 'tagIds': ['vocal-unmarked', 'pending-review']}))
        for extra in [{'available': False}, {'resourceCheck': {'status': 'unavailable'}}]:
            self.assertFalse(eligible({**video, **extra}))

    def test_preservation_idempotency_and_edits(self):
        state, row = fixture()
        self.assertEqual(build_upload(state, [row])[0]['outcome'], 'upload')
        self.assertEqual(set(state['data']['videos'][0]['tagIds']), {'on', 'custom', 'uploader-123'})
        self.assertEqual(build_upload(state, [row])[0]['outcome'], 'already-present')
        for change in [{'url': 'https://www.bilibili.com/video/BV456/'}, {'tagIds': ['off']}, {'available': False}]:
            current, _ = fixture()
            current['data']['videos'][0].update(change)
            original = copy.deepcopy(current)
            self.assertEqual(build_upload(current, [row])[0]['outcome'], 'skipped-edited')
            self.assertEqual(current, original)

    def test_error_and_model_mismatch_never_upload(self):
        for change in [{'status': 'error'}, {'method': {}}, {'result': {'mean': float('inf'), 'coverage': 0}}]:
            state, row = fixture()
            self.assertEqual(build_upload(state, [{**row, **change}]), [])
        state, row = fixture()
        row['result']['mean'] = None
        self.assertEqual(build_upload(state, [row])[0]['label'], 'vocal-pending-confirmation')

    def test_lock(self):
        with tempfile.TemporaryDirectory() as folder:
            out = Path(folder)
            with run_lock(out):
                with self.assertRaises(RuntimeError):
                    with run_lock(out):
                        pass
            self.assertFalse((out / 'run.lock').exists())

    def test_http_conflict_recheck_preview_and_lost_response(self):
        state, row = fixture()
        state['data']['videos'][0]['note'] = 'x' * (1024 * 1024)
        requests = []
        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass

            def reply(self, status, value):
                self.send_response(status)
                self.send_header('Content-Type', 'application/json')
                self.send_header('Content-Encoding', 'gzip')
                self.end_headers()
                self.wfile.write(gzip.compress(json.dumps(value).encode()))

            def do_GET(self):
                self.reply(200, state)

            def do_PUT(self):
                assert self.headers['Content-Encoding'] == 'gzip'
                body = json.loads(gzip.decompress(self.rfile.read(int(self.headers['Content-Length']))))
                requests.append(body)
                if len(requests) == 1:
                    state['version'] = 'two'
                    state['data']['videos'][0]['title'] = 'concurrent edit'
                    return self.reply(409, {'message': 'conflict'})
                if self.headers.get('Authorization') != 'Bearer test-session':
                    return self.reply(401, {'message': 'login required'})
                if body['expectedVersion'] != state['version']:
                    return self.reply(409, {'message': 'conflict'})
                state.update(data=body['data'], version='three')
                self.reply(200, state)
        server = ThreadingHTTPServer(('127.0.0.1', 0), Handler)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            api = Api(f'http://127.0.0.1:{server.server_port}')
            api.token = 'test-session'
            with tempfile.TemporaryDirectory() as folder:
                out = Path(folder)
                media = self.prepare_cached_audio(out, row, api.site)
                upload(api, out, True)
                self.assertEqual(requests, [])
                self.assertTrue(media.exists())
                with patch('local_upload.time.sleep'):
                    upload(api, out)
                self.assertEqual(len(requests), 2)
                self.assertFalse(media.exists())
                self.assertEqual(state['data']['videos'][0]['title'], 'concurrent edit')
                upload(api, out)
                self.assertEqual(len(requests), 2)
                with self.assertRaises(ValueError):
                    upload(Api('https://another.example'), out)
        finally:
            server.shutdown()
            server.server_close()
            thread.join()

    def test_credentials_require_secure_transport(self):
        with self.assertRaises(ValueError):
            Api('http://nicokara-atlas.com')
        with self.assertRaises(ValueError):
            Api('https://user:pass@example.com')

    def test_download_extractor_failures_use_public_audio(self):
        for reason in ('HTTP Error 412', 'No video formats found', 'Requested format is not available'):
            with self.subTest(reason=reason), tempfile.TemporaryDirectory() as folder:
                directory = Path(folder)
                def run(args, log, stop):
                    if '--load-info-json' not in args:
                        log.write('ERROR: ' + reason)
                        raise subprocess.CalledProcessError(1, args)
                    source = directory / 'source.m4a'
                    source.write_bytes(b'audio')
                    (directory / 'download-path.txt').write_text(str(source), encoding='utf-8')
                    atomic(directory / 'source.info.json', {'duration': 30})
                url = 'https://www.bilibili.com/video/BV123/?p=2'
                with patch('local_upload.run_download', side_effect=run) as runner, patch('local_upload.public_audio', return_value={'formats': []}) as public:
                    source, info = download({'url': url}, directory)
                self.assertTrue(source.exists())
                self.assertEqual(info['duration'], 30)
                self.assertEqual(runner.call_count, 2)
                public.assert_called_once_with(url)

    def test_muxed_download_requires_audio_and_copies_without_encoding(self):
        for has_audio in (True, False):
            with self.subTest(has_audio=has_audio), tempfile.TemporaryDirectory() as folder:
                directory = Path(folder)
                def run(args, log, stop):
                    if '--load-info-json' in args:
                        source = directory / 'source.mp4'
                        source.write_bytes(b'video')
                        (directory / 'download-path.txt').write_text(str(source), encoding='utf-8')
                        atomic(directory / 'source.info.json', {'format_id': 'public-mp4', 'duration': 30})
                    elif '-map' in args:
                        self.assertIn('0:a:0', args)
                        self.assertEqual(args[args.index('-c:a') + 1], 'copy')
                        if not has_audio:
                            raise subprocess.CalledProcessError(1, args)
                        Path(args[-1]).write_bytes(b'audio')
                    else:
                        log.write('ERROR: No video formats found')
                        raise subprocess.CalledProcessError(1, args)
                with patch('local_upload.run_download', side_effect=run), patch('local_upload.public_audio', return_value={}):
                    if has_audio:
                        source, _ = download({'url': 'https://www.bilibili.com/video/BV123/'}, directory)
                        self.assertEqual(source.name, 'source.m4a')
                    else:
                        with self.assertRaisesRegex(RuntimeError, 'MP4'):
                            download({'url': 'https://www.bilibili.com/video/BV123/'}, directory)
                    self.assertTrue((directory / 'source.mp4').exists())

    def test_download_other_failures_keep_specific_reason(self):
        with tempfile.TemporaryDirectory() as folder:
            def run(args, log, stop):
                log.write('ERROR: video unavailable')
                raise subprocess.CalledProcessError(1, args)
            with patch('local_upload.run_download', side_effect=run), patch('local_upload.public_audio') as public:
                with self.assertRaisesRegex(RuntimeError, 'ERROR: video unavailable'):
                    download({'url': 'https://www.bilibili.com/video/BV123/'}, Path(folder))
                public.assert_not_called()

    def test_download_failure_does_not_stop_next_song(self):
        state, _ = fixture()
        state['data']['videos'].append({**state['data']['videos'][0], 'id': 'v2'})
        api = SimpleNamespace(site='https://fixture.example', library=lambda: copy.deepcopy(state))
        args = SimpleNamespace(ids=None, command='detect', limit=0, device='cpu', threads=1, retry_errors=True, cookies=None, downloads=1)
        with tempfile.TemporaryDirectory() as folder:
            out = Path(folder)
            with patch('local_upload.download', side_effect=[RuntimeError('未取得公开音频'), (out / 'source.m4a', {'duration': 5})]), patch('local_upload.Model') as model:
                detect(api, out, args)
                model.assert_not_called()
            rows = {r['videoId']: r for r in read_rows(out, api.site)}
            self.assertEqual(rows['v1']['status'], 'error')
            self.assertEqual(rows['v2']['status'], 'done')

    def test_public_audio_null_formats_are_a_recoverable_failure(self):
        video = {'code': 0, 'data': {'pages': [{'page': 1, 'cid': 7}]}}
        for dash in (None, {'audio': None}, {'audio': []}):
            with self.subTest(dash=dash):
                play = {'code': 0, 'data': {'dash': dash, 'timelength': 30000}}
                responses = [io.BytesIO(json.dumps(v).encode()) for v in (video, play, {'code': 0, 'data': {'format': 'mp4', 'durl': []}})]
                with patch('local_upload.urllib.request.urlopen', side_effect=responses):
                    with self.assertRaisesRegex(RuntimeError, '未取得公开音频'):
                        public_audio('https://www.bilibili.com/video/BV123/')

    def test_public_audio_muxed_mp4_fallback_keeps_cid(self):
        video = {'code': 0, 'data': {'title': 'test', 'pages': [{'page': 4, 'cid': 77, 'duration': 213}]}}
        dash = {'code': 0, 'data': {'dash': {'audio': None}}}
        for media, count, format_name, succeeds in [
            ('https://cdn.bilivideo.com/video.mp4', 1, 'mp4', True),
            ('https://evil.test/video.mp4', 1, 'mp4', False),
            ('https://cdn.bilivideo.com/video.mp4', 2, 'mp4', False),
            ('https://cdn.bilivideo.com/video.flv', 1, 'flv', False),
        ]:
            muxed = {'code': 0, 'data': {'format': format_name, 'durl': [{'url': media}] * count}}
            responses = [io.BytesIO(json.dumps(v).encode()) for v in (video, dash, muxed)]
            with self.subTest(media=media, count=count, format=format_name), patch('local_upload.urllib.request.urlopen', side_effect=responses) as fetch:
                if succeeds:
                    result = public_audio('https://www.bilibili.com/video/BV123/?p=4')
                    self.assertEqual(result['formats'][0]['ext'], 'mp4')
                    self.assertEqual(result['duration'], 213)
                    self.assertIn('cid=77', fetch.call_args[0][0].full_url)
                    self.assertIn('fnval=0', fetch.call_args[0][0].full_url)
                else:
                    with self.assertRaises(RuntimeError):
                        public_audio('https://www.bilibili.com/video/BV123/?p=4')

    def test_public_audio_fallback_keeps_part_and_filters_hosts(self):
        video = {'code': 0, 'data': {'bvid': 'BV123', 'title': 'title', 'pages': [{'page': 2, 'cid': 7, 'duration': 30}]}}
        play = {'code': 0, 'data': {'dash': {'audio': [
            {'id': 1, 'baseUrl': 'https://evil.test/audio'},
            {'id': 2, 'baseUrl': 'https://example.bilivideo.com/audio'},
        ]}}}
        responses = [io.BytesIO(json.dumps(v).encode()) for v in (video, play)]
        with patch('local_upload.urllib.request.urlopen', side_effect=responses) as fetch:
            result = public_audio('https://www.bilibili.com/video/BV123/?p=2')
        self.assertEqual(len(result['formats']), 1)
        self.assertEqual(result['id'], 'BV123_2')
        self.assertIn('cid=7', fetch.call_args[0][0].full_url)

    def test_detect_resume_errors_and_review(self):
        state, _ = fixture()
        api = SimpleNamespace(site='https://fixture.example', library=lambda: copy.deepcopy(state))
        args = SimpleNamespace(ids=None, command='detect', limit=1, device='cpu', threads=2, retry_errors=False, cookies=None)
        with tempfile.TemporaryDirectory() as folder:
            out = Path(folder)
            with patch('local_upload.download', return_value=(out / 'source.m4a', {'duration': 30})), patch('local_upload.Model') as model:
                model.return_value.infer.return_value = {'mean': .04, 'coverage': .8, 'durationSeconds': 30}
                detect(api, out, args)
                self.assertEqual(read_rows(out, api.site)[0]['label'], 'on')
                detect(api, out, args)
                self.assertEqual(model.return_value.infer.call_count, 1)
            args.retry_errors = True
            (out / 'results.json').unlink()
            with patch('local_upload.download', side_effect=RuntimeError('download failed')), patch('local_upload.Model'):
                detect(api, out, args)
            self.assertEqual(read_rows(out, api.site)[0]['status'], 'error')
            self.assertEqual(build_upload(copy.deepcopy(state), read_rows(out, api.site)), [])
            with patch('local_upload.download', return_value=(out / 'source.m4a', {'duration': 5})), patch('local_upload.Model') as model:
                detect(api, out, args)
                model.return_value.infer.assert_not_called()
            self.assertEqual(read_rows(out, api.site)[0]['label'], 'review')


if __name__ == '__main__':
    unittest.main()
