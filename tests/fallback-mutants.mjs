// The built worker with one part of the archive fallback removed at a time; tests/fallback.mjs or
// tests/fallback-state.mjs must FAIL against each.
// usage: tools/build-view.py && node tests/fallback-mutants.mjs
import { readFile, writeFile, rm } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
const root = join(new URL('.', import.meta.url).pathname, '..');
const src = await readFile(join(root, 'view-dist/_abxfs/sw.js'), 'utf8');
const MUTANTS = [
  ['a failed check staying a failure', "    if (e.kind !== 'rpc') throw e;\n    let got;", '    let got;'],
  ['the 5 minute hold', 'const until = Date.now() + ARCHIVE_HOLD_MS;', 'const until = Date.now() + ARCHIVE_HOLD_MS * 1000;'],
  ['a tree from the archive read again after the hold', "  if (treeHeld.has(root) && treeHeld.get(root) <= Date.now()) { treeHeld.delete(root); trees.delete(root); }", ''],
  ['the download stopping at the limit', "    if (n > limit) { rd.cancel().catch(() => {}); return null; }", ''],
  ['the endpoints\' error shown when the archive fails', "throw a.kind === 'toolarge' ? a : e;", 'throw a;'],
  ['a bundle only of the root asked for', '.filter((v) => v.root === root && v.project.chain === target.chainId)', '.filter((v) => v.project.chain === target.chainId)'],
  ['the page for a project with no root', "      if (e.kind === 'rpc' && target.kind === 'project') return await noRootPage(request, e);", ''],
  ['the offer naming the newest version\'s own address', "const at = newest && viewUrl({ kind: 'root', chainId: target.chainId, root: newest.root }, self.location);", "const at = newest && viewUrl(target, self.location);"],
  ['the source header', "    if (fromBundle.has(entry.cid)) headers['x-abxfs-source'] = 'archive; checked against the root';", ''],
  ['the source header only on files from a bundle', "if (fromBundle.has(entry.cid)) headers['x-abxfs-source']", "if (true) headers['x-abxfs-source']"],
  ['the archive named to the info page', "      if (treeHeld.has(root) || [...tree.files.values()].some((f) => fromBundle.has(f.cid))) out.archive = new URL(ARCHIVE).host;", ''],
  ['the archive named only after a fallback', "if (treeHeld.has(root) || [...tree.files.values()].some((f) => fromBundle.has(f.cid))) out.archive", "out.archive"],
  ['the archive asked only when no endpoint could be reached', "  try { return await read(); } catch (e) {\n    if (e.kind !== 'rpc') throw e;", "  try { await read(); throw new LookupError('rpc', 'x'); } catch (e) {\n    if (e.kind !== 'rpc') throw e;"],
  ['a bundle\'s own hold, not the slot\'s', "(bundle) => { treeHeld.set(root, bundle.until); return bundle.tree; }", "(bundle) => { treeHeld.set(root, archived.until); return bundle.tree; }"],
  ['a manifest org that is a string', "typeof v.project.org === 'string' && v.project.org.toLowerCase() === target.org", "String(v.project.org).toLowerCase() === target.org"],
  ['the archive\'s address fixed in the build', "for (const url of [`${ARCHIVE}manifest.json`, OWN_MANIFEST]) {", "for (const url of [(custom || ARCHIVE) + 'manifest.json', OWN_MANIFEST]) {"],
];
// What changes no outcome when removed alone: another check covers it, or it only saves a wait.
const SECOND_GUARDS = [
  ['the bundle let go when its hold ends (memory only: a held bundle is not used after its hold either way)', "  bundle.then(() => setTimeout(drop, ARCHIVE_HOLD_MS), drop);", "  bundle.catch(drop);"],
  ['the archive mark dropped when the endpoints give a file again (only seen after the file leaves memory)', ".then((body) => { fromBundle.delete(cid); return body; })", ""],
  ['awaiting the no-root page (only matters when the page itself fails, which the org check above prevents)', "return await noRootPage(request, e);", "return noRootPage(request, e);"],
  ['a held bundle used before the endpoints (it saves asking endpoints that have just failed)', "    const got = await archived.bundle.then(take, () => undefined);\n    if (got !== undefined) return got;", ''],
  ['the size in the manifest refused before the download', '    if (entry.bytes > MAX_BUNDLE_BYTES) throw tooLarge();', ''],
];
let bad = 0;
for (const [list, expectCaught] of [[MUTANTS, true], [SECOND_GUARDS, false]]) for (const [i, [what, find, put]] of list.entries()) {
  if (src.split(find).length !== 2) { console.log(`FAIL "${what}" does not match the source exactly once`); bad++; continue; }
  const file = join(root, `view-dist/_abxfs/.sw-mutant-${expectCaught ? 'm' : 'g'}${i}.js`);
  await writeFile(file, src.replace(find, put));
  let r = spawnSync(process.execPath, [join(root, 'tests/fallback.mjs'), file], { encoding: 'utf8' });
  if (r.status === 0) r = spawnSync(process.execPath, [join(root, 'tests/fallback-state.mjs'), file], { encoding: 'utf8' });
  await rm(file);
  const caught = r.status === 1;
  if (caught !== expectCaught) bad++;
  console.log(`${caught === expectCaught ? 'ok  ' : 'FAIL'} without ${what}: ${caught ? 'caught: ' + (r.stdout.split('\n').find((l) => l.startsWith('FAIL')) || '').slice(0, 110) : expectCaught ? 'NOT CAUGHT' : 'no outcome changes'}`);
}
console.log(bad ? `${bad} problem(s)` : `ok: all ${MUTANTS.length} mutants caught, ${SECOND_GUARDS.length} second guards confirmed`);
process.exit(bad ? 1 : 0);
