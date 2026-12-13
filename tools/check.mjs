// Checks of the connector. "quick" takes seconds; "full" adds the self-check, in a scratch folder under work/.
// Usage: node tools/check.mjs quick|full [--connector <folder>]
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const mode = process.argv[2] || 'quick';
const i = process.argv.indexOf('--connector');
const CONN = i > 0 ? path.resolve(process.argv[i + 1]) : path.join(ROOT, 'connector');
const fails = [];
const ok = (label, pass, detail = '') => { console.log(`${pass ? 'ok  ' : 'FAIL'}  ${label}${pass ? '' : `: ${detail}`}`); if (!pass) fails.push(label); };
const walk = (d, out = []) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) { if (e.name !== 'node_modules') walk(p, out); } else out.push(p); } return out; };
const server = walk(path.join(CONN, 'server')).filter((f) => f.endsWith('.js') || f.endsWith('.mjs'));
// 1. Syntax.
const bad = server.filter((f) => { try { execFileSync(process.execPath, ['--check', f], { stdio: 'pipe' }); return false; } catch { return true; } });
ok('syntax of every source file', !bad.length, bad.join(', '));
// 2. The version in its three places.
const v1 = JSON.parse(fs.readFileSync(path.join(CONN, 'manifest.json'))).version;
const v2 = JSON.parse(fs.readFileSync(path.join(CONN, 'package.json'))).version;
const v3 = (fs.readFileSync(path.join(CONN, 'server/lib/config.js'), 'utf8').match(/VERSION = '([^']+)'/) || [])[1];
ok('the version is the same in manifest.json, package.json and config.js', v1 === v2 && v2 === v3, `${v1} / ${v2} / ${v3}`);
// 3. No long dash in anything shown by the connector or written for its users.
const texts = [...server, path.join(CONN, 'manifest.json'), ...['README.md'].map((n) => path.join(CONN, n)), ...['README.md', 'CHANGELOG.md', 'SECURITY.md'].map((n) => path.join(ROOT, n))].filter((f) => fs.existsSync(f));
const dashed = texts.filter((f) => /—/.test(fs.readFileSync(f, 'utf8')));
ok('no long dash in the program, the manifest or the READMEs', !dashed.length, dashed.join(', '));
// 4. No network module named in the program.
const net = server.filter((f) => /from 'node:(http|https|http2|net|dgram|tls|dns)'|require\('(http|https|net|dgram|tls)'\)|\bfetch\(|WebSocket/.test(fs.readFileSync(f, 'utf8')));
ok('no network module or call in the program', !net.length, net.join(', '));
// 5. Eight tools, the same in the manifest and the program.
const registered = server.flatMap((f) => [...fs.readFileSync(f, 'utf8').matchAll(/^tool\('(macfiles_[a-z_]+)'/gm)].map((m) => m[1])).sort();
const listed = JSON.parse(fs.readFileSync(path.join(CONN, 'manifest.json'))).tools.map((t) => t.name).sort();
ok('eight tools, the same in the manifest and the program', registered.length === 8 && JSON.stringify(registered) === JSON.stringify(listed), `${registered} | ${listed}`);
// 6. No text recognition engine and nothing that runs on install in the bundled libraries.
const nm = fs.readdirSync(path.join(CONN, 'node_modules'));
ok('the bundled libraries carry no text recognition engine', !nm.some((n) => /tesseract/.test(n)), nm.filter((n) => /tesseract/.test(n)).join(','));
// 7. The program never starts Node again: the Claude app's built-in Node refuses it (a test build's self-check failed so).
const startsNode = server.filter((f) => /process\.execPath|\bfork\b|['"`](?:[^'"`\s]*\/)?node(?:js)?(?:\.exe)?['"`]/.test(fs.readFileSync(f, 'utf8')));
ok('the program never starts Node again (no process.execPath, no fork, no command named node)', !startsNode.length, startsNode.join(', '));
// 8. No path into a real home folder in the connector: private folders belong in the settings of each Mac, never in
// the program. Every file is looked at, the libraries included. "/Users/name/" is the one invented example.
const HOME = /\/Users\/(?!name\/)[A-Za-z0-9]/;
const all = (d, out = []) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) all(p, out); else if (e.isFile()) out.push(p); } return out; };
const own = all(CONN).filter((f) => HOME.test(fs.readFileSync(f, 'latin1')));
ok('no path into a real home folder anywhere in the connector (private folders belong in the settings of each Mac)', !own.length, own.map((f) => path.relative(CONN, f)).join(', '));
// 9. The full run: the self-check in a scratch folder.
if (mode === 'full') {
  let out = '';
  try { out = execFileSync(process.execPath, [path.join(ROOT, 'tools/selfcheck-run.mjs'), '--connector', CONN], { encoding: 'utf8', timeout: 600_000, stdio: ['ignore', 'pipe', 'pipe'] }); } catch (e) { out = String(e.stdout || e.message); }
  const head = out.split('\n').find((l) => l.startsWith('Self-check')) || out.slice(0, 300);
  ok(`self-check: ${head}`, /PASSED/.test(head), out.split('\n').filter((l) => l.startsWith('FAIL')).join(' | '));
}
console.log(fails.length ? `\n${fails.length} check(s) FAILED.` : '\nAll checks passed.');
process.exit(fails.length ? 1 : 0);
