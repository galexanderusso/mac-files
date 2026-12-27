// Tool: macfiles_copy_move. Copy, move or rename. Every copy is checked against the original. Nothing is overwritten
// unless overwrite is true. Folders and large batches need a preview and the user's yes in the chat first.
// Anything that enters Box Drive from outside it, and any replacement there, needs a preview and the user's yes too,
// even a single file (the owner's decision of 15 December 2026). Out of iCloud Drive, and into or out of Box Drive, a
// move is a copy plus a normal delete request.
import crypto from 'node:crypto';
import { z } from 'zod';
import { fence, log, fsp, path, fmtSize, measure, hiddenText, incompleteText, diskOf, requireChecked, noteRecent, looksCloudOnly, ICLOUD_ASK_BYTES, TOKEN_TTL_MS, OTHER_DISK, testNumber, oneAtATime, UserError } from '../core/setup.js';
import { resolveItem } from '../core/where.js';
import { stageCopy, placeStaged, numbered, sha256File, fingerprint } from '../core/copying.js';
import { newBatch, holdItem, holdCopy } from '../core/holding.js';
import { checkTargets, previewText, makeToken, askTail } from '../core/deleting.js';
import { SHARED, fetchAll, requireBoxTakes, requireBoxWritable, identicalIn, uploadProof, uploadWords } from '../core/box.js';
import { tool, RW } from '../core/server.js';
import { RUNNABLE, safeShown } from '../lib/fence.js';

const BATCH_ITEMS = testNumber('MACFILES_BATCH_ITEMS', 20);
const BATCH_BYTES = testNumber('MACFILES_BATCH_BYTES', 500 * 1024 * 1024);
const tokens = new Map();

