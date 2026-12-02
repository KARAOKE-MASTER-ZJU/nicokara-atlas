import {mkdir, readFile, writeFile, rename} from 'node:fs/promises';
import {join} from 'node:path';
import {key} from '#atlas-server/metadata/model.mjs';

export async function readJson(path, fallback) {
  try { return JSON.parse(await readFile(path, 'utf8')); } catch (e) { if (e.code === 'ENOENT') return fallback; throw e; }
}
export async function atomicJson(path, value) {
  await writeFile(`${path}.tmp`, JSON.stringify(value, null, 2) + '\n');
  await rename(`${path}.tmp`, path);
}
export function robotsPolicy(text, agent = 'NicokaraAtlasMetadata') {
  if (/<html|<!doctype/i.test(text)) throw new Error('robots.txt returned HTML; access policy unverified');
  const groups = [];
  let current = {agents: [], rules: [], delay: 0};
  for (const line of text.split(/\r?\n/)) {
    const match = line.replace(/#.*/, '').match(/^\s*([\w-]+)\s*:\s*(.*?)\s*$/);
    if (!match) continue;
    const [, field, value] = match;
    if (field.toLowerCase() === 'user-agent') {
      if (current.rules.length || current.delay) { groups.push(current); current = {agents: [], rules: [], delay: 0}; }
      current.agents.push(value.toLowerCase());
    } else if (['allow', 'disallow'].includes(field.toLowerCase()) && value) current.rules.push({allow: field.toLowerCase() === 'allow', value});
    else if (field.toLowerCase() === 'crawl-delay') current.delay = Number(value) * 1000;
  }
  groups.push(current);
  const specific = groups.filter(g => g.agents.some(a => a !== '*' && agent.toLowerCase().includes(a)));
  const selected = specific.length ? specific : groups.filter(g => g.agents.includes('*'));
  return {delay: Math.max(1000, ...selected.map(g => g.delay || 0)), allowed(url) {
    const u = new URL(url), path = u.pathname + u.search;
    const matches = selected.flatMap(g => g.rules).filter(r => new RegExp('^' + r.value.split('*').map(s => s.replace(/[.+?^{}()|[\]\\]/g, '\\$&')).join('.*').replace(/\\\$$/, '$')).test(path)).sort((a, b) => b.value.length - a.value.length || Number(b.allow) - Number(a.allow));
    return matches[0]?.allow ?? true;
  }};
}

export class HttpClient {
  constructor(directory, {ttl = 86400000, delay = 1000} = {}) { this.directory = directory; this.ttl = ttl; this.delay = delay; this.last = 0; this.policies = new Map(); this.events = []; this.startQueue = Promise.resolve(); }
  async throttle(origin) {
    const slot = this.startQueue.then(async () => {
      const interval = Math.max(this.delay, this.policies.get(origin)?.delay || 0);
      await new Promise(resolve => setTimeout(resolve, Math.max(0, this.last + interval - Date.now())));
      this.last = Date.now();
    });
    this.startQueue = slot.catch(() => {});
    await slot;
  }
  async request(url, {json = true, policyProbe = false, force = false} = {}) {
    const u = new URL(url);
    const allowed = ['llwiki.org', 'bandori.miraheze.org', 'api.fujiwarahaji.me', 'fujiwarahaji.me', 'bestdori.com', 'bdon.moe', 'metadata.bdon.moe', 'zh.moegirl.org.cn'];
    if (!allowed.includes(u.hostname) || u.protocol !== 'https:') throw new Error('Source URL outside allowlist');
    if (!policyProbe) {
      const policy = this.policies.get(u.origin);
      if (!policy) throw new Error(`Access policy not verified: ${u.origin}`);
      if (!policy.allowed(url)) throw new Error(`robots.txt disallows ${url}`);
    }
    await mkdir(this.directory, {recursive: true});
    const file = join(this.directory, `${key(url)}.json`);
    const cached = await readJson(file, null);
    if (!force && cached && Date.now() - cached.time < this.ttl) return {...cached, cached: true};
    for (let attempt = 0; attempt < 3; attempt++) {
      await this.throttle(u.origin);
      try {
        const headers = {'User-Agent': 'NicokaraAtlasMetadata/1.0 (metadata only)', Accept: '*/*'};
        if (cached?.etag) headers['If-None-Match'] = cached.etag;
        let target = url, response;
        for (let redirects = 0; redirects <= 3; redirects++) {
          response = await fetch(target, {headers, redirect: 'manual', signal: AbortSignal.timeout(20000)});
          if (![301, 302, 303, 307, 308].includes(response.status)) break;
          const next = new URL(response.headers.get('location'), target);
          if (next.origin !== u.origin || redirects === 3) throw new Error(`Unapproved redirect: ${next.href}`);
          if (!policyProbe && !this.policies.get(u.origin).allowed(next.href)) throw new Error('Redirect disallowed by robots.txt');
          target = next.href;
        }
        if (response.status === 304 && cached) { cached.time = Date.now(); await atomicJson(file, cached); return {...cached, cached: true}; }
        if (!response.ok) {
          const error = Object.assign(new Error(`HTTP ${response.status}${response.status === 403 ? ' access challenge/forbidden' : ''}`), {status: response.status, url});
          if (response.status === 429 || response.status >= 500) {
            const retry = response.headers.get('retry-after');
            const wait = retry ? (/^\d+$/.test(retry) ? Number(retry) * 1000 : Date.parse(retry) - Date.now()) : 1000 * 2 ** attempt;
            if (attempt < 2 && wait <= 60000) { await new Promise(resolve => setTimeout(resolve, Math.max(1000, wait))); continue; }
          }
          throw error;
        }
        const text = await response.text();
        const data = json ? JSON.parse(text) : text;
        if (json && data?.error) throw new Error(`API error: ${JSON.stringify(data.error)}`);
        const result = {url, time: Date.now(), collectedAt: new Date().toISOString(), etag: response.headers.get('etag'), data};
        await atomicJson(file, result);
        this.events.push({url, status: response.status, collectedAt: result.collectedAt});
        return result;
      } catch (error) {
        error.url ||= url;
        if (error.cause?.code) error.message += ` (${error.cause.code})`;
        if (error.status || error instanceof SyntaxError || attempt === 2) throw error;
        await new Promise(resolve => setTimeout(resolve, 1000 * 2 ** attempt));
      }
    }
  }
  async verifyPolicy(origin, {documentedApi = false} = {}) {
    const response = await this.request(`${origin}/robots.txt`, {json: false, policyProbe: true});
    let policy;
    try { policy = robotsPolicy(response.data); }
    catch (error) {
      if (!documentedApi) throw error;
      // The API host returns its landing page for robots.txt. The owner explicitly directs automated tools to this public API.
      policy = {delay: 1000, allowed: url => new URL(url).pathname.startsWith('/v4/')};
      this.events.push({url: response.url, warning: error.message, basis: 'https://fujiwarahaji.me/llms.txt'});
    }
    this.policies.set(origin, policy);
    return response;
  }
}
