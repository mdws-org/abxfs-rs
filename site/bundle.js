// A reader for archive bundles (archive/ARCHIVE.md), for the one case where the endpoints give a root and then
// cannot give the files under it. It checks the container (section 1) and the content (sections 7 to 9) against a
// root the caller already has. It does not read the binding proof: a bundle never says which version is current.
//
// Nothing in a bundle is trusted. Every directory, node, file record and chunk must hash, by keccak-256, to the
// id its parent names, from the root down, and everything is checked before anything is returned.

import { keccak256 } from './keccak-lookup.js';
import { LookupError, entryName, fromHex, toHex } from './chain.js';
import { shown, usable } from './bamfs.js';

const MAX_BUNDLE_BYTES = 64 * 1024 * 1024;
const MAX_BLOCK_BYTES = 1_048_576;
const MAX_NODE_READS = 1_048_576, MAX_ENTRIES = 65_536, MAX_DEPTH = 64;
// What a bundle may come to once its links are followed: a small bundle can name one block many times.
const MAX_CONTENT_BYTES = 256 * 1024 * 1024;
const BAMFS_BACKEND = fromHex('0x91520cdaaab44267e99d08fea7730d7a7c60e9c2');
const ZERO = '0x' + '0'.repeat(64);
const HEADER_START = fromHex('0x3ba265726f6f747381d82a582600'), HEADER_END = fromHex('0x6776657273696f6e01');
const INDEX_CID = [0x01, 0xa9, 0x02, 0x12, 0x20], RAW_CID = [0x01, 0x55, 0x12, 0x20];

const refuse = (message) => { throw new LookupError('check', `the archived copy: ${message}`); };
const concat = (parts) => { const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0)); let at = 0; for (const p of parts) { out.set(p, at); at += p.length; } return out; };
const H = (...parts) => '0x' + toHex(keccak256(concat(parts)));
const be = (b, at, n) => { let v = 0; for (let i = 0; i < n; i++) v = v * 256 + b[at + i]; return v; };
const u48 = (n) => { const b = new Uint8Array(6); for (let i = 5, v = n; i >= 0; i--) { b[i] = v % 256; v = Math.floor(v / 256); } return b; };
const same = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);
const id32 = (v, what) => { if (typeof v !== 'string' || !/^0x[0-9a-f]{64}$/.test(v)) refuse(`${what} is not 32 bytes of hex`); return v; };
const own = (o, k) => (o !== null && typeof o === 'object' && !Array.isArray(o) && Object.hasOwn(o, k) ? o[k] : undefined);
const list = (v, what) => { if (!Array.isArray(v)) refuse(`${what} is not a list`); return v; };
const tooLarge = () => { throw new LookupError('toolarge', `the archived copy holds more than ${MAX_CONTENT_BYTES / 1048576} MiB`); };
const text = (bytes, what) => { try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { return refuse(`${what} is not UTF-8`); } };
const loose = new TextDecoder('utf-8', { fatal: false, ignoreBOM: true });
const asIs = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

const B32 = 'abcdefghijklmnopqrstuvwxyz234567';
function cidText(cid) {
  let out = 'b', bits = 0, acc = 0;
  for (const x of cid) { acc = (acc << 8) | x; bits += 8; while (bits >= 5) { bits -= 5; out += B32[(acc >> bits) & 31]; } acc &= (1 << bits) - 1; }
  return bits ? out + B32[(acc << (5 - bits)) & 31] : out;
}

// The index block and the raw blocks by the text of their CID, each block's bytes checked against its CID.
async function readCar(bytes) {
  if (bytes.length > MAX_BUNDLE_BYTES) throw new LookupError('toolarge', `the archived copy is more than ${MAX_BUNDLE_BYTES / 1048576} MiB`);
  if (bytes.length < 60 || !same(bytes.subarray(0, 14), HEADER_START) || !same(bytes.subarray(51, 60), HEADER_END)) refuse('its header is not a bundle header');
  const indexCid = bytes.subarray(14, 51);
  const blocks = new Map();
  let index = null;
  for (let at = 60; at < bytes.length;) {
    let len = 0, shift = 0, b;
    do {
      if (at >= bytes.length || shift > 21) refuse('a block length is cut short');
      b = bytes[at++];
      len += (b & 0x7f) * 2 ** shift;
      shift += 7;
    } while (b & 0x80);
    const first = index === null, cidLen = first ? 37 : 36;
    if (len < cidLen || at + len > bytes.length) refuse('a block runs past the end');
    const cid = bytes.subarray(at, at + cidLen), data = bytes.subarray(at + cidLen, at + len);
    at += len;
    if (first ? !same(cid, indexCid) || !same(cid.subarray(0, 5), INDEX_CID) : !same(cid.subarray(0, 4), RAW_CID)) refuse('a block has a CID of the wrong kind');
    if (data.length > MAX_BLOCK_BYTES) refuse('a block is larger than 1 MiB');
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', data));
    if (!same(digest, cid.subarray(cidLen - 32))) refuse('a block does not hash to its CID');
    if (first) { index = data; continue; }
    const key = cidText(cid);
    if (blocks.has(key)) refuse('a block is there twice');
    blocks.set(key, data);
  }
  if (index === null) refuse('it has no index');
  return { index, blocks };
}

