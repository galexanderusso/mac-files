// Everything that starts another program. Only the Mac's own tools are used, by their full path:
//   /usr/bin/osascript  windows on the Mac (delete confirmation, PDF password), and small scripts in JavaScript
//                       for Automation for what Node cannot do: the "Date Added" of a file, "Move to Trash" for
//                       iCloud Drive items, and a PDF page as a picture (PDFKit)
//   /usr/bin/mdfind, /usr/bin/mdls, /usr/bin/mdutil   Spotlight
//   /usr/bin/sips       scaling a picture down
//   /usr/bin/xattr      the downloaded mark
//   /usr/bin/stat       whether an iCloud file is only in the cloud
// None of them is given anything to run, and nothing here reaches the network.
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { TEST_RUN, clean } from './config.js';

const run = (cmd, args, { timeout = 30_000, maxBuffer = 16 * 1024 * 1024, encoding = 'utf8' } = {}) => new Promise((resolve) => {
  execFile(cmd, args, { timeout, maxBuffer, encoding, killSignal: 'SIGKILL' }, (err, stdout, stderr) => resolve({ err, stdout: stdout || '', stderr: String(stderr || '') }));
});
const IS_MAC = process.platform === 'darwin';
// Stand-ins, in a self-check run only (TEST_MODE in config.js): the window on the Mac, the password box and iCloud's
// trash are then stood in for by files that the self-check writes in its run folder, stand-ins/. Nothing is started
// for them. Outside a self-check run there are none, and the Mac's own window and trash are used.
const STAND_INS = TEST_RUN ? path.join(TEST_RUN, 'stand-ins') : '';
const standIn = (name) => { try { return fs.readFileSync(path.join(STAND_INS, name), 'utf8').replace(/\r?\n$/, ''); } catch { return ''; } };
const jxa = (script, args, opts) => run('/usr/bin/osascript', ['-l', 'JavaScript', '-e', script, ...args], opts);

// ---- Windows on the Mac ---------------------------------------------------------------------------------------------
// Only a click on the action button counts: a window that is closed, not answered within two minutes or that cannot
// be shown means no. (In a self-check run the stand-in records the window's text and gives the answer in
// stand-ins/answer.txt: yes, no, or anything else for no answer.)
export async function askOnMac(message, keepButton, okButton) {
  let r;
  if (STAND_INS) {
    try { fs.appendFileSync(path.join(STAND_INS, 'windows.txt'), `${message}\n=====\n`); } catch { /* the answer still counts */ }
    const a = standIn('answer.txt').trim();
    return a === 'yes' ? 'yes' : a === 'no' ? 'no' : 'unanswered';
  }
  if (IS_MAC) {
    r = await run('/usr/bin/osascript', ['-e', 'on run argv', '-e', 'tell me to activate',
      '-e', 'set r to display dialog (item 1 of argv) with title "Mac Files" buttons {item 2 of argv, item 3 of argv} default button 1 with icon caution giving up after 120',
      '-e', 'if gave up of r then return "GAVE-UP"', '-e', 'return button returned of r', '-e', 'end run', message, keepButton, okButton], { timeout: 140_000 });
  } else return 'unanswered';
  if (r.err) return 'unanswered';
  const out = String(r.stdout).replace(/\r?\n$/, '');
  return out === okButton ? 'yes' : out === keepButton ? 'no' : 'unanswered';
}

// A PDF password typed by the user in a box on this Mac. It is used for one read and kept nowhere.
export async function askPassword(message) {
  let r;
  if (STAND_INS) {
    // (In a self-check run: the box's text is recorded, and the password of the made-up sample is in password.txt.)
    try { fs.appendFileSync(path.join(STAND_INS, 'windows.txt'), `${message}\n=====\n`); } catch { /* ignore */ }
    return standIn('password.txt') || null;
  }
  if (IS_MAC) {
    r = await run('/usr/bin/osascript', ['-e', 'on run argv', '-e', 'tell me to activate',
      '-e', 'set r to display dialog (item 1 of argv) default answer "" with hidden answer with title "Mac Files" buttons {"Cancel", "Open"} default button "Open" giving up after 180',
      '-e', 'if gave up of r then error number -128', '-e', 'return text returned of r', '-e', 'end run', message], { timeout: 200_000, maxBuffer: 64 * 1024 });
  } else return null;
  if (r.err) return null;
  const pw = String(r.stdout).replace(/\r?\n$/, '');
  return pw.length ? pw : null;
}
export const windowsAvailable = () => Boolean(STAND_INS) || IS_MAC;

