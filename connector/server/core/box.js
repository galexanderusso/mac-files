// What is particular to Box Drive. It is a full place like the others; where this file treats it otherwise, it is
// because Box itself differs: files may be online only, some kinds open only on Box's website, the folders are shared
// with others, some names are not taken by Box, and a file is in Box only once Box Drive has uploaded it.
import { DATA, fence, fs, fsp, path, log, looksCloudOnly, sleep, ICLOUD_ASK_BYTES, testNumber, UserError } from './setup.js';
import { safeShown } from '../lib/fence.js';
import { fetchFile, uploadStates } from '../lib/mac.js';
import { sha256File } from './copying.js';

// Said with every preview of a change in Box.
export const SHARED = 'This changes Box itself: anyone else who shares that Box folder will see the change too.';

// Kinds of item that Box Drive shows as small files with nothing in them to read: listed, not read.
const WEB_ONLY = {
  boxnote: 'a Box Note', boxcanvas: 'a Box Canvas',
  gdoc: 'a Google document', gsheet: 'a Google document', gslides: 'a Google document',
  url: 'a web link', webloc: 'a web link', website: 'a web link',
};
export const webOnly = (place, ext) => (place && place.box && WEB_ONLY[ext]) || '';

// Fetches files that are only in the cloud, one by one, before anything else is done with them. files: absolute paths
// with their sizes. `nothing` says what was not done ("Nothing was deleted.").
export async function fetchAll(files, nothing) {
  for (const { abs, size } of files) {
    const why = await fetchFile(abs, size);
    if (why) {
      log('OFFLINE', fence.show(abs), `could not be fetched: ${why}`);
      throw new UserError(`"${fence.show(abs)}" is online only and could not be fetched to this Mac (${why}). The Mac may be offline, or the cloud app not running or not signed in: try again later. ${nothing}`);
    }
  }
}

// ---- Names -----------------------------------------------------------------------------------------------------------------
// Names that Box does not take, or that Box Drive leaves un-uploaded, by Box's own help pages (read in December 2026).
// '' when the name is fine.
const BLOCKED = /\.(pst|qbw|qba|qbr|qby|qdt|qbi|nd|des|qbw\.tlg|qba\.tlg)$/i;
export function boxNameProblem(name, isFolder = false) {
  if (name.includes('\\')) return 'it contains a backslash, which Box does not support';
  if (name.includes(':')) return 'it contains a colon (Finder shows it as "/"), which Box does not support';
  if (name !== name.trim()) return 'it begins or ends with a space, which Box does not support';
  if (/[\u0000-\u001f\u007f\u2028\u2029]/.test(name)) return 'it contains control characters';
  if ([...name].length > 255) return 'it is longer than 255 characters';
  if (name.startsWith('~') || /\.(tmp|bak)$/i.test(name)) return 'Box Drive takes it for a temporary or backup file and does not upload it';
  if (!isFolder && /^[0-9a-f]{8}$/i.test(name)) return 'Box Drive takes a name of eight digits (or letters a to f) without an ending for a temporary file';
  if (!isFolder && BLOCKED.test(name)) return 'Box Drive does not upload this kind of file';
  return '';
}

