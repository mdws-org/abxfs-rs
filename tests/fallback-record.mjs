// Record every reply chain.js needs to read one ABX FS root, for tests/fallback.mjs.
// usage: node tests/fallback-record.mjs <chain key> <root> <out.json>
import { createHash } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { CHAINS, readFile, walk } from '../site/chain.js';
const [key, root, out] = process.argv.slice(2);
const chain = CHAINS[key], url = chain.rpcs[chain.rpcs.length - 1];
const real = globalThis.fetch, replies = {};
globalThis.fetch = async (u, init) => {
  const r = await real(u, init), text = await r.text(), { method, params } = JSON.parse(init.body);
  if (r.ok && JSON.parse(text).result !== undefined) replies[`${method} ${JSON.stringify(params)}`] = JSON.parse(text).result;
  return new Response(text, { status: r.status });
};
const ctx = () => ({ chain, url, requests: 0, ethCalls: 0, block: 'latest' });
const tree = await walk(ctx(), root);
const files = {};
for (const f of tree.kind === 'file' ? [{ path: '', cid: root, info: tree.info }] : tree.items.filter((x) => !x.isDir && !x.invalid)) files[f.path] = createHash('sha256').update(await readFile(ctx(), f.cid, f.info)).digest('hex');
await writeFile(out, JSON.stringify({ chain: key, root, files, replies }));
console.log(`recorded ${Object.keys(replies).length} replies for ${Object.keys(files).length} files under ${root}`);