// ---- Date Added -------------------------------------------------------------------------------------------------------
// The date a file arrived in its folder (Finder's "Date Added"), read from the file system, not from Spotlight.
const ADDED_JS = `ObjC.import('Foundation');
function run(argv){ const out=[]; for (const p of argv){ let v=''; try { const u=$.NSURL.fileURLWithPath(p); const ref=Ref(); if (u.getResourceValueForKeyError(ref,$.NSURLAddedToDirectoryDateKey,null) && ref[0] && !ref[0].isNil()) v=String(ref[0].timeIntervalSince1970); } catch(e) {} out.push(v); } return out.join('\\n'); }`;
export async function datesAdded(paths) {
  const out = new Map();
  if (!IS_MAC || !paths.length) return out;
  for (let i = 0; i < paths.length; i += 400) {
    const part = paths.slice(i, i + 400);
    const r = await jxa(ADDED_JS, part, { timeout: 60_000 });
    if (r.err) continue;
    const vals = r.stdout.replace(/\n$/, '').split('\n');
    part.forEach((p, k) => { const s = Number(vals[k]); if (vals[k] && Number.isFinite(s)) out.set(p, Math.round(s * 1000)); });
  }
  return out;
}

// ---- Move to Trash (iCloud Drive items) -------------------------------------------------------------------------------
// The call Finder uses. For an iCloud Drive item it goes to iCloud's own trash, inside iCloud: nothing is downloaded.
// Returns [{ ok, to, error }] in the order given. (In a self-check run the stand-in moves the item into the made-up
// home's iCloud trash folder, as macOS does for iCloud Drive.)
const TRASH_JS = `ObjC.import('Foundation');
function run(argv){ const out=[]; for (const p of argv){ const res=$(); const err=$(); const ok=$.NSFileManager.defaultManager.trashItemAtURLResultingItemURLError($.NSURL.fileURLWithPath(p), res, err); out.push(ok ? 'OK\\t' + ObjC.unwrap(res.path) : 'ERR\\t' + ObjC.unwrap(err.localizedDescription)); } return out.join('\\n'); }`;
export async function moveToTrash(paths) {
  if (!paths.length) return [];
  if (STAND_INS) {
    const dir = path.join(TEST_RUN, 'home', 'Library', 'Mobile Documents', '.Trash');
    return paths.map((p) => {
      const to = path.join(dir, path.basename(p));
      try { fs.mkdirSync(dir, { recursive: true }); fs.renameSync(p, to); return { ok: true, to }; } catch (e) { return { ok: false, error: String(e.message).slice(0, 200) }; }
    });
  }
  const r = IS_MAC ? await jxa(TRASH_JS, paths, { timeout: 120_000 }) : { err: new Error('not a Mac') };
  if (r.err) return paths.map(() => ({ ok: false, error: String(r.stderr || r.err.message).trim().slice(0, 200) }));
  const lines = r.stdout.replace(/\n$/, '').split('\n');
  return paths.map((p, i) => {
    const [kind, rest] = String(lines[i] || 'ERR\tno answer').split('\t');
    return kind === 'OK' ? { ok: true, to: rest } : { ok: false, error: rest || 'no answer' };
  });
}

// ---- A PDF page as a picture ------------------------------------------------------------------------------------------
const PAGE_JS = `ObjC.import('Foundation'); ObjC.import('PDFKit'); ObjC.import('AppKit');
function run(argv){
  const [src, pageNo, out, maxPx] = argv;
  const doc = $.PDFDocument.alloc.initWithURL($.NSURL.fileURLWithPath(src));
  if (doc.isNil()) return 'ERR:open';
  if (doc.isLocked) return 'ERR:locked';
  const n = doc.pageCount; const i = Number(pageNo) - 1;
  if (i < 0 || i >= n) return 'ERR:range:' + n;
  const page = doc.pageAtIndex(i);
  const box = page.boundsForBox($.kPDFDisplayBoxMediaBox);
  const w = box.size.width, h = box.size.height; const s = Math.min(Number(maxPx) / Math.max(w, h), 3);
  const img = page.thumbnailOfSizeForBox($.NSMakeSize(Math.round(w * s), Math.round(h * s)), $.kPDFDisplayBoxMediaBox);
  const rep = $.NSBitmapImageRep.imageRepWithData(img.TIFFRepresentation);
  const png = rep.representationUsingTypeProperties($.NSBitmapImageFileTypePNG, $());
  if (!png.writeToFileAtomically(out, true)) return 'ERR:write';
  return 'OK:' + n;
}`;
// Returns { ok, pages } or { ok: false, why: 'open' | 'locked' | 'range', pages }.
export async function pdfPagePicture(src, page, out, maxPx = 1568) {
  if (!IS_MAC) return { ok: false, why: 'not a Mac' };
  const r = await jxa(PAGE_JS, [src, String(page), out, String(maxPx)], { timeout: 60_000 });
  const s = String(r.stdout).trim();
  if (r.err || !s) return { ok: false, why: 'open' };
  if (s.startsWith('OK:')) return { ok: true, pages: Number(s.slice(3)) };
  const [, why, n] = s.split(':');
  return { ok: false, why, pages: Number(n) || 0 };
}

