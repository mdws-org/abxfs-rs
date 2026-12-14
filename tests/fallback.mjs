// The archive fallback in the built worker (view-dist/_abxfs/sw.js), case by case from tests/fallback-cases.json
// ("page"). The worker's own fetch and message handlers are driven here, with made-up endpoints, a made-up
// archive host, a made-up Cache Storage and a clock that can be moved; nothing depends on live servers. The
// project is the one in archive/vectors/real-base-final-abxfs: its .out is the oracle for the files' bytes, and
// tests/fixtures/fallback-base.json holds the chain's replies for the same root (tests/fallback-record.mjs).
// usage: tools/build-view.py && node tests/fallback.mjs [path to the built sw.js]
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
const here = (p) => new URL(p, import.meta.url);
const sha = (b) => createHash('sha256').update(b).digest('hex');
const cases = JSON.parse(await readFile(here('./fallback-cases.json'), 'utf8')).page.cases;
const fx = JSON.parse(await readFile(here('./fixtures/fallback-base.json'), 'utf8'));
const vector = async (name) => ({ car: new Uint8Array(await readFile(here(`../archive/vectors/${name}.car`))), out: await readFile(here(`../archive/vectors/${name}.out`), 'utf8') });
const mine = await vector('real-base-final-abxfs'), another = await vector('real-eth-abxfs');
const [, CHAIN_ID, ORG, TOKEN] = /^project (\d+) (0x[0-9a-f]{40}) (\d+) /m.exec(mine.out);
const ROOT = /^root (0x[0-9a-f]{64})$/m.exec(mine.out)[1];
const ORACLE = Object.fromEntries([...mine.out.matchAll(/^f (\S+) \d+ ([0-9a-f]{64})$/gm)].map((m) => [m[1], m[2]]));
const { CHAINS } = await import('../view-dist/_abxfs/chain.js');
const { hostLabel } = await import('../view-dist/_abxfs/target.js');
const RPCS = CHAINS.base.rpcs, ARCHIVE = 'https://fromchain-archive.pages.dev/';
const PROJECT = `${CHAIN_ID}-${ORG.slice(2)}-${TOKEN}`, ROOT_LABEL = hostLabel({ kind: 'root', chainId: Number(CHAIN_ID), root: ROOT });
const B32 = 'abcdefghijklmnopqrstuvwxyz234567';
const cidOf = (car) => { let out = 'b', bits = 0, acc = 0; for (const x of car.subarray(14, 51)) { acc = (acc << 8) | x; bits += 8; while (bits >= 5) { bits -= 5; out += B32[(acc >> bits) & 31]; } acc &= (1 << bits) - 1; } return bits ? out + B32[(acc << (5 - bits)) & 31] : out; };
const manifestOf = (car, { root = ROOT, bytes = car.length } = {}) => ({ format: 'abx-archive-manifest/1', versions: [{ project: { chain: Number(CHAIN_ID), org: ORG, token: TOKEN, key: 'abxfs.cid' }, root, seen: { block: 26000000, date: '2026-12-09' }, bundles: [{ bundle: { '/': cidOf(car) }, proof: 'base final', anchor: 1, bytes }] }] });
const LIMIT = 64 * 1024 * 1024;
const WORKER = process.argv[2] || '../view-dist/_abxfs/sw.js';

const realNow = Date.now.bind(Date);
let skew = 0;
Date.now = () => realNow() + skew;
let serial = 0;