// Refuses, before anything is written, what Box would not take: a folder where the user may only view, a file that may
// not be changed, and names (of the item, of folders that would be made, and of everything inside a folder).
// abs: where the item will stand. own false: its name is unchanged (a move within Box), so it is not judged again. inside: paths, relative to it, of what comes with a folder: [{ rel, folder }].
export async function requireBoxTakes(abs, { isFolder = false, own = true, inside = [], nothing = 'Nothing was done.' } = {}) {
  const bad = (name, why) => { throw new UserError(`"${safeShown(name)}" cannot go into Box under this name: ${why}. Choose another name. ${nothing}`); };
  const why0 = own ? boxNameProblem(path.basename(abs), isFolder) : '';
  if (why0) bad(path.basename(abs), why0);
  let dir = path.dirname(abs);
  for (;;) {
    try { await fsp.lstat(dir); break; } catch (e) { if (e.code !== 'ENOENT') break; }
    const why = boxNameProblem(path.basename(dir), true); // a folder that would be made
    if (why) bad(path.basename(dir), why);
    dir = path.dirname(dir);
  }
  for (const { rel, folder } of inside) { const n = path.basename(rel); const why = boxNameProblem(n, folder); if (why) bad(rel, why); }
  await requireBoxWritable(dir, nothing);
  try { await fsp.lstat(abs); } catch { return; }
  if (!isFolder) await requireBoxWritable(abs, nothing);
}
export async function requireBoxWritable(abs, nothing = 'Nothing was done.') {
  try { await fsp.access(abs, fs.constants.W_OK); } catch {
    throw new UserError(`"${fence.show(abs)}" cannot be changed: Box Drive shows it as view only for this Box account (or locked). ${nothing}`);
  }
}

// ---- An identical file already there ------------------------------------------------------------------------------------------
// Looks in one Box folder for a file with the same contents: sizes first; an online-only file is fetched to compare only
// when the size is the same, and within the 100 MB rule. Returns { same: [paths], notCompared: [paths] }.
// hashOf: gives the fingerprint of the new file, asked for only when a size matches.
export async function identicalIn(dir, size, hashOf) {
  const out = { same: [], notCompared: [] };
  let names = [];
  try { names = await fsp.readdir(dir); } catch { return out; }
  let fetched = 0; let hash = '';
  for (const n of names) {
    const p = path.join(dir, n);
    if (!fence.visibleAt(p)) continue;
    let st; try { st = await fsp.lstat(p); } catch { continue; }
    if (!st.isFile() || st.size !== size) continue;
    if (looksCloudOnly(st, fence.placeOf(p))) {
      if (fetched + size > ICLOUD_ASK_BYTES || await fetchFile(p, size)) { out.notCompared.push(p); continue; }
      fetched += size;
    }
    if (!hash) hash = await hashOf();
    try { if (await sha256File(p) === hash) out.same.push(p); } catch { out.notCompared.push(p); }
  }
  return out;
}

