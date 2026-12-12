// site/bundle.js against bundles with one value changed. Every accepted vector in archive/vectors is taken apart,
// one value of its index or one byte of one block is changed, and it is packed again as a well-formed bundle (the
// block CIDs and the header follow the change, so the container check passes and only the content checks stand
// between the change and the reader). Each changed bundle must be refused or give exactly what the unchanged one
// gives: the same paths, CIDs, types and bytes. Never anything else. Then forgeries that agree with themselves:
// a whole bundle renamed to another root, and a record listed twice. Each must be refused.
// usage: node tests/bundle-tamper.mjs [path to bundle.js] [changes per vector, default 400]
import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
const { openBundle } = await import(process.argv[2] || '../site/bundle.js');
const PER_VECTOR = Number(process.argv[3] || 400);
const dir = new URL('../archive/vectors/', import.meta.url);
const sha = (b) => createHash('sha256').update(b).digest();
const B32 = 'abcdefghijklmnopqrstuvwxyz234567';
const cidText = (cid) => { let out = 'b', bits = 0, acc = 0; for (const x of cid) { acc = (acc << 8) | x; bits += 8; while (bits >= 5) { bits -= 5; out += B32[(acc >> bits) & 31]; } acc &= (1 << bits) - 1; } return bits ? out + B32[(acc << (5 - bits)) & 31] : out; };
const rawCid = (data) => Buffer.concat([Buffer.from([1, 0x55, 0x12, 0x20]), sha(data)]);
const varint = (n) => { const out = []; do { out.push((n & 0x7f) | (n > 0x7f ? 0x80 : 0)); n = Math.floor(n / 128); } while (n); return Buffer.from(out); };

// A bundle as its index text and its raw blocks in order, without checking anything.
function unpack(car) {
  const blocks = [];
  let index = null;
  for (let at = 60; at < car.length;) {
    let len = 0, shift = 0, b;
    do { b = car[at++]; len += (b & 0x7f) * 2 ** shift; shift += 7; } while (b & 0x80);
    const cidLen = index === null ? 37 : 36, data = car.subarray(at + cidLen, at + len);
    at += len;
    if (index === null) index = Buffer.from(data).toString('utf8'); else blocks.push(Buffer.from(data));
  }
  return { index, blocks };
}
function pack(index, blocks) {
  const data = Buffer.from(index, 'utf8'), cid = Buffer.concat([Buffer.from([1, 0xa9, 2, 0x12, 0x20]), sha(data)]);
  const header = Buffer.concat([Buffer.from('a265726f6f747381d82a582600', 'hex'), cid, Buffer.from('6776657273696f6e01', 'hex')]);
  const parts = [varint(header.length), header, varint(cid.length + data.length), cid, data];
  for (const b of blocks) { const c = rawCid(b); parts.push(varint(c.length + b.length), c, b); }
  return new Uint8Array(Buffer.concat(parts));
}

// What a reader of the bundle would be given: every path with its CID and type, and the hash of every file.
async function outcome(car, root) {
  let b;
  try { b = await openBundle(car, root); } catch (e) { if (e.constructor.name === 'LookupError') return 'refused'; throw e; }
  const files = b.tree.kind === 'file' ? [{ path: '', cid: root, info: b.tree.info }] : b.tree.items;
  return JSON.stringify([b.kind, b.store, files.map((f) => [f.path, f.cid, !!f.isDir, !!f.invalid, f.info ? [f.info.mime, f.info.codecName, f.info.size] : null, f.isDir || !b.body(f.cid) ? null : sha(b.body(f.cid)).toString('hex')])]);
}

