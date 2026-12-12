// What a bundle comes to once its links are followed (archive/ARCHIVE.md section 12): a small bundle can name one
// directory, node or block many times, so entries, levels and bytes are counted at each occurrence. Each bundle
// here is built whole, with every hash right, so that only a limit can refuse it.
// usage: node tests/bundle-limits.mjs [path to bundle.js]
import { createHash } from 'node:crypto';
const { openBundle } = await import(process.argv[2] || '../site/bundle.js');
const { keccak256 } = await import('../site/keccak-lookup.js');
const hex = (b) => '0x' + Buffer.from(b).toString('hex'), un = (h) => Buffer.from(h.slice(2), 'hex');
const cat = (...p) => Buffer.concat(p.map((x) => Buffer.from(x)));
const K = (...p) => Buffer.from(keccak256(new Uint8Array(cat(...p))));
const sha = (b) => createHash('sha256').update(b).digest();
const varint = (n) => { const o = []; do { o.push((n & 0x7f) | (n > 0x7f ? 0x80 : 0)); n = Math.floor(n / 128); } while (n); return Buffer.from(o); };
const B32 = 'abcdefghijklmnopqrstuvwxyz234567';
const b32 = (cid) => { let out = 'b', bits = 0, acc = 0; for (const x of cid) { acc = (acc << 8) | x; bits += 8; while (bits >= 5) { bits -= 5; out += B32[(acc >> bits) & 31]; } acc &= (1 << bits) - 1; } return bits ? out + B32[(acc << (5 - bits)) & 31] : out; };
const rawCid = (b) => cat([1, 0x55, 0x12, 0x20], sha(b));
function car(root, content, raws = []) {
  const data = Buffer.from(JSON.stringify({ format: 'abx-archive/1', root, content })), cid = cat([1, 0xa9, 2, 0x12, 0x20], sha(data));
  const parts = [Buffer.from('3ba265726f6f747381d82a582600', 'hex'), cid, Buffer.from('6776657273696f6e01', 'hex'), varint(37 + data.length), cid, data];
  for (const r of raws) parts.push(varint(36 + r.length), rawCid(r), r);
  return new Uint8Array(cat(...parts));
}
const ZERO = '0x' + '0'.repeat(64), MIME = Buffer.from('text/plain'), BACKEND = un('0x91520cdaaab44267e99d08fea7730d7a7c60e9c2');
// First-generation BAMFS: a directory is the hash of its entries, a file the hash of its chunk ids.
const dirRec = (entries) => ({ cid: hex(K([2], K(...entries.map((e) => K(K(e.name), un(e.cid), [e.isDir ? 1 : 0]))))), entries: entries.map((e) => ({ name: hex(Buffer.from(e.name)), cid: e.cid, isDir: e.isDir })) });
const fileRec = (ids) => ({ cid: hex(K([1], K(...ids.map(un)), K(MIME), [0], Buffer.alloc(32))), chunks: ids, mime: hex(MIME), compression: 0, outputHash: ZERO });
const bamfs1 = (root, dirs, files, chunks = {}, raws = []) => car(root, { store: 'bamfs1', dirs, files, chunks }, raws);
const sub = (name, d) => ({ name, cid: d.cid, isDir: true }), leafFile = (name, f) => ({ name, cid: f.cid, isDir: false });
const empty = fileRec([]);
const chain = (n, bottom) => { const out = [bottom]; for (let i = 0; i < n; i++) out.push(dirRec([sub('d', out.at(-1))])); return out; };
const uniq = (recs) => [...new Map(recs.map((r) => [r.cid, r])).values()];

const CASES = [];
const add = (name, make, want) => CASES.push({ name, make, want });
const refused = (kind, words) => (r) => (r.error && r.error.kind === kind && r.error.message.includes(words) ? null : `wanted a refusal (${kind}: ${words}), got ${r.error ? `${r.error.kind}: ${r.error.message}` : 'an accepted bundle'}`);
const listing = (n, also = () => null) => (r) => (r.error ? `refused: ${r.error.message}` : r.bundle.tree.items.length !== n ? `the listing holds ${r.bundle.tree.items.length} entries, not ${n}` : also(r.bundle));

