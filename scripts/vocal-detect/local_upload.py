"""Local PANNs detection and authenticated Atlas label upload (no audio upload)."""
import argparse
from concurrent.futures import ThreadPoolExecutor, wait, FIRST_COMPLETED
from collections import deque
import getpass
import gzip
import hashlib
import json
import math
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from contextlib import contextmanager

from panns_policy import predict

ROOT = Path(__file__).resolve().parents[2]
POLICY = json.loads(Path(__file__).with_name('panns-policy.json').read_text(encoding='utf-8'))
METHOD = {'model': 'Cnn14_DecisionLevelMax_mAP=0.385', 'stream': True,
          'sampleRate': 32000, 'chunkSeconds': 10, 'policy': POLICY,
          'reviewPolicy': 'unmarked-audio-v2'}
VOCAL = {'on', 'off', 'vocal-unmarked', 'vocal-pending-confirmation'}
NAMES = {'on': 'On Vocal', 'off': 'Off Vocal', 'vocal-pending-confirmation': 'Vocal待确认'}


def available_cpus():
    """Respect process affinity; do not count host CPUs outside our allocation."""
    logical = os.cpu_count() or 1
    if hasattr(os, 'sched_getaffinity'):
        try:
            logical = min(logical, len(os.sched_getaffinity(0)))
        except OSError:
            pass
    elif os.name == 'nt':
        import ctypes
        from ctypes import wintypes
        kernel = ctypes.WinDLL('kernel32', use_last_error=True)
        kernel.GetCurrentProcess.restype = wintypes.HANDLE
        mask, system = ctypes.c_size_t(), ctypes.c_size_t()
        affinity = kernel.GetProcessAffinityMask
        affinity.argtypes = [wintypes.HANDLE, ctypes.POINTER(ctypes.c_size_t), ctypes.POINTER(ctypes.c_size_t)]
        affinity.restype = wintypes.BOOL
        if affinity(kernel.GetCurrentProcess(), ctypes.byref(mask), ctypes.byref(system)):
            logical = min(logical, mask.value.bit_count() or 1)
    return max(1, logical)


