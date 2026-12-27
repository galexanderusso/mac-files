// Set-up: the home folder, the connector's data folder, the settings, the fence, the access log, the self-check gate,
// the queue that lets one change run at a time (across every running copy of the connector) and small helpers.
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { VERSION, homeDir, dataDir, loadSettings, holdingDays, testSetting, testNumber, TEST_MODE, DEFAULT_KEEP_OUT } from '../lib/config.js';
import { makeFence, UserError, HIDDEN_WHY, isJunkName, safeShown, fold } from '../lib/fence.js';
import { makeLogger, stamp } from '../lib/log.js';
import { makeChangeLock } from '../lib/lock.js';
import { Extractor } from '../lib/extractor.js';

export const HOME = homeDir();
export const DATA = dataDir(HOME);
export const HOLD = path.join(DATA, 'holding.noindex'); // ".noindex": Spotlight leaves the holding area out
export const STAGING = path.join(DATA, 'staging.noindex');
export const HOLDING_DAYS = holdingDays();
for (const d of [DATA, HOLD, STAGING]) { try { fs.mkdirSync(d, { recursive: true, mode: 0o700 }); } catch { /* reported by status */ } }
try { fs.chmodSync(DATA, 0o700); } catch { /* ignore */ }

export const loaded = loadSettings(DATA, HOME);
export const fence = makeFence({ home: HOME, data: DATA, settings: loaded.settings });
// The data folder must never be inside a place the connector reaches.
export const dataProblem = fence.places.some((p) => fence.under(fence.data, p.abs)) ? 'The connector\'s data folder lies inside one of the allowed places. Choose a data folder outside them.' : '';
export const setupProblem = dataProblem || (loaded.problem ? `The connector reaches nothing: ${loaded.problem} (${loaded.file}). Correct the file, then restart Claude.` : '');

const logger = makeLogger(path.join(DATA, 'logs'));
export const log = (kind, target = '', detail = '') => logger.log(kind, target, detail);
export { logger };
export const extractor = new Extractor();

// ---- The self-check gate ----------------------------------------------------------------------------------------------
// Until the self-check has passed on this Mac for this version, the connector only lists, finds and reads.
export const GATE_ON = testSetting('MACFILES_GATE') !== 'off';
export { TEST_MODE, testSetting, testNumber };
const CHECK_FILE = path.join(DATA, 'self-check.json');
let gateCache = null;
export function selfCheckRecord() {
  try { return JSON.parse(fs.readFileSync(CHECK_FILE, 'utf8')); } catch { return null; }
}
export function checkedHere() {
  if (!GATE_ON) return true;
  if (gateCache === null) { const r = selfCheckRecord(); gateCache = Boolean(r && r.passed && r.version === VERSION && r.host === os.hostname()); }
  return gateCache;
}
export function recordSelfCheck(rec) {
  const tmp = `${CHECK_FILE}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify({ ...rec, version: VERSION, host: os.hostname(), when: stamp() }, null, 2)}\n`);
  fs.renameSync(tmp, CHECK_FILE);
  gateCache = null;
}
export function requireChecked(what) {
  if (!checkedHere()) throw new UserError(`${what} is not available yet: Mac Files has not passed its self-check on this Mac for version ${VERSION}. Run macfiles_status with self_check set to true. It works on made-up files in the connector's own folder, changes nothing anywhere else and takes under a minute. Until it passes, the connector can list, find and read, but not change anything.`);
  if (!reachConfirmed()) throw new UserError(`${what} is not available yet: what Mac Files may reach on this Mac (the places and their access, the pick-up from Tresorit Files, and the keep-out list) has not been confirmed${reachRecord() ? ' since it was last changed or updated' : ''}. Show the user these from macfiles_status. When they want to confirm them, call macfiles_status with confirm_reach set to true: a window opens on the Mac, and they are confirmed only by their click there. Until then the connector can list, find and read, but not change anything.`);
}

