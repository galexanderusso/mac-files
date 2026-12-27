// Deleting: one preview and one click on the Mac per request, however many items it lists. The click is always asked
// for in the connector's own window on this Mac, never in a box of the app, so it cannot be given from a phone.
// No answer, no delete. Items go to the holding area; items in iCloud Drive go to iCloud's own trash instead (one rule,
// Gustavo's decision of 2 December 2026), so nothing is downloaded to be deleted and iCloud keeps them 30 days.
// Items in Box Drive are fetched first where they are online only, then held like all others. One exception: when more
// than 100 MB would have to be fetched and the user says no to that, those items go to Box's own trash only.
import crypto from 'node:crypto';
import { fence, log, fsp, path, fmtSize, measure, hiddenText, incompleteText, oneAtATime, TOKEN_TTL_MS, ICLOUD_ASK_BYTES, UserError } from './setup.js';
import { askOnMac } from '../lib/mac.js';
import { safeShown } from '../lib/fence.js';
import { newBatch, holdItem, trashInICloud } from './holding.js';
import { SHARED, fetchAll, requireBoxWritable } from './box.js';

const pending = new Map();
const keyOf = (ts) => ts.map((t) => `${t.abs.normalize('NFC')}${t.noHold ? '\tnot held' : ''}`).sort().join('\n');

// Checks the targets and refuses what may not be deleted. ts: answers of the fence.
export async function checkTargets(ts) {
  let out = [];
  for (const t of ts) {
    if (!t.exists) throw new UserError(`Not found: "${t.shown}". Nothing was deleted.`);
    if (t.place.access === 'destination') throw new UserError('Box Drive is a destination only in Mac Files\' settings on this Mac: nothing in it is deleted. Nothing was deleted.');
    if (t.place.access === 'read-only') throw new UserError(`"${t.place.name}" is read only in the connector's settings. Nothing was deleted.`);
    if (t.lst.isDirectory()) {
      const m = await measure(t.abs);
      if (!m.complete) throw new UserError(incompleteText(m, t.shown, 'Delete', 'Nothing was deleted.'));
      if (m.refused.length) throw new UserError(`"${t.shown}" cannot be deleted through Mac Files: it holds items that Mac Files never touches (${m.refused.slice(0, 3).map((r) => `"${fence.show(r.p)}": ${r.why.replace(/^it is /, '')}`).join('; ')}${m.refused.length > 3 ? ' and more' : ''}). Nothing was deleted. Delete the other items one by one, or the folder in Finder.`);
      t.m = m;
    } else t.m = await measure(t.abs);
    if (t.place.box) {
      if (t.m.pointers.length) throw new UserError(`"${t.shown}" ${t.m.type === 'folder' ? `holds ${t.m.pointers.length} item(s) that live` : 'lives'} on Box's website only (a Box Note or an online document: ${t.m.pointers.slice(0, 3).map((p) => `"${fence.show(p)}"`).join(', ')}${t.m.pointers.length > 3 ? ', ...' : ''}). Mac Files could keep only a pointer to it, not the document, so it could not be put back. Delete it on Box's website. Nothing was deleted.`);
      await requireBoxWritable(path.dirname(t.abs), 'Nothing was deleted.');
    }
    t.icloudTrash = Boolean(t.place.icloud);
    if (!out.some((x) => x.abs === t.abs)) out.push(t);
  }
  // An item inside a folder that is also on the list goes with that folder.
  out = out.filter((t) => !out.some((o) => o !== t && fence.under(t.abs, o.abs) && o.abs !== t.abs));
  return out;
}

// Items in Box that are online only must be fetched to be held. Together more than 100 MB: the user is asked first.
// download: the user said yes to the download. trashOnly: the user said no to it, and those items go to Box's trash
// only. Returns the question to put to the user, or '' when there is nothing to ask.
export function boxQuestion(ts, { download, trashOnly }) {
  const online = ts.filter((t) => t.place.box && t.m.cloudBytes);
  const bytes = online.reduce((n, t) => n + t.m.cloudBytes, 0);
  const large = bytes > ICLOUD_ASK_BYTES;
  if (trashOnly) {
    if (!large) throw new UserError(`box_trash_only is only for items in Box that are online only and together exceed ${fmtSize(ICLOUD_ASK_BYTES)}, after the user said no to downloading them. Here everything can be kept in the holding area: call again without it. Nothing was deleted.`);
    for (const t of online) t.noHold = true;
    return '';
  }
  if (!large || download) return '';
  log('ASK', online.map((t) => t.shown).join('; '), `${fmtSize(bytes)} online only in Box: not downloaded without a yes`);
  return [
    `NOTHING HAS BEEN DELETED. ${fmtSize(bytes)} of this is online only in Box and must be downloaded to this Mac before it can be deleted, so that Mac Files can keep it for 30 days:`,
    ...online.slice(0, 20).map((t) => `- ${safeShown(t.shown)} (${fmtSize(t.m.cloudBytes)} online only)`),
    'Ask the user which they want, then call macfiles_delete again with the same paths:',
    '- download it first, so that it can be put back for 30 days: download set to true;',
    '- do not download it: box_trash_only set to true. These items then go to Box\'s own trash only, and Mac Files cannot put them back.',
    'Either way a preview, their yes and their click on the Mac follow.',
  ].join('\n');
}

