// Tool: macfiles_save. A text file, or a small file made in the chat sent in checked parts (as Tresorit Files'
// receive tool does), or new empty folders. Into Box Drive a file needs a preview and the user's yes in the chat first
// (the owner's decision of 15 December 2026): the file is then kept in memory until the token comes back. Every saved file carries the downloaded mark and never the run permission.
import crypto from 'node:crypto';
import { z } from 'zod';
import { fence, log, fsp, path, fmtSize, requireChecked, oneAtATime, noteRecent, looksCloudOnly, ICLOUD_ASK_BYTES, TOKEN_TTL_MS, UserError } from '../core/setup.js';
import { RUNNABLE } from '../lib/fence.js';
import { markDownloaded } from '../lib/mac.js';
import { newStage } from '../core/copying.js';
import { newBatch, holdCopy } from '../core/holding.js';
import { SHARED, fetchAll, requireBoxTakes, identicalIn, uploadProof, uploadWords } from '../core/box.js';
import { tool, RW } from '../core/server.js';

export const RECEIVE_LIMIT = 3 * 1024 * 1024;
const TTL_MS = 30 * 60 * 1000;
const receiving = new Map();
const sha256Of = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
function decodeBase64(text) {
  const c = String(text).replace(/\s+/g, '');
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(c) || c.length % 4 !== 0) throw new UserError('The content is not valid base64 (it may have been cut off or altered on the way). Nothing was saved; send it again.');
  return Buffer.from(c, 'base64');
}
const tooBig = () => new UserError(`The file is larger than ${fmtSize(RECEIVE_LIMIT)}, the limit for files sent through the conversation. Give the file to the user to download instead; then move it from Downloads to where it belongs with macfiles_copy_move (or bring it into Tresorit with Tresorit Files).`);

const nameTaken = (t) => `"${t.shown}" already exists. Choose another name, or set overwrite to true to replace it (the previous version goes to the holding area).`;

// Where a new file may go. Returns the fence's answer for the destination.
// late: a name that is taken in Box is looked at later, as the file there may be the very same one.
async function destination(p, overwrite, late = false) {
  const t = fence.resolve(p);
  if (t.place.access === 'destination') throw new UserError('Box Drive is a destination only in Mac Files\' settings on this Mac: nothing is saved directly into it. Save the file in Downloads, then copy it into Box Drive with macfiles_copy_move.');
  if (t.place.access === 'read-only') throw new UserError(`"${t.place.name}" is read only in the connector's settings. Nothing is saved there.`);
  if (RUNNABLE.test(t.abs)) throw new UserError(`"${path.basename(t.abs)}" would be a script, program or installer. Mac Files never writes runnable files. Save it under a plain document ending (for example .txt or .md), or let the user create it.`);
  if (t.exists && t.lst.isDirectory()) throw new UserError(`"${t.shown}" is a folder.`);
  if (t.exists && !overwrite && !(t.place.box && late)) throw new UserError(nameTaken(t));
  if (t.place.box) await requireBoxTakes(t.abs, { nothing: 'Nothing was saved.' });
  return t;
}

export async function saveBytes(t, data, overwrite) {
  // Checked again at the moment of saving: another call may have made the file in the meantime.
  let exists = false;
  try { const st = await fsp.lstat(t.abs); exists = true; if (!st.isFile()) throw new UserError(`"${t.shown}" is not a file.`); } catch (e) { if (e instanceof UserError || e.code !== 'ENOENT') throw e; }
  if (exists && !overwrite) throw new UserError(`"${t.shown}" already exists. Choose another name, or set overwrite to true.`);
  const stage = await newStage(path.basename(t.abs));
  let held = null;
  try {
    await fsp.writeFile(stage.at, data, { flag: 'wx', mode: 0o644 });
    await fsp.chmod(stage.at, 0o644);
    const h = await fsp.open(stage.at, 'r'); try { await h.sync(); } finally { await h.close(); }
    const mark = await markDownloaded([stage.at]);
    await fsp.mkdir(path.dirname(t.abs), { recursive: true });
    if (exists) { const b = await newBatch('replaced'); held = { batch: b.name, item: await holdCopy(b, t.abs) }; }
    try { await fsp.rename(stage.at, t.abs); } catch (e) {
      if (e.code !== 'EXDEV') throw e;
      await fsp.copyFile(stage.at, `${t.abs}.macfiles-${process.pid}.part`);
      await fsp.rename(`${t.abs}.macfiles-${process.pid}.part`, t.abs);
      await markDownloaded([t.abs]);
    }
    noteRecent(t.abs);
    log('SAVE', t.shown, `${fmtSize(data.length)}${held ? `, replaced an existing file (previous version in ${held.batch})` : ', new file'}${mark.problem ? `; downloaded mark NOT set: ${mark.problem}` : ''}`);
    return `Saved ${t.shown} (${fmtSize(data.length)}).${held ? ` The previous version is in the holding area (batch ${held.batch}).` : ''}${mark.problem ? ` Note: the macOS downloaded mark could not be set (${mark.problem}).` : ''}`;
  } finally { await stage.clear(); }
}

