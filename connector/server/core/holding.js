// The holding area: nothing is ever deleted for good or silently replaced. Deleted items, and the previous version
// of anything replaced, go into a batch here and can be put back with macfiles_restore. Batches older than 30 days
// are removed by themselves while Claude is open. Items that are only in iCloud are not downloaded to be held: they
// go to iCloud's own trash, and the batch records where, so that they can be put back too.
import crypto from 'node:crypto';
import { HOLD, HOLDING_DAYS, OTHER_DISK, log, fence, fs, fsp, path, fmtSize, UserError } from './setup.js';
import { fileStamp, stamp } from '../lib/log.js';
import { moveToTrash } from '../lib/mac.js';
import { fingerprint, sameFiles } from './copying.js';

export async function newBatch(kind) {
  await fsp.mkdir(HOLD, { recursive: true });
  for (let i = 0; i < 50; i++) {
    const name = `${fileStamp()}_${kind}_${crypto.randomBytes(3).toString('hex')}`;
    const dir = path.join(HOLD, name);
    try { await fsp.mkdir(dir); } catch (e) { if (e.code === 'EEXIST') continue; throw e; }
    await fsp.mkdir(path.join(dir, 'files'));
    return { name, dir, kind, when: stamp(), created: Date.now(), items: [] };
  }
  throw new Error('could not create a new batch in the holding area');
}

export async function saveManifest(batch) {
  const file = path.join(batch.dir, 'manifest.json');
  const tmp = `${file}.${process.pid}.tmp`;
  await fsp.writeFile(tmp, JSON.stringify({ name: batch.name, kind: batch.kind, when: batch.when, created: batch.created, items: batch.items }, null, 2));
  await fsp.rename(tmp, file);
}

// Moves one item into the batch. Same disk: a rename. Another disk: a copy, compared file for file with the original
// (folders too, hidden files included), and only then is the original removed.
// An item in Box Drive is always copied and compared too, so that it is safely held before it leaves Box.
export async function holdItem(batch, abs, extra = {}) {
  const place = fence.placeOf(abs);
  const slot = String(batch.items.length + 1);
  const dest = path.join(batch.dir, 'files', slot, path.basename(abs));
  await fsp.mkdir(path.dirname(dest), { recursive: true });
  const st = await fsp.lstat(abs);
  try {
    if (OTHER_DISK || (place && place.box)) throw Object.assign(new Error('to be copied'), { code: 'EXDEV' });
    await fsp.rename(abs, dest);
  } catch (e) {
    if (e.code !== 'EXDEV') throw e;
    const before = await fingerprint(abs, { filtered: false });
    await fsp.cp(abs, dest, { recursive: true, preserveTimestamps: true, errorOnExist: true, force: false, verbatimSymlinks: true });
    const there = await fingerprint(dest, { filtered: false });
    const after = await fingerprint(abs, { filtered: false });
    if (!sameFiles(before, there) || !sameFiles(before, after)) { await fsp.rm(dest, { recursive: true, force: true }); throw new Error('the copy in the holding area did not match the original (it may have changed meanwhile); nothing was moved'); }
    await fsp.rm(abs, { recursive: true, force: true });
  }
  const item = { from: abs, shown: fence.show(abs), held: path.relative(batch.dir, dest), type: st.isDirectory() ? 'folder' : 'file', size: st.isDirectory() ? 0 : st.size, ...extra };
  batch.items.push(item);
  await saveManifest(batch);
  return item;
}

// Puts a COPY of a file into the batch (used before a file is replaced: the original stays in place until the new
// version takes its place in one step).
export async function holdCopy(batch, abs) {
  const slot = String(batch.items.length + 1);
  const dest = path.join(batch.dir, 'files', slot, path.basename(abs));
  await fsp.mkdir(path.dirname(dest), { recursive: true });
  await fsp.copyFile(abs, dest, fs.constants.COPYFILE_EXCL);
  const st = await fsp.stat(abs);
  try { await fsp.utimes(dest, st.atime, st.mtime); } catch { /* best effort */ }
  const item = { from: abs, shown: fence.show(abs), held: path.relative(batch.dir, dest), type: 'file', size: st.size, replaced: true };
  batch.items.push(item);
  await saveManifest(batch);
  return item;
}

// Items only in iCloud: to iCloud's own trash. Returns the items recorded, and those that could not be moved.
export async function trashInICloud(batch, list) {
  const res = await moveToTrash(list);
  const failed = [];
  for (let i = 0; i < list.length; i++) {
    if (res[i].ok) {
      batch.items.push({ from: list[i], shown: fence.show(list[i]), trash: res[i].to, type: 'icloud', size: 0 });
    } else failed.push({ abs: list[i], error: res[i].error });
  }
  await saveManifest(batch);
  return failed;
}

export async function readBatches() {
  let names = [];
  try { names = await fsp.readdir(HOLD); } catch { return []; }
  const out = [];
  for (const n of names.sort().reverse()) {
    if (!/^\d{4}-\d{2}-\d{2}_\d{6}_[a-z-]+_[0-9a-f]+$/.test(n)) continue;
    try {
      const m = JSON.parse(await fsp.readFile(path.join(HOLD, n, 'manifest.json'), 'utf8'));
      out.push({ ...m, dir: path.join(HOLD, n) });
    } catch { /* a batch without a record holds nothing that can be put back by name */ }
  }
  return out;
}

export async function holdingSize() {
  let bytes = 0; let batches = 0;
  for (const b of await readBatches()) { batches++; for (const it of b.items) bytes += it.size || 0; }
  return { bytes, batches };
}

// Removes batches older than the set number of days. Runs at the start and a few times a day.
export async function sweepHolding() {
  const cutoff = Date.now() - HOLDING_DAYS * 86_400_000;
  for (const b of await readBatches()) {
    const created = Number(b.created) || 0;
    if (!created || created >= cutoff) continue;
    const gone = path.join(HOLD, `.removing-${b.name}`);
    try { await fsp.rename(b.dir, gone); await fsp.rm(gone, { recursive: true, force: true }); log('CLEARED', b.name, `older than ${HOLDING_DAYS} days: ${b.items.length} item(s), ${fmtSize(b.items.reduce((n, it) => n + (it.size || 0), 0))} removed for good`); } catch { /* next time */ }
  }
}

// A free name beside `abs`: "name (restored).ext", "name (restored 2).ext", ...
export async function freeName(abs, word) {
  const ext = path.extname(abs); const base = path.basename(abs, ext); const dir = path.dirname(abs);
  for (let i = 1; i < 1000; i++) {
    const cand = path.join(dir, `${base} (${word}${i > 1 ? ` ${i}` : ''})${ext}`);
    try { await fsp.lstat(cand); } catch (e) { if (e.code === 'ENOENT') return cand; throw e; }
  }
  throw new UserError(`No free name could be found beside "${fence.show(abs)}".`);
}

export { UserError };
