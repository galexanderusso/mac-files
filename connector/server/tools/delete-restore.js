// Tools: macfiles_delete and macfiles_restore.
import crypto from 'node:crypto';
import { z } from 'zod';
import { fence, log, fsp, path, fmtSize, requireChecked, oneAtATime, HOLDING_DAYS, HOME, TOKEN_TTL_MS, UserError } from '../core/setup.js';
import { askOnMac } from '../lib/mac.js';
import { safeShown } from '../lib/fence.js';
import { resolveItem } from '../core/where.js';
import { checkTargets, boxQuestion, previewText, makeToken, askTail, carryOut } from '../core/deleting.js';
import { readBatches, freeName, saveManifest } from '../core/holding.js';
import { requireBoxTakes, uploadProof } from '../core/box.js';
import { tool, DESTRUCTIVE } from '../core/server.js';

tool('macfiles_delete', {
  title: 'Delete (needs the user\'s click on the Mac)',
  description: 'Delete files or folders. EVERY DELETE NEEDS THE USER\'S CLICK ON THE MAC. Step 1: call with the paths; nothing is deleted, you get a preview and a confirm_token. Step 2: show the preview to the user and ask; only after an explicit yes call again with the same paths and the confirm_token. A window then opens on the Mac and nothing is deleted unless the user clicks Delete there. Items go to the holding area for 30 days (items in iCloud Drive to iCloud\'s Recently Deleted, not downloaded) and can be put back with macfiles_restore. Items in Box Drive are kept the same way: online-only ones are downloaded first, and above 100 MB you get a question to put to the user. If one cannot be downloaded, the delete is refused.',
  inputSchema: {
    paths: z.array(z.string()).min(1).max(500),
    confirm_token: z.string().optional().describe('From the preview. Only after the user has said yes to this exact list.'),
    download: z.boolean().default(false).describe('Only after the user agreed: download items in Box that are online only and together exceed 100 MB, so that they can be kept'),
    box_trash_only: z.boolean().default(false).describe('Only when the user said no to that download: those items go to Box\'s own trash and are NOT kept by Mac Files'),
  },
  annotations: DESTRUCTIVE,
}, async ({ paths, confirm_token, download, box_trash_only }, extra) => {
  requireChecked('Deleting');
  const ts = [];
  for (const p of paths) {
    const { t } = await resolveItem(p);
    if (t.isRoot) throw new UserError(`"${t.shown}" is a whole place. Nothing was deleted.`);
    ts.push(t);
  }
  const list = await checkTargets(ts);
  const ask = boxQuestion(list, { download, trashOnly: box_trash_only });
  if (ask) return ask;
  if (!confirm_token) {
    const token = makeToken(list);
    log('DEL-ASK', list.map((t) => t.shown).join('; '), `preview only: ${list.length} item(s)`);
    return [...previewText(list), askTail(token)].join('\n');
  }
  return carryOut(list, confirm_token, extra && extra.signal);
});

// Where an item of a batch lies now, from the batch's record. The record is checked, so that a record changed by hand
// cannot bring anything else into the places: an item held by Mac Files must lie inside its own batch, and an item in
// iCloud's Recently Deleted must lie directly in iCloud's trash folder on this Mac and belong in iCloud Drive.
const ICLOUD_TRASH = path.join(HOME, 'Library', 'Mobile Documents', '.Trash');
async function sourceOf(b, it, t) {
  if (it.trash) {
    if (!t.place.icloud) throw new UserError('its record says iCloud\'s Recently Deleted, but its place is not in iCloud Drive; nothing was touched');
    let dir; let trash;
    try { dir = await fsp.realpath(path.dirname(String(it.trash))); trash = await fsp.realpath(ICLOUD_TRASH); } catch { dir = null; }
    if (!dir || dir !== trash) throw new UserError('its record does not point into iCloud\'s trash folder; nothing was touched');
    return path.join(dir, path.basename(String(it.trash)));
  }
  const inside = path.join(b.dir, 'files') + path.sep;
  const from = path.resolve(b.dir, String(it.held || ''));
  if (!from.startsWith(inside)) throw new UserError('its record does not point inside its batch; nothing was touched');
  return from;
}