// ---- Into Box Drive: a preview first -------------------------------------------------------------------------------------
const pendingSaves = new Map();
const stateAt = async (abs) => { try { const st = await fsp.lstat(abs); return `${st.size}/${st.mtimeMs}`; } catch { return ''; } };
async function previewSave(t, data, overwrite) {
  const hash = sha256Of(data);
  const hit = await identicalIn(path.dirname(t.abs), data.length, async () => hash);
  if (hit.same.length) {
    const at = hit.same.includes(t.abs) ? t.abs : hit.same[0];
    log('SAME', t.shown, `already there as ${fence.show(at)}: nothing saved`);
    return `NOTHING WAS SAVED: an identical file is already there, ${fence.show(at)} (${(await uploadWords([at]))[0]}).`;
  }
  if (t.exists && !overwrite) throw new UserError(nameTaken(t));
  if (t.exists && looksCloudOnly(t.lst, t.place) && t.lst.size > ICLOUD_ASK_BYTES) throw new UserError(`"${t.shown}" is online only in Box and large (${fmtSize(t.lst.size)}); its present version must be on this Mac to be kept before it is replaced. Ask the user to choose "Make Available Offline" on it in Finder, or save under another name. Nothing was saved.`);
  for (const [k, v] of pendingSaves) if (v.expires < Date.now()) pendingSaves.delete(k);
  while (pendingSaves.size >= 8) pendingSaves.delete(pendingSaves.keys().next().value);
  const token = crypto.randomBytes(4).toString('hex');
  pendingSaves.set(token, { abs: t.abs, data, hash, overwrite, state: await stateAt(t.abs), expires: Date.now() + TOKEN_TTL_MS });
  log('SAVE-ASK', t.shown, `preview only: ${fmtSize(data.length)} into Box Drive`);
  return [
    'NOTHING HAS BEEN SAVED. This is a preview:',
    `- ${path.basename(t.shown)} (${fmtSize(data.length)})  ->  ${t.shown}${t.exists ? `   REPLACES the file there now (${fmtSize(t.lst.size)}); that version goes to the holding area` : ''}`,
    `Box folder: ${fence.show(path.dirname(t.abs))}. ${SHARED}`,
    ...(hit.notCompared.length ? [`Not compared, because online only and not downloaded (the same size, so possibly the same file): ${hit.notCompared.slice(0, 5).map((x) => fence.show(x)).join('; ')}`] : []),
    `To go ahead, show this to the user and ask. Only after their yes in the chat, call macfiles_save again with the same path and confirm_token "${token}" (the contents need not be sent again).`,
  ].join('\n');
}
async function confirmedSave(t, token, text) {
  const p = pendingSaves.get(token);
  if (!p || p.expires < Date.now()) throw new UserError('This token is unknown or has expired (tokens last 15 minutes). Nothing was saved. Send the file again without a token for a new preview.');
  if (p.abs !== t.abs || (text != null && sha256Of(Buffer.from(text, 'utf8')) !== p.hash) || await stateAt(t.abs) !== p.state) throw new UserError('This is not what the user was shown: the path or the contents differ, or the file there has changed meanwhile. Nothing was saved. Send the file again without a token for a new preview.');
  if (t.exists && looksCloudOnly(t.lst, t.place)) await fetchAll([{ abs: t.abs, size: t.lst.size }], 'Nothing was saved.');
  const out = await saveBytes(t, p.data, p.overwrite);
  pendingSaves.delete(token);
  return out;
}