// The parts of a tree store shared by ABX FS and second-generation BAMFS: nodes by id, each checked against its
// id and its parent's level, and the leaves under a node in order.
function trees(nodes, bytesOf, used, budget) {
  const blob = (id, prefix, level) => {
    if (++budget.reads > MAX_NODE_READS) refuse('it needs too many node reads');
    const held = own(nodes, id);
    if (held === undefined) refuse(`node ${id} is not in it`);
    const b = bytesOf(held, `node ${id}`);
    if (H(Uint8Array.of(prefix), b) !== id) refuse(`node ${id} does not hash to its id`);
    if (!b.length || b[0] > 3 || (level !== undefined && b[0] !== level)) refuse(`node ${id} is at a level its parent does not name`);
    used.add(id);
    return b;
  };
  const leaves = (id, prefix, childBytes, level, out) => {
    const b = blob(id, prefix, level);
    if (b[0] === 0) { out.push(b); return out; }
    const k = b.length >= 3 ? be(b, 1, 2) : 0;
    if (k < 2 || k > 128 || b.length !== 3 + childBytes * k) refuse(`branch ${id} does not hold the children it counts`);
    for (let i = 0; i < k; i++) leaves('0x' + toHex(b.subarray(3 + childBytes * i, 35 + childBytes * i)), prefix, childBytes, b[0] - 1, out);
    return out;
  };
  return { leaves };
}

// Entries are counted as they are read, each time the walk meets them (section 12).
const countEntries = (budget, n) => { if ((budget.entries += n) > MAX_ENTRIES) refuse('it lists too many entries'); };

// The records of one entry leaf: uint8 0, uint16 n, n offsets, then n of (uint8 length, name, uint8 isDir, cid).
function leafEntries(leaf, budget) {
  if (leaf.length < 3) refuse('an entry leaf is too short');
  const n = be(leaf, 1, 2), area = 3 + 2 * n, out = [];
  if (n < 1 || area > leaf.length) refuse('an entry leaf does not hold the entries it counts');
  countEntries(budget, n);
  let at = area;
  for (let i = 0; i < n; i++) {
    if (area + be(leaf, 3 + 2 * i, 2) !== at) refuse('an entry leaf\'s offsets do not match its records');
    if (at >= leaf.length) refuse('an entry leaf ends inside a record');
    const len = leaf[at];
    if (len === 0 || at + len + 34 > leaf.length) refuse('an entry leaf holds a malformed record');
    const flag = leaf[at + 1 + len];
    if (flag > 1) refuse('an entry is neither a file nor a directory');
    out.push({ bytes: leaf.slice(at + 1, at + 1 + len), isDir: flag === 1, cid: '0x' + toHex(leaf.subarray(at + 2 + len, at + 34 + len)) });
    at += 34 + len;
  }
  if (at !== leaf.length) refuse('an entry leaf has bytes after its records');
  return out;
}

// `cid -> record` for a list of directories or files; a CID twice is refused.
function byCid(items, what) {
  const out = new Map();
  for (const x of list(items, what)) {
    const cid = id32(own(x, 'cid'), `a CID in ${what}`);
    if (out.has(cid)) refuse(`${cid} is in ${what} twice`);
    out.set(cid, x);
  }
  return out;
}

