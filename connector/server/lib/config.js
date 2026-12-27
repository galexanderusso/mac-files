// Configuration: the version, the home folder, the connector's own data folder and the user's settings file.
// The settings live in a file of the user's own on each Mac (settings.json in the data folder), not in the
// program, so the program carries nothing personal. The program only knows the generic defaults below.
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';

export const VERSION = '1.1.0';

// A value left blank in the extension panel arrives as an unreplaced "${user_config.x}" placeholder.
export function clean(v) {
  if (v == null) return '';
  const s = String(v).trim();
  if (!s || s.startsWith('${')) return '';
  return s;
}

// ---- Test mode ----------------------------------------------------------------------------------------------------
// The stand-ins for the windows on the Mac, the password box and iCloud's trash, the switch for the self-check gate, and the test
// settings (shorter times, smaller limits, another disk) are honoured only while the connector runs on the made-up
// home folder and data folder of one self-check run: <...>/self-check-runs/<run>/home and <...>/<run>/data, as the
// self-check starts its second copy. On a real home folder they are ignored, so nothing able to change the
// environment of Claude's helper can make the delete window answer itself or the holding area empty early.
function realish(p) {
  // Links resolved in the part of the path that exists; the rest appended as given.
  const rest = [];
  let cur = path.resolve(p);
  for (;;) {
    try { return path.join(fs.realpathSync.native(cur), ...rest.reverse()); } catch { /* not there */ }
    const up = path.dirname(cur);
    if (up === cur) return path.resolve(p);
    rest.push(path.basename(cur));
    cur = up;
  }
}
function runOf(p) {
  const parts = realish(p).split(path.sep);
  const i = parts.lastIndexOf('self-check-runs');
  return i > 0 && i === parts.length - 3 ? parts.slice(0, i + 2).join(path.sep) : '';
}
export const TEST_MODE = (() => {
  const h = clean(process.env.MACFILES_HOME); const d = clean(process.env.MACFILES_DATA_DIR);
  if (!h || !d) return false;
  const rh = runOf(h);
  return Boolean(rh) && rh === runOf(d) && path.basename(realish(h)) === 'home';
})();
// The folder of the self-check run in test mode, else ''. The stand-ins for the windows on the Mac, the password box
// and iCloud's trash are files in its folder stand-ins/, written by the self-check (see lib/mac.js).
export const TEST_RUN = TEST_MODE ? runOf(clean(process.env.MACFILES_HOME)) : '';
// A test setting: its value in test mode, else ''.
export const testSetting = (name) => (TEST_MODE ? clean(process.env[name]) : '');
export const testNumber = (name, otherwise) => { const n = Number(testSetting(name)); return Number.isFinite(n) && n > 0 ? n : otherwise; };

export function expandHome(p, home) {
  if (p === '~') return home;
  if (p.startsWith('~/')) return path.join(home, p.slice(2));
  return p;
}

// The home folder. MACFILES_HOME exists for the tests and the self-check only, which run on made-up folders.
export function homeDir() {
  const c = clean(process.env.MACFILES_HOME);
  return c ? path.resolve(c) : os.homedir();
}

export function dataDir(home) {
  const c = clean(process.env.MACFILES_DATA_DIR);
  return c ? path.resolve(expandHome(c, home)) : path.join(home, 'MacFilesConnector');
}

// The working folders of the connectors of the family, by their usual names in the home folder. Nothing in them is
// ever reached, whatever the settings say.
export const CONNECTOR_FOLDERS = ['MacFilesConnector', 'TresoritConnector', 'MailFilesConnector', 'RustDataSearch'];

// The built-in keep-out list: general words only. The private folders a user keeps out are written in the settings
// of their own Mac, never in the program; the whole reach, this list included, is confirmed there by the user's
// click (see core/setup.js).
export const DEFAULT_KEEP_OUT = ['recovery code', 'recovery-codes', 'password', 'passwords', 'seed phrase', 'private key', 'wallet', '.env'];
export const DEFAULT_SKIP = ['target', 'node_modules', 'DerivedData', '__pycache__'];