// ---- New empty folders -------------------------------------------------------------------------------------------------------
async function makeFolders(list, written) {
  const ts = [];
  for (const f of list) {
    const t = fence.resolve(f.trim().replace(/\/+$/, ''), { forList: true });
    if (t.place.access !== 'full') throw new UserError(`"${t.place.name}" is ${t.place.access === 'destination' ? 'a destination only' : 'read only'} in the connector's settings. No folder was made.`);
    if (t.exists && !t.lst.isDirectory()) throw new UserError(`"${t.shown}" exists and is a file. No folder was made.`);
    if (RUNNABLE.test(t.abs)) throw new UserError(`"${path.basename(t.abs)}" would be taken by macOS for a program. Choose another name. No folder was made.`);
    if (t.place.box && !t.exists) await requireBoxTakes(t.abs, { isFolder: true, nothing: 'No folder was made.' });
    ts.push(t);
  }
  const made = []; const there = [];
  for (const t of ts) {
    if (!(await fsp.mkdir(t.abs, { recursive: true }))) { there.push(t.shown); continue; }
    made.push(t.shown);
    if (t.place.box) written.push(t.abs);
  }
  log('FOLDER', made.join('; ') || '(nothing)', there.length ? `already there: ${there.join('; ')}` : '');
  return [...(made.length ? [`Made ${made.length} folder(s):`, ...made.map((m) => `- ${m}`)] : ['No folder was made.']), ...(there.length ? ['Already there:', ...there.map((m) => `- ${m}`)] : [])].join('\n');
}

tool('macfiles_save', {
  title: 'Save a file made in the chat, or make folders',
  description: 'Save a text file (text), or a small binary file made in the conversation (a .docx, .pdf, .xlsx, a picture) sent as base64 in numbered parts with the SHA-256 of each part and, on the last part, of the whole file. Keep each part to about 8,000 base64 characters; the limit is 3 MB in all. For anything bigger, give the file to the user to download and move it from Downloads with macfiles_copy_move. Never overwrites unless overwrite is true (the previous version goes to the holding area). Scripts, apps and installers are never written. Saved files carry the macOS mark for files that came from outside. INTO BOX DRIVE (this is the route for Box files) the first call saves nothing and returns a preview and a token: show it to the user and call again with the path and confirm_token only after their yes in the chat; the reply then says whether Box Drive shows the file as uploaded. With folders instead of path: make new empty folders, several at once, in any place (in Box Drive too, without a preview).',
  inputSchema: {
    path: z.string().optional().describe('Where to save, including the file name, e.g. "~/Documents/Notes/plan.md"'),
    text: z.string().optional().describe('For a text file: its whole content'),
    part: z.number().int().min(1).max(600).optional().describe('For a binary file: number of this part, starting at 1'),
    parts: z.number().int().min(1).max(600).optional().describe('Total number of parts'),
    data: z.string().max(90000).optional().describe('This part, as base64'),
    part_sha256: z.string().regex(/^\s*[0-9a-fA-F]{64}\s*$/).optional().describe('SHA-256 (hex) of the decoded bytes of this part'),
    file_sha256: z.string().regex(/^\s*[0-9a-fA-F]{64}\s*$/).optional().describe('SHA-256 (hex) of the whole file; required with the last part'),
    overwrite: z.boolean().default(false),
    confirm_token: z.string().optional().describe('Into Box Drive: from the preview, only after the user said yes in the chat'),
    folders: z.array(z.string()).min(1).max(100).optional().describe('New empty folders to make, e.g. ["Box Drive/Projects/2027", "~/Documents/Offers/Q1"]; give nothing else'),
  },
  annotations: RW,
}, async (a, extra) => {
  const written = [];
  const text = await oneAtATime(() => save(a, written), 'macfiles_save', extra && extra.signal);
  return [text, ...await uploadProof(written)].join('\n');
});