// ---- Clearing the holding area early -------------------------------------------------------------------------------------
// Gustavo's decision of 2 December 2026: items can be removed from the holding area for good before their 30 days, to
// free space. As the brief says, this needs the click: a preview, the user's yes in the chat, then a window on the Mac.
// Only what Mac Files holds is removed. Items that went to iCloud's Recently Deleted are left to iCloud, and their
// record stays, so they can still be put back.
const clearTokens = new Map();
const CLEAR_TTL_MS = TOKEN_TTL_MS;
async function bytesIn(dir) {
  let n = 0; const stack = [dir];
  while (stack.length) {
    const d = stack.pop(); let ents = [];
    try { ents = await fsp.readdir(d, { withFileTypes: true }); } catch { continue; }
    for (const e of ents) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) stack.push(p); else { try { n += (await fsp.lstat(p)).size; } catch { /* gone */ } }
    }
  }
  return n;
}
async function clearPlan(batches, which) {
  const chosen = which.trim().toLowerCase() === 'all' ? batches : batches.filter((b) => b.name === which.trim());
  if (!chosen.length) throw new UserError(`There is no batch "${which}" in the holding area. Call macfiles_restore without a batch to see the list.`);
  const plan = [];
  for (const b of chosen) {
    const held = b.items.filter((it) => !it.trash);
    if (!held.length) continue;
    plan.push({ b, held, kept: b.items.filter((it) => it.trash), bytes: await bytesIn(path.join(b.dir, 'files')) });
  }
  return plan;
}
const planKey = (plan) => plan.map((p) => `${p.b.name}:${p.held.length}`).join('|');

