// Tool: macfiles_status. Setup, the places, Spotlight, macOS permissions, the holding area, the last self-check and the
// access log. With self_check, runs the self-check. With confirm_keep_out, asks the user to confirm the keep-out list
// in a window on the Mac.
import fs from 'node:fs';
import { execFile } from 'node:child_process';
import { z } from 'zod';
import {
  VERSION, HOME, DATA, HOLDING_DAYS, fence, loaded, setupProblem, logger, log, fmtSize, selfCheckRecord, checkedHere, GATE_ON, changing,
  TEST_MODE, keepOutList, keepOutMissing, keepOutRecord, keepOutConfirmed, recordKeepOut, UserError,
} from '../core/setup.js';
import { safeShown } from '../lib/fence.js';
import { holdingSize } from '../core/holding.js';
import { spotlightIndexing, windowsAvailable, askOnMac } from '../lib/mac.js';
import { permissionProblem } from './list.js';
import { modeOf } from './find.js';
import { tool } from '../core/server.js';

const ACCESS = { full: 'full', 'read-only': 'read only', destination: 'destination only (list folders, copy files in)' };
const boxRunning = () => new Promise((resolve) => {
  if (process.platform !== 'darwin') { resolve(false); return; }
  execFile('/usr/bin/pgrep', ['-x', 'Box'], { timeout: 5000 }, (err, out) => resolve(!err && String(out).trim().length > 0));
});

let selfCheckRunning = null;

// The window in which the user confirms the keep-out list as it stands in the settings of this Mac.
function keepOutWindow() {
  const list = keepOutList();
  const missing = keepOutMissing();
  return [
    'Confirm the keep-out list of Mac Files on this Mac.',
    '',
    'Mac Files never reaches these folders, nor any item whose name contains these words:',
    ...(list.length ? list.map((k) => `- ${safeShown(k)}`) : ['(the list is empty)']),
    '',
    ...(missing.length ? [`Not on the list, although Mac Files' built-in list has them: ${missing.join(', ')}. They are not kept out on this Mac until they are added to the settings file.`, ''] : []),
    `If a private folder of yours is missing, choose Not now, add it to keep_out in the settings file (${safeShown(loaded.file)}), restart Claude and confirm again.`,
    '',
    'Until the list is confirmed, Mac Files can list, find and read, but not change anything.',
  ].join('\n');
}

tool('macfiles_status', {
  title: 'Status, self-check and access log',
  description: 'Show the connector\'s setup: the places it may reach and their access, whether Spotlight answers for each, macOS permissions, Box Drive, the keep-out list, the holding area, the last self-check and the latest lines of the access log. With self_check true, run the self-check (on made-up files in the connector\'s own folder; under a minute). With confirm_keep_out true, open a window on the Mac that shows the keep-out list, which the user confirms with a click there; set it only when the user asks to confirm the list. Mac Files is read-only until the self-check has passed and the keep-out list has been confirmed on this Mac.',
  inputSchema: {
    self_check: z.boolean().default(false),
    confirm_keep_out: z.boolean().default(false),
    log_lines: z.number().int().min(0).max(300).default(20),
  },
  annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
}, async ({ self_check, confirm_keep_out, log_lines }) => {
  if (confirm_keep_out) {
    if (setupProblem) throw new UserError(setupProblem);
    if (!windowsAvailable()) throw new UserError('No window can be shown on this computer, so the keep-out list cannot be confirmed here.');
    const n = keepOutList().length;
    log('KO-ASK', 'keep-out list', `${n} entries`);
    const answer = await askOnMac(keepOutWindow(), 'Not now', 'Confirm');
    if (answer !== 'yes') {
      log('KO-NO', 'keep-out list', answer === 'no' ? 'Not now' : 'no answer');
      return `The keep-out list was NOT confirmed (${answer === 'no' ? '"Not now" was chosen' : 'the window was not answered'}). Mac Files stays read-only on this Mac. Nothing else was changed.`;
    }
    recordKeepOut();
    log('KO-OK', 'keep-out list', `${n} entries confirmed`);
    return `The keep-out list (${n} entries) is now confirmed on this Mac by the click in the window.${checkedHere() ? ' Mac Files may now save, copy, move, delete and restore.' : ' Mac Files stays read-only until its self-check has passed (macfiles_status with self_check true).'} If the list is changed in the settings file later, it must be confirmed again.`;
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
  if (box) lines.push(`Box Drive: ${box.exists ? 'folder present' : 'folder NOT found'}; the Box app is ${await boxRunning() ? 'running' : 'NOT running (copies into Box Drive reach Box only while it runs and is signed in)'}`);
  else lines.push('Box Drive: not set up as a place on this Mac.');
  lines.push(`Keep-out list: ${fence.keepOut.map((k) => safeShown(k)).join('; ') || '(empty)'}`);
  const missing = keepOutMissing();
  if (loaded.settings && missing.length) lines.push(`Missing from the keep-out list: ${missing.join('; ')}. These are on Mac Files' built-in keep-out list but not in the settings of this Mac (a settings file made by an earlier version does not receive entries added since), so they are NOT kept out here. To keep them out, add them to keep_out in ${loaded.file}, restart Claude, then confirm the list again. Nothing is changed by itself.`);
  const kr = keepOutRecord();
  lines.push(`Keep-out list on this Mac: ${!GATE_ON ? 'confirmation not required (test run)' : keepOutConfirmed() ? `confirmed on ${kr.when}` : `NOT confirmed${kr ? ' (it was changed since it was last confirmed)' : ''}. Check that every private folder of the user is on the list (add any that is missing to keep_out in the settings file, then restart Claude); then, when the user asks, run macfiles_status with confirm_keep_out true and the user clicks Confirm in the window on the Mac`}.`);
  lines.push(`Build folders skipped by find: ${loaded.settings ? loaded.settings.skip_folders.join(', ') : ''}`);
  lines.push('Always refused, whatever the settings: the Tresorit folder, the Library (except iCloud Drive and Box Drive), hidden files and folders, applications, key and password files, links leading out, and the working folders of the connectors.');
  const h = await holdingSize();
  lines.push('', `Holding area: ${h.batches} batch(es), ${fmtSize(h.bytes)}; each batch is removed for good after ${HOLDING_DAYS} days.`);
  lines.push(`Deleting is confirmed: ${windowsAvailable() ? 'by a click in a window of Mac Files on this Mac' : 'NOT possible on this computer (no window can be shown)'}.`);
  lines.push(TEST_MODE ? 'Test stand-ins: IN USE. This copy runs on the made-up folders of a self-check run.' : 'Test stand-ins: not in use (they are honoured only in a self-check run on made-up folders).');
  const rec = selfCheckRecord();
  lines.push(`Self-check: ${!GATE_ON ? 'not required (test run)' : rec ? `${rec.passed ? 'passed' : 'FAILED'} on ${rec.when} for version ${rec.version}${rec.version !== VERSION ? ` (this is ${VERSION}: run it again)` : ''}${rec.macosPermissionsMissing && rec.macosPermissionsMissing.length ? `; macOS permissions missing then: ${rec.macosPermissionsMissing.join('; ')}` : ''}` : 'never run on this Mac'}.`);
  const blocks = [];
  if (!checkedHere()) blocks.push('its self-check has passed (macfiles_status with self_check true)');
  if (!keepOutConfirmed()) blocks.push('the keep-out list is confirmed (see above)');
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
