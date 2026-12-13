// Tool: macfiles_copy_move. Copy, move or rename. Every copy is checked against the original. Nothing is overwritten
// unless overwrite is true. Folders and large batches need a preview and the user's yes in the chat first.
// Into Box Drive: copy only, under a free name. Out of iCloud Drive: a move is a copy plus a normal delete request.
import crypto from 'node:crypto';
import { z } from 'zod';
import { fence, log, fsp, path, fmtSize, measure, hiddenText, incompleteText, diskOf, requireChecked, noteRecent, ICLOUD_ASK_BYTES, TOKEN_TTL_MS, OTHER_DISK, testNumber, oneAtATime, UserError } from '../core/setup.js';
import { resolveItem } from '../core/where.js';
import { stageCopy, placeStaged, numbered } from '../core/copying.js';
import { newBatch, holdItem, holdCopy } from '../core/holding.js';
import { checkTargets, previewText, makeToken, askTail } from '../core/deleting.js';
import { tool, RW } from '../core/server.js';
import { RUNNABLE, safeShown } from '../lib/fence.js';

const BATCH_ITEMS = testNumber('MACFILES_BATCH_ITEMS', 20);
const BATCH_BYTES = testNumber('MACFILES_BATCH_BYTES', 500 * 1024 * 1024);
const tokens = new Map();