// ---- The reach, confirmed on this Mac ------------------------------------------------------------------------------------
// What Mac Files may reach is in the settings of this Mac, not in the program: the places, the access to each (Box Drive
// included), the pick-up from Tresorit Files' transfer folder, and the keep-out list. Until all of it, as it stands,
// has been confirmed by the user's click in a window of Mac Files on this Mac, the connector only lists, finds and
// reads. One click covers the whole. The record holds a fingerprint of it: any change afterwards needs the click again.
const REACH_FILE = path.join(DATA, 'reach-confirmed.json');
const OLD_KEEP_FILE = path.join(DATA, 'keep-out-confirmed.json'); // the record of 1.0.1, which covered the keep-out list only
export const keepOutList = () => (loaded.settings ? loaded.settings.keep_out : []);
export const transferSwitchedOn = () => Boolean(loaded.settings && loaded.settings.tresorit_transfer);
const reachFingerprint = () => crypto.createHash('sha256').update(JSON.stringify({
  // The places as the settings name them, and as they are used (where each really leads on this Mac).
  folders: (loaded.settings ? loaded.settings.folders : []).map((f) => [String((f && f.path) || ''), String((f && f.access) || 'full')]),
  places: fence.places.map((p) => [p.abs, p.access]).sort((a, b) => (a[0] < b[0] ? -1 : 1)),
  tresorit_transfer: transferSwitchedOn(),
  keep_out: keepOutList(),
})).digest('hex');
// Entries of the built-in keep-out list that the settings of this Mac lack (a settings file made by an earlier
// version does not receive entries added to the built-in list since). They are named, never added by themselves.
export const keepOutMissing = () => DEFAULT_KEEP_OUT.filter((d) => !keepOutList().some((k) => fold(String(k).trim()) === fold(d)));
const readRecord = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
export const reachRecord = () => readRecord(REACH_FILE) || readRecord(OLD_KEEP_FILE);
export function reachConfirmed() {
  if (!GATE_ON) return true;
  const r = readRecord(REACH_FILE);
  return Boolean(loaded.settings && r && r.fingerprint === reachFingerprint() && r.host === os.hostname());
}
export function recordReach() {
  const tmp = `${REACH_FILE}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify({ fingerprint: reachFingerprint(), places: fence.places.length, keep_out: keepOutList().length, host: os.hostname(), when: stamp() }, null, 2)}\n`);
  fs.renameSync(tmp, REACH_FILE);
  fs.rmSync(OLD_KEEP_FILE, { force: true });
}

// ---- One change at a time ---------------------------------------------------------------------------------------------
// Claude often sends several calls at once, and the app runs several copies of the connector. Two changes aimed at
// the same place must never run interleaved, so changes queue here and take a lock file in the data folder.
let changeQueue = Promise.resolve();
export const changing = { what: '', since: 0 };
const changeLock = makeChangeLock(DATA, { staleMs: 120000, onNote: (m) => log('NOTE', '', m) });
process.on('exit', () => changeLock.releaseNow());
const CHANGE_WAIT_MS = testNumber('MACFILES_CHANGE_WAIT_MS', 5 * 60 * 1000);
export function oneAtATime(fn, what = 'a change', signal = null) {
  let gaveUp = false; let started = false; let timer = null;
  const turn = changeQueue.then(async () => {
    if (gaveUp) return undefined;
    const withdrawn = () => { log('REFUSED', what, 'withdrawn by the app while waiting its turn; not carried out'); return new UserError('This request was withdrawn by the app while it was waiting its turn. It was NOT carried out.'); };
    if (signal && signal.aborted) throw withdrawn();
    const release = await changeLock.take(what, { stop: () => gaveUp || Boolean(signal && signal.aborted), onWait: (h) => { changing.what = `${h.what || 'a change'} in another Claude window`; changing.since = h.since || Date.now(); } });
    if (!release || gaveUp) { if (release) await release(); changing.what = ''; if (gaveUp) return undefined; throw withdrawn(); }
    started = true; clearTimeout(timer);
    changing.what = what; changing.since = Date.now();
    try { return await fn(); } finally { await release(); changing.what = ''; changing.since = 0; }
  });
  changeQueue = turn.then(() => {}, () => {});
  const limit = new Promise((_, reject) => {
    timer = setTimeout(() => {
      if (started) return;
      gaveUp = true;
      reject(new UserError(`Another change (${changing.what || 'unknown'}) is still running and this one waited ${Math.round(CHANGE_WAIT_MS / 60000)} minute(s) for it. It was NOT carried out. Try again when the other change has finished.`));
    }, CHANGE_WAIT_MS);
    timer.unref?.();
  });
  return Promise.race([turn, limit]).finally(() => clearTimeout(timer));
}

