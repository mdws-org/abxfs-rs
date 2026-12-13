// site/bundle.js against archive/vectors, by the rules in tests/fallback-cases.json ("vectors"). The vectors and
// their .out files were made for the three archive verifiers and are older than the reader.
// usage: node tests/bundle-vectors.mjs [path to bundle.js]
import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
const { openBundle } = await import(process.argv[2] || '../site/bundle.js');
const dir = new URL('../archive/vectors/', import.meta.url);
const sha = (b) => createHash('sha256').update(b).digest('hex');

// archive/ARCHIVE.md section 11: the lines for the directories and files, and the `end` line.
const PLAIN = /[A-Za-z0-9\-._~]/;
const printed = (bytes) => Array.from(bytes, (x) => (PLAIN.test(String.fromCharCode(x)) ? String.fromCharCode(x) : '%' + x.toString(16).toUpperCase().padStart(2, '0'))).join('');
function listing(bundle, root) {
  if (bundle.kind === 'file') { const b = bundle.body(root); return `f  ${b.length} ${sha(b)}\nend 1 ${b.length}\n`; }
  const lines = [];
  let files = 0, bytes = 0;
  const walk = (cid, prefix) => {
    for (const e of bundle.dirs.get(cid)) {
      const path = prefix + printed(e.bytes);
      if (e.isDir) { lines.push([path + '/', `d ${path}/`]); walk(e.cid, path + '/'); } else { const b = bundle.body(e.cid); files++; bytes += b.length; lines.push([path, `f ${path} ${b.length} ${sha(b)}`]); }
    }
  };
  walk(root, '');
  lines.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  return lines.map((l) => l[1] + '\n').join('') + `end ${files} ${bytes}\n`;
}
const contentLines = (out) => out.slice(out.search(/^(d |f |end )/m));
// The root a bundle claims, read from its index block without checking anything (null when that cannot be read).
const rootOf = (car) => {
  try {
    let at = 60, len = 0, shift = 0, b;
    do { b = car[at++]; len += (b & 0x7f) * 2 ** shift; shift += 7; } while (b & 0x80);
    const root = JSON.parse(new TextDecoder().decode(car.subarray(at + 37, at + len))).root;
    return /^0x[0-9a-f]{64}$/.test(root) ? root : null;
  } catch { return null; }
};
const open = async (car, root) => { try { return listing(await openBundle(car, root), root); } catch (e) { if (e.constructor.name === 'LookupError') return null; throw e; } };

const names = (await readdir(dir)).filter((f) => f.endsWith('.car')).map((f) => f.slice(0, -4)).sort();
const vectors = [];
for (const name of names) vectors.push({ name, car: new Uint8Array(await readFile(new URL(name + '.car', dir))), out: await readFile(new URL(name + '.out', dir), 'utf8') });
const accepted = new Map(); // root -> the listing the verifiers give
for (const v of vectors) if (!v.out.startsWith('reject ')) accepted.set(/^root (0x[0-9a-f]{64})$/m.exec(v.out)[1], contentLines(v.out));

const tally = { accept: 0, content: 0, other: 0, otherAccepted: 0, wrongRoot: 0, uncovered: 0, noRoot: [] };
let bad = 0;
const fail = (text) => { bad++; if (bad < 20) console.log('FAIL ' + text); };
for (const v of vectors) {
  const cls = v.out.startsWith('reject ') ? /^reject (\w+)/.exec(v.out)[1] : null;
  const root = cls ? rootOf(v.car) : /^root (0x[0-9a-f]{64})$/m.exec(v.out)[1];
  if (!root) tally.noRoot.push(v.name);
  const got = root ? await open(v.car, root) : null;
  if (cls === null) {
    tally.accept++;
    if (got !== contentLines(v.out)) fail(`${v.name}: must accept with the listing of its .out, got ${got === null ? 'a refusal' : 'another listing'}`);
  } else if (cls === 'content') {
    tally.content++;
    if (got !== null) fail(`${v.name}: must refuse, accepted`);
  } else if (['container', 'index', 'proof', 'binding', 'param'].includes(cls)) {
    tally.other++;
    if (got !== null) { tally.otherAccepted++; if (accepted.get(root) !== got) fail(`${v.name}: accepted with a listing no accepted vector of that root has`); }
  } else { tally.uncovered++; fail(`${v.name}: no rule covers class ${cls}`); }
  if (root) {
    tally.wrongRoot++;
    const other = root.slice(0, -1) + (root.endsWith('0') ? '1' : '0');
    if (await open(v.car, other) !== null) fail(`${v.name}: accepted under a root that is not its own`);
  }
}
console.log(`${vectors.length} vectors: ${tally.accept} must accept, ${tally.content} must refuse (content), ${tally.other} of another class (${tally.otherAccepted} accepted with the right listing, ${tally.other - tally.otherAccepted} refused), ${tally.wrongRoot} tried under a wrong root`);
console.log(`no root could be read from: ${tally.noRoot.join(', ') || 'none'}`);
console.log(bad ? `${bad} FAILED` : 'ok');
process.exit(bad ? 1 : 0);
