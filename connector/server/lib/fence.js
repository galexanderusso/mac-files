// The fence. macOS gives file access to Claude's helper as a whole, so these checks are the only thing that keeps
// Mac Files inside the places in the settings. Every path, whether typed by Claude or found by Spotlight or a walk,
// is resolved to where it really leads (links, "..", capitals, accents and the two Unicode forms of a name) and then
// checked against the allowed places and the refusals that are built into the program.
import fs from 'node:fs';
import path from 'node:path';
import { CONNECTOR_FOLDERS, ICLOUD_REL, expandHome } from './config.js';

export class UserError extends Error {}

// ---- Names -------------------------------------------------------------------------------------------------------
// Capitals, accents and the spellings a Mac's disk treats as one name ("ß" and "ss", the joined "ﬁ") are all folded
// away, so a refusal cannot be dodged by another spelling of the same name.
export function fold(s) {
  let f = String(s).normalize('NFKD');
  for (let i = 0; i < 4; i++) {
    const n = f.toUpperCase().toLowerCase().normalize('NFKD');
    if (n === f) break;
    f = n;
  }
  return f.replace(/[̀-ͯ]/g, '').replace(/ς/g, 'σ');
}
// For matching words of a name: separators count as spaces.
const foldWords = (s) => fold(s).replace(/[\s_\-.]+/g, ' ').trim();

const nfc = (p) => p.normalize('NFC');
const realOf = (p) => { try { return fs.realpathSync.native(p); } catch { return null; } };

// System clutter: never shown, never found.
const JUNK = new Set(['.ds_store', 'desktop.ini', 'thumbs.db', 'icon\r', '.localized']);
export const isJunkName = (name) => JUNK.has(name.toLowerCase()) || name.startsWith('._') || name.startsWith('~$');

// Applications and the private stores of applications: never reached.
export const PACKAGE = /\.(app|photoslibrary|musiclibrary|tvlibrary|imovielibrary|aplibrary|lrcat|lrdata|keychain|keychain-db|agilekeychain|opvault|kdbx)$/i;
// Key and password files by type.
export const KEY_FILE = /\.(p12|pfx|pem|key|p8|keychain|keychain-db|kdbx|1pux|ovpn)$/i;
// Files that can run: never written by Mac Files (existing ones may be copied or moved as they are).
// The reason given for a hidden item (a name starting with a dot) that is on no other list.
export const HIDDEN_WHY = 'it is hidden, or inside a hidden folder';
export const RUNNABLE = /\.(command|tool|sh|bash|zsh|csh|ksh|fish|py|pyw|rb|pl|php|js|mjs|cjs|applescript|scpt|scptd|workflow|app|pkg|mpkg|dmg|exe|msi|bat|cmd|ps1|jar|terminal|action|osax|kext|plugin|bundle|framework|dylib|so)$/i;

// A name as shown in a window on the Mac or in a preview: one with line breaks or other control characters is
// shown escaped (in quotes, with \n and the like), so that it cannot add lines of its own.
export const safeShown = (s) => (/[\u0000-\u001f\u007f\u2028\u2029]/.test(s) ? `${JSON.stringify(s)} (name contains control characters, shown escaped)` : s);