add('a directory under two names, two levels: listed at both', () => {
  const d0 = dirRec([leafFile('f', empty)]), d1 = dirRec([sub('a', d0), sub('b', d0)]), d2 = dirRec([sub('a', d1), sub('b', d1)]);
  return { bytes: bamfs1(d2.cid, [d0, d1, d2], [empty]), root: d2.cid };
}, listing(10));
add('directories under two names, 18 levels: more than 65,536 entries', () => {
  const dirs = [dirRec([])];
  for (let i = 0; i < 18; i++) dirs.push(dirRec([sub('a', dirs.at(-1)), sub('b', dirs.at(-1))]));
  return { bytes: bamfs1(dirs.at(-1).cid, dirs, []), root: dirs.at(-1).cid };
}, refused('check', 'too many entries'));
for (const [names, want] of [[255, listing(255 + 255 * 256)], [256, refused('check', 'too many entries')]]) add(`one directory of 256 files under ${names} names: ${names + names * 256} entries`, () => {
  const d = dirRec(Array.from({ length: 256 }, (_, i) => leafFile(`f${i}`, empty))), top = dirRec(Array.from({ length: names }, (_, i) => sub(`d${i}`, d)));
  return { bytes: bamfs1(top.cid, [d, top], [empty]), root: top.cid };
}, want);
for (const [levels, want] of [[64, listing(64)], [65, refused('check', 'nest too deep')]]) add(`directories ${levels} levels under the root`, () => {
  const dirs = chain(levels, dirRec([]));
  return { bytes: bamfs1(dirs.at(-1).cid, dirs, []), root: dirs.at(-1).cid };
}, want);
add('a directory first met near the root, then again too deep', () => {
  const shared = chain(40, dirRec([])), long = chain(30, shared.at(-1)), top = dirRec([sub('a', shared.at(-1)), sub('b', long.at(-1))]);
  return { bytes: bamfs1(top.cid, uniq([...shared, ...long, top]), []), root: top.cid };
}, refused('check', 'nest too deep'));
const MIB = Buffer.alloc(1 << 20, 7), MIB_ID = hex(K(BACKEND, MIB)), MIB_CHUNKS = { [MIB_ID]: [{ '/': b32(rawCid(MIB)) }] };
add('one 1 MiB block named 257 times by one file', () => {
  const f = fileRec(Array(257).fill(MIB_ID));
  return { bytes: bamfs1(f.cid, [], [f], MIB_CHUNKS, [MIB]), root: f.cid };
}, refused('toolarge', '256 MiB'));
add('one 90 MiB file under three names', () => {
  const f = fileRec(Array(90).fill(MIB_ID)), top = dirRec([leafFile('a', f), leafFile('b', f), leafFile('c', f)]);
  return { bytes: bamfs1(top.cid, [top], [f], MIB_CHUNKS, [MIB]), root: top.cid };
}, refused('toolarge', '256 MiB'));
add('a BAMFS name that starts with two byte-order marks keeps one', () => {
  const d = dirRec([leafFile(Buffer.from('efbbbfefbbbf6e', 'hex'), empty)]);
  return { bytes: bamfs1(d.cid, [d], [empty]), root: d.cid };
}, listing(1, (b) => (b.tree.items[0].path === '﻿n' ? null : `listed as ${JSON.stringify(b.tree.items[0].path)}`)));
add('an ABX FS branch that names one leaf of 600 entries 128 times', () => {
  const recs = Array.from({ length: 600 }, (_, i) => { const name = Buffer.from(`n${i}`); return cat([name.length], name, [0], un(empty.cid)); });
  const offsets = []; let at = 0; for (const r of recs) { offsets.push(Buffer.from([at >> 8, at & 255])); at += r.length; }
  const leaf = cat([0, 600 >> 8, 600 & 255], ...offsets, ...recs), leafId = K([0x42], leaf);
  const branch = cat([1, 0, 128], ...Array(128).fill(cat(leafId, [0, 0, 0, 0]))), branchId = K([0x42], branch), cid = hex(K([0x32], branchId));
  const nodes = { [hex(leafId)]: [{ '/': b32(rawCid(leaf)) }], [hex(branchId)]: [{ '/': b32(rawCid(branch)) }] };
  return { bytes: car(cid, { store: 'abxfs', dirs: [{ cid, root: hex(branchId) }], files: [], nodes, chunks: {} }, [leaf, branch]), root: cid };
}, refused('check', 'too many entries'));

let bad = 0;
for (const c of CASES) {
  const { bytes, root } = c.make(), t = Date.now();
  const r = await openBundle(bytes, root).then((bundle) => ({ bundle }), (error) => ({ error }));
  const why = c.want(r);
  if (why) bad++;
  console.log(`${why ? 'FAIL' : 'ok  '} ${c.name} (${bytes.length} bytes, ${Date.now() - t} ms)${why ? ': ' + why.slice(0, 200) : ''}`);
}
console.log(bad ? `${bad} of ${CASES.length} FAILED` : `ok: ${CASES.length} cases`);
process.exit(bad ? 1 : 0);
