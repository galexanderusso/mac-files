// Tool: macfiles_list.
import { z } from 'zod';
import { fence, log, fsp, path, fmtSize, fmtDate, looksCloudOnly, UserError } from '../core/setup.js';
import { datesAdded } from '../lib/mac.js';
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
  description: 'Show what is in one folder: names, sizes, dates (newest first, or by name), and whether a file is only in iCloud. With no path, shows the places Mac Files may reach. Nothing is opened or downloaded. In Box Drive only folders are shown (Mac Files only copies files into Box).',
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
    log('LIST', '(places)', `${fence.places.length} place(s)`);
    return lines.join('\n');
  }
  const t = fence.resolve(p, { forList: true });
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
    if (!fence.visibleAt(abs)) { left++; continue; }
    let st; try { st = await fsp.lstat(abs); } catch { continue; }
    if (box && !st.isDirectory()) { boxFiles++; continue; }
    items.push({ n, abs, st, link: st.isSymbolicLink(), dir: st.isDirectory(), cloud: looksCloudOnly(st, t.place) });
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
  const lines = [`${t.shown}: ${items.length} item(s)${box ? ' (folders only: Mac Files does not read Box)' : ''}, ${sort === 'name' ? 'by name' : wantAdded ? 'newest first by date added' : 'newest first by date modified'}${items.length > page.length ? `, showing ${offset + 1}-${offset + page.length}` : ''}:`];
  for (const i of page) {
    const date = wantAdded && i.added ? `added ${fmtDate(i.added)}` : `modified ${fmtDate(i.st.mtimeMs)}`;
    if (i.link) lines.push(`[LINK]   ${i.n}   (a link; not followed)`);
    else if (i.dir) lines.push(`[FOLDER] ${i.n}/   ${date}`);
    else lines.push(`[FILE]   ${i.n}   ${fmtSize(i.st.size)}   ${date}${i.cloud ? '   only in iCloud (not downloaded)' : ''}`);
  }
  if (offset + page.length < items.length) lines.push(`More: call again with offset ${offset + page.length}.`);
  if (left) lines.push(`(${left} hidden, system or kept-out item(s) not shown.)`);
  if (boxFiles) lines.push(`(${boxFiles} file(s) in this Box folder not shown: use the Box connector for what is inside Box.)`);
  log('LIST', t.shown, `${items.length} item(s)`);
  return lines.join('\n');
});