tool('macfiles_copy_move', {
  title: 'Copy, move or rename',
  description: 'Copy, move or rename files and folders within the places, Box Drive included (this is the route for Box files). The destination folder is created if it is missing. Every copy is checked against the original. Nothing is overwritten unless overwrite is true (the previous version goes to the holding area). Folders, and batches of more than 20 items or 500 MB, first return a preview and a token: show the preview to the user and call again with the token only after their yes in the chat. ANYTHING THAT ENTERS BOX DRIVE FROM OUTSIDE IT, even one file, and any replacement there, first returns such a preview too. In Box, a name that is taken gets a number, and a file that is already there with the same contents is named instead of copied again. After a change in Box the reply says whether Box Drive shows the item as uploaded: never say that something is in Box without that. A move out of iCloud Drive, or into or out of Box Drive, is made as a copy plus a delete request for the original (the user\'s click on the Mac). Files directly in Tresorit Files\' transfer folder (~/TresoritConnector/transfer) can be copied out of it, if that is switched on in the settings; nothing there is moved or changed. Into Tresorit: refused (use Tresorit Files).',
  inputSchema: {
    items: z.array(z.string()).min(1).max(500).describe('What to copy or move: paths, or a plain file name (looked up in Downloads, then on the Desktop)'),
    to: z.string().describe('With one item: the new path (to rename or copy under a new name), or an existing folder. With several items, or ending in "/": the folder to put them in (created if missing)'),
    action: z.enum(['copy', 'move']).describe('copy, or move (a move within the same folder is a rename)'),
    overwrite: z.boolean().default(false).describe('Replace an existing file of the same name (the previous version goes to the holding area). Only when the user asked to replace that file.'),
    confirm_token: z.string().optional().describe('From the preview, only after the user said yes in the chat'),
    download: z.boolean().default(false).describe('Only after the user agreed: download items that are only in iCloud, or online only in Box, and together exceed 100 MB'),
  },
  annotations: RW,
}, async (a, extra) => {
  requireChecked(a.action === 'copy' ? 'Copying' : 'Moving');
  const notes = [];
  const srcs = [];
  for (const it of a.items) {
    const { t, note } = await resolveItem(it, { transfer: true });
    if (note) notes.push(note);
    if (!t.exists) throw new UserError(`Not found: "${t.shown}". Nothing was done.`);
    if (t.place.access === 'destination') throw new UserError('Box Drive is a destination only in Mac Files\' settings on this Mac: nothing in it is read, moved or copied. Nothing was done.');
    if (t.isRoot) throw new UserError(`"${t.shown}" is a whole folder that Mac Files only lists. Name the files in it. Nothing was done.`);
    if (a.action === 'move' && t.place.transfer) throw new UserError('Mac Files only copies files out of Tresorit Files\' transfer folder; it never moves or deletes anything there. Use action "copy"; Tresorit Files clears the folder. Nothing was done.');
    if (a.action === 'move' && t.place.access === 'read-only') throw new UserError(`"${t.place.name}" is read only in the connector's settings: nothing can be moved out of it (a copy is possible). Nothing was done.`);
    if (!srcs.some((s) => s.abs === t.abs)) srcs.push(t);
  }
  // Where to.
  const toTyped = a.to.trim();
  const intoFolder = srcs.length > 1 || toTyped.endsWith('/');
  let dest = fence.resolve(toTyped.replace(/\/+$/, ''), { forList: true });
  const asFolder = intoFolder || (dest.exists && dest.lst.isDirectory());
  if (dest.place.access === 'read-only') throw new UserError(`"${dest.place.name}" is read only in the connector's settings. Nothing was done.`);
  const box = dest.place.box;
  const entering = box && srcs.some((s) => !s.place.box); // from outside Box Drive into it
  if (box && dest.place.access === 'destination') {
    if (a.action === 'move') throw new UserError('Box Drive is a destination only in Mac Files\' settings on this Mac: files are only copied into it. Call again with action "copy". Nothing was done.');
    if (a.overwrite) throw new UserError('Box Drive is a destination only in Mac Files\' settings on this Mac: nothing in it is replaced. Call again without overwrite. Nothing was done.');
  }
  if (dest.isRoot && !asFolder) throw new UserError('Give a name or folder inside the place.');
  const plans = [];
  for (const s of srcs) {
    const target = asFolder ? fence.resolve(path.join(dest.abs, path.basename(s.abs))) : dest;
    if (fence.under(target.abs, s.abs)) throw new UserError(`"${s.shown}" cannot be put inside itself. Nothing was done.`);
    if (target.abs === s.abs) throw new UserError(`"${s.shown}" is already there. Nothing was done.`);
    // No runnable file is made: an existing script, app or installer may be copied or moved under its own ending,
    // but nothing is given a runnable ending it did not have (a folder renamed to ".app" would become an app).
    if (RUNNABLE.test(target.abs) && path.extname(target.abs).toLowerCase() !== path.extname(s.abs).toLowerCase()) throw new UserError(`"${path.basename(target.abs)}" would be a script, program or installer. Mac Files never makes runnable files: an existing one may be copied or moved under its own ending, but nothing is given a runnable ending. Choose a plain document ending. Nothing was done.`);
    if (target.exists && !(entering && target.lst.isFile() && s.lst.isFile() && !a.overwrite)) {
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
    // Out of iCloud Drive, and into or out of Box Drive: a copy, and then the original only through a delete request.
    p.crossing = (p.s.place.icloud && !p.target.place.icloud) || p.s.place.box !== p.target.place.box;
    p.plain = a.action === 'move' && p.sameDisk && !p.crossing;
    if (a.action === 'move' && m.type === 'folder' && (m.hidden || m.links) && !(p.plain && p.s.place.abs === p.target.place.abs)) throw new UserError(`"${safeShown(p.s.shown)}" holds ${hiddenText(m)}. A folder is moved to another place or another disk as a checked copy, and a copy leaves hidden items and links out, so they would be lost. Nothing was done. It can be renamed or moved within ${p.s.place.name}, copied (the hidden items stay in the original), or moved in Finder.`);
    if (p.s.place.icloud || (p.s.place.box && !p.plain)) cloudBytes += m.cloudBytes;
    p.fetch = p.s.place.box && !p.plain ? [...m.cloudFiles] : [];
    if (p.target.exists && a.overwrite && looksCloudOnly(p.target.lst, p.target.place) && box) { cloudBytes += p.target.lst.size; p.fetch.push({ abs: p.target.abs, size: p.target.lst.size }); }
    if (p.s.place.box && !p.plain && m.pointers.length && (m.type === 'file' || a.action === 'move' || box)) throw new UserError(`"${safeShown(p.s.shown)}" ${m.type === 'file' ? 'is' : 'holds'} something that lives on Box's website only (a Box Note or an online document: "${fence.show(m.pointers[0])}"). Box Drive keeps only a pointer to it on this Mac, so it cannot be ${a.action === 'move' ? 'moved out of Box' : 'copied'}. Open it on Box's website. Nothing was done.`);
    if (a.action === 'move' && p.s.place.box) await requireBoxWritable(path.dirname(p.s.abs));
    if (box) {
      // Everything Box would not take is refused before anything is written.
      const isFolder = m.type === 'folder'; let inside = [];
      if (isFolder && !p.s.place.box) { const f = await fingerprint(p.s.abs, { hash: false }); inside = [...f.folders.map((rel) => ({ rel, folder: true })), ...[...f.files.keys()].map((rel) => ({ rel, folder: false }))]; }
      await requireBoxTakes(p.target.abs, { isFolder, own: !p.s.place.box || path.basename(p.s.abs) !== path.basename(p.target.abs), inside });
    }
  }
  if (cloudBytes > ICLOUD_ASK_BYTES && !a.download) {
    log('ASK', plans.map((p) => p.s.shown).join('; '), `${fmtSize(cloudBytes)} only in the cloud: not downloaded without a yes`);
    return `NOT DONE. ${fmtSize(cloudBytes)} of this is ${plans.some((p) => p.s.place.icloud && p.m.cloudBytes) ? 'only in iCloud' : 'online only in Box'} and must first be downloaded to this Mac. Ask the user; only after their yes call again with download set to true.`;
  }
  // Into Box: what is already there with the same contents is not copied again; a name that is taken gets a number.
  const same = []; const notCompared = new Set(); const taken = new Set();
  for (const p of plans) {
    p.to = p.target.abs;
    if (!entering) continue;
    if (p.m.type === 'file' && !p.s.place.box) {
      const hit = await identicalIn(path.dirname(p.target.abs), p.m.bytes, () => sha256File(p.s.abs));
      hit.notCompared.forEach((x) => notCompared.add(x));
      if (hit.same.length && !(a.overwrite && p.target.exists && !hit.same.includes(p.target.abs))) { p.same = hit.same.includes(p.target.abs) ? p.target.abs : hit.same[0]; same.push(p); continue; }
    }
    if (!(p.target.exists && a.overwrite)) p.to = await numbered(p.target.abs, taken);
    taken.add(p.to.toLowerCase());
  }
  const todo = plans.filter((p) => !p.same);
  const sameWords = same.length ? await uploadWords(same.map((p) => p.same)) : [];
  const sameLines = [
    ...same.map((p, i) => `- ${safeShown(p.s.shown)}: an identical file is already there, ${fence.show(p.same)} (${sameWords[i]})`),
    ...(same.length && a.action === 'move' ? ['Their originals stay where they are. To remove them, ask for a delete (macfiles_delete).'] : []),
  ];
  const unsure = notCompared.size ? [`Not compared, because online only and not downloaded (the same size, so possibly the same file): ${[...notCompared].slice(0, 5).map((x) => fence.show(x)).join('; ')}${notCompared.size > 5 ? '; ...' : ''}`] : [];
  if (!todo.length) {
    log('SAME', plans.map((p) => p.s.shown).join('; '), `already in ${dest.shown}: nothing copied`);
    return [...notes, 'NOTHING WAS COPIED, because it is already there:', ...sameLines].join('\n');
  }
  const apart = a.action === 'move' && todo.some((p) => p.crossing);
  const replacing = box && todo.some((p) => p.target.exists && p.to === p.target.abs);
  // For Box the yes is for exactly what the preview showed: the final names, the files as they were, what is replaced.
  const state = box ? plans.map((p) => [p.to, p.same || '', p.m.files, p.m.bytes, p.s.lst.mtimeMs, p.target.exists ? [p.target.lst.size, p.target.lst.mtimeMs] : 0]) : 0;
  const key = JSON.stringify([a.action, plans.map((p) => [p.s.abs, p.target.abs]), a.overwrite, state]);
  const needsYes = folders.length || count > BATCH_ITEMS || bytes > BATCH_BYTES || entering || replacing;
  if (needsYes) {
    const tok = a.confirm_token && tokens.get(a.confirm_token);
    if (!tok || tok.key !== key || tok.expires < Date.now()) {
      if (a.confirm_token) { log('REFUSED', 'macfiles_copy_move', 'unknown, expired or mismatched token'); throw new UserError('This token is unknown, has expired, or belongs to another request. Nothing was done. Call again without a token for a new preview.'); }
      const token = crypto.randomBytes(4).toString('hex');
      for (const [k, v] of tokens) if (v.expires < Date.now()) tokens.delete(k);
      tokens.set(token, { key, expires: Date.now() + TOKEN_TTL_MS });
      log('CM-ASK', plans.map((p) => p.s.shown).join('; '), `preview only: ${a.action} ${count} file(s), ${fmtSize(bytes)} to ${dest.shown}`);
      return [
        `NOTHING HAS BEEN DONE. This is a preview: ${a.action} ${todo.length} item(s), ${count} file(s), ${fmtSize(bytes)} in total:`,
        ...todo.map((p) => `- ${safeShown(p.s.shown)}${p.m.type === 'folder' ? `/ (${p.m.files} file(s), ${fmtSize(p.m.bytes)})` : ` (${fmtSize(p.m.bytes)})`}  ->  ${fence.show(p.to)}${p.to !== p.target.abs ? '   (the name is taken, so it gets a number)' : p.target.exists ? `   REPLACES the file there now (${fmtSize(p.target.lst.size)}); that version goes to the holding area` : ''}`),
        ...(same.length ? ['Not copied again:', ...sameLines] : []), ...unsure,
        box ? `Box folder: ${[...new Set(todo.map((p) => fence.show(path.dirname(p.to))))].slice(0, 10).join('; ')}. ${SHARED}` : '',
        ...todo.filter((p) => p.s.place.box && !box && p.m.pointers.length).map((p) => `  ${safeShown(p.s.shown)} holds ${p.m.pointers.length} item(s) that live on Box's website only (such as Box Notes): only the pointers to them are copied.`),
        ...plans.filter((p) => a.action === 'copy' && (p.m.refused.length || p.m.hidden || p.m.links)).map((p) => `  Left out of the copy of ${safeShown(p.s.shown)}: ${[p.m.refused.length ? `${p.m.refused.length} item(s) Mac Files never touches (${p.m.refused.slice(0, 5).map((r) => JSON.stringify(path.relative(p.s.abs, r.p))).join(', ')}${p.m.refused.length > 5 ? ', ...' : ''})` : '', hiddenText(p.m)].filter(Boolean).join(', and ')}.`),
        ...plans.filter((p) => a.action === 'move' && (p.m.hidden || p.m.links)).map((p) => `  Moved with ${safeShown(p.s.shown)}, as they are: ${hiddenText(p.m)}.`),
        apart ? 'This move is done as a checked copy; the originals are then deleted only through a delete request, with the user\'s click on the Mac.' : '',
        `To go ahead, show this to the user and ask. Only after their yes in the chat, call macfiles_copy_move again with the same items, to and action, and confirm_token "${token}".`,
      ].filter(Boolean).join('\n');
    }
    tokens.delete(a.confirm_token);
  }

  const toDelete = []; const written = [];
  const lines = await oneAtATime(async () => {
    const done = []; const left = [];
    await fetchAll(todo.flatMap((p) => p.fetch), 'Nothing was done.');
    for (const p of todo) {
      const { s } = p;
      const target = p.to;
      let held = null;
      if (p.target.exists && target === p.target.abs) { const b = await newBatch('replaced'); held = await holdCopy(b, target); held.batch = b.name; }
      if (p.plain) {
        await fsp.mkdir(path.dirname(target), { recursive: true });
        if (held) await fsp.rename(s.abs, target); // replaces the file, whose copy is in the holding area
        else {
          try { await fsp.lstat(target); throw new UserError(`"${fence.show(target)}" appeared in the meantime. Nothing was moved.`); } catch (e) { if (e instanceof UserError || e.code !== 'ENOENT') throw e; }
          await fsp.rename(s.abs, target);
        }
        done.push(`${s.shown} -> ${fence.show(target)} (moved)${held ? `; the file it replaced is in the holding area, batch ${held.batch}` : ''}`);
        log('MOVE', `${s.shown} -> ${fence.show(target)}`, held ? `replaced a file (kept in ${held.batch})` : '');
        noteRecent(target);
        if (box) written.push(target);
        continue;
      }
      // A copy: made in the staging folder, checked file for file, then put in place.
      const { stage, print, left: out } = await stageCopy(s.abs);
      if (held) { await fsp.rename(stage.at, target); await stage.clear(); } else await placeStaged(stage, target, print);
      if (out.length) left.push(`${s.shown}: ${out.length} item(s) left out (${out.slice(0, 5).map((x) => `${x.rel}: ${x.why}`).join('; ')}${out.length > 5 ? '; ...' : ''})`);
      noteRecent(target);
      if (box) written.push(target);
      if (a.action === 'move' && p.crossing) {
        toDelete.push(s);
        done.push(`${s.shown} -> ${fence.show(target)} (copied and checked; the original is still there, see below)`);
        log('COPY', `${s.shown} -> ${fence.show(target)}`, `${print.files.size} file(s), ${fmtSize(print.bytes)}, checked; a move out of ${s.place.name}: original kept until a delete is approved`);
      } else if (a.action === 'move') {
        // Another disk: the original goes to the holding area once the copy is in place and checked.
        const b = await newBatch('moved');
        await holdItem(b, s.abs, { movedTo: target });
        done.push(`${s.shown} -> ${fence.show(target)} (copied, checked, original in the holding area batch ${b.name})`);
        log('MOVE', `${s.shown} -> ${fence.show(target)}`, `to another disk: copy checked, original kept in ${b.name}`);
      } else {
        done.push(`${s.shown} -> ${fence.show(target)} (copied and checked${target !== p.target.abs ? '; the name was taken in Box, so it got a number' : ''})${held ? `; the file it replaced is in the holding area, batch ${held.batch}` : ''}`);
        log('COPY', `${s.shown} -> ${fence.show(target)}`, `${print.files.size} file(s), ${fmtSize(print.bytes)}, checked${box ? ', into Box Drive' : ''}${s.place.transfer ? ', from Tresorit Files\' transfer folder' : ''}${held ? `; replaced a file (kept in ${held.batch})` : ''}`);
      }
    }
    return [...notes, `${a.action === 'copy' ? 'Copied' : 'Moved'}:`, ...done.map((d) => `- ${d}`),
      ...(left.length ? ['Left out of copies (Mac Files never copies these):', ...left.map((l) => `- ${l}`)] : []),
      ...(same.length ? ['Not copied again:', ...sameLines] : [])];
  }, 'macfiles_copy_move', extra && extra.signal).catch(async (e) => {
    if (!written.length) throw e;
    // Stopped half-way: what had already gone into Box is named, with its proof.
    throw new UserError([`${e.message}`, 'It stopped there. Done before that, in Box Drive:', ...written.map((w) => `- ${fence.show(w)}`), ...await uploadProof(written)].join('\n'));
  });
  const proof = await uploadProof(written);
  lines.push(...proof);
  if (toDelete.length) {
    const ts = await checkTargets(toDelete.map((s) => fence.resolve(s.abs)));
    const token = makeToken(ts);
    log('DEL-ASK', ts.map((t) => t.shown).join('; '), 'preview only, to finish a move');
    const wait = box && proof.some((l) => /WAITING|NOT UPLOADED|NO LONGER/.test(l)) ? ' Better wait with this until Box Drive shows the copies as uploaded (macfiles_status names what is waiting).' : '';
    lines.push('', ...previewText(ts, { lead: `The originals are NOT deleted yet. To finish the move they must be deleted:${wait}` }), askTail(token));
  }
  return lines.join('\n');
});