// Every place in the index text where one character can change and the text stays JSON of the same shape: a hex
// digit inside a "0x…" string, a digit of a number, true and false.
function places(index) {
  const out = [];
  for (const m of index.matchAll(/"0x([0-9a-f]+)"/g)) for (let i = 0; i < m[1].length; i++) out.push({ at: m.index + 3 + i, kind: 'hex' });
  for (const m of index.matchAll(/[:,\[]([0-9]+)(?=[,\]}])/g)) out.push({ at: m.index + m[0].length - 1, kind: 'digit' });
  for (const m of index.matchAll(/:(true|false)(?=[,}])/g)) out.push({ at: m.index + 1, kind: 'bool', len: m[1].length });
  return out;
}
function changed(index, p) {
  if (p.kind === 'bool') return index.slice(0, p.at) + (index.substr(p.at, p.len) === 'true' ? 'false' : 'true') + index.slice(p.at + p.len);
  const c = index[p.at], to = p.kind === 'hex' ? (c === 'f' ? 'e' : (parseInt(c, 16) + 1).toString(16)) : (c === '9' ? '8' : String(Number(c) + 1));
  return index.slice(0, p.at) + to + index.slice(p.at + 1);
}
const spread = (list, n) => (list.length <= n ? list : Array.from({ length: n }, (_, i) => list[Math.floor((i * list.length) / n)]));

let bad = 0, done = 0, refused = 0, same = 0;
const forged = [];
const names = (await readdir(dir)).filter((f) => f.endsWith('.out')).map((f) => f.slice(0, -4)).sort();
for (const name of names) {
  const out = await readFile(new URL(name + '.out', dir), 'utf8');
  if (out.startsWith('reject ')) continue;
  const root = /^root (0x[0-9a-f]{64})$/m.exec(out)[1];
  const car = new Uint8Array(await readFile(new URL(name + '.car', dir)));
  const { index, blocks } = unpack(car);
  const want = await outcome(pack(index, blocks), root);
  if (want === 'refused') { bad++; console.log(`FAIL ${name}: refused after packing it again unchanged`); continue; }
  const tries = [];
  // The proof is not read by this reader, so only the content (the first member, as the builder sorts the keys) is changed.
  const contentEnd = index.indexOf(',"format":');
  if (!index.startsWith('{"content":') || contentEnd < 0) { bad++; console.log(`FAIL ${name}: its index does not start with its content`); continue; }
  for (const p of spread(places(index).filter((x) => x.at < contentEnd), PER_VECTOR)) tries.push([`index character ${p.at}`, () => pack(changed(index, p), blocks)]);
  const byteSpots = blocks.flatMap((b, i) => spread(Array.from({ length: b.length }, (_, k) => k), 3).map((k) => [i, k]));
  for (const [i, k] of spread(byteSpots, Math.ceil(PER_VECTOR / 2))) {
    tries.push([`block ${i} byte ${k}`, () => {
      const data = Buffer.from(blocks[i]);
      data[k] ^= 1;
      // The index names the block by its CID, so the link follows the change and the container still checks out.
      return pack(index.split(cidText(rawCid(blocks[i]))).join(cidText(rawCid(data))), blocks.map((b, j) => (j === i ? data : b)));
    }]);
  }
  // Two forgeries no single changed value makes. The whole bundle given out as the content of another root: the
  // root and the record that carries it are renamed together, so everything inside still agrees with itself.
  // And a record listed twice.
  const other = root.slice(0, -1) + (root.endsWith('0') ? '1' : '0');
  forged.push([`${name} renamed to another root`, pack(index.split(root).join(other), blocks), other]);
  const ix = JSON.parse(index);
  for (const listName of ['dirs', 'files']) if (ix.content[listName].length) forged.push([`${name} with a record of its ${listName} twice`, pack(JSON.stringify({ ...ix, content: { ...ix.content, [listName]: [...ix.content[listName], ix.content[listName][0]] } }), blocks), root]);
  let vr = 0, vs = 0;
  for (const [what, make] of tries) {
    const got = await outcome(make(), root);
    done++;
    if (got === 'refused') { refused++; vr++; } else if (got === want) { same++; vs++; } else { bad++; if (bad < 15) console.log(`FAIL ${name}: ${what} changed, and the reader gave other content`); }
  }
  console.log(`${name}: ${tries.length} changes, ${vr} refused, ${vs} gave the same content`);
}
for (const [what, car, root] of forged) if (await outcome(car, root) !== 'refused') { bad++; console.log(`FAIL ${what}: accepted`); }
console.log(`${forged.length} forged bundles tried`);
console.log(`${done} changed bundles: ${refused} refused, ${same} the same content, ${bad} FAILED`);
console.log(bad ? 'FAILED' : 'ok');
process.exit(bad ? 1 : 0);