// ---- Proof of upload -----------------------------------------------------------------------------------------------------------
// After every write into Box Drive: whether Box Drive shows the item as uploaded. It counts as proof only when every file
// and folder reads "uploaded" twice, two and four seconds after the write, so that the state of a moment before (of a file
// just replaced, say) is not taken for it.
// What is not proven is kept on a list on this Mac, which the status looks at again.
const WAIT_FILE = path.join(DATA, 'box-waiting.json');
const UPLOAD_WAIT_MS = testNumber('MACFILES_UPLOAD_WAIT_MS', 20_000);
const PROOF_MOST = 3000;
const readWaiting = () => { try { const l = JSON.parse(fs.readFileSync(WAIT_FILE, 'utf8')); return Array.isArray(l) ? l.filter((x) => x && typeof x.p === 'string') : []; } catch { return []; } };
function writeWaiting(list) {
  try { const tmp = `${WAIT_FILE}.${process.pid}.tmp`; fs.writeFileSync(tmp, JSON.stringify(list.slice(-500)), { mode: 0o600 }); fs.renameSync(tmp, WAIT_FILE); } catch { /* the reply says it all the same */ }
}
// The item and everything in it that Box Drive uploads. more: too many to look at all of them.
async function partsOf(abs) {
  const out = [abs]; let more = false;
  let st; try { st = await fsp.lstat(abs); } catch { return { out, more }; }
  const stack = st.isDirectory() ? [abs] : [];
  while (stack.length && !more) {
    const d = stack.pop();
    let ents = []; try { ents = await fsp.readdir(d, { withFileTypes: true }); } catch { more = true; break; }
    for (const e of ents) {
      const p = path.join(d, e.name);
      if (!fence.visibleAt(p)) continue;
      if (out.length >= PROOF_MOST) { more = true; break; }
      out.push(p); if (e.isDirectory()) stack.push(p);
    }
  }
  return { out, more };
}
// The state of each item, everything inside a folder included, read in one go.
async function statesOf(list) {
  const parts = [];
  for (const p of list) parts.push(await partsOf(p));
  const all = await uploadStates(parts.flatMap((x) => x.out));
  let at = 0;
  return parts.map(({ out, more }) => {
    const st = all.slice(at, at += out.length);
    if (st[0] === 'gone') return 'gone';
    if (st.includes('error')) return 'error';
    return !more && st.every((s) => s === 'uploaded') ? 'uploaded' : 'waiting';
  });
}
export async function uploadProof(list) {
  if (!list.length) return [];
  writeWaiting([...readWaiting().filter((x) => !list.includes(x.p)), ...list.map((p) => ({ p, t: Date.now() }))]);
  const until = Date.now() + UPLOAD_WAIT_MS;
  const gap = Math.min(2000, UPLOAD_WAIT_MS);
  const state = new Map(list.map((p) => [p, 'waiting'])); const seen = new Map();
  for (let pass = 1; ; pass++) {
    await sleep(gap);
    const open = list.filter((p) => state.get(p) !== 'uploaded');
    const now = await statesOf(open);
    open.forEach((p, i) => {
      seen.set(p, now[i] === 'uploaded' ? (seen.get(p) || 0) + 1 : 0);
      state.set(p, now[i] !== 'uploaded' ? now[i] : seen.get(p) >= 2 ? 'uploaded' : 'waiting');
    });
    if (list.every((p) => state.get(p) === 'uploaded') || (pass >= 2 && Date.now() >= until)) break;
  }
  const proven = list.filter((p) => state.get(p) === 'uploaded');
  writeWaiting(readWaiting().filter((x) => !proven.includes(x.p)));
  const rest = list.filter((p) => !proven.includes(p));
  for (const p of list) log('UPLOAD', fence.show(p), state.get(p) === 'uploaded' ? 'Box Drive shows it as uploaded' : state.get(p) === 'error' ? 'Box Drive reports a problem' : state.get(p) === 'gone' ? 'no longer there' : 'waiting to upload');
  const word = { error: 'NOT UPLOADED, Box Drive reports a problem with it (look at the Box icon in the menu bar; the file may be above the size limit of the Box account, or the folder view only)', gone: 'NO LONGER THERE: Box Drive may have undone the change (the folder may be view only)' };
  return [
    ...(proven.length ? [`In Box: Box Drive shows ${proven.length === 1 ? `${fence.show(proven[0])} as uploaded` : `all ${proven.length} item(s) as uploaded${rest.length ? ' except those below' : ''}`}.`] : []),
    ...rest.slice(0, 20).map((p) => `${word[state.get(p)] || 'WAITING TO UPLOAD'}: ${fence.show(p)}`),
    ...(rest.length > 20 ? [`...and ${rest.length - 20} more not shown as uploaded`] : []),
    ...(rest.length ? ['Until Box Drive shows an item as uploaded it is on this Mac only: do not say that it is in Box. macfiles_status names what is still waiting.'] : []),
  ];
}
// The state of items that were already there, in words.
export async function uploadWords(list) {
  const now = await statesOf(list);
  return now.map((s) => (s === 'uploaded' ? 'Box Drive shows it as uploaded' : s === 'error' ? 'NOT uploaded, Box Drive reports a problem with it' : 'waiting to upload'));
}
// For the status: what earlier writes left waiting, looked at again now.
export async function stillWaiting() {
  const list = readWaiting();
  const now = await statesOf(list.map((x) => x.p));
  const left = list.map((x, i) => ({ ...x, s: now[i] })).filter((x) => x.s !== 'uploaded' && x.s !== 'gone');
  if (left.length !== list.length) writeWaiting(left.map(({ p, t }) => ({ p, t })));
  return left.map((x) => `${fence.show(x.p)} (${x.s === 'error' ? 'Box Drive reports a problem with it' : 'waiting to upload'})`);
}