// written: receives what was put into Box Drive, for the proof of upload afterwards.
async function save(a, written) {
  requireChecked(a.folders ? 'Making folders' : 'Saving files');
  if (a.folders) {
    if (a.path || a.text != null || a.data != null) throw new UserError('Give either folders, or one file with its path, not both.');
    return makeFolders(a.folders, written);
  }
  if (!a.path) throw new UserError('Give the path to save to, including the file name (or folders, to make new folders).');
  if (a.confirm_token) {
    const t = await destination(a.path, true);
    const out = await confirmedSave(t, a.confirm_token.trim(), a.text);
    written.push(t.abs);
    return out;
  }
  const t = await destination(a.path, a.overwrite, a.text != null || a.parts === 1);
  const put = (data) => (t.place.box ? previewSave(t, data, a.overwrite) : saveBytes(t, data, a.overwrite));
  if (a.text != null) {
    if (a.data != null) throw new UserError('Give either text or data, not both.');
    if (/^#!/.test(a.text)) throw new UserError('This text starts with "#!", which makes it a script. Mac Files never writes runnable files.');
    const buf = Buffer.from(a.text, 'utf8');
    if (buf.length > RECEIVE_LIMIT) throw tooBig();
    return put(buf);
  }
  if (a.data == null || !a.part || !a.parts || !a.part_sha256) throw new UserError('Give text for a text file, or part, parts, data and part_sha256 for a file sent in parts.');
  const { part, parts } = a;
  if (part > parts) throw new UserError(`Part ${part} is beyond the total of ${parts}.`);
  for (const [k, v] of receiving) if (Date.now() - v.touched > TTL_MS) receiving.delete(k);
  let job = receiving.get(t.abs);
  if (part === 1) { job = { parts, chunks: [], bytes: 0, touched: Date.now() }; receiving.set(t.abs, job); while (receiving.size > 4) receiving.delete(receiving.keys().next().value); }
  if (!job) throw new UserError(`No file is being received for "${t.shown}" (the connector may have restarted, or more than 30 minutes passed). Start again from part 1.`);
  if (job.parts !== parts) throw new UserError(`This file was started as ${job.parts} part(s), not ${parts}. Start again from part 1.`);
  if (part !== job.chunks.length + 1) throw new UserError(`Expected part ${job.chunks.length + 1} of ${parts}, got part ${part}. Send part ${job.chunks.length + 1}.`);
  const bytes = decodeBase64(a.data);
  if (sha256Of(bytes) !== a.part_sha256.trim().toLowerCase()) { job.touched = Date.now(); log('RECV-BAD', t.shown, `part ${part} of ${parts} did not match its fingerprint`); throw new UserError(`Part ${part} did not arrive intact (its fingerprint does not match). Nothing was lost: send part ${part} again.`); }
  if (job.bytes + bytes.length > RECEIVE_LIMIT) { receiving.delete(t.abs); throw tooBig(); }
  job.chunks.push(bytes); job.bytes += bytes.length; job.touched = Date.now();
  if (part < parts) return `Part ${part} of ${parts} received and checked (${fmtSize(job.bytes)} so far). Send part ${part + 1}.`;
  if (!a.file_sha256) { job.chunks.pop(); job.bytes -= bytes.length; throw new UserError('The last part must come with file_sha256, the fingerprint of the whole file. Send the last part again with it.'); }
  const whole = Buffer.concat(job.chunks);
  receiving.delete(t.abs);
  if (sha256Of(whole) !== a.file_sha256.trim().toLowerCase()) { log('RECV-BAD', t.shown, 'the assembled file did not match its fingerprint; nothing saved'); throw new UserError('All parts arrived, but the assembled file does not match the fingerprint of the whole file. Nothing was saved. Start again from part 1.'); }
  if (whole.subarray(0, 2).toString('latin1') === '#!' || whole.subarray(0, 4).equals(Buffer.from([0xcf, 0xfa, 0xed, 0xfe])) || whole.subarray(0, 4).equals(Buffer.from([0xca, 0xfe, 0xba, 0xbe]))) throw new UserError('This file is a script or a program. Mac Files never writes runnable files. Nothing was saved.');
  return `${await put(whole)}${t.place.box ? '\n' : ' '}Received in ${parts} part(s) and verified against its fingerprint.`;
}

