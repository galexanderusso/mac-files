// Tool: macfiles_save. A text file, or a small file made in the chat sent in checked parts (as Tresorit Files'
// receive tool does). Every saved file carries the downloaded mark and never the run permission.
import crypto from 'node:crypto';
import { z } from 'zod';
import { fence, log, fsp, path, fmtSize, requireChecked, noteRecent, UserError } from '../core/setup.js';
import { RUNNABLE } from '../lib/fence.js';
import { markDownloaded } from '../lib/mac.js';
import { newStage } from '../core/copying.js';
import { newBatch, holdCopy } from '../core/holding.js';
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

// Where a new file may go. Returns the fence's answer for the destination.
function destination(p, overwrite) {
  const t = fence.resolve(p);
  if (t.place.access === 'destination') throw new UserError('Mac Files saves nothing directly into Box Drive. Save the file in Downloads, then copy it into Box Drive with macfiles_copy_move.');
  if (t.place.access === 'read-only') throw new UserError(`"${t.place.name}" is read only in the connector's settings. Nothing is saved there.`);
  if (RUNNABLE.test(t.abs)) throw new UserError(`"${path.basename(t.abs)}" would be a script, program or installer. Mac Files never writes runnable files. Save it under a plain document ending (for example .txt or .md), or let the user create it.`);
  if (t.exists && t.lst.isDirectory()) throw new UserError(`"${t.shown}" is a folder.`);
  if (t.exists && !overwrite) throw new UserError(`"${t.shown}" already exists. Choose another name, or set overwrite to true to replace it (the previous version goes to the holding area).`);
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

tool('macfiles_save', {
  title: 'Save a file made in the chat',
  description: 'Save a text file (text), or a small binary file made in the conversation (a .docx, .pdf, .xlsx, a picture) sent as base64 in numbered parts with the SHA-256 of each part and, on the last part, of the whole file. Keep each part to about 8,000 base64 characters; the limit is 3 MB in all. For anything bigger, give the file to the user to download and move it from Downloads with macfiles_copy_move. Never overwrites unless overwrite is true (the previous version goes to the holding area). Scripts, apps and installers are never written. Saved files carry the macOS mark for files that came from outside. Nothing is saved directly into Box Drive.',
  inputSchema: {
    path: z.string().describe('Where to save, including the file name, e.g. "~/Documents/Notes/plan.md"'),
    text: z.string().optional().describe('For a text file: its whole content'),
    part: z.number().int().min(1).max(600).optional().describe('For a binary file: number of this part, starting at 1'),
    parts: z.number().int().min(1).max(600).optional().describe('Total number of parts'),
    data: z.string().max(90000).optional().describe('This part, as base64'),
    part_sha256: z.string().regex(/^\s*[0-9a-fA-F]{64}\s*$/).optional().describe('SHA-256 (hex) of the decoded bytes of this part'),
    file_sha256: z.string().regex(/^\s*[0-9a-fA-F]{64}\s*$/).optional().describe('SHA-256 (hex) of the whole file; required with the last part'),
    overwrite: z.boolean().default(false),
  },
  annotations: RW,
}, async (a) => {
  requireChecked('Saving files');
  const t = destination(a.path, a.overwrite);
  if (a.text != null) {
    if (a.data != null) throw new UserError('Give either text or data, not both.');
    if (/^#!/.test(a.text)) throw new UserError('This text starts with "#!", which makes it a script. Mac Files never writes runnable files.');
    const buf = Buffer.from(a.text, 'utf8');
    if (buf.length > RECEIVE_LIMIT) throw tooBig();
    return saveBytes(t, buf, a.overwrite);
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
  const saved = await saveBytes(t, whole, a.overwrite);
  return `${saved} Received in ${parts} part(s) and verified against its fingerprint.`;
}, { change: true });