export const ICLOUD_REL = 'Library/Mobile Documents/com~apple~CloudDocs';

// Box Drive's folder under Library/CloudStorage, if Box Drive is set up on this Mac ("Box-Box" as a rule).
export function findBoxDrive(home) {
  const cs = path.join(home, 'Library', 'CloudStorage');
  let names = [];
  try { names = fs.readdirSync(cs); } catch { return ''; }
  const hit = names.filter((n) => /^box(-|$)/i.test(n)).sort()[0];
  return hit ? `~/Library/CloudStorage/${hit}` : '';
}

export function defaultSettings(home) {
  const folders = [
    { path: '~/Desktop', access: 'full' },
    { path: '~/Downloads', access: 'full' },
    { path: '~/Documents', access: 'full' },
    { path: `~/${ICLOUD_REL}`, access: 'full' },
  ];
  const box = findBoxDrive(home);
  if (box) folders.push({ path: box, access: 'full' });
  return {
    about: 'Settings of the Mac Files connector on this Mac. folders: the places Claude may reach (access full or read-only; for Box Drive also destination: folders listed and files copied in, nothing read). keep_out: private folders (a path) and parts of names (a word) that are never reached; capitals and accents do not matter. Add your own private folders to keep_out. tresorit_transfer: true lets Mac Files copy files out of the transfer folder of Tresorit Files. Mac Files stays read-only until all of this is confirmed by your click in a window on this Mac, and again after any of it is changed. skip_folders: build folders left out of find and of walks. Edit by hand or with Claude Code; the connector reads this file when it starts.',
    folders,
    keep_out: [...DEFAULT_KEEP_OUT],
    tresorit_transfer: false,
    skip_folders: [...DEFAULT_SKIP],
  };
}

// Reads settings.json from the data folder. A missing file is written with the defaults. A file that cannot be read
// is NOT replaced: the connector then reaches nothing and says why.
export function loadSettings(data, home) {
  const file = path.join(data, 'settings.json');
  let raw = null;
  try { raw = fs.readFileSync(file, 'utf8'); } catch (e) {
    if (e.code !== 'ENOENT') return { file, problem: `the settings file could not be read (${e.code || e.message})`, settings: null, created: false };
  }
  if (raw == null) {
    const s = defaultSettings(home);
    try {
      fs.mkdirSync(data, { recursive: true, mode: 0o700 });
      const tmp = `${file}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, `${JSON.stringify(s, null, 2)}\n`, { mode: 0o600 });
      fs.renameSync(tmp, file);
    } catch (e) { return { file, problem: `the settings file could not be written (${e.code || e.message})`, settings: s, created: false }; }
    return { file, problem: '', settings: s, created: true };
  }
  let s;
  try { s = JSON.parse(raw); } catch (e) { return { file, problem: `the settings file is not valid JSON (${e.message})`, settings: null, created: false }; }
  if (!s || typeof s !== 'object' || !Array.isArray(s.folders)) return { file, problem: 'the settings file has no list "folders"', settings: null, created: false };
  const strList = (v, d) => (Array.isArray(v) ? v.map((x) => String(x)).filter((x) => x.trim()) : d);
  return {
    file,
    problem: '',
    created: false,
    settings: {
      folders: s.folders,
      keep_out: strList(s.keep_out, [...DEFAULT_KEEP_OUT]),
      tresorit_transfer: s.tresorit_transfer === true, // only the word true switches it on
      skip_folders: strList(s.skip_folders, [...DEFAULT_SKIP]),
    },
  };
}

// Batches in the holding area older than this many days are removed. (Fixed in version 1: 30 days, as iCloud's own
// Recently Deleted. MACFILES_HOLDING_DAYS is for the self-check only.)
export function holdingDays() {
  return testNumber('MACFILES_HOLDING_DAYS', 30);
}