export function previewText(ts, { lead = 'NOTHING HAS BEEN DELETED. This is a preview.' } = {}) {
  let files = 0; let bytes = 0;
  const lines = [];
  for (const t of ts) {
    files += t.m.files; bytes += t.m.bytes;
    const where = t.icloudTrash ? '   -> iCloud\'s Recently Deleted' : t.noHold ? '   -> BOX\'S TRASH ONLY, not kept by Mac Files' : t.place.box && t.m.cloudBytes ? `   (${fmtSize(t.m.cloudBytes)} online only: fetched first)` : '';
    lines.push(t.m.type === 'folder'
      ? `- [FOLDER] ${safeShown(t.shown)}/   (${t.m.files} file(s) in ${t.m.folders} subfolder(s), ${fmtSize(t.m.bytes)}${t.m.hidden || t.m.links ? `, and ${hiddenText(t.m)} that go with it` : ''})${where}`
      : `- [FILE]   ${safeShown(t.shown)}   (${fmtSize(t.m.bytes)})${where}`);
  }
  const icloud = ts.filter((t) => t.place.icloud);
  const notes = [];
  if (ts.some((t) => !t.icloudTrash && !t.noHold)) notes.push('Items go to the holding area of Mac Files on this Mac for 30 days and can be put back with macfiles_restore.');
  if (ts.some((t) => t.icloudTrash)) notes.push('Items in iCloud Drive go to iCloud\'s own Recently Deleted, without being downloaded, and are kept there 30 days (visible on iCloud.com and in the Finder Trash). They can be put back with macfiles_restore on this Mac. Emptying the Finder Trash may remove them at once.');
  if (ts.some((t) => t.noHold)) notes.push('Items marked BOX\'S TRASH ONLY are not downloaded and NOT kept by Mac Files: macfiles_restore cannot put them back. They can come back only from the trash on Box\'s website, for as long as the Box account keeps it.');
  if (ts.some((t) => t.place.box)) notes.push(SHARED);
  if (icloud.length) notes.push('Deleting from iCloud Drive removes the item from the iPhone and iPad too, at once.');
  return [
    lead,
    `Would delete ${ts.length} item(s), ${files} file(s), ${fmtSize(bytes)} in total:`,
    ...lines,
    ...notes,
  ];
}

export function makeToken(ts) {
  for (const [tok, v] of pending) if (v.expires < Date.now()) pending.delete(tok);
  const token = crypto.randomBytes(4).toString('hex');
  pending.set(token, { key: keyOf(ts), expires: Date.now() + TOKEN_TTL_MS });
  return token;
}

const ASK_TAIL = 'To delete, show this to the user and ask. Only after their yes in the chat, call macfiles_delete again with the same paths and confirm_token "TOKEN". A window will then open on the Mac: nothing is deleted unless the user clicks Delete there (it cannot be done from a phone). Tell the user to expect it.';
export const askTail = (token) => ASK_TAIL.replace('TOKEN', token);

