// Finding the item a call names: a path, or a plain file name ("report.pdf"), which is looked up in Downloads first,
// then on the Desktop. If several match, the newest is taken and the reply says which.
import { fence, fsp, path, UserError } from './setup.js';
import { fold } from '../lib/fence.js';
import { datesAdded } from '../lib/mac.js';

const isPlainName = (s) => typeof s === 'string' && s.trim() && !s.includes('/') && !s.trim().startsWith('~') && !/^(icloud drive|box drive)$/i.test(s.trim());

// Returns { t (the fence's answer), note } where note says which file a plain name was taken to mean.
export async function resolveItem(input, opts = {}) {
  if (!isPlainName(input)) return { t: fence.resolve(input, opts), note: '' };
  const name = input.trim();
  const want = fold(name);
  const words = want.split(/[\s._-]+/).filter(Boolean);
  const looked = [];
  for (const folder of ['Downloads', 'Desktop']) {
    let t;
    try { t = fence.resolve(`~/${folder}`, { forList: true }); } catch { continue; }
    looked.push(`~/${folder}`);
    let names = [];
    try { names = await fsp.readdir(t.abs); } catch { continue; }
    const usable = names.filter((n) => fence.visibleAt(path.join(t.abs, n)));
    let hits = usable.filter((n) => fold(n) === want);
    let how = 'exact name';
    if (!hits.length) { hits = usable.filter((n) => { const f = fold(n); return words.length && words.every((w) => f.includes(w)); }); how = 'name containing every word given'; }
    if (!hits.length) continue;
    const full = hits.map((n) => path.join(t.abs, n));
    let pick = full[0];
    if (full.length > 1) {
      const added = await datesAdded(full);
      const when = async (p) => added.get(p) || (await fsp.lstat(p)).mtimeMs;
      let best = -1;
      for (const p of full) { const w = await when(p); if (w > best) { best = w; pick = p; } }
    }
    const res = fence.resolve(pick, opts);
    const note = `"${name}" was taken to mean ${res.shown} (${how}${full.length > 1 ? `, the newest of ${full.length} matches in ~/${folder}` : ` in ~/${folder}`}).`;
    return { t: res, note };
  }
  throw new UserError(`Nothing in ${looked.join(' or ') || 'Downloads or on the Desktop'} has a name matching "${name}". Give the full path (for example ~/Documents/${name}), or use macfiles_find.`);
}
