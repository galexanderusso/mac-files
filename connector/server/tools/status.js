// Tool: macfiles_status. Setup, the places, Spotlight, macOS permissions, the holding area, the last self-check and the
// access log. With self_check, runs the self-check. With confirm_reach, asks the user to confirm the whole
// reach (places, access, the Tresorit pick-up, the keep-out list) in a window on the Mac.
import fs from 'node:fs';
import { execFile } from 'node:child_process';
import { z } from 'zod';
import {
  VERSION, HOME, DATA, HOLDING_DAYS, fence, loaded, setupProblem, logger, log, fmtSize, selfCheckRecord, checkedHere, GATE_ON, changing,
  TEST_MODE, keepOutList, keepOutMissing, reachRecord, reachConfirmed, recordReach, transferSwitchedOn, UserError,
} from '../core/setup.js';
import { safeShown } from '../lib/fence.js';
import { findBoxDrive } from '../lib/config.js';
import { holdingSize } from '../core/holding.js';
import { spotlightIndexing, windowsAvailable, askOnMac } from '../lib/mac.js';
import { permissionProblem } from './list.js';
import { stillWaiting } from '../core/box.js';
import { modeOf } from './find.js';
import { tool } from '../core/server.js';

const ACCESS = { full: 'full', 'read-only': 'read only', destination: 'destination only (list folders, copy files in)' };
const WINDOW_ACCESS = { full: 'full access (read, save, move, delete)', 'read-only': 'reading only', destination: 'listing folders and copying files in only' };
const boxRunning = () => new Promise((resolve) => {
  if (process.platform !== 'darwin') { resolve(false); return; }
  execFile('/usr/bin/pgrep', ['-x', 'Box'], { timeout: 5000 }, (err, out) => resolve(!err && String(out).trim().length > 0));
});

let selfCheckRunning = null;

// The window in which the user confirms the whole reach as it stands in the settings of this Mac.
function reachWindow() {
  const list = keepOutList();
  const missing = keepOutMissing();
  return [
    'Confirm what Mac Files may reach on this Mac.',
    '',
    'Places:',
    ...(fence.places.length ? fence.places.map((p) => `- ${safeShown(p.name)}: ${WINDOW_ACCESS[p.access]}`) : ['(none)']),
    '',
    `Copying files out of Tresorit Files' transfer folder: ${transferSwitchedOn() ? `ON (${fence.show(fence.transferDir)}, reading only)` : 'off'}.`,
    '',
    'Never reached, nor any item whose name contains these words:',
    ...(list.length ? list.map((k) => `- ${safeShown(k)}`) : ['(the keep-out list is empty)']),
    '',
    ...(missing.length ? [`Not on the list, although Mac Files' built-in list has them: ${missing.join(', ')}. They are not kept out on this Mac until they are added to the settings file.`, ''] : []),
    `If something is wrong or a private folder is missing, choose Not now, correct the settings file (${safeShown(loaded.file)}), restart Claude and confirm again.`,
    '',
    'Until this is confirmed, Mac Files can list, find and read, but not change anything.',
  ].join('\n');
}

