// site/bundle.js with one check removed at a time; tests/bundle-vectors.mjs, tests/bundle-tamper.mjs or
// tests/bundle-limits.mjs must FAIL against each.
// usage: node tests/bundle-mutants.mjs
import { readFile, writeFile, rm } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
const root = join(new URL('.', import.meta.url).pathname, '..');
const src = await readFile(join(root, 'site/bundle.js'), 'utf8');
const MUTANTS = [
  ['a node hashing to its id', "if (H(Uint8Array.of(prefix), b) !== id) refuse(`node ${id} does not hash to its id`);", ''],
  ['a directory\'s root hashing to its CID (ABX FS)', "if (H(Uint8Array.of(0x32), fromHex(root)) !== cid) refuse(`directory ${cid}: its root does not hash to its CID`);", ''],
  ['a file\'s record hashing to its CID (ABX FS)', "if (H(Uint8Array.of(0x31), fromHex(root), keccak256(mimeBytes), fromHex(codec), fromHex(outputHash)) !== cid) refuse(`file ${cid}: its record does not hash to its CID`);", ''],
  ['a decoded file hashing to its output hash (ABX FS)', "if (H(body) !== outputHash) refuse(`file ${cid}: its content does not hash to its output hash`);\n        return { body, info };", 'return { body, info };'],
  ['a chunk hashing to its id (ABX FS)', "if (H(Uint8Array.of(0x30), fromHex(backend), fromHex(id32(own(ch, 'inputHash'), 'an input hash')), keccak256(data), u48(data.length)) !== id) refuse(`chunk ${id} does not hash to its id`);", ''],
  ['a directory\'s root hashing to its CID (BAMFS 2)', "if (H(Uint8Array.of(0x12), fromHex(root)) !== cid) refuse(`directory ${cid}: its root does not hash to its CID`);", ''],
  ['a file\'s record hashing to its CID (BAMFS)', "if (H(Uint8Array.of(prefix), committed, keccak256(mimeBytes), Uint8Array.of(compression), fromHex(outputHash)) !== cid) refuse(`file ${cid}: its record does not hash to its CID`);", ''],
  ['a decoded file hashing to its output hash (BAMFS)', "if (H(body) !== outputHash) refuse(`file ${cid}: its content does not hash to its output hash`);\n  } else {", '} else {'],
  ['a chunk hashing to its id (BAMFS)', "if (H(BAMFS_BACKEND, data) !== id) refuse(`chunk ${id} does not hash to its id`);", ''],
  ['a directory\'s entries hashing to its CID (BAMFS 1)', "if (H(Uint8Array.of(0x02), keccak256(concat(hashes))) !== cid) refuse(`directory ${cid}: its entries do not hash to its CID`);", ''],
  ['a name listed once in a directory', "if (new Set(entries.map((e) => toHex(e.bytes))).size !== entries.length) refuse(`directory ${cid} lists a name twice`);", ''],
  ['nothing the root does not reach', "if (dirs.size !== dirList.size || files.size !== fileList.size || used.nodes.size !== count(own(c, 'nodes')) || used.chunks.size !== count(own(c, 'chunks'))) refuse('it holds something the root does not reach');", ''],
  ['a BAMFS name that is UTF-8', "const bamfsName = (e) => ({ ...e, bytes: new TextEncoder().encode(text(e.bytes, 'an entry name')) });", "const bamfsName = (e) => e;"],
  ['a CID once in a list', "if (out.has(cid)) refuse(`${cid} is in ${what} twice`);", ''],
  ['entries counted as a leaf is read', "  countEntries(budget, n);\n", ''],
  ['entries counted as a list is read (BAMFS 1)', "      countEntries(budget, records.length);\n", ''],
  ['entries counted each time a directory is met', "        countEntries(budget, again.entries);\n", ''],
  ['levels counted each time a directory is met', "if (depth + again.levels > MAX_DEPTH) refuse('its directories nest too deep');", ''],
  ['no more than 64 levels', "      if (depth > MAX_DEPTH) refuse('its directories nest too deep');\n      if (under.has(cid)) {", '      if (under.has(cid)) {'],
  ['bytes counted before blocks are joined', "        charge(blocks.get(cid).length);\n", ''],
  ['bytes counted each time a file is met', "        if (mine.bytes > MAX_CONTENT_BYTES) tooLarge();\n", ''],
  ['one byte-order mark dropped from a BAMFS name, not two', "(asIs.decode(e.bytes));", "(text(e.bytes, 'an entry name'));"],
];
// Rules of archive/ARCHIVE.md that the reader keeps, and whose removal alone cannot change what is served: what
// each one looks at is already bound to the root by a hash above it, or another check refuses the same bundle.
const SECOND_GUARDS = [
  ['a block hashing to its CID', "if (!same(digest, cid.subarray(cidLen - 32))) refuse('a block does not hash to its CID');", ''],
  ['a node at the level its parent names', "|| (level !== undefined && b[0] !== level)", ''],
  ['a directory not inside itself', "if (within.has(cid)) refuse(`directory ${cid} contains itself`);", ''],
  ['a codec and an output hash together (ABX FS)', "if ((codec === ZERO) !== (outputHash === ZERO)) refuse(`file ${cid}: its codec and output hash do not go together`);", ''],
  ['no output hash on an uncompressed file (BAMFS)', "if (outputHash !== ZERO) refuse(`file ${cid} is not compressed but records an output hash`);", ''],
  ['a file as long as its record says (BAMFS 2)', "if (body.length !== size) refuse(`file ${cid} holds ${body.length} bytes, its record says ${size}`);", ''],
  ['a chunk as long as its leaf says (ABX FS)', "if (!data.length || data.length !== be(leaf, at + 32, 6)) refuse(`chunk ${id} is not the size its leaf names`);", ''],
  ['a chunk as long as its leaf says (BAMFS 2)', "if (data.length !== be(leaf, at + 32, 2)) refuse(`chunk ${id} is not the size its leaf names`);", ''],
  ['a file type of 1 to 127 bytes (ABX FS)', "if (mimeBytes.length < 1 || mimeBytes.length > 127) refuse(`file ${cid}: its type is not 1 to 127 bytes`);", ''],
  ['a branch of 2 to 128 children', "if (k < 2 || k > 128 || b.length !== 3 + childBytes * k) refuse(`branch ${id} does not hold the children it counts`);", ''],
  ['a CID in one list only', "for (const cid of dirList.keys()) if (fileList.has(cid)) refuse(`${cid} is both a directory and a file`);", ''],
  ['every block named by the index', "if (linked.size !== blocks.size) refuse('it holds a block nothing names');", ''],
  ['a bundle of the root asked for', "if (own(index, 'root') !== root) refuse('it is of another root');", ''],
];
const run = (file) => {
  for (const test of ['bundle-vectors.mjs', 'bundle-tamper.mjs', 'bundle-limits.mjs']) {
    const r = spawnSync(process.execPath, [join(root, 'tests', test), file], { encoding: 'utf8' });
    if (r.status !== 0) return { status: r.status, stdout: r.stdout, test };
  }
  return { status: 0, stdout: '' };
};
let bad = 0;
for (const [list, expectCaught] of [[MUTANTS, true], [SECOND_GUARDS, false]]) for (const [i, [what, find, put]] of list.entries()) {
  if (src.split(find).length !== 2) { console.log(`FAIL "${what}" does not match the source exactly once`); bad++; continue; }
  const file = join(root, `site/.bundle-mutant-${expectCaught ? 'm' : 'g'}${i}.js`);
  await writeFile(file, src.replace(find, put));
  const r = run(file);
  await rm(file);
  const caught = r.status === 1;
  if (caught !== expectCaught) bad++;
  console.log(`${caught === expectCaught ? 'ok  ' : 'FAIL'} without ${what}: ${caught ? `caught by ${r.test}: ` + (r.stdout.split('\n').find((l) => l.startsWith('FAIL')) || '').slice(0, 100) : expectCaught ? 'NOT CAUGHT' : 'no outcome changes'}`);
}
console.log(bad ? `${bad} problem(s)` : `ok: all ${MUTANTS.length} mutants caught, ${SECOND_GUARDS.length} second guards confirmed`);
process.exit(bad ? 1 : 0);