// What each store's records must hash to. Each returns the entries of a directory, as { bytes, isDir, cid } with
// `bytes` the name as it is listed, or the bytes of a file with the facts the viewer shows about it.
function abxfs(c, bytesOf, used, budget) {
  const { leaves } = trees(own(c, 'nodes'), bytesOf, used.nodes, budget);
  return {
    dir(cid, d) {
      const root = id32(own(d, 'root'), 'a directory root');
      if (H(Uint8Array.of(0x32), fromHex(root)) !== cid) refuse(`directory ${cid}: its root does not hash to its CID`);
      return root === ZERO ? [] : leaves(root, 0x42, 36, undefined, []).flatMap((leaf) => leafEntries(leaf, budget));
    },
    file(cid, f) {
      const root = id32(own(f, 'root'), 'a file root'), codec = id32(own(f, 'codec'), 'a codec'), outputHash = id32(own(f, 'outputHash'), 'an output hash');
      const mimeBytes = bytesOf(own(f, 'mime'), 'a file type');
      if (mimeBytes.length < 1 || mimeBytes.length > 127) refuse(`file ${cid}: its type is not 1 to 127 bytes`);
      if (H(Uint8Array.of(0x31), fromHex(root), keccak256(mimeBytes), fromHex(codec), fromHex(outputHash)) !== cid) refuse(`file ${cid}: its record does not hash to its CID`);
      if ((codec === ZERO) !== (outputHash === ZERO)) refuse(`file ${cid}: its codec and output hash do not go together`);
      const end = fromHex(codec).indexOf(0);
      const info = { root, mimeBytes, mime: loose.decode(mimeBytes), codec, outputHash, codecName: codec === ZERO ? '' : String.fromCharCode(...fromHex(codec).subarray(0, end < 0 ? 32 : end)) };
      if (codec !== ZERO) {
        const body = bytesOf(own(f, 'content'), `the content of file ${cid}`);
        if (H(body) !== outputHash) refuse(`file ${cid}: its content does not hash to its output hash`);
        return { body, info };
      }
      if (own(f, 'content') !== undefined) refuse(`file ${cid} carries content it has no codec for`);
      if (root === ZERO) return { body: new Uint8Array(0), info };
      const parts = [];
      for (const leaf of leaves(root, 0x41, 42, undefined, [])) {
        if (leaf.length < 39 || (leaf.length - 1) % 38) refuse('a chunk leaf does not hold whole chunks');
        for (let at = 1; at < leaf.length; at += 38) {
          const id = '0x' + toHex(leaf.subarray(at, at + 32)), ch = own(own(c, 'chunks'), id);
          if (ch === undefined) refuse(`chunk ${id} is not in it`);
          const backend = own(ch, 'backend'), data = bytesOf(own(ch, 'data'), `chunk ${id}`);
          if (typeof backend !== 'string' || !/^0x[0-9a-f]{40}$/.test(backend)) refuse(`chunk ${id}: its backend is not an address`);
          if (!data.length || data.length !== be(leaf, at + 32, 6)) refuse(`chunk ${id} is not the size its leaf names`);
          if (H(Uint8Array.of(0x30), fromHex(backend), fromHex(id32(own(ch, 'inputHash'), 'an input hash')), keccak256(data), u48(data.length)) !== id) refuse(`chunk ${id} does not hash to its id`);
          used.chunks.add(id);
          parts.push(data);
        }
      }
      return { body: concat(parts), info };
    },
  };
}

// A BAMFS name as it is listed: valid UTF-8, without a leading byte-order mark.
const bamfsName = (e) => ({ ...e, bytes: new TextEncoder().encode(text(e.bytes, 'an entry name')) });
function bamfsFile(cid, f, bytesOf, prefix, committed, generation, stored) {
  const outputHash = id32(own(f, 'outputHash'), 'an output hash'), compression = own(f, 'compression');
  const mimeBytes = bytesOf(own(f, 'mime'), 'a file type'), mime = text(mimeBytes, 'a file type');
  if (!Number.isInteger(compression) || compression < 0 || compression > 255) refuse(`file ${cid}: its compression is not a byte`);
  if (H(Uint8Array.of(prefix), committed, keccak256(mimeBytes), Uint8Array.of(compression), fromHex(outputHash)) !== cid) refuse(`file ${cid}: its record does not hash to its CID`);
  let body;
  if (compression) {
    body = bytesOf(own(f, 'content'), `the content of file ${cid}`);
    if (H(body) !== outputHash) refuse(`file ${cid}: its content does not hash to its output hash`);
  } else {
    if (outputHash !== ZERO) refuse(`file ${cid} is not compressed but records an output hash`);
    if (own(f, 'content') !== undefined) refuse(`file ${cid} carries content it has no compression for`);
    body = stored();
  }
  return { body, info: shown({ generation, mime, compression, outputHash, size: body.length }) };
}
function bamfsChunk(c, id, bytesOf, used) {
  const held = own(own(c, 'chunks'), id);
  if (held === undefined) refuse(`chunk ${id} is not in it`);
  const data = bytesOf(held, `chunk ${id}`);
  if (H(BAMFS_BACKEND, data) !== id) refuse(`chunk ${id} does not hash to its id`);
  used.chunks.add(id);
  return data;
}

