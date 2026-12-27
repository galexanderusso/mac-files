// Copies that are checked. A copy is made in the connector's staging folder, compared with the original file for
// file (SHA-256), and only then put in place in one step. If anything differs, nothing is put in place.
// Inside a folder, items the fence never reaches (hidden items, links, the keep-out list, key files, applications)
// are left out of a copy and named in the reply.
import crypto from 'node:crypto';
import { STAGING, fence, fs, fsp, path, UserError } from './setup.js';
import { fileStamp } from '../lib/log.js';

export function sha256File(abs) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha256');
    const s = fs.createReadStream(abs);
    s.on('error', reject);
    s.on('data', (c) => h.update(c));
    s.on('end', () => resolve(h.digest('hex')));
  });
}

// What a copy of `abs` takes: { files: Map(rel -> {size, hash}), left: [{rel, why}], bytes }.
export async function fingerprint(abs, { hash = true, filtered = true } = {}) {
  const top = await fsp.lstat(abs);
  const out = { files: new Map(), folders: [], left: [], bytes: 0 };
  if (top.isFile()) { out.files.set('', { size: top.size, hash: hash ? await sha256File(abs) : '' }); out.bytes = top.size; return out; }
  const stack = [''];
  while (stack.length) {
    const rel = stack.pop();
    const ents = await fsp.readdir(path.join(abs, rel), { withFileTypes: true });
    for (const e of ents) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      const p = path.join(abs, r);
      if (filtered) {
        if (e.isSymbolicLink()) { out.left.push({ rel: r, why: 'a link' }); continue; }
        if (e.name.startsWith('.')) { if (e.name !== '.DS_Store' && e.name !== '.localized') out.left.push({ rel: r, why: 'hidden' }); continue; }
        const place = fence.placeOf(p);
        const why = place ? fence.itemReason(p, place) : '';
        if (why) { out.left.push({ rel: r, why: why.replace(/^it is /, '') }); continue; }
      }
      if (e.isDirectory()) { out.folders.push(r); stack.push(r); continue; }
      if (!e.isFile()) { out.left.push({ rel: r, why: 'not a regular file' }); continue; }
      const st = await fsp.lstat(p);
      out.bytes += st.size;
      out.files.set(r, { size: st.size, hash: hash ? await sha256File(p) : '' });
    }
  }
  return out;
}

export function sameFiles(a, b) {
  if (a.files.size !== b.files.size) return false;
  for (const [k, v] of a.files) {
    const w = b.files.get(k) || b.files.get(k.normalize('NFC')) || b.files.get(k.normalize('NFD'));
    if (!w || w.size !== v.size || w.hash !== v.hash) return false;
  }
  return true;
}

export async function newStage(name) {
  const dir = path.join(STAGING, `${fileStamp()}_${crypto.randomBytes(4).toString('hex')}`);
  await fsp.mkdir(dir, { recursive: true });
  return { dir, at: path.join(dir, name), clear: () => fsp.rm(dir, { recursive: true, force: true }).catch(() => {}) };
}

// Copies src (file or folder) into the staging folder, leaving out what the fence never reaches, and checks the copy.
// Returns { stage, print, left }. The caller puts stage.at in place (placeStaged) or clears it.
export async function stageCopy(src) {
  const print = await fingerprint(src);
  const st = await fsp.lstat(src);
  const stage = await newStage(path.basename(src));
  try {
    if (st.isFile()) {
      await fsp.copyFile(src, stage.at, fs.constants.COPYFILE_EXCL);
      try { await fsp.utimes(stage.at, st.atime, st.mtime); } catch { /* best effort */ }
    } else {
      await fsp.mkdir(stage.at);
      for (const f of [...print.folders].sort()) await fsp.mkdir(path.join(stage.at, f), { recursive: true });
      for (const rel of print.files.keys()) {
        const from = path.join(src, rel); const to = path.join(stage.at, rel);
        await fsp.mkdir(path.dirname(to), { recursive: true });
        await fsp.copyFile(from, to, fs.constants.COPYFILE_EXCL);
        try { const s2 = await fsp.stat(from); await fsp.utimes(to, s2.atime, s2.mtime); } catch { /* best effort */ }
      }
    }
    const again = await fingerprint(stage.at, { filtered: false });
    // A file that changed while it was being copied is caught here as well.
    const now = await fingerprint(src);
    if (!sameFiles(print, again) || !sameFiles(print, now)) throw new UserError(`The copy of "${fence.show(src)}" did not match the original (the original may have changed while it was copied). Nothing was put in place.`);
    return { stage, print, left: print.left };
  } catch (e) { await stage.clear(); throw e; }
}

// Puts a staged item at dest, which must not exist. Same disk: one rename. Another disk: a copy, checked again.
export async function placeStaged(stage, dest, print) {
  await fsp.mkdir(path.dirname(dest), { recursive: true });
  try { await fsp.lstat(dest); throw Object.assign(new UserError(`"${fence.show(dest)}" already exists.`), { code: 'EEXIST' }); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  try {
    await fsp.rename(stage.at, dest);
  } catch (e) {
    if (e.code !== 'EXDEV') throw e;
    await fsp.cp(stage.at, dest, { recursive: true, preserveTimestamps: true, errorOnExist: true, force: false });
    const there = await fingerprint(dest, { filtered: false });
    if (!sameFiles(print, there)) { await fsp.rm(dest, { recursive: true, force: true }); throw new UserError(`The copy at "${fence.show(dest)}" did not match the original. It was removed again; nothing changed.`); }
  } finally { await stage.clear(); }
}

// A name that is free at `dest`: the name itself, else "name 2.ext", "name 3.ext" (the way Finder numbers copies).
// taken: names already given out in the same request.
export async function numbered(dest, taken = new Set()) {
  const ext = path.extname(dest); const base = path.basename(dest, ext); const dir = path.dirname(dest);
  for (let i = 1; i < 1000; i++) {
    const cand = i === 1 ? dest : path.join(dir, `${base} ${i}${ext}`);
    if (taken.has(cand.toLowerCase())) continue;
    try { await fsp.lstat(cand); } catch (e) { if (e.code === 'ENOENT') return cand; throw e; }
  }
  throw new UserError(`No free name could be found for "${fence.show(dest)}".`);
}
