// The archive fallback's state across requests, in the built worker, with the harness of tests/fallback.mjs.
// usage: tools/build-view.py && node tests/fallback-state.mjs [path to the built sw.js]
import { worker, expect, sha, manifestOf, setSkew, mine, ORACLE, PROJECT, DOWN } from './fallback.mjs';
const OTHER = '0x' + '77'.repeat(32);

const RUN = {
  // A bundle that is still on its way when another root's archive read fails must still be used for its own root.
  'a bundle keeps its own hold when another root fails meanwhile': async (o) => {
    setSkew(0);
    let release;
    const held = new Promise((done) => { release = done; });
    const w = await worker({ endpoints: DOWN, archive: { manifest: manifestOf(mine.car), car: held } });
    const first = w.get('/a.txt');
    while (w.stats.bundleFetches === 0) await new Promise((r) => setTimeout(r, 5));
    w.rootValue = OTHER; setSkew(61_000);
    const second = await w.get('/a.txt');
    expect(second.status === 502, `the other root answered ${second.status}`, o);
    release(mine.car);
    const r = await first;
    expect(r.status === 200 && sha(r.body) === ORACLE['a.txt'], `the first root answered ${r.status} ${r.title || ''}`, o);
    setSkew(0);
  },
  // The page offered when no endpoint gives the root reads the build's own manifest, whose entries are not trusted.
  'a malformed manifest entry does not take the offer away': async (o) => {
    const good = manifestOf(mine.car).versions[0];
    const bad = { ...good, root: OTHER, seen: { block: good.seen.block + 1, date: '2026-12-10' }, project: { ...good.project, org: { toString: 1, valueOf: 1 } } };
    const w = await worker({ endpoints: { root: 'down', reads: 'down' }, ownManifest: { format: 'abx-archive-manifest/1', versions: [good, bad] } });
    const r = await w.get('/');
    const links = [...r.text.matchAll(/href="(http[^"]+)"/g)].map((m) => m[1]);
    expect(r.status === 502 && r.title === 'Could not reach the chain', `${r.status} ${r.title}`, o);
    expect(links.length === 1 && links[0].includes(`.localhost:8853/`) && !links[0].includes(PROJECT), `links ${links}`, o);
  },
};

let bad = 0;
for (const [name, run] of Object.entries(RUN)) {
  const out = [];
  try { await run(out); } catch (e) { out.push(`threw ${e.stack || e}`); }
  if (out.length) bad++;
  console.log(`${out.length ? 'FAIL' : 'ok  '} ${name}${out.length ? ': ' + out.join('; ').slice(0, 400) : ''}`);
}
console.log(bad ? `${bad} of ${Object.keys(RUN).length} FAILED` : `ok: ${Object.keys(RUN).length} cases`);
process.exit(bad ? 1 : 0);