function bamfs2(c, bytesOf, used, budget) {
  const { leaves } = trees(own(c, 'nodes'), bytesOf, used.nodes, budget);
  return {
    dir(cid, d) {
      const root = id32(own(d, 'root'), 'a directory root');
      if (H(Uint8Array.of(0x12), fromHex(root)) !== cid) refuse(`directory ${cid}: its root does not hash to its CID`);
      return leaves(root, 0x22, 36, undefined, []).flatMap((leaf) => leafEntries(leaf, budget)).map(bamfsName);
    },
    file(cid, f) {
      const root = id32(own(f, 'root'), 'a file root'), size = own(f, 'size');
      if (!Number.isSafeInteger(size) || size < 0) refuse(`file ${cid}: its size is not a number`);
      const got = bamfsFile(cid, f, bytesOf, 0x11, fromHex(root), 2, () => {
        const parts = [];
        for (const leaf of leaves(root, 0x21, 42, undefined, [])) {
          if (leaf.length < 35 || (leaf.length - 1) % 34) refuse('a chunk leaf does not hold whole chunks');
          for (let at = 1; at < leaf.length; at += 34) {
            const id = '0x' + toHex(leaf.subarray(at, at + 32)), data = bamfsChunk(c, id, bytesOf, used);
            if (data.length !== be(leaf, at + 32, 2)) refuse(`chunk ${id} is not the size its leaf names`);
            parts.push(data);
          }
        }
        const body = concat(parts);
        if (body.length !== size) refuse(`file ${cid} holds ${body.length} bytes, its record says ${size}`);
        return body;
      });
      got.info.size = size;
      return got;
    },
  };
}

function bamfs1(c, bytesOf, used, budget) {
  return {
    dir(cid, d) {
      const records = list(own(d, 'entries'), 'a directory\'s entries');
      countEntries(budget, records.length);
      const entries = records.map((e) => {
        const isDir = own(e, 'isDir');
        if (typeof isDir !== 'boolean') refuse('an entry is neither a file nor a directory');
        return { bytes: bytesOf(own(e, 'name'), 'an entry name'), isDir, cid: id32(own(e, 'cid'), 'an entry CID') };
      });
      const hashes = entries.map((e) => keccak256(concat([keccak256(e.bytes), fromHex(e.cid), Uint8Array.of(e.isDir ? 1 : 0)])));
      if (H(Uint8Array.of(0x02), keccak256(concat(hashes))) !== cid) refuse(`directory ${cid}: its entries do not hash to its CID`);
      return entries.map(bamfsName);
    },
    file(cid, f) {
      const ids = list(own(f, 'chunks'), 'a file\'s chunks').map((id) => id32(id, 'a chunk id'));
      return bamfsFile(cid, f, bytesOf, 0x01, keccak256(concat(ids.map(fromHex))), 1,
        () => concat(ids.map((id) => bamfsChunk(c, id, bytesOf, used))));
    },
  };
}