def resolve_threads(requested, logical=None):
    logical = available_cpus() if logical is None else max(1, logical)
    return min(requested, logical) if requested > 0 else min(12, max(1, logical // 2))


def free_memory():
    if os.name != 'nt':
        return None
    import ctypes
    class Memory(ctypes.Structure):
        _fields_ = [('length', ctypes.c_uint32), ('load', ctypes.c_uint32)] + [
            (name, ctypes.c_uint64) for name in ('total', 'available', 'pageTotal', 'pageAvailable', 'virtualTotal', 'virtualAvailable', 'extended')]
    memory = Memory()
    memory.length = ctypes.sizeof(memory)
    return memory.available if ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(memory)) else None


def resolve_workers(requested, budget, memory=None):
    memory = free_memory() if memory is None else memory
    # Budget 2 GiB per model including occasional single-thread rechecks,
    # and keep 4 GiB outside the detection pool. Unknown memory stays serial.
    capacity = max(1, int((memory - 4 * 1024**3) // (2 * 1024**3))) if memory is not None else 1
    # Two-model whole-song measurements were slightly slower on the target
    # machine; overlap downloads by default, keep multi-model inference opt-in.
    wanted = requested if requested > 0 else 1
    return max(1, min(wanted, capacity, budget, 4))


def near_boundary(result):
    """Recheck borderline CPU predictions in the server's single-thread mode."""
    mean, coverage = result.get('mean'), result.get('coverage')
    if not valid_result(result) or mean is None:
        return False
    tolerance = 1e-6
    if any(abs(mean - POLICY[key]) <= tolerance for key in ('offThreshold', 'onThreshold', 'reviewOnMeanThreshold')):
        return True
    return (POLICY['reviewOnMeanThreshold'] - tolerance <= mean <= POLICY['onThreshold'] + tolerance
            and abs(coverage - POLICY['reviewOnCoverageThreshold']) <= tolerance)


def atomic(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    temp = path.with_suffix(path.suffix + '.tmp')
    temp.write_text(json.dumps(value, ensure_ascii=False, indent=2, allow_nan=False), encoding='utf-8')
    temp.replace(path)


def read_json(response):
    if response.headers.get('Content-Encoding', '').lower() == 'gzip':
        with gzip.GzipFile(fileobj=response) as decoded:
            return json.load(decoded)
    return json.load(response)


class ApiError(RuntimeError):
    def __init__(self, status, message):
        self.status = status
        super().__init__(f'HTTP {status}: {message}')


class Api:
    def __init__(self, site):
        url = urllib.parse.urlsplit(site)
        local = url.hostname in ('127.0.0.1', 'localhost', '::1')
        if url.scheme != 'https' and not (url.scheme == 'http' and local):
            raise ValueError('网站必须使用 HTTPS（本机测试允许 HTTP）')
        if not url.netloc or url.username or url.password or url.path not in ('', '/') or url.query or url.fragment:
            raise ValueError('请输入网站根地址，例如 https://nicokara-atlas.com')
        self.site = site.rstrip('/')
        self.token = None
        # Do not follow redirects carrying credentials or library write bodies.
        class NoRedirect(urllib.request.HTTPRedirectHandler):
            def redirect_request(self, req, fp, code, msg, headers, newurl):
                return None
        self.opener = urllib.request.build_opener(NoRedirect)

    def request(self, route, method='GET', body=None):
        headers = {'Accept': 'application/json', 'Accept-Encoding': 'gzip', 'User-Agent': 'Nicokara-Local-Vocal/1'}
        if self.token:
            headers['Authorization'] = 'Bearer ' + self.token
        data = None
        if body is not None:
            data = json.dumps(body, ensure_ascii=False, allow_nan=False).encode('utf-8')
            headers['Content-Type'] = 'application/json'
            if len(data) >= 1024 * 1024:
                data = gzip.compress(data)
                headers['Content-Encoding'] = 'gzip'
        request = urllib.request.Request(self.site + '/api/' + route, data=data, headers=headers, method=method)
        try:
            with self.opener.open(request, timeout=90) as response:
                return read_json(response)
        except urllib.error.HTTPError as error:
            try:
                message = read_json(error).get('message', error.reason)
            except (ValueError, AttributeError, OSError):
                message = error.reason
            raise ApiError(error.code, message) from None

    def library(self):
        state = self.request('library')
        if not isinstance(state.get('version'), str) or not all(isinstance(state.get('data', {}).get(k), list) for k in ('videos', 'tags', 'tracks', 'versions')):
            raise ValueError('曲库响应格式不兼容')
        return state

    def login(self, admin=False):
        name = input('管理员邮箱：' if admin else '网站用户名：').strip()
        password = getpass.getpass('网站密码（不显示、不保存）：')
        payload = {'email' if admin else 'username': name, 'password': password}
        session = self.request('admin/login' if admin else 'users/login', 'POST', payload)
        self.token = session['access_token']
        if session.get('must_change_password'):
            raise RuntimeError('请先在网站修改初始密码，再使用上传功能')


def canonical_url(value):
    try:
        url = urllib.parse.urlsplit(value)
        if url.scheme not in ('http', 'https') or url.hostname not in ('www.bilibili.com', 'bilibili.com') or url.username or url.password or url.port not in (None, 80, 443):
            return None
        if not re.fullmatch(r'/video/BV[0-9A-Za-z]+/?', url.path):
            return None
        part = urllib.parse.parse_qs(url.query, keep_blank_values=True).get('p', [None])[0]
        if part is not None and not re.fullmatch(r'[1-9][0-9]{0,4}', part):
            return None
        return 'https://www.bilibili.com' + url.path.rstrip('/') + '/' + ('?p=' + part if part else '')
    except (ValueError, TypeError):
        return None


def eligible(video):
    tags = set(video.get('tagIds', []))
    return (not tags.intersection({'on', 'off', 'vocal-pending-confirmation', 'resource-unavailable'})
            and video.get('available') is not False and video.get('resourceCheck', {}).get('status') != 'unavailable'
            and bool(canonical_url(video.get('url', ''))))


def harmony(text):
    text = re.sub(r'(?:无|無|没有|不带|不含)[和聲声]+|(?:ハモリ|コーラス)(?:なし|無し|無)|(?:no|without)\s+(?:backing\s+vocals?|chorus|harmony)', '', text, flags=re.I)
    return bool(re.search(r'和[声聲]|ハモリ|コーラス|backing\s+vocals?|with\s+(?:chorus|harmon(?:y|ies))', text, re.I))


def needs_review(info):
    duration = float(info.get('duration') or 0)
    return not 10 <= duration <= 720


def review_reason(info):
    duration = float(info.get('duration') or 0)
    if not 10 <= duration <= 720:
        return '源站时长不在 10–720 秒内，未运行模型'
    return ''


@contextmanager
def run_lock(out):
    out.mkdir(parents=True, exist_ok=True)
    path = out / 'run.lock'
    try:
        fd = os.open(path, os.O_CREAT | os.O_EXCL | os.O_WRONLY)
    except FileExistsError:
        raise RuntimeError('已有任务或遗留 run.lock。确认没有检测/上传进程后才可删除锁文件。') from None
    os.write(fd, str(os.getpid()).encode())
    os.close(fd)
    try:
        yield
    finally:
        path.unlink(missing_ok=True)


def run_download(args, log, stop=None):
    if stop is None:
        return subprocess.run(args, stdout=log, stderr=log, check=True, timeout=600)
    process = subprocess.Popen(args, stdout=log, stderr=log)
    started = time.monotonic()
    try:
        while process.poll() is None:
            if stop.wait(.2):
                raise RuntimeError('任务已停止，保留音频以便重试')
            if time.monotonic() - started > 600:
                raise subprocess.TimeoutExpired(args, 600)
        if process.returncode:
            raise subprocess.CalledProcessError(process.returncode, args)
    finally:
        if process.poll() is None:
            process.kill()
        process.wait()


def download_error(log_path):
    lines = log_path.read_text(encoding='utf-8', errors='replace').splitlines()
    errors = [line.strip() for line in lines if line.strip().startswith('ERROR:') and line.strip() != 'ERROR:']
    if not errors:
        errors = [line.strip() for line in lines if 'Got error:' in line]
    message = errors[-1] if errors else '下载器未返回可用音频，详见 download.log'
    return message.split('; please report this issue')[0][-500:]


def download(video, directory, cookies=None, stop=None):
    directory.mkdir(parents=True, exist_ok=True)
    source_pointer = directory / 'download-path.txt'
    if source_pointer.exists():
        source_pointer.unlink()
    args = [sys.executable, '-m', 'yt_dlp', '--ignore-config', '--no-playlist', '--write-info-json',
            '--socket-timeout', '25', '--retries', '1', '--fragment-retries', '1',
            '-f', 'bestaudio/best', '-o', str(directory / 'source.%(ext)s'),
            '--print-to-file', 'after_move:filepath', str(source_pointer)]
    if cookies:
        args += ['--cookies', str(Path(cookies).resolve())]
    log_path = directory / 'download.log'
    try:
        with log_path.open('w', encoding='utf-8') as log:
            run_download(args + ['--', canonical_url(video['url'])], log, stop)
    except subprocess.CalledProcessError:
        text = log_path.read_text(encoding='utf-8', errors='replace')
        if not any(reason in text for reason in ('HTTP Error 412', 'No video formats found', 'Requested format is not available')):
            raise RuntimeError(download_error(log_path)) from None
        # The extractor can return no formats while the public play API still
        # provides audio. This path retains part selection and uses only the
        # same public, domain-validated Bilibili media as the server fallback.
        if stop is not None and stop.is_set():
            raise RuntimeError('任务已停止，保留音频以便重试')
        info_path = directory / 'public-audio.json'
        try:
            atomic(info_path, public_audio(video['url']))
            with log_path.open('a', encoding='utf-8') as log:
                log.write('\nLOCAL FALLBACK: public Bilibili audio metadata\n')
                log.flush()
                run_download(args + ['--load-info-json', str(info_path)], log, stop)
        except subprocess.CalledProcessError:
            raise RuntimeError('公开音频回退下载失败：' + download_error(log_path)) from None
        except (OSError, ValueError, RuntimeError) as error:
            raise RuntimeError('公开音频回退失败：' + str(error)) from None
    source = Path(source_pointer.read_text(encoding='utf-8').strip().splitlines()[-1]).resolve()
    if source.parent != directory.resolve() or not source.is_file():
        raise ValueError('下载路径异常')
    info = json.loads((directory / 'source.info.json').read_text(encoding='utf-8'))
    if info.get('format_id') == 'public-mp4':
        import imageio_ffmpeg
        extracted = directory / 'source.m4a'
        try:
            with log_path.open('a', encoding='utf-8') as log:
                run_download([imageio_ffmpeg.get_ffmpeg_exe(), '-nostdin', '-v', 'error', '-y',
                              '-i', str(source), '-map', '0:a:0', '-vn', '-c:a', 'copy', str(extracted)], log, stop)
        except subprocess.CalledProcessError:
            raise RuntimeError('普通 MP4 未能提取音轨（可能没有音轨），已保留源文件，详见 download.log') from None
        source = extracted.resolve()
        source_pointer.write_text(str(source), encoding='utf-8')
    return source, info


def public_audio(url):
    canonical = canonical_url(url)
    parsed = urllib.parse.urlsplit(canonical)
    bvid = parsed.path.split('/')[2]
    page = int(urllib.parse.parse_qs(parsed.query).get('p', ['1'])[0])
    headers = {'User-Agent': 'Mozilla/5.0', 'Referer': 'https://www.bilibili.com/'}

    def read(endpoint, params):
        request = urllib.request.Request('https://api.bilibili.com' + endpoint + '?' + urllib.parse.urlencode(params), headers=headers)
        with urllib.request.urlopen(request, timeout=20) as response:
            body = json.load(response)
        if body.get('code') != 0 or not body.get('data') or body['data'].get('v_voucher'):
            raise RuntimeError('视频不可公开访问或需要验证，请提供源站 Cookie 或稍后重试')
        return body['data']

    video = read('/x/web-interface/view', {'bvid': bvid})
    part = next((p for p in (video.get('pages') or []) if p['page'] == page), None)
    if not part:
        raise ValueError('视频分 P 不存在')
    play = read('/x/player/playurl', {'bvid': bvid, 'cid': part['cid'], 'fnval': '16', 'fnver': '0'})
    formats = []
    def public_media(media):
        source = urllib.parse.urlsplit(media)
        return source.scheme == 'https' and any(source.hostname == d or (source.hostname or '').endswith('.' + d) for d in ('bilivideo.com', 'bilivideo.cn'))

    for audio in (play.get('dash') or {}).get('audio') or []:
        media = audio.get('baseUrl') or audio.get('base_url') or ''
        if not public_media(media):
            continue
        formats.append({'format_id': str(audio['id']), 'url': media, 'ext': 'm4a', 'vcodec': 'none',
                        'acodec': audio.get('codecs', 'mp4a.40.2'), 'abr': audio.get('bandwidth', 0) / 1000})
    if not formats:
        # Older uploads may expose only a muxed MP4 instead of DASH audio.
        # download() verifies and copies the audio track without re-encoding;
        # inference keeps the identical resampling/channel settings.
        muxed = read('/x/player/playurl', {'bvid': bvid, 'cid': part['cid'], 'fnval': '0', 'fnver': '0', 'qn': '16'})
        segments = muxed.get('durl') or []
        if len(segments) != 1 or muxed.get('format') != 'mp4':
            raise RuntimeError('未取得公开音频或完整的普通 MP4')
        media = segments[0].get('url') or ''
        if not public_media(media):
            raise RuntimeError('普通 MP4 下载域名无效')
        formats.append({'format_id': 'public-mp4', 'url': media, 'ext': 'mp4'})
    return {'id': bvid + '_' + str(page), 'title': video['title'] + ' / ' + part.get('part', ''),
            'description': video.get('desc', ''), 'duration': part.get('duration'), 'webpage_url': canonical,
            'extractor': 'BilibiliPublicAudio', 'formats': formats, 'http_headers': headers}


class Model:
    """Reuse one official model; restart after failures; no unbounded stdout pipe."""
    def __init__(self, out, device, threads):
        self.out, self.device, self.threads = out, device, threads
        self.child = None
        self.log = None
        self.close_lock = threading.Lock()

    def close(self):
        with self.close_lock:
            self._close()

    def _close(self):
        if self.child:
            try:
                self.child.stdin.close()
            except OSError:
                pass
            self.child.terminate()
            try:
                self.child.wait(timeout=10)
            except subprocess.TimeoutExpired:
                self.child.kill()
                self.child.wait()
            self.child.stdout.close()
            self.child = None
        if self.log:
            self.log.close()
            self.log = None

    def infer(self, source):
        if not self.child:
            self.log = (self.out / 'model.log').open('a', encoding='utf-8')
            self.child = subprocess.Popen([sys.executable, '-u', str(Path(__file__).with_name('try_panns.py')),
                '--stdin', '--events', '--stream', '--device', self.device, '--threads', str(self.threads),
                '--output', str(self.out / 'model-report.json')], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                stderr=self.log, text=True, encoding='utf-8', env={**os.environ, 'PYTHONUTF8': '1'})
        self.child.stdin.write(str(source) + '\n')
        self.child.stdin.flush()
        for line in self.child.stdout:
            if line.startswith('PANNSEVENT '):
                event = json.loads(line[11:])
                if event['audio'] != str(source):
                    raise RuntimeError('模型返回了错误的音频路径')
                if event['type'] == 'result':
                    return event
        raise RuntimeError('模型已退出，详见 model.log；结果不会作为 Off 上传')


def infer_with_guard(model, source, out):
    result = model.infer(source)
    if not near_boundary(result) or model.device != 'cpu' or model.threads <= 1:
        return result
    directory = out / 'single-thread-check'
    directory.mkdir(parents=True, exist_ok=True)
    baseline = Model(directory, 'cpu', 1)
    try:
        return {**baseline.infer(source), 'singleThreadFallback': True, 'requestedThreads': model.threads}
    finally:
        baseline.close()


def valid_result(result):
    mean, coverage = result.get('mean'), result.get('coverage')
    return ((mean is None or type(mean) in (int, float) and math.isfinite(mean) and 0 <= mean <= 1)
            and type(coverage) in (int, float) and math.isfinite(coverage) and 0 <= coverage <= 1)


def audio_directory(out, row):
    key = hashlib.sha256((row['videoId'] + '\n' + row['url']).encode()).hexdigest()[:20]
    return out / 'audio' / key


def detect(api, out, args):
    initial = api.library()
    queue = [v for v in initial['data']['videos'] if eligible(v) and (not args.ids or v['id'] in args.ids)]
    atomic(out / 'queue.json', {'site': api.site, 'videos': queue})
    print(f'候选资源：{len(queue)}', flush=True)
    if args.command == 'plan':
        return
    rows = read_rows(out, api.site)
    previous = {(r['videoId'], r['url']): r for r in rows}
    budget = resolve_threads(args.threads)
    workers = resolve_workers(getattr(args, 'workers', 0), budget) if args.device == 'cpu' else 1
    threads = max(1, budget // workers)
    downloads = min(4, max(1, getattr(args, 'downloads', 2)))
    prefetch = min(32, max(workers, downloads, getattr(args, 'prefetch', 8)))
    print(f'本机计算：同时检测 {workers} 首，每首 {threads} 线程；{downloads} 路下载，最多预取 {prefetch} 首', flush=True)
    stop, local, model_lock = threading.Event(), threading.local(), threading.Lock()
    models = []
    snapshot_lock = threading.Lock()
    snapshot = {'batch': 0, 'videos': {v['id']: v for v in initial['data']['videos']}}

    def prepare(video, batch):
        with snapshot_lock:
            if snapshot['batch'] < batch:
                snapshot['videos'] = {v['id']: v for v in api.library()['data']['videos']}
                snapshot['batch'] = batch
            current = snapshot['videos'].get(video['id'])
        if not current or not eligible(current) or current['url'] != video['url']:
            return None
        video = current
        directory = audio_directory(out, {'videoId': video['id'], 'url': video['url']})
        row = {'videoId': video['id'], 'url': video['url'], 'title': video.get('title', ''),
               'expectedTags': sorted(set(video.get('tagIds', []))), 'method': METHOD, 'status': 'error',
               'execution': {'device': args.device, 'threads': threads, 'workers': workers}}
        try:
            if stop.is_set():
                raise RuntimeError('任务已停止')
            source, info = download(video, directory, args.cookies, stop=stop)
            return row, directory, source, info
        except (OSError, ValueError, RuntimeError, subprocess.SubprocessError) as error:
            row['error'] = str(error)
            return row, directory, None, None

    def process(prepared):
        row, directory, source, info = prepared
        model = getattr(local, 'model', None)
        try:
            if stop.is_set():
                raise RuntimeError('任务已停止')
            duration = float(info.get('duration') or 0)
            if not math.isfinite(duration):
                raise ValueError('源站返回了无效时长')
            review = needs_review(info)
            reason = review_reason(info) if review else ''
            if review:
                result = {'mean': None, 'coverage': 0, 'durationSeconds': duration}
            else:
                if model is None:
                    model_out = out / 'workers' / str(threading.get_ident())
                    model_out.mkdir(parents=True, exist_ok=True)
                    model = local.model = Model(model_out, args.device, threads)
                    with model_lock:
                        models.append(model)
                if stop.is_set():
                    raise RuntimeError('任务已停止')
                result = infer_with_guard(model, source, model.out)
            if not valid_result(result):
                raise ValueError('模型返回无效分数')
            if not review and result['durationSeconds'] < duration * .9:
                result['mean'] = None
                review = True
                reason = '解码音频不足源站时长的 90%'
            label = 'review' if review else predict(result['mean'], result['coverage'])
            row.update(status='done', result=result, label=label, reviewReason=reason)
            atomic(directory / 'result.json', row)
        except (OSError, ValueError, RuntimeError, subprocess.SubprocessError) as error:
            if model:
                model.close()
            row.update(status='error', error=str(error))
        return row

    pending = []
    for video in queue:
        prior = previous.get((video['id'], video['url']))
        cached = (prior and prior.get('status') == 'done' and not prior.get('error') and prior.get('method') == METHOD
                  and set(prior.get('expectedTags', [])) == set(video.get('tagIds', [])))
        if cached or prior and not args.retry_errors and prior.get('status') == 'error':
            continue
        pending.append(video)
    total = min(len(pending), args.limit) if args.limit else len(pending)
    processed, skipped = 0, 0

    def record(row):
        nonlocal processed
        identity = row['videoId'], row['url']
        prior = previous.get(identity)
        if prior:
            rows.remove(prior)
        rows.append(row)
        previous[identity] = row
        atomic(out / 'results.json', {'site': api.site, 'rows': rows})
        result = NAMES.get(row.get('label'), 'Vocal待确认') if row['status'] == 'done' else '失败：' + row['error']
        if row.get('label') == 'review':
            result += '（' + (row.get('reviewReason') or '模型分数处于灰区') + '）'
        processed += 1
        print(f"[{processed}/{total}] {row['title']} ({row['videoId']}) → {result}", flush=True)

    count, cursor = 0, 0
    ready, fetching, computing = deque(), set(), set()
    pool = ThreadPoolExecutor(max_workers=workers, thread_name_prefix='vocal')
    download_pool = ThreadPoolExecutor(max_workers=downloads, thread_name_prefix='audio-download')
    try:
        while True:
            paused = (out / 'stop.request').exists()
            while (not paused and cursor < len(pending) and len(fetching) < downloads
                   and len(fetching) + len(ready) < prefetch and (not args.limit or count < args.limit)):
                if shutil.disk_usage(out).free < (3 + downloads) * 1024**3:
                    raise RuntimeError(f'剩余磁盘不足 {3 + downloads} GiB，请清理缓存')
                fetching.add(download_pool.submit(prepare, pending[cursor], cursor // prefetch))
                cursor += 1
                count += 1
            while ready and len(computing) < workers:
                computing.add(pool.submit(process, ready.popleft()))
            active = fetching | computing
            if not active:
                if ready:
                    continue
                if paused or cursor >= len(pending) or args.limit and count >= args.limit:
                    break
                continue
            completed, _ = wait(active, return_when=FIRST_COMPLETED)
            for future in completed:
                if future in fetching:
                    fetching.remove(future)
                    prepared = future.result()
                    if prepared is None:
                        count -= 1
                        skipped += 1
                        total = min(len(pending) - skipped, args.limit) if args.limit else len(pending) - skipped
                    elif prepared[0].get('error'):
                        record(prepared[0])
                    else:
                        ready.append(prepared)
                else:
                    computing.remove(future)
                    record(future.result())
    finally:
        stop.set()
        with model_lock:
            for model in models:
                model.close()
        download_pool.shutdown(wait=True, cancel_futures=True)
        pool.shutdown(wait=True, cancel_futures=True)
        for model in models:
            model.close()


def read_rows(out, site):
    path = out / 'results.json'
    if not path.exists():
        return []
    saved = json.loads(path.read_text(encoding='utf-8'))
    if saved.get('site') != site:
        raise ValueError('结果目录属于另一个网站，请指定新的 --output')
    return saved['rows']


def build_upload(state, rows):
    """Only apply unmodified, unmarked records; preserve all unrelated fields."""
    videos = {v['id']: v for v in state['data']['videos']}
    outcomes = []
    for row in rows:
        if row.get('status') != 'done' or row.get('error') or row.get('method') != METHOD or not valid_result(row.get('result', {})):
            continue
        video = videos.get(row['videoId'])
        label = 'review' if row.get('reviewReason') else predict(row['result']['mean'], row['result']['coverage'])
        target = 'vocal-pending-confirmation' if label == 'review' else label
        before = set(row['expectedTags'])
        desired = (before - VOCAL) | {target}
        if video and video['url'] == row['url'] and set(video.get('tagIds', [])) == desired:
            outcomes.append({'videoId': row['videoId'], 'url': row['url'], 'outcome': 'already-present', 'label': target})
            continue
        if not video or video['url'] != row['url'] or not eligible(video) or set(video.get('tagIds', [])) != before:
            outcomes.append({'videoId': row['videoId'], 'url': row['url'], 'outcome': 'skipped-edited'})
            continue
        video['tagIds'] = [t for t in video['tagIds'] if t not in VOCAL] + [target]
        if not any(t['id'] == target for t in state['data']['tags']):
            state['data']['tags'].append({'id': target, 'name': NAMES[target], 'scope': 'video', 'category': '人声'})
        outcomes.append({'videoId': row['videoId'], 'url': row['url'], 'outcome': 'upload', 'label': target})
    return outcomes


def cleanup_uploaded_audio(out, rows, outcomes, confirmed):
    """Unlink downloaded media only after its completed result is confirmed online."""
    videos = {v['id']: v for v in (confirmed or {}).get('data', {}).get('videos', [])}
    saved = {(r['videoId'], r['url']): r for r in rows}
    root = out.resolve()
    cleaned = []
    for item in outcomes:
        if item['outcome'] not in ('upload', 'already-present') or item.get('label') not in NAMES:
            continue
        row = saved.get((item['videoId'], item['url']))
        video = videos.get(item['videoId'])
        if (not row or row.get('status') != 'done' or row.get('error') or row.get('method') != METHOD
                or not valid_result(row.get('result', {}))
                or not video or video.get('url') != item['url']
                or set(video.get('tagIds', [])) & VOCAL != {item['label']}
                or video.get('available') is False or video.get('resourceCheck', {}).get('status') == 'unavailable'):
            continue
        label = 'review' if row.get('reviewReason') else predict(row['result']['mean'], row['result']['coverage'])
        expected = 'vocal-pending-confirmation' if label == 'review' else label
        if expected != item['label']:
            continue
        directory = audio_directory(root, row)
        entry = {'videoId': item['videoId'], 'url': item['url'], 'removed': []}
        try:
            # Derive the folder from ID+URL, never from a saved audio path.
            # Reject symlinks/junctions and verify containment before any unlink.
            for folder in (root / 'audio', directory):
                if folder.is_symlink() or (hasattr(folder, 'is_junction') and folder.is_junction()):
                    raise OSError('音频目录是链接，已保留音频')
            if directory.resolve().parent != root / 'audio' or (root / 'audio').resolve().parent != root:
                raise OSError('音频目录超出结果目录，已保留音频')
            if directory.exists():
                for media in directory.iterdir():
                    if not re.fullmatch(r'source\.(?:m4a|mp3|mp4|webm|mkv|ogg|opus|wav|flac|aac|weba|mka|mov|ts)(?:\.part)?', media.name, re.I):
                        continue
                    if media.is_symlink() or not media.is_file():
                        continue
                    if media.resolve().parent != directory.resolve():
                        raise OSError('音频文件路径异常，已保留')
                    media.unlink()
                    entry['removed'].append(media.name)
        except OSError as error:
            entry['error'] = str(error)
            print(f"  标签已保存，音频清理未完成：{item['videoId']}：{error}", flush=True)
        cleaned.append(entry)
    removed = sum(len(item['removed']) for item in cleaned)
    if removed:
        print(f'已清理 {removed} 个上传成功的音频文件（含待确认）；检测或上传失败的音频保留。', flush=True)
    return cleaned


def upload(api, out, dry_run=False):
    rows = read_rows(out, api.site)
    for attempt in range(3):
        state = api.library()
        outcomes = build_upload(state, rows)
        atomic(out / 'upload-preview.json', {'site': api.site, 'version': state['version'], 'outcomes': outcomes})
        count = sum(r['outcome'] == 'upload' for r in outcomes)
        print(f'可上传 {count} 条；已存在 {sum(r["outcome"] == "already-present" for r in outcomes)} 条；已修改跳过 {sum(r["outcome"] == "skipped-edited" for r in outcomes)} 条', flush=True)
        if dry_run:
            titles = {r['videoId']: r.get('title', '') for r in rows}
            states = {'upload': '可上传', 'already-present': '已存在', 'skipped-edited': '已修改跳过'}
            for item in outcomes:
                print(f"  {states[item['outcome']]} | {NAMES.get(item.get('label'), '')} | {titles.get(item['videoId'], '')} | {item['videoId']}")
            print(f'预览已保存：{out / "upload-preview.json"}', flush=True)
        if dry_run:
            return outcomes
        if not count:
            cleanup = cleanup_uploaded_audio(out, rows, outcomes, state)
            if cleanup:
                atomic(out / 'upload-receipt.json', {'site': api.site, 'confirmedAt': time.time(), 'outcomes': outcomes, 'cleanup': cleanup})
            return outcomes
        try:
            confirmed = api.request('library', 'PUT', {'data': state['data'], 'expectedVersion': state['version']})
        except ApiError as error:
            if error.status == 409 and attempt < 2:
                print('曲库有并发更新，重新读取并核对…', flush=True)
                time.sleep(1)
                continue
            raise
        receipt = {'site': api.site, 'uploadedAt': time.time(), 'outcomes': outcomes}
        atomic(out / 'upload-receipt.json', receipt)
        receipt['cleanup'] = cleanup_uploaded_audio(out, rows, outcomes, confirmed)
        atomic(out / 'upload-receipt.json', receipt)
        print('上传成功（仅提交标签；检测或上传失败的音频保留在本机）', flush=True)
        return outcomes


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('command', choices=['plan', 'detect', 'preview', 'upload', 'run'])
    parser.add_argument('--site', default='https://nicokara-atlas.com')
    parser.add_argument('--output', type=Path, default=ROOT / 'outputs/local-vocal')
    parser.add_argument('--limit', type=int, default=0, help='0 = all')
    parser.add_argument('--ids', nargs='+', help='仅处理指定资源 ID')
    parser.add_argument('--cookies', help='yt-dlp Netscape Cookie 文件')
    parser.add_argument('--retry-errors', action='store_true')
    parser.add_argument('--device', choices=['cpu', 'cuda'], default='cpu')
    parser.add_argument('--threads', type=int, default=0, help='0 = auto (up to 12, within process CPU affinity)')
    parser.add_argument('--workers', type=int, default=0, help='0 = auto; simultaneous songs (memory-limited, up to 4)')
    parser.add_argument('--downloads', type=int, default=2, help='simultaneous downloads, up to 4')
    parser.add_argument('--prefetch', type=int, default=8, help='bounded prepared/download queue, up to 32')
    parser.add_argument('--admin', action='store_true', help='使用网站管理员邮箱登录')
    args = parser.parse_args()
    if args.limit < 0 or args.threads < 0 or args.workers < 0 or not 1 <= args.downloads <= 4 or not 1 <= args.prefetch <= 32:
        parser.error('limit、threads 和 workers 必须非负；downloads 为 1–4，prefetch 为 1–32')
    out = args.output.resolve()
    api = Api(args.site)
    with run_lock(out):
        if args.command in ('run', 'upload'):
            api.login(args.admin)
        if args.command in ('plan', 'detect', 'run'):
            detect(api, out, args)
        if args.command in ('preview', 'upload', 'run'):
            upload(api, out, args.command == 'preview')


if __name__ == '__main__':
    try:
        main()
    except KeyboardInterrupt:
        print('\n已停止。已完成结果保留，可继续检测或单独上传。')
        sys.exit(130)
    except Exception as error:
        print(f'错误：{error}', file=sys.stderr)
        sys.exit(1)