tool('macfiles_copy_move', {
  title: 'Copy, move or rename',
  description: 'Copy, move or rename files and folders within the places, or copy files into Box Drive. The destination folder is created if it is missing. Every copy is checked against the original. Nothing is overwritten unless overwrite is true (the previous version goes to the holding area). Folders, and batches of more than 20 items or 500 MB, first return a preview and a token: show the preview to the user and call again with the token only after their yes in the chat. Into Box Drive: copy only, a name that is taken gets a number, nothing in Box is overwritten; confirm through the Box connector that the file arrived before deleting the original. A move out of iCloud Drive is made as a copy plus a delete request (the user\'s click on the Mac). Into Tresorit: refused (use Tresorit Files).',
  inputSchema: {
    items: z.array(z.string()).min(1).max(500).describe('What to copy or move: paths, or a plain file name (looked up in Downloads, then on the Desktop)'),
    to: z.string().describe('With one item: the new path (to rename or copy under a new name), or an existing folder. With several items, or ending in "/": the folder to put them in (created if missing)'),
    action: z.enum(['copy', 'move']).describe('copy, or move (a move within the same folder is a rename)'),
    overwrite: z.boolean().default(false).describe('Replace an existing file of the same name (the previous version goes to the holding area). Only when the user asked to replace that file. Never in Box Drive.'),
    confirm_token: z.string().optional().describe('From the preview, only after the user said yes in the chat'),
    download: z.boolean().default(false).describe('Only after the user agreed: download items that are only in iCloud and together exceed 100 MB'),
  },
  annotations: RW,
}, async (a, extra) => {
  requireChecked(a.action === 'copy' ? 'Copying' : 'Moving');
  const notes = [];
  const srcs = [];
  for (const it of a.items) {
    const { t, note } = await resolveItem(it);
    if (note) notes.push(note);
    if (!t.exists) throw new UserError(`Not found: "${t.shown}". Nothing was done.`);
    if (t.place.access === 'destination') throw new UserError('Mac Files never reads, moves or copies anything out of Box Drive. Use the Box connector for what is inside Box. Nothing was done.');
    if (a.action === 'move' && t.place.access === 'read-only') throw new UserError(`"${t.place.name}" is read only in the connector's settings: nothing can be moved out of it (a copy is possible). Nothing was done.`);
    if (!srcs.some((s) => s.abs === t.abs)) srcs.push(t);
  }
  // Where to.
  const toTyped = a.to.trim();
  const intoFolder = srcs.length > 1 || toTyped.endsWith('/');
  let dest = fence.resolve(toTyped.replace(/\/+$/, ''), { forList: true });
  const asFolder = intoFolder || (dest.exists && dest.lst.isDirectory());
  if (dest.place.access === 'read-only') throw new UserError(`"${dest.place.name}" is read only in the connector's settings. Nothing was done.`);
  const box = dest.place.access === 'destination';
  if (box && a.action === 'move') throw new UserError('Into Box Drive Mac Files only copies, so that the original stays until the file is confirmed in Box. Call again with action "copy"; after checking through the Box connector that it arrived, the original can be deleted with macfiles_delete. Nothing was done.');
  if (box && srcs.some((s) => s.lst.isDirectory())) throw new UserError('Into Box Drive Mac Files copies files, not folders. Copy the files one by one or in a batch into a Box folder (it is created if missing). Nothing was done.');
  if (dest.isRoot && !asFolder) throw new UserError('Give a name or folder inside the place.');
  if (box && a.overwrite) throw new UserError('Nothing in Box Drive is ever overwritten. Call again without overwrite: a name that is taken gets a number.');
  const plans = [];
  for (const s of srcs) {
    const target = asFolder ? fence.resolve(path.join(dest.abs, path.basename(s.abs))) : dest;
    if (fence.under(target.abs, s.abs)) throw new UserError(`"${s.shown}" cannot be put inside itself. Nothing was done.`);
    if (target.abs === s.abs) throw new UserError(`"${s.shown}" is already there. Nothing was done.`);
    // No runnable file is made: an existing script, app or installer may be copied or moved under its own ending,
    // but nothing is given a runnable ending it did not have (a folder renamed to ".app" would become an app).
    if (RUNNABLE.test(target.abs) && path.extname(target.abs).toLowerCase() !== path.extname(s.abs).toLowerCase()) throw new UserError(`"${path.basename(target.abs)}" would be a script, program or installer. Mac Files never makes runnable files: an existing one may be copied or moved under its own ending, but nothing is given a runnable ending. Choose a plain document ending. Nothing was done.`);
    if (target.exists && !box) {
      if (target.lst.isDirectory() || s.lst.isDirectory()) throw new UserError(`"${target.shown}" already exists. A folder is never replaced; choose another name. Nothing was done.`);
      if (!a.overwrite) throw new UserError(`"${target.shown}" already exists. Choose another name, or set overwrite to true to replace it (the previous version goes to the holding area). Nothing was done.`);
    }
    plans.push({ s, target });
  }
  // What it amounts to.
  let bytes = 0; let count = 0; let cloudBytes = 0; const folders = [];
  for (const p of plans) {
    const m = await measure(p.s.abs);
    p.m = m;
    bytes += m.bytes; count += m.type === 'folder' ? m.files : 1;
    if (m.type === 'folder') folders.push(p);
    if (a.action === 'move' && !m.complete) throw new UserError(incompleteText(m, p.s.shown, 'Move', 'Nothing was done.'));
    if (a.action === 'move' && m.refused.length) throw new UserError(`"${safeShown(p.s.shown)}" cannot be moved through Mac Files: it holds items that Mac Files never touches (${m.refused.slice(0, 3).map((r) => `"${safeShown(fence.show(r.p))}": ${r.why.replace(/^it is /, '')}`).join('; ')}${m.refused.length > 3 ? ' and more' : ''}). Copy it instead (those items are left out), or move it in Finder. Nothing was done.`);
    // A folder with hidden items or links is moved as it is only within its own place on one disk (a rename). To
    // another place, or another disk, a move is made as a copy, which leaves those out: they would be lost.
    p.sameDisk = !OTHER_DISK && (await diskOf(p.s.abs)) === (await diskOf(p.target.abs));
    p.plain = a.action === 'move' && p.sameDisk && !(p.s.place.icloud && !p.target.place.icloud);
    if (a.action === 'move' && m.type === 'folder' && (m.hidden || m.links) && !(p.plain && p.s.place.abs === p.target.place.abs)) throw new UserError(`"${safeShown(p.s.shown)}" holds ${hiddenText(m)}. A folder is moved to another place or another disk as a checked copy, and a copy leaves hidden items and links out, so they would be lost. Nothing was done. It can be renamed or moved within ${p.s.place.name}, copied (the hidden items stay in the original), or moved in Finder.`);
    if (p.s.place.icloud) cloudBytes += m.cloudBytes;
  }
  if (cloudBytes > ICLOUD_ASK_BYTES && !a.download) {
    log('ASK', plans.map((p) => p.s.shown).join('; '), `${fmtSize(cloudBytes)} only in iCloud: not downloaded without a yes`);
    return `NOT DONE. ${fmtSize(cloudBytes)} of this is only in iCloud and must first be downloaded to this Mac. Ask the user; only after their yes call again with download set to true.`;
  }
  const iCloudMove = a.action === 'move' && plans.some((p) => p.s.place.icloud && !p.target.place.icloud);
  const key = JSON.stringify([a.action, plans.map((p) => [p.s.abs, p.target.abs]), a.overwrite]);
  const needsYes = folders.length || count > BATCH_ITEMS || bytes > BATCH_BYTES;
  if (needsYes) {
    const tok = a.confirm_token && tokens.get(a.confirm_token);
    if (!tok || tok.key !== key || tok.expires < Date.now()) {
      if (a.confirm_token) { log('REFUSED', 'macfiles_copy_move', 'unknown, expired or mismatched token'); throw new UserError('This token is unknown, has expired, or belongs to another request. Nothing was done. Call again without a token for a new preview.'); }
      const token = crypto.randomBytes(4).toString('hex');
      for (const [k, v] of tokens) if (v.expires < Date.now()) tokens.delete(k);
      tokens.set(token, { key, expires: Date.now() + TOKEN_TTL_MS });
      log('CM-ASK', plans.map((p) => p.s.shown).join('; '), `preview only: ${a.action} ${count} file(s), ${fmtSize(bytes)} to ${dest.shown}`);
      return [
        `NOTHING HAS BEEN DONE. This is a preview: ${a.action} ${plans.length} item(s), ${count} file(s), ${fmtSize(bytes)} in total:`,
        ...plans.map((p) => `- ${safeShown(p.s.shown)}${p.m.type === 'folder' ? `/ (${p.m.files} file(s), ${fmtSize(p.m.bytes)})` : ` (${fmtSize(p.m.bytes)})`}  ->  ${safeShown(p.target.shown)}`),
        ...plans.filter((p) => a.action === 'copy' && (p.m.refused.length || p.m.hidden || p.m.links)).map((p) => `  Left out of the copy of ${safeShown(p.s.shown)}: ${[p.m.refused.length ? `${p.m.refused.length} item(s) Mac Files never touches (${p.m.refused.slice(0, 5).map((r) => JSON.stringify(path.relative(p.s.abs, r.p))).join(', ')}${p.m.refused.length > 5 ? ', ...' : ''})` : '', hiddenText(p.m)].filter(Boolean).join(', and ')}.`),
        ...plans.filter((p) => a.action === 'move' && (p.m.hidden || p.m.links)).map((p) => `  Moved with ${safeShown(p.s.shown)}, as they are: ${hiddenText(p.m)}.`),
        iCloudMove ? 'Moving out of iCloud Drive is done as a copy; the originals in iCloud Drive are then deleted only through a delete request, with the user\'s click on the Mac.' : '',
        `To go ahead, show this to the user and ask. Only after their yes in the chat, call macfiles_copy_move again with the same items, to and action, and confirm_token "${token}".`,
      ].filter(Boolean).join('\n');
    }
    tokens.delete(a.confirm_token);
  }

  return oneAtATime(async () => {
    const done = []; const left = []; const toDelete = [];
    for (const p of plans) {
      const { s } = p;
      let target = p.target.abs;
      if (box) target = await numbered(target);
      const plainMove = p.plain;
      let held = null;
      if (p.target.exists && !box) { const b = await newBatch('replaced'); held = await holdCopy(b, target); held.batch = b.name; }
      if (plainMove) {
        await fsp.mkdir(path.dirname(target), { recursive: true });
        if (held) await fsp.rename(s.abs, target); // replaces the file, whose copy is in the holding area
        else {
          try { await fsp.lstat(target); throw new UserError(`"${fence.show(target)}" appeared in the meantime. Nothing was moved.`); } catch (e) { if (e instanceof UserError || e.code !== 'ENOENT') throw e; }
          await fsp.rename(s.abs, target);
        }
        done.push(`${s.shown} -> ${fence.show(target)} (moved)${held ? `; the file it replaced is in the holding area, batch ${held.batch}` : ''}`);
        log('MOVE', `${s.shown} -> ${fence.show(target)}`, held ? `replaced a file (kept in ${held.batch})` : '');
        noteRecent(target);
        continue;
      }
      // A copy: made in the staging folder, checked file for file, then put in place.
      const { stage, print, left: out } = await stageCopy(s.abs);
      if (held) { await fsp.rename(stage.at, target); await stage.clear(); } else await placeStaged(stage, target, print);
      if (out.length) left.push(`${s.shown}: ${out.length} item(s) left out (${out.slice(0, 5).map((x) => `${x.rel}: ${x.why}`).join('; ')}${out.length > 5 ? '; ...' : ''})`);
      noteRecent(target);
      if (a.action === 'move' && s.place.icloud && !p.target.place.icloud) {
        toDelete.push(s);
        done.push(`${s.shown} -> ${fence.show(target)} (copied and checked; the original is still in iCloud Drive, see below)`);
        log('COPY', `${s.shown} -> ${fence.show(target)}`, `${print.files.size} file(s), ${fmtSize(print.bytes)}, checked; move out of iCloud Drive: original kept until a delete is approved`);
      } else if (a.action === 'move') {
        // Another disk: the original goes to the holding area once the copy is in place and checked.
        const b = await newBatch('moved');
        await holdItem(b, s.abs, { movedTo: target });
        done.push(`${s.shown} -> ${fence.show(target)} (copied, checked, original in the holding area batch ${b.name})`);
        log('MOVE', `${s.shown} -> ${fence.show(target)}`, `to another disk: copy checked, original kept in ${b.name}`);
      } else {
        done.push(`${s.shown} -> ${fence.show(target)} (copied and checked${box && target !== p.target.abs ? '; the name was taken in Box, so it got a number' : ''})${held ? `; the file it replaced is in the holding area, batch ${held.batch}` : ''}`);
        log('COPY', `${s.shown} -> ${fence.show(target)}`, `${print.files.size} file(s), ${fmtSize(print.bytes)}, checked${box ? ', into Box Drive' : ''}${held ? `; replaced a file (kept in ${held.batch})` : ''}`);
      }
    }
    const lines = [...notes, `${a.action === 'copy' ? 'Copied' : 'Moved'}:`, ...done.map((d) => `- ${d}`)];
    if (left.length) lines.push('Left out of copies (Mac Files never copies these):', ...left.map((l) => `- ${l}`));
    if (box) lines.push('The originals stay where they are. Before deleting them, confirm through the Box connector that the copies have arrived in Box (Box Drive uploads them in the background).');
    if (toDelete.length) {
      const ts = await checkTargets(toDelete.map((s) => fence.resolve(s.abs)));
      const token = makeToken(ts);
      log('DEL-ASK', ts.map((t) => t.shown).join('; '), 'preview only, after a move out of iCloud Drive');
      lines.push('', ...previewText(ts, { lead: 'The originals in iCloud Drive are NOT deleted yet. To finish the move they must be deleted:' }), askTail(token));
    }
    return lines.join('\n');
  }, 'macfiles_copy_move', extra && extra.signal);
});