// ---- What the connector saved or brought in lately -------------------------------------------------------------------
// Spotlight may not have taken in a file saved seconds ago. Find adds these to its answer. Kept for an hour.
const RECENT_FILE = path.join(DATA, 'recent.json');
export function noteRecent(abs) {
  let list = [];
  try { list = JSON.parse(fs.readFileSync(RECENT_FILE, 'utf8')); } catch { list = []; }
  const now = Date.now();
  list = list.filter((x) => x && now - x.t < 3_600_000 && x.p !== abs);
  list.push({ p: abs, t: now });
  try { const tmp = `${RECENT_FILE}.${process.pid}.tmp`; fs.writeFileSync(tmp, JSON.stringify(list.slice(-500))); fs.renameSync(tmp, RECENT_FILE); } catch { /* best effort */ }
}
export function recentlyNoted() {
  try { const now = Date.now(); return JSON.parse(fs.readFileSync(RECENT_FILE, 'utf8')).filter((x) => x && now - x.t < 3_600_000).map((x) => x.p); } catch { return []; }
}

// ---- Small helpers -----------------------------------------------------------------------------------------------------
export function fmtSize(n) {
  if (n < 1024) return `${n} B`;
  const u = ['KB', 'MB', 'GB', 'TB'];
  let v = n / 1024; let i = 0;
  while (v >= 1024 && i < u.length - 1) { v /= 1024; i++; }
  return `${v >= 100 ? v.toFixed(0) : v.toFixed(1)} ${u[i]}`;
}
export const fmtDate = (ms) => stamp(new Date(ms)).slice(0, 16);
export const extOf = (name) => { const e = path.extname(name).toLowerCase(); return e ? e.slice(1) : ''; };
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// An item in iCloud Drive or Box Drive whose contents are only in the cloud: it has a size but no blocks on this disk.
export const looksCloudOnly = (st, place) => Boolean(place && (place.icloud || place.box) && st && st.isFile() && st.size > 0 && st.blocks === 0);
// Items that Box Drive shows as small files, but that live on a website only: the file here is a mere pointer to them.
export const boxPointer = (place, name) => Boolean(place && place.box && /\.(boxnote|boxcanvas|gdoc|gsheet|gslides)$/i.test(name));
export const ICLOUD_ASK_BYTES = testNumber('MACFILES_ICLOUD_ASK_BYTES', 100 * 1024 * 1024);
// Tokens of previews (delete, clear, copy and move) last 15 minutes.
export const TOKEN_TTL_MS = testNumber('MACFILES_TOKEN_TTL_MS', 15 * 60 * 1000);
// For the self-check only: act as if the destination were on another disk.
export const OTHER_DISK = testSetting('MACFILES_TEST_OTHER_DISK') === 'yes';

export function parseDate(s, label) {
  if (!s) return null;
  const d = new Date(s);
  if (Number.isNaN(d.getTime())) throw new UserError(`${label} is not a valid date. Use YYYY-MM-DD.`);
  return d.getTime();
}