async function clearHolding(batches, which, token, signal) {
  requireChecked('Clearing the holding area');
  const plan = await clearPlan(batches, which);
  if (!plan.length) throw new UserError('Nothing to clear: the batches named hold nothing of Mac Files\' own (items in iCloud\'s Recently Deleted are left to iCloud).');
  const total = plan.reduce((n, p) => n + p.bytes, 0);
  const count = plan.reduce((n, p) => n + p.held.length, 0);
  const names = plan.map((p) => p.b.name).join('; ');
  if (!token) {
    for (const [k, v] of clearTokens) if (v.expires < Date.now()) clearTokens.delete(k);
    const tok = crypto.randomBytes(4).toString('hex');
    clearTokens.set(tok, { key: planKey(plan), expires: Date.now() + CLEAR_TTL_MS });
    log('CLEAR-ASK', names, `preview only: ${count} item(s), ${fmtSize(total)}`);
    const lines = ['NOTHING HAS BEEN REMOVED. This is a preview.', `Would remove for good ${count} item(s), ${fmtSize(total)}, from ${plan.length} batch(es) of the holding area:`];
    for (const p of plan) {
      lines.push(`Batch ${p.b.name} (${p.b.kind}, ${p.b.when}):`);
      for (const it of p.held.slice(0, 30)) lines.push(`  - ${safeShown(it.shown)}${it.type === 'folder' ? '/' : ''}${it.size ? ` (${fmtSize(it.size)})` : ''}`);
      if (p.held.length > 30) lines.push(`  ...and ${p.held.length - 30} more`);
      if (p.kept.length) lines.push(`  (${p.kept.length} item(s) of this batch in iCloud's Recently Deleted are left to iCloud and can still be put back)`);
    }
    lines.push('Items removed for good CANNOT be put back by anyone.');
    lines.push(`To remove them, show this to the user and ask. Only after their yes in the chat, call macfiles_restore again with clear true, the same batch and confirm_token "${tok}". A window will then open on the Mac: nothing is removed unless the user clicks "Remove for good" there (it cannot be done from a phone). Tell the user to expect it.`);
    return lines.join('\n');
  }
  const t = clearTokens.get(token);
  if (!t || t.expires < Date.now()) throw new UserError('This confirmation token is unknown or has expired (tokens last 15 minutes). Nothing was removed. Call macfiles_restore with clear and the batch, without a token, for a new preview.');
  if (t.key !== planKey(plan)) throw new UserError('What would be removed is not what the user was shown (the token belongs to another preview, or the holding area has changed). Nothing was removed. Ask for a new preview.');
  const list = plan.flatMap((p) => p.held).slice(0, 12).map((it) => `- ${safeShown(it.shown)}${it.type === 'folder' ? '/' : ''}`).join('\n') + (count > 12 ? `\n...and ${count - 12} more` : '');
  const body = `Remove ${count === 1 ? 'this item' : `these ${count} items`} from the holding area for good?\n\n${list}\n\n${fmtSize(total)} in all. Claude has asked Mac Files to remove ${count === 1 ? 'it' : 'them'} before ${count === 1 ? 'its' : 'their'} 30 days are up, to free space. ${count === 1 ? 'It' : 'They'} cannot be put back afterwards.`;
  const answer = await askOnMac(body, 'Keep', 'Remove for good');
  clearTokens.delete(token);
  if (answer !== 'yes') {
    log('CLEAR-NO', names, answer === 'no' ? 'the user chose Keep in the window on the Mac' : 'the window on the Mac was closed, not answered within two minutes, or could not be shown');
    throw new UserError(answer === 'no' ? 'The user chose Keep in the window on the Mac. Nothing was removed.' : 'The window on the Mac was not answered (or could not be shown), so nothing was removed. The request has lapsed.');
  }
  if (signal && signal.aborted) { log('CLEAR-NO', names, 'withdrawn by the app while the window was open'); throw new UserError('This request was withdrawn by the app while the window was open. Nothing was removed.'); }
  const done = []; const failed = [];
  for (const p of plan) {
    try {
      if (p.kept.length) {
        // Only Mac Files' own part goes; the record of the items in iCloud's Recently Deleted stays.
        const gone = path.join(p.b.dir, `.removing-files-${crypto.randomBytes(3).toString('hex')}`);
        await fsp.rename(path.join(p.b.dir, 'files'), gone);
        p.b.items = p.kept; await saveManifest(p.b);
        await fsp.rm(gone, { recursive: true, force: true });
      } else {
        const gone = path.join(path.dirname(p.b.dir), `.removing-${p.b.name}`);
        await fsp.rename(p.b.dir, gone);
        await fsp.rm(gone, { recursive: true, force: true });
      }
      done.push(`${p.b.name}: ${p.held.length} item(s), ${fmtSize(p.bytes)}${p.kept.length ? ` (${p.kept.length} item(s) in iCloud's Recently Deleted left as they were)` : ''}`);
    } catch (e) { failed.push(`${p.b.name}: ${e.message}`); }
  }
  log('CLEARED', done.join('; ') || '(nothing)', `early, approved by a click in the window on the Mac${failed.length ? `; NOT cleared: ${failed.join('; ')}` : ''}`);
  return [
    done.length ? `Removed for good, approved by the user's click on the Mac:` : 'Nothing was removed.',
    ...done.map((d) => `- ${d}`),
    ...(failed.length ? ['NOT removed:', ...failed.map((f) => `- ${f}`)] : []),
  ].join('\n');
}

// written: receives what was put back into Box Drive, for the proof of upload afterwards.
async function restore({ batch, items, limit, clear, confirm_token }, extra, written) {
  const batches = await readBatches();
  if (clear) {
    if (!batch) throw new UserError('Say which batch to clear, or "all". Nothing was removed.');
    if (items && items.length) throw new UserError('Clearing works on whole batches; leave out items. Nothing was removed.');
    return clearHolding(batches, batch, confirm_token, extra && extra.signal);
  }
  if (confirm_token) throw new UserError('A confirm_token belongs to a clear; call with clear true. Nothing was done.');
  if (!batch) {
    log('HOLDING', '(list)', `${batches.length} batch(es)`);
    if (!batches.length) return 'The holding area is empty.';
    const lines = [`Holding area: ${batches.length} batch(es); each is removed for good ${HOLDING_DAYS} days after it was made.`];
    for (const b of batches.slice(0, limit)) {
      const left = Math.max(0, Math.ceil((Number(b.created) + HOLDING_DAYS * 86_400_000 - Date.now()) / 86_400_000));
      lines.push(`Batch ${b.name} (${b.kind}, ${b.when}, ${left} day(s) left):`);
      for (const it of b.items.slice(0, 30)) lines.push(`  - ${it.shown}${it.type === 'folder' ? '/' : ''}${it.size ? ` (${fmtSize(it.size)})` : ''}${it.trash ? ' [in iCloud\'s Recently Deleted]' : ''}${it.replaced ? ' [previous version of a replaced file]' : ''}${it.movedTo ? ` [original of a move to ${fence.show(it.movedTo)}]` : ''}`);
      if (b.items.length > 30) lines.push(`  ...and ${b.items.length - 30} more`);
    }
    return lines.join('\n');
  }
  requireChecked('Putting items back');
  const b = batches.find((x) => x.name === batch.trim());
  if (!b) throw new UserError(`There is no batch "${batch}" in the holding area. Call macfiles_restore without a batch to see the list.`);
  const want = items && items.length ? new Set(items.map((s) => s.trim())) : null;
  const done = []; const failed = []; const keep = [];
  for (const it of b.items) {
    if (want && !want.has(it.shown) && !want.has(it.from)) { keep.push(it); continue; }
    try {
      // The place it comes back to must still be one Mac Files may change.
      const t = fence.resolve(it.from);
      if (t.place.access !== 'full' ) throw new UserError(`"${t.place.name}" is not a place Mac Files may change now`);
      const from = await sourceOf(b, it, t);
      let st;
      try { st = await fsp.lstat(from); } catch { throw new UserError(it.trash ? 'it is no longer in the Trash on this Mac (the Trash may have been emptied); look in iCloud.com\'s Recently Deleted' : 'it is no longer in the holding area'); }
      if (st.isSymbolicLink()) throw new UserError('what lies there now is a link; nothing was touched');
      if (t.place.box) await requireBoxTakes(t.abs, { isFolder: st.isDirectory(), own: false, nothing: 'It was not put back' });
      let to = t.abs;
      let renamed = false;
      try { await fsp.lstat(to); to = await freeName(to, 'restored'); renamed = true; } catch (e) { if (e.code !== 'ENOENT') throw e; }
      await fsp.mkdir(path.dirname(to), { recursive: true });
      await fsp.rename(from, to);
      if (t.place.box) written.push(to);
      done.push(`${fence.show(to)}${renamed ? ` (something already stood at ${it.shown}, so it came back beside it)` : ''}`);
    } catch (e) { failed.push(`${it.shown}: ${e.message}`); keep.push(it); }
  }
  if (keep.length) { b.items = keep; await saveManifest(b); } else await fsp.rm(b.dir, { recursive: true, force: true });
  log('RESTORE', done.join('; ') || '(nothing)', `from batch ${b.name}${failed.length ? `; NOT put back: ${failed.join('; ')}` : ''}`);
  return [
    done.length ? `Put back ${done.length} item(s) from batch ${b.name}:` : 'Nothing was put back.',
    ...done.map((d) => `- ${d}`),
    ...(failed.length ? ['Not put back:', ...failed.map((f) => `- ${f}`)] : []),
  ].join('\n');
}

tool('macfiles_restore', {
  title: 'Put back from the holding area',
  description: 'Without a batch: show what is in the holding area (deleted items, previous versions of replaced files, originals of moves), newest first. With a batch: put its items back where they were (or only the items named). If something now stands in that place, the item comes back beside it under the name "... (restored)". Items that went to iCloud\'s Recently Deleted are put back from there, on the Mac that deleted them. With clear true and a batch (or "all"): remove those items from the holding area FOR GOOD before their 30 days, to free space. EVERY CLEAR NEEDS THE USER\'S CLICK ON THE MAC: step 1 gives a preview and a confirm_token; show it to the user and ask; only after an explicit yes call again with the token; a window then opens on the Mac and nothing is removed unless the user clicks "Remove for good". Cleared items cannot be put back. Items in iCloud\'s Recently Deleted are left to iCloud.',
  inputSchema: {
    batch: z.string().optional().describe('The batch name, e.g. "2026-12-02_160301_deleted_a1b2c3"'),
    items: z.array(z.string()).optional().describe('Only these items of the batch (as shown in the list)'),
    limit: z.number().int().min(1).max(100).default(20),
    clear: z.boolean().default(false).describe('Remove the batch (or "all") from the holding area for good, after a preview, the user\'s yes and their click on the Mac'),
    confirm_token: z.string().optional().describe('With clear: from the preview. Only after the user has said yes to it.'),
  },
  annotations: DESTRUCTIVE,
}, async (args, extra) => {
  const written = [];
  const text = await oneAtATime(() => restore(args, extra, written), 'macfiles_restore', extra && extra.signal);
  return [text, ...await uploadProof(written)].join('\n');
});

