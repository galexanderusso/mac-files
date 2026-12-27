// Tool: macfiles_list.
import { z } from 'zod';
import { fence, log, fsp, path, fmtSize, fmtDate, extOf, looksCloudOnly, UserError } from '../core/setup.js';
import { datesAdded } from '../lib/mac.js';
import { webOnly } from '../core/box.js';
import { tool, RO } from '../core/server.js';

const ACCESS = { full: 'full access', 'read-only': 'read only', destination: 'destination only: Mac Files lists its folders and copies files in' };

// Whether macOS lets the connector into a place: '' when it does, else why not.
export async function permissionProblem(abs) {
  try { await fsp.readdir(abs); return ''; } catch (e) {
    if (e.code === 'EPERM' || e.code === 'EACCES') return 'macOS has not given Claude access (System Settings > Privacy & Security > Files and Folders)';
    if (e.code === 'ENOENT') return 'not found on this Mac';
    return e.code || 'cannot be opened';
  }
}

tool('macfiles_list', {
  title: 'List a folder',
  description: 'Show what is in one folder: names, sizes, dates (newest first, or by name), and whether a file is online only (in iCloud Drive or Box Drive, not downloaded to this Mac). With no path, shows the places Mac Files may reach. Nothing is opened or downloaded. This is the route for Box files: Box Drive is a place like the others. Tresorit Files\' transfer folder (~/TresoritConnector/transfer) can be listed too, if that is switched on in the settings.',
  inputSchema: {
    path: z.string().default('').describe('Folder, e.g. "~/Downloads", "~/Documents/Projects", "iCloud Drive/Notes", "Box Drive". Empty for the list of places.'),
    sort: z.enum(['newest', 'name', 'added']).default('newest').describe('newest: by date modified (in Downloads by date added); name; added: by date added'),
    limit: z.number().int().min(1).max(500).default(100),
    offset: z.number().int().min(0).default(0),
  },
  annotations: RO,
}, async ({ path: p, sort, limit, offset }) => {
  if (!p || !p.trim()) {
    const lines = ['Places Mac Files may reach on this Mac:'];
    for (const pl of [...fence.places].sort((a, b) => a.name.localeCompare(b.name))) {
      const prob = await permissionProblem(pl.abs);
      lines.push(`- ${pl.name}   (${ACCESS[pl.access]}${prob ? `; ${prob}` : ''})`);
    }
    if (!fence.places.length) lines.push('- none (see macfiles_status)');
    if (fence.transferOn) lines.push(`- ${fence.show(fence.transferDir)}   (Tresorit Files' transfer folder: files in it can be listed and copied out with macfiles_copy_move, nothing else)`);
    log('LIST', '(places)', `${fence.places.length} place(s)`);
    return lines.join('\n');
  }
  const t = fence.resolve(p, { forList: true, transfer: true });
  if (!t.exists) throw new UserError(`Not found: "${t.shown}".`);
  if (!t.lst.isDirectory()) throw new UserError(`"${t.shown}" is a file, not a folder. Use macfiles_read to read it.`);
  let names;
  try { names = await fsp.readdir(t.abs); } catch (e) {
    if (e.code === 'EPERM' || e.code === 'EACCES') throw new UserError(`macOS did not allow access to "${t.shown}". Allow Claude to use that folder in System Settings > Privacy & Security > Files and Folders, then try again.`);
    throw e;
  }
  const box = t.place.access === 'destination';
  const items = []; let left = 0; let boxFiles = 0;
  for (const n of names) {
    const abs = path.join(t.abs, n);
    if (t.place.transfer) { try { fence.resolve(abs, { transfer: true }); } catch { left++; continue; } } else if (!fence.visibleAt(abs)) { left++; continue; }
    let st; try { st = await fsp.lstat(abs); } catch { continue; }
    if (box && !st.isDirectory()) { boxFiles++; continue; }
    items.push({ n, abs, st, link: st.isSymbolicLink(), dir: st.isDirectory(), cloud: looksCloudOnly(st, t.place), web: webOnly(t.place, extOf(n)) });
  }
  const inDownloads = fence.under(t.abs, fence.toAbs('~/Downloads'));
  const wantAdded = sort === 'added' || (sort === 'newest' && inDownloads);
  if (wantAdded) {
    const added = await datesAdded(items.map((i) => i.abs));
    for (const i of items) i.added = added.get(i.abs) || null;
  }
  const key = (i) => (wantAdded ? (i.added || i.st.mtimeMs) : i.st.mtimeMs);
  if (sort === 'name') items.sort((a, b) => a.n.localeCompare(b.n, undefined, { numeric: true, sensitivity: 'base' }));
  else items.sort((a, b) => key(b) - key(a));
  const page = items.slice(offset, offset + limit);
  const lines = [`${t.shown}: ${items.length} item(s)${box ? ' (folders only: Box Drive is a destination only in the settings)' : ''}, ${sort === 'name' ? 'by name' : wantAdded ? 'newest first by date added' : 'newest first by date modified'}${items.length > page.length ? `, showing ${offset + 1}-${offset + page.length}` : ''}:`];
  for (const i of page) {
    const date = wantAdded && i.added ? `added ${fmtDate(i.added)}` : `modified ${fmtDate(i.st.mtimeMs)}`;
    if (i.link) lines.push(`[LINK]   ${i.n}   (a link; not followed)`);
    else if (i.dir) lines.push(`[FOLDER] ${i.n}/   ${date}`);
    else lines.push(`[FILE]   ${i.n}   ${fmtSize(i.st.size)}   ${date}${i.cloud ? (t.place.box ? '   online only (in Box, not downloaded)' : '   only in iCloud (not downloaded)') : ''}${i.web ? `   (${i.web}: opens on its website only, not read here)` : ''}`);
  }
  if (offset + page.length < items.length) lines.push(`More: call again with offset ${offset + page.length}.`);
  if (left) lines.push(`(${left} hidden, system or kept-out item(s)${t.place.transfer ? ', folders or links' : ''} not shown.)`);
  if (boxFiles) lines.push(`(${boxFiles} file(s) in this Box folder not shown: Box Drive is a destination only in Mac Files' settings on this Mac.)`);
  log('LIST', t.shown, `${items.length} item(s)`);
  return lines.join('\n');
});