// Everything inside a folder: files, folders, bytes, the bytes and files only in the cloud, and the items that the fence would
// refuse (keep-out names, key files, applications), the hidden items and the links, with a few of their names.
// Links are never followed. macOS's own clutter (.DS_Store and the like) counts as nothing. The walk stops after
// 200,000 items, and a folder inside that cannot be opened is named in unopened; in both cases complete is false, and
// a move or delete of that folder is refused (what lies beyond, or inside, was not looked at). (MACFILES_MEASURE_MOST
// is for the self-check only.)
export async function measure(abs, { most = testNumber('MACFILES_MEASURE_MOST', 200_000) } = {}) {
  const st = await fsp.lstat(abs);
  const top = fence.placeOf(abs);
  if (!st.isDirectory()) return { type: 'file', complete: true, unopened: [], files: 1, folders: 0, bytes: st.size, cloudBytes: looksCloudOnly(st, top) ? st.size : 0, cloudFiles: looksCloudOnly(st, top) ? [{ abs, size: st.size }] : [], pointers: boxPointer(top, path.basename(abs)) ? [abs] : [], hidden: 0, hiddenNames: [], refused: [], links: 0, linkNames: [] };
  const out = { type: 'folder', complete: true, unopened: [], files: 0, folders: 0, bytes: 0, cloudBytes: 0, cloudFiles: [], pointers: [], hidden: 0, hiddenNames: [], refused: [], links: 0, linkNames: [] };
  const stack = [abs];
  let seen = 0;
  while (stack.length && seen < most) {
    const dir = stack.pop();
    let ents = [];
    try { ents = await fsp.readdir(dir, { withFileTypes: true }); } catch (e) { if (e.code !== 'ENOENT') out.unopened.push(path.relative(abs, dir)); continue; }
    for (const e of ents) {
      seen++;
      if (isJunkName(e.name)) continue;
      const p = path.join(dir, e.name);
      const rel = path.relative(abs, p);
      if (e.isSymbolicLink()) { out.links++; if (out.linkNames.length < 10) out.linkNames.push(rel); continue; }
      const place = fence.placeOf(p);
      const why = place ? fence.itemReason(p, place) : '';
      if (why === HIDDEN_WHY) { out.hidden++; if (out.hiddenNames.length < 10) out.hiddenNames.push(rel); continue; }
      if (why) { if (out.refused.length < 50) out.refused.push({ p, why }); continue; }
      if (e.isDirectory()) { out.folders++; stack.push(p); continue; }
      if (e.isFile()) { out.files++; try { const s2 = await fsp.lstat(p); out.bytes += s2.size; if (looksCloudOnly(s2, place)) { out.cloudBytes += s2.size; out.cloudFiles.push({ abs: p, size: s2.size }); } if (boxPointer(place, e.name)) out.pointers.push(p); } catch { /* gone */ } }
    }
  }
  out.complete = stack.length === 0 && !out.unopened.length;
  return out;
}

// The hidden items and links of a measured folder, named (for previews and refusals).
export function hiddenText(m) {
  const parts = [];
  if (m.hidden) parts.push(`${m.hidden} hidden item(s) (${m.hiddenNames.map((n) => JSON.stringify(n)).join(', ')}${m.hidden > m.hiddenNames.length ? ', ...' : ''})`);
  if (m.links) parts.push(`${m.links} link(s) (${m.linkNames.map((n) => JSON.stringify(n)).join(', ')}${m.links > m.linkNames.length ? ', ...' : ''})`);
  return parts.join(' and ');
}

// The refusal for a folder that could not be checked in full: measure() met a folder it could not open, or stopped
// before its end because the folder is too large.
export function incompleteText(m, shown, verb, nothing) {
  const sure = 'Mac Files cannot be sure that it holds no hidden items, links or items that Mac Files never touches';
  if (m.unopened && m.unopened.length) {
    const names = m.unopened.filter(Boolean);
    const what = names.length
      ? `holds ${names.length === 1 ? 'a folder' : `${names.length} folders`} that could not be opened (${names.slice(0, 3).map((n) => `"${safeShown(n)}"`).join(', ')}${names.length > 3 ? ', ...' : ''})`
      : 'could not be opened';
    return `"${safeShown(shown)}" ${what}. Mac Files could not look inside, so it cannot be sure that this folder holds no hidden items, links or items that Mac Files never touches. ${verb} it in Finder instead. ${nothing}`;
  }
  return `"${safeShown(shown)}" is too large to be checked in full (more than ${testNumber('MACFILES_MEASURE_MOST', 200_000).toLocaleString('en-GB')} items), so ${sure}. ${verb} it in Finder instead. ${nothing}`;
}

// The disk a path is on (of the nearest folder above it that exists).
export async function diskOf(abs) {
  let cur = abs;
  for (;;) {
    try { return (await fsp.stat(cur)).dev; } catch { /* not there yet */ }
    const up = path.dirname(cur);
    if (up === cur) return -1;
    cur = up;
  }
}

export { UserError, VERSION, fs, fsp, path };