// A picture scaled so that its longer side is at most maxPx, written as JPEG or PNG to out.
export async function scalePicture(src, out, maxPx = 1568, format = 'jpeg') {
  if (!IS_MAC) return false;
  const r = await run('/usr/bin/sips', ['-Z', String(maxPx), '-s', 'format', format, src, '--out', out], { timeout: 60_000 });
  return !r.err;
}
export async function pictureSize(src) {
  if (!IS_MAC) return null;
  const r = await run('/usr/bin/sips', ['-g', 'pixelWidth', '-g', 'pixelHeight', src], { timeout: 20_000 });
  const w = Number((r.stdout.match(/pixelWidth: (\d+)/) || [])[1]);
  const h = Number((r.stdout.match(/pixelHeight: (\d+)/) || [])[1]);
  return w && h ? { w, h } : null;
}

// ---- The downloaded mark ------------------------------------------------------------------------------------------------
// The mark macOS gives files that came from outside (its name in macOS is "quarantine"). Because of it macOS asks
// before a saved program would ever be opened. Set on every file saved from a chat.
const MARK = 'com.apple.quarantine';
export async function markDownloaded(files) {
  if (!files.length) return { marked: 0, problem: '' };
  if (!IS_MAC) return { marked: 0, problem: 'this computer is not a Mac' };
  const value = `0081;${Math.floor(Date.now() / 1000).toString(16).padStart(8, '0')};Mac Files;`;
  const r = await run('/usr/bin/xattr', ['-w', MARK, value, ...files], { timeout: 20_000 });
  if (r.err) return { marked: 0, problem: (r.stderr || r.err.message).replace(/\s+/g, ' ').trim().slice(0, 160) };
  return { marked: files.length, problem: '' };
}
export async function readMark(file) {
  if (!IS_MAC) return '';
  const r = await run('/usr/bin/xattr', ['-p', MARK, file], { timeout: 10_000 });
  return r.err ? '' : r.stdout.trim();
}

// ---- Only in iCloud ----------------------------------------------------------------------------------------------------
// The file system's own mark for an item whose contents are in the cloud only ("dataless", flag 0x40000000).
const DATALESS = 0x40000000;
export async function isDataless(file) {
  if (!IS_MAC) return false;
  const r = await run('/usr/bin/stat', ['-f', '%Xf', file], { timeout: 10_000 });
  if (r.err) return false;
  const v = parseInt(r.stdout.trim(), 16);
  return Number.isFinite(v) && (v & DATALESS) !== 0;
}

// ---- Fetching a file that is only in the cloud -----------------------------------------------------------------------------
// Reading such a file makes macOS fetch it (through iCloud or Box Drive). It is read once to its end, with a time limit
// by its size. Returns '' when it is here, else why not. (In a self-check run, stand-ins/fetch.txt with the word
// offline stands in for no connection; else the contents come from stand-ins/online/<name>.)
export async function fetchFile(file, size) {
  if (STAND_INS) {
    if (standIn('fetch.txt') === 'offline') return 'no answer from the cloud';
    try {
      let b; try { b = fs.readFileSync(path.join(STAND_INS, 'online', path.basename(file))); } catch { b = Buffer.alloc(size); }
      fs.writeFileSync(file, b);
      fs.appendFileSync(path.join(STAND_INS, 'fetched.txt'), `${file}\n`);
      return '';
    } catch (e) { return String(e.code || e.message); }
  }
  return new Promise((resolve) => {
    const s = fs.createReadStream(file);
    const timer = setTimeout(() => { s.destroy(); resolve('no answer in time'); }, 60_000 + Math.round(size / 500));
    s.on('error', (e) => { clearTimeout(timer); resolve(String(e.code || e.message)); });
    s.on('data', () => {});
    s.on('end', () => { clearTimeout(timer); resolve(''); });
  });
}

