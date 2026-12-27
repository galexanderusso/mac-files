// Tool: macfiles_find. Spotlight first, limited to the allowed places; a walk of the folders where Spotlight does not
// cover a place. Spotlight only finds: every result passes the fence like any other path.
import { z } from 'zod';
import { fence, log, fsp, path, fmtSize, fmtDate, parseDate, extOf, looksCloudOnly, recentlyNoted, testNumber, UserError } from '../core/setup.js';
import { fold } from '../lib/fence.js';
import { mdfind, spotlightIndexing, spotlightText, datesAdded, spotlightSwitchedOff } from '../lib/mac.js';
import { tool, RO } from '../core/server.js';

// ---- Which mode answers for a place ------------------------------------------------------------------------------------
// Spotlight's list of excluded folders cannot be read by an ordinary program, so the connector asks: it takes a file
// of the place that is more than an hour old and asks Spotlight for its exact name, limited to the place. Found:
// Spotlight answers for that place. Not found (excluded, or still being indexed) or no such file: the walk answers.
// Looked at again after an hour (see below).
const modes = new Map();
async function sampleFile(dir) {
  const cutoff = Date.now() - 3_600_000;
  const queue = [dir];
  let looked = 0;
  while (queue.length && looked < 400) {
    const d = queue.shift();
    let ents = [];
    try { ents = await fsp.readdir(d, { withFileTypes: true }); } catch { continue; }
    for (const e of ents) {
      looked++;
      const p = path.join(d, e.name);
      if (!fence.visibleAt(p) || e.isSymbolicLink() || /["\\*?]/.test(e.name)) continue;
      if (e.isDirectory()) { if (!fence.isSkipFolder(e.name) && queue.length < 50) queue.push(p); continue; }
      if (!e.isFile()) continue;
      try { if ((await fsp.lstat(p)).mtimeMs < cutoff) return p; } catch { /* gone */ }
    }
  }
  return null;
}
// How long a walk of one place may take.
const WALK_MS = testNumber('MACFILES_WALK_MS', 25_000);
export async function modeOf(place, force = false) {
  // Box Drive is always walked: Box says that Spotlight does not cover it, and though Spotlight knows the files kept on
  // the Mac, nothing would tell which online-only ones are missing from its answer.
  if (place.box) return { mode: 'walk', why: 'Spotlight does not cover all of Box Drive', when: Date.now() };
  // (A place where Spotlight did not find the test file is looked at again after ten minutes: it may have been
  // still taking new files in.)
  const known = modes.get(place.abs);
  if (known && !force && Date.now() - known.when < (known.mode === 'spotlight' ? 3_600_000 : 600_000)) return known;
  let m;
  const idx = await spotlightIndexing();
  if (!idx.on) m = { mode: 'walk', why: spotlightSwitchedOff() ? 'Spotlight switched off for this run' : 'Spotlight indexing is off on this Mac' };
  else {
    const sample = await sampleFile(place.abs);
    if (!sample) m = { mode: 'walk', why: 'no file older than an hour to test Spotlight with (a small place: the walk is quick)' };
    else {
      const hits = await mdfind(place.abs, `kMDItemFSName == "${path.basename(sample)}"`, { timeout: 15_000 });
      m = hits && hits.some((h) => fence.under(h, sample) && fence.under(sample, h)) ? { mode: 'spotlight', why: 'Spotlight answered for a test file' } : { mode: 'walk', why: hits ? 'Spotlight did not find a test file here (the place is excluded from Spotlight, or still being indexed)' : 'Spotlight did not answer' };
    }
  }
  m.when = Date.now();
  modes.set(place.abs, m);
  return m;
}

// ---- The tool --------------------------------------------------------------------------------------------------------------
tool('macfiles_find', {
  title: 'Find files by name, type and date',
  description: 'Find files and folders across the places (Desktop, Downloads, Documents, iCloud Drive, Box Drive) by name, type and date: date added and date modified. Covers "recent files" (modified_after) and "old downloads" (in ~/Downloads, added_before). Uses Spotlight, with a walk of the folders where Spotlight does not cover a place; nothing is downloaded. Never searches inside files. This is the route for finding files in Box (also what is new there); if the walk of a very large Box Drive stops early, the reply says so: narrow the search with in.',
  inputSchema: {
    name: z.string().optional().describe('Words of the name; every word must appear (capitals and accents ignored)'),
    types: z.array(z.string()).optional().describe('File endings such as ["pdf","docx"], or "folder"'),
    in: z.string().optional().describe('Limit to one place or folder, e.g. "~/Downloads" or "iCloud Drive/Travel"'),
    added_after: z.string().optional().describe('YYYY-MM-DD'),
    added_before: z.string().optional().describe('YYYY-MM-DD'),
    modified_after: z.string().optional().describe('YYYY-MM-DD'),
    modified_before: z.string().optional().describe('YYYY-MM-DD'),
    sort: z.enum(['newest', 'oldest', 'name', 'largest']).default('newest').describe('newest/oldest: by date added when a date-added limit is given, else by date modified'),
    limit: z.number().int().min(1).max(300).default(50),
  },
  annotations: RO,
}, async (a) => {
  const words = a.name ? fold(spotlightText(a.name)).split(/\s+/).filter(Boolean) : [];
  const typeList = (a.types || []).map((x) => String(x).toLowerCase().replace(/^\*?\./, '').trim()).filter(Boolean);
  const wantFolders = typeList.includes('folder') || typeList.includes('folders');
  const exts = new Set(typeList.filter((x) => x !== 'folder' && x !== 'folders').map(spotlightText).filter(Boolean));
  const addedAfter = parseDate(a.added_after, 'added_after'); const addedBefore = parseDate(a.added_before, 'added_before');
  const modAfter = parseDate(a.modified_after, 'modified_after'); const modBefore = parseDate(a.modified_before, 'modified_before');
  if (!words.length && !typeList.length && addedAfter == null && addedBefore == null && modAfter == null && modBefore == null) throw new UserError('Give at least a name, a type or a date to look for.');
  const byAdded = addedAfter != null || addedBefore != null;

  // Where to look.
  let scopes;
  if (a.in && a.in.trim()) {
    const t = fence.resolve(a.in, { forList: true });
    if (!t.exists || !t.lst.isDirectory()) throw new UserError(`"${t.shown}" is not a folder.`);
    if (t.place.access === 'destination') throw new UserError('Box Drive is a destination only in Mac Files\' settings on this Mac: it is not searched.');
    scopes = [{ dir: t.abs, place: t.place }];
  } else scopes = fence.places.filter((p) => p.access !== 'destination' && p.exists && !fence.places.some((o) => o !== p && o.access !== 'destination' && fence.under(p.abs, o.abs) && o.abs !== p.abs)).map((p) => ({ dir: p.abs, place: p }));

  const matchesName = (n) => { const f = fold(n); return words.every((w) => f.includes(w)); };
  const matchesType = (n, isDir) => (!typeList.length) || (isDir ? wantFolders : exts.has(extOf(n)));
  const underSkip = (abs, place) => path.relative(place.abs, abs).split(path.sep).slice(0, -1).some((x) => fence.isSkipFolder(x));

  const found = new Map(); // folded real path -> item
  const used = [];
  for (const s of scopes) {
    const m = await modeOf(s.place);
    let paths = null;
    if (m.mode === 'spotlight') {
      const q = [];
      for (const w of words) q.push(`kMDItemFSName == "*${w}*"cd`);
      const tq = [...exts].map((e) => `kMDItemFSName == "*.${e}"c`);
      if (wantFolders) tq.push('kMDItemContentType == "public.folder"');
      if (tq.length) q.push(`(${tq.join(' || ')})`);
      const iso = (ms) => `$time.iso(${new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z')})`;
      if (addedAfter != null) q.push(`kMDItemDateAdded >= ${iso(addedAfter)}`);
      if (addedBefore != null) q.push(`kMDItemDateAdded < ${iso(addedBefore)}`);
      if (modAfter != null) q.push(`kMDItemFSContentChangeDate >= ${iso(modAfter)}`);
      if (modBefore != null) q.push(`kMDItemFSContentChangeDate < ${iso(modBefore)}`);
      paths = await mdfind(s.dir, q.join(' && '), { timeout: 30_000 });
      used.push(`${fence.show(s.dir)}: ${paths ? 'Spotlight' : 'walk (Spotlight did not answer)'}`);
    } else used.push(`${fence.show(s.dir)}: walk (${m.why})`);
    if (!paths) {
      paths = [];
      const queue = [s.dir]; let seen = 0; let late = false; const until = Date.now() + WALK_MS;
      while (queue.length && seen < 300_000 && Date.now() < until) {
        const d = queue.shift();
        let ents = [];
        // (A folder of Box Drive may have to be listed from Box first, so the time limit holds for one folder too.)
        let timer;
        const limit = new Promise((resolve) => { timer = setTimeout(() => resolve(null), Math.max(1, until - Date.now())); });
        try { ents = await Promise.race([fsp.readdir(d, { withFileTypes: true }), limit]); } catch { continue; } finally { clearTimeout(timer); }
        if (!ents) { late = true; break; }
        for (const e of ents) {
          seen++;
          const p = path.join(d, e.name);
          if (!fence.visibleAt(p) || e.isSymbolicLink()) continue;
          if (e.isDirectory()) { if (!fence.isSkipFolder(e.name)) queue.push(p); }
          if ((e.isFile() || e.isDirectory()) && matchesName(e.name) && matchesType(e.name, e.isDirectory())) paths.push(p);
        }
      }
      if (queue.length || late) used[used.length - 1] += '; STOPPED EARLY at the time limit, so not everything there was looked at: narrow the search to a folder with "in"';
    }
    for (let p of [...paths, ...recentlyNoted().filter((r) => fence.under(r, s.dir))]) {
      // Spotlight gives accented letters in their decomposed form; show the name as it is stored on disk.
      if (/[^\x00-\x7f]/.test(p)) { try { const r = await fsp.realpath(p); if (r.normalize('NFC') === p.normalize('NFC')) p = r; } catch { /* gone */ } }
      if (found.has(fold(p))) continue;
      if (fence.checkFound(p) || underSkip(p, s.place)) continue;
      const n = path.basename(p);
      let st; try { st = await fsp.lstat(p); } catch { continue; }
      if (st.isSymbolicLink() || !matchesName(n) || !matchesType(n, st.isDirectory())) continue;
      if (modAfter != null && st.mtimeMs < modAfter) continue;
      if (modBefore != null && st.mtimeMs >= modBefore) continue;
      found.set(fold(p), { p, n, st, place: s.place });
    }
  }
  let items = [...found.values()];
  if (byAdded || a.sort === 'newest' || a.sort === 'oldest') {
    const added = await datesAdded(items.map((i) => i.p).slice(0, 5000));
    for (const i of items) i.added = added.get(i.p) || null;
    if (byAdded) items = items.filter((i) => { const d = i.added || i.st.birthtimeMs; return (addedAfter == null || d >= addedAfter) && (addedBefore == null || d < addedBefore); });
  }
  const when = (i) => (byAdded ? (i.added || i.st.birthtimeMs) : i.st.mtimeMs);
  // Ties (the same name, size or date) go by the path, so Spotlight and the walk give the same order.
  const byPath = (x, y) => (x.p < y.p ? -1 : x.p > y.p ? 1 : 0);
  if (a.sort === 'name') items.sort((x, y) => x.n.localeCompare(y.n, undefined, { numeric: true, sensitivity: 'base' }) || byPath(x, y));
  else if (a.sort === 'largest') items.sort((x, y) => y.st.size - x.st.size || byPath(x, y));
  else if (a.sort === 'oldest') items.sort((x, y) => when(x) - when(y) || byPath(x, y));
  else items.sort((x, y) => when(y) - when(x) || byPath(x, y));
  const shown = items.slice(0, a.limit);
  log('FIND', a.in ? fence.show(scopes[0].dir) : '(all places)', `${[a.name && `name "${a.name}"`, typeList.length && `types ${typeList.join(',')}`, a.added_after && `added after ${a.added_after}`, a.added_before && `added before ${a.added_before}`, a.modified_after && `modified after ${a.modified_after}`, a.modified_before && `modified before ${a.modified_before}`].filter(Boolean).join('; ')}: ${items.length} found`);
  const lines = [`${items.length} found${items.length > shown.length ? `, showing ${shown.length}` : ''}. Looked in: ${used.join('; ')}.`];
  for (const i of shown) {
    const d = i.added && (byAdded || fence.under(i.p, fence.toAbs('~/Downloads'))) ? `added ${fmtDate(i.added)}` : `modified ${fmtDate(i.st.mtimeMs)}`;
    if (i.st.isDirectory()) lines.push(`[FOLDER] ${fence.show(i.p)}/   ${d}`);
    else lines.push(`[FILE]   ${fence.show(i.p)}   ${fmtSize(i.st.size)}   ${d}${looksCloudOnly(i.st, i.place) ? (i.place.box ? '   online only' : '   only in iCloud') : ''}`);
  }
  if (!items.length) lines.push('Nothing matched. Nothing found is not proof that nothing exists: hidden files, the keep-out list and places outside the settings are never searched.');
  return lines.join('\n');
});