// The bundle in `bytes`, as the content under `root`: every byte of it checked, or a LookupError.
//   kind      'directory' or 'file'
//   dirs      directory CID -> its entries, each { bytes, isDir, cid } (`bytes`: the name as section 11 lists it)
//   body(cid) a file's bytes, or undefined for a CID that is not a file under this root
//   tree      the same tree in the shape chain.js's and bamfs.js's walk return, for the worker
async function openBundle(bytes, root) {
  try {
    const { index: indexBytes, blocks } = await readCar(bytes);
    let index;
    try { index = JSON.parse(text(indexBytes, 'its index')); } catch (e) { if (e instanceof LookupError) throw e; refuse('its index is not JSON'); }
    if (own(index, 'root') !== root) refuse('it is of another root');
    const linked = new Set();
    const used = { nodes: new Set(), chunks: new Set() }, budget = { reads: 0, entries: 0, bytes: 0 };
    // Every byte string is counted each time it is read, before its blocks are joined.
    const charge = (n) => { if ((budget.bytes += n) > MAX_CONTENT_BYTES) tooLarge(); };
    const bytesOf = (v, what) => {
      if (typeof v === 'string') { if (!/^0x([0-9a-f]{2})*$/.test(v)) refuse(`${what} is not hex`); charge(v.length / 2 - 1); return fromHex(v); }
      const parts = list(v, what).map((link) => {
        const cid = own(link, '/');
        if (typeof cid !== 'string' || !blocks.has(cid)) refuse(`${what} names a block that is not in it`);
        linked.add(cid);
        charge(blocks.get(cid).length);
        return blocks.get(cid);
      });
      return concat(parts);
    };
    const c = own(index, 'content'), store = own(c, 'store');
    const rules = store === 'abxfs' ? abxfs(c, bytesOf, used, budget) : store === 'bamfs2' ? bamfs2(c, bytesOf, used, budget) : store === 'bamfs1' ? bamfs1(c, bytesOf, used, budget) : refuse('it is of a store this viewer does not know');
    const dirList = byCid(own(c, 'dirs'), 'its directories'), fileList = byCid(own(c, 'files'), 'its files');
    for (const cid of dirList.keys()) if (fileList.has(cid)) refuse(`${cid} is both a directory and a file`);

    const dirs = new Map(), files = new Map(), within = new Set(), under = new Map();
    const file = (cid) => {
      if (!files.has(cid)) {
        if (!fileList.has(cid)) refuse(`file ${cid} is not in it`);
        files.set(cid, rules.file(cid, fileList.get(cid)));
      }
    };
    // A directory under two names is read once and counted at each: `under` holds what one occurrence adds
    // (its entries, its files' bytes, the levels below it), so that the listing cannot outgrow the limits.
    const dir = (cid, depth) => {
      if (within.has(cid)) refuse(`directory ${cid} contains itself`);
      if (depth > MAX_DEPTH) refuse('its directories nest too deep');
      if (under.has(cid)) {
        const again = under.get(cid);
        if (depth + again.levels > MAX_DEPTH) refuse('its directories nest too deep');
        countEntries(budget, again.entries);
        return again;
      }
      if (!dirList.has(cid)) refuse(`directory ${cid} is not in it`);
      const entries = rules.dir(cid, dirList.get(cid));
      if (new Set(entries.map((e) => toHex(e.bytes))).size !== entries.length) refuse(`directory ${cid} lists a name twice`);
      const mine = { entries: entries.length, bytes: 0, levels: 0 };
      within.add(cid);
      for (const e of entries) {
        if (e.isDir) { const sub = dir(e.cid, depth + 1); mine.entries += sub.entries; mine.bytes += sub.bytes; mine.levels = Math.max(mine.levels, sub.levels + 1); } else { file(e.cid); mine.bytes += files.get(e.cid).body.length; }
        if (mine.bytes > MAX_CONTENT_BYTES) tooLarge();
      }
      within.delete(cid);
      dirs.set(cid, entries);
      under.set(cid, mine);
      return mine;
    };
    const kind = dirList.has(root) ? 'directory' : 'file';
    if (kind === 'directory') dir(root, 0); else file(root);

    const count = (o) => (o !== null && typeof o === 'object' ? Object.keys(o).length : 0);
    if (dirs.size !== dirList.size || files.size !== fileList.size || used.nodes.size !== count(own(c, 'nodes')) || used.chunks.size !== count(own(c, 'chunks'))) refuse('it holds something the root does not reach');
    if (linked.size !== blocks.size) refuse('it holds a block nothing names');

    return { kind, store, dirs, body: (cid) => files.get(cid)?.body, tree: treeOf(root, kind, store, dirs, files) };
  } catch (e) {
    if (e instanceof LookupError) throw e;
    throw new LookupError('check', `the archived copy could not be read (${e.message})`);
  }
}

// The names and paths as the chain readers give them: chain.js's rules for ABX FS, bamfs.js's for BAMFS.
function treeOf(root, kind, store, dirs, files) {
  // `archive` marks a record the chain readers cannot use: it lacks what only the stores report.
  const sized = (cid) => { const f = files.get(cid); return { ...f.info, ...(store === 'abxfs' ? { size: f.body.length } : {}), archive: true }; };
  if (kind === 'file') return { kind, info: sized(root) };
  const items = [];
  const walk = (cid, prefix) => {
    for (const e of dirs.get(cid)) {
      const { name, valid } = store === 'abxfs' ? entryName(e.bytes) : ((t) => ({ name: t, valid: usable(t) }))(asIs.decode(e.bytes));
      if (!valid) { items.push({ path: prefix + name, cid: e.cid, isDir: e.isDir, invalid: true, info: e.isDir || store !== 'abxfs' ? null : sized(e.cid) }); continue; }
      if (e.isDir) { items.push({ path: prefix + name + '/', cid: e.cid, isDir: true }); walk(e.cid, prefix + name + '/'); } else items.push({ path: prefix + name, cid: e.cid, isDir: false, info: sized(e.cid) });
    }
  };
  walk(root, '');
  return { kind, items };
}

export { MAX_BUNDLE_BYTES, openBundle };