// ---- Whether a file has reached Box ----------------------------------------------------------------------------------------
// macOS keeps, for every item of a cloud folder such as Box Drive's, whether it has been uploaded (the documented keys
// NSURLUbiquitousItemIsUploaded, ...IsUploading and ...UploadingError). Nothing is asked of Box itself. Returns one of
// uploaded, uploading, waiting, error, gone or unknown for each path; only uploaded is evidence that it is in Box.
// (In a self-check run, stand-ins/upload.txt holds the state for every file; without it, uploaded.)
const UPLOAD_JS = `ObjC.import('Foundation');
function get(u,k){ const r=Ref(); if(!u.getResourceValueForKeyError(r,$(k),null)) return null; const v=r[0]; if(v===undefined||v===null) return null; try { if (v.isNil()) return null; } catch(e) {} return v; }
function num(u,k){ const v=get(u,k); return v===null ? '' : String(ObjC.unwrap($(v).description)); }
function run(argv){ return argv.map((p)=>{ try { const u=$.NSURL.fileURLWithPath(p); if(!$.NSFileManager.defaultManager.fileExistsAtPath(p)) return 'gone';
  if (get(u,'NSURLUbiquitousItemUploadingErrorKey')!==null) return 'error';
  const up=num(u,'NSURLUbiquitousItemIsUploadedKey'), ing=num(u,'NSURLUbiquitousItemIsUploadingKey');
  if (ing==='1') return 'uploading'; if (up==='1') return 'uploaded'; if (up==='0') return 'waiting'; return 'unknown'; } catch(e) { return 'unknown'; } }).join('\\n'); }`;
export async function uploadStates(paths) {
  if (STAND_INS) { const s = standIn('upload.txt').trim() || 'uploaded'; return paths.map((p) => (fs.existsSync(p) ? s : 'gone')); }
  const out = [];
  for (let i = 0; i < paths.length; i += 300) {
    const part = paths.slice(i, i + 300);
    const r = IS_MAC ? await jxa(UPLOAD_JS, part, { timeout: 60_000 }) : { err: true };
    const vals = r.err ? [] : r.stdout.replace(/\n$/, '').split('\n');
    for (let k = 0; k < part.length; k++) out.push(/^(uploaded|uploading|waiting|error|gone)$/.test(vals[k] || '') ? vals[k] : 'unknown');
  }
  return out;
}

// ---- Spotlight ----------------------------------------------------------------------------------------------------------
// MACFILES_SPOTLIGHT=off makes every place use the walk (tests).
export const spotlightSwitchedOff = () => clean(process.env.MACFILES_SPOTLIGHT).toLowerCase() === 'off';
export async function spotlightIndexing(volume = '/System/Volumes/Data') {
  if (!IS_MAC || spotlightSwitchedOff()) return { on: false, detail: spotlightSwitchedOff() ? 'switched off for this run' : 'not a Mac' };
  const r = await run('/usr/bin/mdutil', ['-s', volume], { timeout: 15_000 });
  const s = `${r.stdout} ${r.stderr}`.replace(/\s+/g, ' ').trim();
  return { on: /Indexing enabled/i.test(s), detail: s.slice(0, 200) };
}
// Runs a Spotlight query limited to one folder. Returns the paths, or null when Spotlight could not answer.
export async function mdfind(dir, query, { timeout = 20_000, most = 20_000 } = {}) {
  if (!IS_MAC || spotlightSwitchedOff()) return null;
  const r = await run('/usr/bin/mdfind', ['-0', '-onlyin', dir, query], { timeout, maxBuffer: 64 * 1024 * 1024 });
  if (r.err && !r.stdout) return null;
  return r.stdout.split('\0').filter(Boolean).slice(0, most);
}
// Text for a Spotlight query: quotes, backslashes and wildcards are taken out of what the user typed.
export const spotlightText = (s) => String(s).replace(/["\\*?]/g, '').replace(/[\u0000-\u001f]/g, '').trim();