// The second step: the token, the click on the Mac, then the delete itself.
export async function carryOut(ts, token, signal) {
  const p = pending.get(token);
  if (!p || p.expires < Date.now()) throw new UserError('This confirmation token is unknown or has expired (tokens last 15 minutes). Nothing was deleted. Call macfiles_delete without a token for a new preview, show it to the user and ask again.');
  if (p.key !== keyOf(ts)) throw new UserError('The list of items is not the one the user was shown (the token belongs to another preview). Nothing was deleted. Call macfiles_delete without a token for a new preview.');
  const names = ts.map((t) => t.shown).join('; ');
  const shortList = ts.slice(0, 12).map((t) => `- ${safeShown(t.shown)}${t.m.type === 'folder' ? `/ (${t.m.files} file(s), ${fmtSize(t.m.bytes)})` : ` (${fmtSize(t.m.bytes)})`}`).join('\n') + (ts.length > 12 ? `\n...and ${ts.length - 12} more` : '');
  const icl = ts.some((t) => t.place.icloud) ? '\n\nItems in iCloud Drive are removed from the iPhone and iPad too.' : '';
  const boxed = ts.some((t) => t.place.box) ? '\n\nItems in Box are removed for everyone who shares the folder.' : '';
  const unheld = ts.filter((t) => t.noHold);
  const gone = unheld.length ? `\n\nNOT kept by Mac Files, to Box's trash only:\n${unheld.slice(0, 12).map((t) => `- ${safeShown(t.shown)}`).join('\n')}${unheld.length > 12 ? `\n...and ${unheld.length - 12} more` : ''}` : '';
  const rest = ts.length - unheld.length;
  const whereTo = !rest ? 'Mac Files cannot put back what goes to Box\'s trash only.' : ts.every((t) => t.icloudTrash) ? `${ts.length === 1 ? 'It goes' : 'They go'} to iCloud's Recently Deleted for 30 days and can be put back.` : `${unheld.length ? 'The others go' : ts.length === 1 ? 'It goes' : 'They go'} to the holding area for 30 days${ts.some((t) => t.icloudTrash) ? ' (items in iCloud Drive to iCloud\'s Recently Deleted)' : ''} and can be put back.`;
  const body = `Delete ${ts.length === 1 ? 'this item' : `these ${ts.length} items`}?\n\n${shortList}\n\nClaude has asked Mac Files to delete ${ts.length === 1 ? 'it' : 'them'}. ${whereTo}${gone}${boxed}${icl}`;
  // Fetched before the window opens: if it cannot be had, the delete is refused. (The token stays good for another try.)
  await fetchAll(ts.filter((t) => t.place.box && !t.noHold).flatMap((t) => t.m.cloudFiles), 'Nothing was deleted: Mac Files deletes nothing in Box that it cannot keep first.');
  const answer = await askOnMac(body, 'Keep', 'Delete');
  if (answer !== 'yes') {
    pending.delete(token);
    log('DEL-NO', names, answer === 'no' ? 'the user chose Keep in the window on the Mac' : 'the window on the Mac was closed, not answered within two minutes, or could not be shown');
    throw new UserError(answer === 'no' ? 'The user chose Keep in the window on the Mac. Nothing was deleted.' : 'The window on the Mac was not answered (or could not be shown), so nothing was deleted. The request has lapsed; to try again, call macfiles_delete without a token.');
  }
  if (signal && signal.aborted) { log('DEL-NO', names, 'withdrawn by the app while the window was open'); throw new UserError('This request was withdrawn by the app while the window was open. Nothing was deleted.'); }
  pending.delete(token);
  return oneAtATime(async () => {
    const batch = await newBatch('deleted');
    const done = []; const failed = [];
    const toTrash = []; let unkept = 0;
    for (const t of ts) {
      try { await fsp.lstat(t.abs); } catch { failed.push(`${t.shown}: no longer there`); continue; }
      if (t.icloudTrash) { toTrash.push(t.abs); continue; }
      if (t.noHold) {
        try { await fsp.rm(t.abs, { recursive: true }); unkept++; done.push(`${t.shown} (to Box's trash only, NOT kept by Mac Files)`); } catch (e) { failed.push(`${t.shown}: ${e.message}`); }
        continue;
      }
      try { await holdItem(batch, t.abs); done.push(t.shown); } catch (e) { failed.push(`${t.shown}: ${e.message}`); }
    }
    if (toTrash.length) {
      const bad = await trashInICloud(batch, toTrash);
      for (const abs of toTrash) if (!bad.some((b) => b.abs === abs)) done.push(`${fence.show(abs)} (to iCloud's Recently Deleted)`);
      for (const b of bad) failed.push(`${fence.show(b.abs)}: ${b.error}`);
    }
    const back = done.length - unkept;
    if (!back) { try { await fsp.rm(batch.dir, { recursive: true, force: true }); } catch { /* ignore */ } }
    log('DELETE', done.join('; ') || '(nothing)', `approved by a click in the window on the Mac; ${back ? `batch ${batch.name}` : 'nothing held'}${failed.length ? `; NOT deleted: ${failed.join('; ')}` : ''}`);
    return [
      done.length ? `Deleted ${done.length} item(s), approved by the user's click on the Mac${back ? `, batch ${batch.name}` : ''}${!back ? '' : unkept || toTrash.length < done.length ? ' (in the holding area unless marked otherwise)' : ''}:` : 'Nothing was deleted.',
      ...done.map((d) => `- ${d}`),
      ...(failed.length ? ['NOT deleted:', ...failed.map((f) => `- ${f}`)] : []),
      back ? `To put ${unkept ? 'back what was kept' : 'them back'}: macfiles_restore with batch "${batch.name}".` : '',
    ].filter(Boolean).join('\n');
  }, 'macfiles_delete', signal);
}