tool('macfiles_status', {
  title: 'Status, self-check and access log',
  description: 'Show the connector\'s setup: the places it may reach and their access, whether Spotlight answers for each, macOS permissions, Box Drive, the keep-out list, the holding area, the last self-check and the latest lines of the access log. With self_check true, run the self-check (on made-up files in the connector\'s own folder; under a minute). With confirm_reach true, open a window on the Mac that shows what Mac Files may reach (the places and their access, the pick-up from Tresorit Files, the keep-out list), which the user confirms with one click there; set it only when the user asks to confirm it. Mac Files is read-only until the self-check has passed and the reach has been confirmed on this Mac.',
  inputSchema: {
    self_check: z.boolean().default(false),
    confirm_reach: z.boolean().default(false),
    log_lines: z.number().int().min(0).max(300).default(20),
  },
  annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
}, async ({ self_check, confirm_reach, log_lines }) => {
  if (confirm_reach) {
    if (setupProblem) throw new UserError(setupProblem);
    if (!windowsAvailable()) throw new UserError('No window can be shown on this computer, so the reach cannot be confirmed here.');
    const what = `${fence.places.length} place(s), the Tresorit pick-up ${transferSwitchedOn() ? 'on' : 'off'}, ${keepOutList().length} keep-out entries`;
    log('RC-ASK', 'reach', what);
    const answer = await askOnMac(reachWindow(), 'Not now', 'Confirm');
    if (answer !== 'yes') {
      log('RC-NO', 'reach', answer === 'no' ? 'Not now' : 'no answer');
      return `The reach was NOT confirmed (${answer === 'no' ? '"Not now" was chosen' : 'the window was not answered'}). Mac Files stays read-only on this Mac. Nothing else was changed.`;
    }
    recordReach();
    log('RC-OK', 'reach', `confirmed: ${what}`);
    return `The reach of Mac Files (${what}) is now confirmed on this Mac by the click in the window.${checkedHere() ? ' Mac Files may now save, copy, move, delete and restore.' : ' Mac Files stays read-only until its self-check has passed (macfiles_status with self_check true).'} If any of it is changed in the settings file later, it must be confirmed again.`;
  }
  if (self_check) {
    if (!selfCheckRunning) {
      const { runSelfCheck } = await import('../selfcheck.js');
      selfCheckRunning = runSelfCheck().finally(() => { selfCheckRunning = null; });
    }
    return (await selfCheckRunning).text;
  }
  const lines = [`Mac Files ${VERSION}`];
  if (setupProblem) lines.push(`PROBLEM: ${setupProblem}`);
  lines.push(`Settings file: ${loaded.file}${loaded.created ? ' (made just now with the defaults)' : ''}`);
  lines.push(`Data folder (log, holding area): ${DATA}`);
  lines.push('', 'Places:');
  const idx = await spotlightIndexing();
  for (const p of fence.places) {
    const perm = await permissionProblem(p.abs);
    let spot = '';
    if (!perm && p.access !== 'destination') { const m = await modeOf(p); spot = `; find: ${m.mode === 'spotlight' ? 'Spotlight' : `walk (${m.why})`}`; }
    lines.push(`- ${p.name}   ${ACCESS[p.access]}${perm ? `; ${perm}` : '; macOS access: granted'}${spot}`);
  }
  if (!fence.places.length) lines.push('- none');
  for (const pr of fence.placeProblems) lines.push(`- Not used: ${pr}`);
  lines.push(`Spotlight on this Mac: ${idx.on ? 'indexing enabled' : `not available (${idx.detail})`}`);
  const box = fence.places.find((p) => p.box);
  if (box) lines.push(`Box Drive: ${box.exists ? 'folder present' : 'folder NOT found'}; the Box app is ${await boxRunning() ? 'running' : 'NOT running (what is saved there reaches Box only while it runs and is signed in)'}.`);
  else lines.push(`Box Drive: ${findBoxDrive(HOME) ? 'found on this Mac, but not a place in the settings' : 'not found on this Mac'}.`);
  const waiting = box ? await stillWaiting() : [];
  if (waiting.length) lines.push(`Not yet in Box, of what Mac Files put there: ${waiting.slice(0, 20).join('; ')}${waiting.length > 20 ? `; and ${waiting.length - 20} more` : ''}.`);
  else if (box) lines.push('Nothing that Mac Files put into Box Drive is waiting to upload.');
  lines.push(`Keep-out list: ${fence.keepOut.map((k) => safeShown(k)).join('; ') || '(empty)'}`);
  const missing = keepOutMissing();
  if (loaded.settings && missing.length) lines.push(`Missing from the keep-out list: ${missing.join('; ')}. These are on Mac Files' built-in keep-out list but not in the settings of this Mac (a settings file made by an earlier version does not receive entries added since), so they are NOT kept out here. To keep them out, add them to keep_out in ${loaded.file}, restart Claude, then confirm the reach again. Nothing is changed by itself.`);
  const kr = reachRecord();
  lines.push(`Pick-up from Tresorit Files' transfer folder: ${transferSwitchedOn() ? `ON (files in ${fence.show(fence.transferDir)} can be listed and copied out; ${fs.existsSync(fence.transferDir) ? 'the folder is there' : 'the folder is NOT there'})` : 'off (tresorit_transfer in the settings file)'}.`);
  lines.push(`The reach on this Mac (places, access, pick-up, keep-out list): ${!GATE_ON ? 'confirmation not required (test run)' : reachConfirmed() ? `confirmed on ${kr.when}` : `NOT confirmed${kr ? ' (something was changed or updated since the last confirmation)' : ''}. Go through the places, their access and the keep-out list with the user (add any private folder that is missing to keep_out in the settings file, then restart Claude); then, when the user asks, run macfiles_status with confirm_reach true and the user clicks Confirm in the window on the Mac`}.`);
  lines.push(`Build folders skipped by find: ${loaded.settings ? loaded.settings.skip_folders.join(', ') : ''}`);
  lines.push('Always refused, whatever the settings: the Tresorit folder, the Library (except iCloud Drive and Box Drive), hidden files and folders, applications, key and password files, links leading out, and the working folders of the connectors (except, when switched on, copying files out of Tresorit Files\' transfer folder), and the folders of other cloud services.');
  const h = await holdingSize();
  lines.push('', `Holding area: ${h.batches} batch(es), ${fmtSize(h.bytes)}; each batch is removed for good after ${HOLDING_DAYS} days.`);
  lines.push(`Deleting is confirmed: ${windowsAvailable() ? 'by a click in a window of Mac Files on this Mac' : 'NOT possible on this computer (no window can be shown)'}.`);
  lines.push(TEST_MODE ? 'Test stand-ins: IN USE. This copy runs on the made-up folders of a self-check run.' : 'Test stand-ins: not in use (they are honoured only in a self-check run on made-up folders).');
  const rec = selfCheckRecord();
  lines.push(`Self-check: ${!GATE_ON ? 'not required (test run)' : rec ? `${rec.passed ? 'passed' : 'FAILED'} on ${rec.when} for version ${rec.version}${rec.version !== VERSION ? ` (this is ${VERSION}: run it again)` : ''}${rec.macosPermissionsMissing && rec.macosPermissionsMissing.length ? `; macOS permissions missing then: ${rec.macosPermissionsMissing.join('; ')}` : ''}` : 'never run on this Mac'}.`);
  const blocks = [];
  if (!checkedHere()) blocks.push('its self-check has passed (macfiles_status with self_check true)');
  if (!reachConfirmed()) blocks.push('what it may reach is confirmed (see above)');
  lines.push(blocks.length ? `Changes: NOT allowed. Mac Files is READ-ONLY on this Mac until ${blocks.join(' and ')}.` : 'Changes: allowed.');
  if (changing.what) lines.push(`A change is running now: ${changing.what}.`);
  if (log_lines) {
    let tail = [];
    try { tail = fs.readFileSync(logger.currentFile(), 'utf8').trimEnd().split('\n').slice(-log_lines); } catch { tail = ['(no lines this month yet)']; }
    lines.push('', `Access log (${logger.currentFile()}), latest ${tail.length} line(s):`, ...tail);
  }
  log('STATUS', '', '');
  void HOME;
  return lines.join('\n');
});