// ---- The fence ------------------------------------------------------------------------------------------------------
export function makeFence({ home, data, settings }) {
  const realHome = realOf(home) || path.resolve(home);
  const realData = realOf(data) || path.resolve(data);
  const lib = path.join(realHome, 'Library');
  const icloudRoot = path.join(realHome, ...ICLOUD_REL.split('/'));
  const cloudStorage = path.join(lib, 'CloudStorage');
  // Tresorit, wherever it is: the Tresors folder and Tresorit's entry under CloudStorage.
  const tresorRoots = [path.join(realHome, 'Tresors')];
  try { for (const n of fs.readdirSync(cloudStorage)) if (/^tresorit/i.test(n)) tresorRoots.push(path.join(cloudStorage, n)); } catch { /* none */ }
  const tresorReal = tresorRoots.map((r) => realOf(r) || r);
  const connectorDirs = [realData, ...CONNECTOR_FOLDERS.map((n) => realOf(path.join(realHome, n)) || path.join(realHome, n))];

  // Folded forms, for refusals, which must not be dodged by capitals or accents.
  const F = (p) => fold(nfc(p));
  const under = (p, base) => { const a = F(p); const b = F(base); return a === b || a.startsWith(b + path.sep); };
  const strictlyUnder = (p, base) => F(p).startsWith(F(base) + path.sep);
  // Exact forms (the same Unicode form only), for what is ALLOWED: the paths compared here have their links resolved,
  // so they carry the names as the disk stores them, and a sibling such as "~/Désktop" is not taken for "~/Desktop".
  const E = (p) => nfc(p);
  const within = (p, base) => { const a = E(p); const b = E(base); return a === b || a.startsWith(b + path.sep); };
  const strictlyWithin = (p, base) => E(p).startsWith(E(base) + path.sep);

  // Why a place on this Mac is never reached, whatever the settings say ('' when it is not refused for that reason).
  // `real` has its links resolved.
  function builtInReason(real) {
    if (tresorReal.some((t) => under(real, t))) return 'it is in Tresorit. Files for Tresorit go through the Tresorit Files connector (tresorit_import_file brings a file in)';
    if (connectorDirs.some((c) => under(real, c))) return "it is a connector's own working folder";
    if (under(real, lib)) {
      if (within(real, icloudRoot) || (strictlyWithin(real, cloudStorage) && /^box(-|$)/i.test(path.relative(cloudStorage, real).split(path.sep)[0]))) return '';
      return 'it is in the Library folder, which holds application data, mail, passwords and keys';
    }
    const parts = within(real, realHome) ? path.relative(realHome, real).split(path.sep).filter(Boolean) : real.split(path.sep).filter(Boolean);
    if (parts.some((x) => x.startsWith('.'))) return 'it is hidden, or inside a hidden folder';
    if (parts.some((x) => PACKAGE.test(x))) return 'it is an application, or the private store of an application';
    if (F(parts[0] || '') === 'applications' || F(real) === F('/Applications') || under(real, '/Applications')) return 'it is in an Applications folder';
    return '';
  }

  // ---- The places of the settings, checked against the built-in refusals ----
  const places = [];
  const placeProblems = [];
  for (const entry of settings ? settings.folders : []) {
    const typed = String(entry && entry.path || '').trim();
    const access = String(entry && entry.access || 'full').trim().toLowerCase();
    if (!typed) { placeProblems.push('an entry without a path was ignored'); continue; }
    const abs = path.resolve(expandHome(typed, realHome));
    if (!['full', 'read-only', 'destination'].includes(access)) { placeProblems.push(`"${typed}": access "${access}" is not one of full, read-only, destination; ignored`); continue; }
    const real = realOf(abs);
    const at = real || abs;
    let why = '';
    if (F(at) === F(realHome) || under(realHome, at)) why = 'it is the home folder, or a folder above it';
    else if (at === path.parse(at).root || /^\/Volumes\/[^/]+$/.test(at) || F(at) === F('/Volumes')) why = 'it is the root of a disk';
    else if (!within(at, realHome) && !strictlyWithin(at, '/Volumes')) why = 'it is outside the home folder and the external drives';
    else if (tresorReal.some((t) => under(t, at)) || connectorDirs.some((c) => under(c, at))) why = 'it contains Tresorit or a connector\'s working folder';
    else if (F(at) === F(lib) || F(at) === F(cloudStorage) || F(at) === F(path.join(lib, 'Mobile Documents'))) why = 'it is the Library folder, or a folder of it that holds more than the allowed place';
    else why = builtInReason(at);
    const isBox = strictlyWithin(at, cloudStorage);
    if (!why && isBox && access !== 'destination') why = 'Box Drive can only be a destination (access "destination")';
    if (!why && !isBox && access === 'destination') why = 'only Box Drive can be a destination';
    if (why) { placeProblems.push(`"${typed}" is not allowed: ${why}`); continue; }
    const icloud = within(at, icloudRoot);
    const name = E(at) === E(icloudRoot) ? 'iCloud Drive'
      : isBox && path.dirname(at) === cloudStorage ? 'Box Drive'
      : within(at, realHome) && !within(at, lib) ? `~/${path.relative(realHome, at)}`
      : icloud ? `iCloud Drive/${path.relative(icloudRoot, at)}`
      : at;
    places.push({ name, typed, abs: at, exists: Boolean(real), access, icloud, box: isBox });
  }
  // The most specific place wins (a read-only folder inside a full one).
  places.sort((a, b) => b.abs.length - a.abs.length);

  const placeOf = (real) => places.find((p) => within(real, p.abs)) || null;

  // ---- Keep-out list ----
  const keepOut = (settings ? settings.keep_out : []).map((k) => String(k).trim()).filter(Boolean);
  const keepFolders = keepOut.filter((k) => k.includes('/')).map((k) => path.resolve(expandHome(k, realHome))).map((p) => realOf(p) || p);
  const keepDots = keepOut.filter((k) => !k.includes('/') && k.startsWith('.')).map((k) => fold(k));
  const keepWords = keepOut.filter((k) => !k.includes('/') && !k.startsWith('.')).map((k) => foldWords(k)).filter(Boolean);
  const skip = new Set((settings ? settings.skip_folders : []).map((s) => fold(s)));

  // Why one name is never reached ('' when it may be).
  function nameReason(name, isLast) {
    // (The keep-out names that start with a dot, such as .env, first: they are refused as kept out, not merely
    // counted as hidden, so that they also stop a folder from being moved or deleted.)
    const f = fold(name);
    if (keepDots.some((d) => f === d || f.startsWith(`${d}.`))) return 'it is on the keep-out list in the connector\'s settings';
    if (name.startsWith('.')) return HIDDEN_WHY;
    if (PACKAGE.test(name)) return 'it is an application, or the private store of an application';
    if (isLast && KEY_FILE.test(name)) return 'it is a key or password file';
    const w = foldWords(name);
    if (keepWords.some((k) => w.includes(k))) return 'it is on the keep-out list in the connector\'s settings';
    return '';
  }

  // Why a place-relative path is never reached ('' when it may be).
  function itemReason(real, place) {
    if (keepFolders.some((k) => under(real, k))) return 'it is in a folder on the keep-out list in the connector\'s settings';
    const parts = path.relative(place.abs, real).split(path.sep).filter(Boolean);
    for (let i = 0; i < parts.length; i++) {
      const why = nameReason(parts[i], i === parts.length - 1);
      if (why) return why;
    }
    return '';
  }

  // Where a path really leads, whether or not the item exists: links resolved in the part that exists, the rest
  // appended as typed. The rules are applied to this before looking whether the item is there, so that a refusal
  // never reveals whether something exists in a protected place.
  function whereItLeads(norm) {
    let cur = norm;
    const rest = [];
    for (;;) {
      const r = realOf(cur);
      if (r) return rest.length ? path.join(r, ...rest.reverse()) : r;
      const up = path.dirname(cur);
      if (up === cur) return norm;
      rest.push(path.basename(cur));
      cur = up;
    }
  }

  // How a path is shown to Claude and in the log: "~/Downloads/x.pdf", "iCloud Drive/x", "Box Drive/x".
  function show(abs) {
    if (within(abs, icloudRoot)) { const r = path.relative(icloudRoot, abs); return r ? `iCloud Drive/${r}` : 'iCloud Drive'; }
    const box = places.find((p) => p.box && p.name === 'Box Drive' && within(abs, p.abs));
    if (box) { const r = path.relative(box.abs, abs); return r ? `Box Drive/${r}` : 'Box Drive'; }
    if (within(abs, realHome)) { const r = path.relative(realHome, abs); return r ? `~/${r}` : '~'; }
    return abs;
  }
  const showSafe = (abs) => safeShown(show(abs));

  // Turns what was typed into an absolute path. Accepted: "~/Downloads/a.pdf", "/Users/name/Downloads/a.pdf",
  // "Downloads/a.pdf" (from the home folder), "iCloud Drive/a.pdf", "Box Drive/Folder".
  function toAbs(input) {
    if (typeof input !== 'string' || !input.trim()) throw new UserError('Give a path, for example ~/Downloads/report.pdf or iCloud Drive/Notes.');
    if (input.includes('\0') || input.length > 4096) throw new UserError('That is not a valid path.');
    const p = input.trim();
    let abs;
    if (p === '~' || p.startsWith('~/')) abs = expandHome(p, realHome);
    else if (path.isAbsolute(p)) abs = p;
    else {
      const first = p.split('/')[0];
      if (F(first) === F('iCloud Drive')) abs = path.join(icloudRoot, p.slice(first.length));
      else if (F(first) === F('Box Drive')) {
        const box = places.find((x) => x.box && x.name === 'Box Drive');
        if (!box) throw new UserError('Box Drive is not set up as a place on this Mac (see macfiles_status).');
        abs = path.join(box.abs, p.slice(first.length));
      } else abs = path.join(realHome, p);
    }
    abs = path.normalize(abs);
    if (abs.length > 1 && abs.endsWith(path.sep)) abs = abs.slice(0, -1);
    return abs;
  }

  // Resolves a path and checks it. Returns { abs, place, rel, exists, lst, isRoot }.
  //   forList: the root of a place may be named (to list it).
  function resolve(input, { forList = false } = {}) {
    const norm = toAbs(input);
    const up = path.dirname(norm);
    let leads = up === norm ? norm : path.join(whereItLeads(up), path.basename(norm));
    // An item that exists (and is not a link) is taken by its name as the disk stores it, so that "~/downloads"
    // typed in small letters is the place ~/Downloads (what is allowed is compared exactly).
    try { if (!fs.lstatSync(leads).isSymbolicLink()) leads = realOf(leads) || leads; } catch { /* not there, or not allowed by macOS */ }
    const refuse = (why) => { throw new UserError(`"${input}" cannot be used: ${why}.`); };
    const place = placeOf(leads);
    const builtIn = builtInReason(leads);
    if (builtIn) refuse(builtIn);
    if (!place) refuse('it is outside the places Mac Files may reach (see macfiles_status for the list)');
    const inside = itemReason(leads, place);
    if (inside) refuse(inside);
    let lst = null;
    try { lst = fs.lstatSync(leads); } catch (e) {
      if (e.code === 'EPERM' || e.code === 'EACCES') throw new UserError(`macOS did not allow access to "${input}". Allow Claude to use that folder in System Settings > Privacy & Security > Files and Folders, then try again.`);
      lst = null;
    }
    if (lst && lst.isSymbolicLink()) {
      // A link at the end: where does it lead?
      const to = realOf(leads);
      const p2 = to && placeOf(to);
      if (!to || !p2 || builtInReason(to) || itemReason(to, p2)) refuse('it is a link that leads outside the places Mac Files may reach');
      refuse(`it is a link (alias) to ${showSafe(to)}. Use that path instead`);
    }
    if (lst && !lst.isFile() && !lst.isDirectory()) refuse('it is not a regular file or folder');
    if (lst && isJunkName(path.basename(leads))) refuse('it is a system file of macOS or a temporary file of another program');
    const isRoot = E(leads) === E(place.abs);
    if (isRoot && !forList) refuse(`it is the place "${place.name}" itself. Choose something inside it`);
    // Use the name exactly as the disk has it when it exists (capitals and accents as stored).
    const abs = lst ? (realOf(leads) || leads) : leads;
    return { abs, place, rel: path.relative(place.abs, abs), exists: Boolean(lst), lst, isRoot, shown: show(abs) };
  }

  // For things found by Spotlight or a walk: '' when it may be shown, else the reason. Links are not shown.
  function checkFound(abs) {
    const real = realOf(abs);
    if (!real) return 'gone';
    const place = placeOf(real);
    const builtIn = builtInReason(real);
    if (builtIn) return builtIn;
    if (!place) return 'outside the places';
    if (F(real) !== F(abs)) return 'reached through a link';
    return itemReason(real, place);
  }

  // Whether a name may appear in a listing (hidden, clutter, keep-out and key files are left out).
  const visibleName = (name) => !isJunkName(name) && !nameReason(name, true);
  const isSkipFolder = (name) => skip.has(fold(name));
  // Whether an item in a folder being listed or walked is never shown: its name (as visibleName), or its path is a
  // folder on the keep-out list, Tresorit or a connector's working folder (or inside one). Not even its name is shown.
  const visibleAt = (abs) => visibleName(path.basename(abs)) && ![...keepFolders, ...tresorReal, ...connectorDirs].some((k) => under(abs, k));

  return {
    home: realHome, data: realData, icloudRoot, cloudStorage, tresorRoots: tresorReal, places, placeProblems, keepOut,
    skipFolders: [...skip], resolve, checkFound, builtInReason, itemReason, placeOf, show: showSafe, visibleName, visibleAt, isSkipFolder,
    under, within, fold, toAbs,
  };
}