// One worker with its world. `w.endpoints` and `w.archive` can be changed between requests.
//   endpoints.root   'answer' | 'down'                          the project's current root
//   endpoints.reads  'answer' | 'down' | '429' | 'flip' | 'one' the directory and file reads ('one': only the last endpoint answers)
//   archive          { manifest, car } each a value, or 'down'; car may be a number of bytes to send
async function worker({ label = PROJECT, endpoints = { root: 'answer', reads: 'answer' }, archive = { manifest: manifestOf(mine.car), car: mine.car }, ownManifest = manifestOf(mine.car), planted = null } = {}) {
  const w = { endpoints, archive, rootValue: ROOT, stats: { bundleFetches: 0, bundleBytesSent: 0, manifestFetches: 0, reads: 0, archiveHosts: new Set(), log: [] }, cache: new Map() };
  const handlers = {};
  const origin = `http://${label}.localhost:8853`;
  globalThis.self = { location: { hostname: `${label}.localhost`, origin, href: origin + '/' }, addEventListener: (type, fn) => { handlers[type] = fn; }, clients: { claim: async () => {}, matchAll: async () => [] }, skipWaiting() {} };
  const keyOf = (req) => (typeof req === 'string' ? req : req.url).replace(origin, '');
  const cache = {
    match: async (req) => { const v = w.cache.get(keyOf(req)); return v === undefined ? undefined : new Response(v); },
    put: async (req, res) => { w.cache.set(keyOf(req), new Uint8Array(await res.arrayBuffer())); },
    delete: async (req) => w.cache.delete(keyOf(req)),
    keys: async () => [...w.cache.keys()].map((k) => ({ url: origin + k })),
  };
  globalThis.caches = { open: async () => cache, keys: async () => ['abxfs-view-v2'], delete: async () => true };
  if (planted) planted(w.cache);
  const json = (v, status = 200) => new Response(JSON.stringify(v), { status });
  globalThis.fetch = async (url, init = {}) => {
    url = String(url);
    if (url.startsWith('/')) return url === '/_abxfs/archive/manifest.json' && ownManifest ? json(ownManifest) : new Response('', { status: 404 });
    if (RPCS.includes(url)) {
      const { method, params } = JSON.parse(init.body), reply = (result) => json({ jsonrpc: '2.0', id: 1, result });
      const forRoot = method === 'eth_chainId' || method === 'eth_blockNumber' || (method === 'eth_call' && params[0].to.toLowerCase() === ORG);
      const mode = forRoot ? w.endpoints.root : w.endpoints.reads === 'one' ? (url === RPCS[RPCS.length - 1] ? 'answer' : 'down') : w.endpoints.reads;
      if (!forRoot) { w.stats.reads++; w.stats.log.push('read'); }
      if (mode === 'down') throw new TypeError('connection refused');
      if (mode === '429') return new Response('slow down', { status: 429 });
      if (method === 'eth_chainId') return reply('0x' + Number(CHAIN_ID).toString(16));
      if (method === 'eth_blockNumber') return reply('0x1900000');
      if (forRoot) return reply(w.rootValue + '00'.repeat(64));
      const result = fx.replies[`${method} ${JSON.stringify(params)}`];
      if (result === undefined) return json({ jsonrpc: '2.0', id: 1, error: { code: -32000, message: 'not recorded' } });
      if (mode === 'flip') { const at = result.length - 9; return reply(result.slice(0, at) + (result[at] === '0' ? '1' : '0') + result.slice(at + 1)); }
      return reply(result);
    }
    if (/manifest\.json$|\.car$/.test(new URL(url).pathname)) w.stats.archiveHosts.add(new URL(url).host);
    if (url === ARCHIVE + 'manifest.json') {
      w.stats.manifestFetches++;
      if (w.archive.manifest === 'down') throw new TypeError('connection refused');
      return json(w.archive.manifest);
    }
    if (url.startsWith(ARCHIVE + 'bundles/')) {
      w.stats.bundleFetches++; w.stats.log.push('bundle');
      if (w.archive.car === 'down') throw new TypeError('connection refused');
      if (w.archive.car && typeof w.archive.car.then === 'function') return new Response(await w.archive.car);
      if (typeof w.archive.car === 'number') {
        let left = w.archive.car;
        return new Response(new ReadableStream({ pull(c) { const n = Math.min(left, 1 << 20); if (!n) return c.close(); left -= n; w.stats.bundleBytesSent += n; c.enqueue(new Uint8Array(n)); } }));
      }
      return new Response(w.archive.car);
    }
    throw new TypeError('no such host in this test');
  };
  await import(`${WORKER}?worker=${++serial}`);
  w.get = async (path = '/', navigate = true) => {
    let answered;
    handlers.fetch({ request: { url: origin + path, method: 'GET', mode: navigate ? 'navigate' : 'no-cors', headers: new Headers() }, clientId: 'c1', resultingClientId: navigate ? 'c1' : '', respondWith: (p) => { answered = p; }, waitUntil() {} });
    const r = await answered, body = new Uint8Array(await r.arrayBuffer());
    const text = new TextDecoder().decode(body);
    return { status: r.status, headers: r.headers, body, text, title: (/<title>([^<]*)<\/title>/.exec(text) || [])[1]?.replace(/&#(\d+);/g, (_, n) => String.fromCharCode(n)) };
  };
  w.files = async () => { const bad = []; for (const [path, want] of Object.entries(ORACLE)) { const r = await w.get('/' + path); if (r.status !== 200 || sha(r.body) !== want) bad.push(`${path}: ${r.status} ${r.title || ''}`); w.last = r; (w.sources ||= []).push(r.headers.get('x-abxfs-source')); } return bad; };
  w.info = () => new Promise((done) => { const e = { data: { type: 'abxfs-info' }, ports: [{ postMessage: done }], source: { url: origin + '/_abxfs/info.html' }, waitUntil() {} }; handlers.message(e); });
  return w;
}

const DOWN = { root: 'answer', reads: 'down' };
const holds = (cacheMap, needle) => [...cacheMap.values()].some((v) => { const hay = Buffer.from(v); return hay.includes(Buffer.from(needle)) || hay.includes(Buffer.from(needle).toString('hex')); });
const expect = (ok, text, out) => { if (!ok) out.push(text); };

const RUN = {
  'endpoints up': async (o) => { const w = await worker(); expect(!(await w.files()).length, 'files differ', o); expect(w.stats.bundleFetches === 0, `${w.stats.bundleFetches} bundle fetches`, o); expect(w.sources.every((s) => s === null), 'a source header is there', o); },
  'endpoints blocked for files': async (o) => { const w = await worker({ endpoints: DOWN }); const bad = await w.files(); expect(!bad.length, `files differ: ${bad}`, o); expect(w.stats.bundleFetches === 1, `${w.stats.bundleFetches} bundle fetches`, o); expect(w.sources.every((s) => s && s.startsWith('archive')), `source headers ${w.sources}`, o); },
  'endpoints answer 429': async (o) => { const w = await worker({ endpoints: { root: 'answer', reads: '429' } }); const bad = await w.files(); expect(!bad.length, `files differ: ${bad}`, o); expect(w.stats.bundleFetches === 1, `${w.stats.bundleFetches} bundle fetches`, o); expect(w.sources.every((s) => s && s.startsWith('archive')), `source headers ${w.sources}`, o); },
  'one endpoint up': async (o) => { const w = await worker({ endpoints: { root: 'answer', reads: 'one' } }); const bad = await w.files(); expect(!bad.length, `files differ: ${bad}`, o); expect(w.stats.bundleFetches === 0, `${w.stats.bundleFetches} bundle fetches`, o); expect(w.sources.every((s) => s === null), 'a source header is there', o); },
  'a failed check is not a fallback': async (o) => { const w = await worker({ endpoints: { root: 'answer', reads: 'flip' } }); const r = await w.get('/'); expect(r.status === 502 && r.title === 'The chain’s answer did not check out', `${r.status} ${r.title}`, o); expect(w.stats.bundleFetches === 0 && w.stats.manifestFetches === 0, 'the archive was asked', o); },
  'mirror down also': async (o) => { const w = await worker({ endpoints: DOWN, archive: { manifest: 'down', car: 'down' } }); const r = await w.get('/'); expect(r.status === 502 && r.title === 'Could not reach the chain', `${r.status} ${r.title}`, o); },
  'no bundle listed': async (o) => { const none = manifestOf(mine.car, { root: '0x' + '77'.repeat(32) }); const w = await worker({ endpoints: DOWN, archive: { manifest: none, car: mine.car }, ownManifest: none }); const r = await w.get('/'); expect(r.status === 502 && r.title === 'Could not reach the chain', `${r.status} ${r.title}`, o); expect(w.stats.bundleFetches === 0, `${w.stats.bundleFetches} bundle fetches`, o); },
  'bundle of another root': async (o) => { const w = await worker({ endpoints: DOWN, archive: { manifest: manifestOf(another.car), car: another.car } }); for (const p of ['/', '/a.txt']) { const r = await w.get(p); expect(r.status === 502 && r.title === 'Could not reach the chain', `${p}: ${r.status} ${r.title}`, o); } expect(w.stats.bundleFetches >= 1, 'the bundle was never fetched', o); },
  'one changed byte in the bundle': async (o) => { const car = Uint8Array.from(mine.car); car[car.length - 40] ^= 1; const w = await worker({ endpoints: DOWN, archive: { manifest: manifestOf(mine.car), car } }); for (const p of ['/', '/a.txt']) { const r = await w.get(p); expect(r.status === 502 && r.title === 'Could not reach the chain', `${p}: ${r.status} ${r.title}`, o); } expect(w.stats.bundleFetches >= 1, 'the bundle was never fetched', o); },
  'bundle over 64 MiB': async (o) => { const w = await worker({ endpoints: DOWN, archive: { manifest: manifestOf(mine.car, { bytes: LIMIT + 1 }), car: LIMIT + 1 } }); const r = await w.get('/'); expect(r.status === 502 && r.title === 'Too large to show here', `${r.status} ${r.title}`, o); },
  'manifest lies about the size': async (o) => { const w = await worker({ endpoints: DOWN, archive: { manifest: manifestOf(mine.car, { bytes: 1000 }), car: LIMIT * 3 } }); const r = await w.get('/'); expect(r.status === 502 && r.title === 'Too large to show here', `${r.status} ${r.title}`, o); expect(w.stats.bundleBytesSent <= LIMIT + (4 << 20), `${w.stats.bundleBytesSent} bytes were read`, o); },
  'nothing from a bundle is stored': async (o) => {
    const w = await worker({ endpoints: DOWN });
    expect(!(await w.files()).length, 'files differ', o);
    for (const path of Object.keys(ORACLE)) expect(!holds(w.cache, (await w.get('/' + path)).body), `storage holds the bytes of ${path}`, o);
    expect(!holds(w.cache, mine.car.subarray(60, 200)) && !holds(w.cache, mine.car.subarray(mine.car.length - 100)), 'storage holds bytes of the bundle', o);
  },
  'storage cannot plant a bundle': async (o) => {
    const evil = 'https://evil.example/';
    const plant = (cache) => { const put = (k, v) => cache.set(k, typeof v === 'string' ? new TextEncoder().encode(v) : v); put('/_abxfs/store/setting/endpoint', evil); for (const k of ['archive', 'setting/archive', 'archive/manifest.json', `bundle/${cidOf(mine.car)}`, `archive/bundles/${cidOf(mine.car)}.car`, `reply/${cidOf(mine.car)}`]) { put(`/_abxfs/store/${k}`, k.includes('manifest') ? JSON.stringify(manifestOf(another.car)) : k.includes('setting') || k === 'archive' ? evil : another.car); } put('/_abxfs/archive/manifest.json', JSON.stringify(manifestOf(another.car))); };
    const w = await worker({ endpoints: DOWN, planted: plant });
    const bad = await w.files();
    expect(!bad.length, `files differ: ${bad}`, o);
    expect([...w.stats.archiveHosts].every((h) => h === new URL(ARCHIVE).host), `the archive was asked at ${[...w.stats.archiveHosts]}`, o);
  },
  'bundle held for 5 minutes': async (o) => {
    skew = 0;
    const w = await worker({ endpoints: DOWN });
    expect((await w.get('/a.txt')).status === 200, 'first load failed', o);
    const readsAfterFirst = w.stats.reads;
    expect((await w.get('/index.html')).status === 200, 'second load failed', o);
    expect(w.stats.bundleFetches === 1 && w.stats.reads === readsAfterFirst, `within 5 minutes: ${w.stats.bundleFetches} bundle fetches, ${w.stats.reads - readsAfterFirst} endpoint reads`, o);
    skew = 5 * 60_000 + 1000; w.stats.log.length = 0;
    expect((await w.get('/a.txt')).status === 200, 'third load failed', o);
    expect(w.stats.bundleFetches === 2, `after 5 minutes: ${w.stats.bundleFetches} bundle fetches in all`, o);
    expect(w.stats.log.indexOf('read') >= 0 && w.stats.log.indexOf('read') < w.stats.log.indexOf('bundle'), `after 5 minutes the order was ${w.stats.log.slice(0, 6)}`, o);
    skew = 0;
  },
  'no root, project address': async (o) => {
    const w = await worker({ endpoints: { root: 'down', reads: 'down' } });
    const r = await w.get('/');
    expect(r.status === 502 && r.title === 'Could not reach the chain', `${r.status} ${r.title}`, o);
    const links = [...r.text.matchAll(/href="(http[^"]+)"/g)].map((m) => m[1]);
    expect(links.length === 1 && links[0] === `http://${ROOT_LABEL}.localhost:8853/`, `links ${links}`, o);
    expect(r.text.includes('2026-12-09'), 'no date', o);
    for (const path of Object.keys(ORACLE)) { const f = await w.get('/' + path); expect(f.status === 502, `${path} answered ${f.status}`, o); }
    expect(w.stats.bundleFetches === 0, 'a bundle was fetched with no root', o);
  },
  'no root, nothing archived': async (o) => { const w = await worker({ endpoints: { root: 'down', reads: 'down' }, ownManifest: { format: 'abx-archive-manifest/1', versions: [] } }); const r = await w.get('/'); expect(r.status === 502 && r.title === 'Could not reach the chain', `${r.status} ${r.title}`, o); expect(!/href="http/.test(r.text), 'an offer is shown', o); },
  'root read before stays in use': async (o) => {
    skew = 0;
    const w = await worker();
    expect((await w.get('/a.txt')).status === 200, 'first load failed', o);
    w.endpoints = { root: 'down', reads: 'down' }; skew = 61_000;
    const a = await w.get('/a.txt'), i = await w.get('/index.html');
    expect(a.status === 200 && sha(a.body) === ORACLE['a.txt'] && i.status === 200 && sha(i.body) === ORACLE['index.html'], `${a.status} ${i.status}`, o);
    expect(i.headers.get('x-abxfs-version') === 'read earlier; the endpoints cannot be reached now', `version header ${i.headers.get('x-abxfs-version')}`, o);
    expect(a.headers.get('x-abxfs-source') === null && (i.headers.get('x-abxfs-source') || '').startsWith('archive'), `source headers ${a.headers.get('x-abxfs-source')} / ${i.headers.get('x-abxfs-source')}`, o);
    skew = 0;
  },
  'root address': async (o) => { const w = await worker({ label: ROOT_LABEL, endpoints: { root: 'down', reads: 'down' } }); const bad = await w.files(); expect(!bad.length, `files differ: ${bad}`, o); expect(w.stats.bundleFetches === 1, `${w.stats.bundleFetches} bundle fetches`, o); },
  'info page says so': async (o) => {
    const w = await worker({ endpoints: DOWN });
    await w.files();
    expect((await w.info()).archive === new URL(ARCHIVE).host, 'the worker does not name the archive', o);
    const up = await worker();
    await up.files();
    expect((await up.info()).archive === undefined, 'the archive is named while the endpoints answer', o);
    const page = await readFile(here('../view/info.js'), 'utf8');
    expect(/if \(info\.archive\) fact\(dl, 'Files read from', `the archive on \$\{info\.archive\}[^`]*checked against the root/.test(page), 'the info page has no such row', o);
  },
};

const setSkew = (ms) => { skew = ms; };
export { worker, expect, sha, manifestOf, setSkew, mine, ROOT, ORACLE, PROJECT, ROOT_LABEL, CHAIN_ID, ORG, TOKEN, DOWN };

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
let bad = 0;
for (const c of cases) {
  const out = [];
  if (!RUN[c.name]) out.push('no runner for this case');
  else try { await RUN[c.name](out); } catch (e) { out.push(`threw ${e.stack || e}`); }
  if (out.length) bad++;
  console.log(`${out.length ? 'FAIL' : 'ok  '} ${c.name}${out.length ? ': ' + out.join('; ').slice(0, 400) : ''}`);
}
for (const name of Object.keys(RUN)) if (!cases.some((c) => c.name === name)) { bad++; console.log(`FAIL a runner named "${name}" has no case`); }
console.log(bad ? `${bad} of ${cases.length} FAILED` : `ok: ${cases.length} cases`);
process.exit(bad ? 1 : 0);
}
