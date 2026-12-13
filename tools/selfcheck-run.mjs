// Runs the connector's self-check in a scratch folder under work/, never on the real data folder or home folder.
// The copy it starts refuses to start Node again, as the Claude app's built-in Node does (tools/no-self-exec.mjs),
// and its home folder (HOME) is the scratch home too.
// Usage: node tools/selfcheck-run.mjs [--connector <folder>]
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const i = process.argv.indexOf('--connector');
const CONN = i > 0 ? path.resolve(process.argv[i + 1]) : path.join(ROOT, 'connector');
const { Client } = await import(path.join(CONN, 'node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js'));
const { StdioClientTransport } = await import(path.join(CONN, 'node_modules/@modelcontextprotocol/sdk/dist/esm/client/stdio.js'));
const scratch = path.join(ROOT, 'work', `selfcheck-${Date.now()}`);
const home = path.join(scratch, 'home'); const data = path.join(scratch, 'data');
fs.mkdirSync(home, { recursive: true });
const c = new Client({ name: 'selfcheck-run', version: '1' });
const noSelfExec = pathToFileURL(path.join(ROOT, 'tools', 'no-self-exec.mjs')).href;
await c.connect(new StdioClientTransport({ command: process.execPath, args: ['--import', noSelfExec, path.join(CONN, 'server/index.js')], env: { ...process.env, HOME: home, MACFILES_HOME: home, MACFILES_DATA_DIR: data }, stderr: 'inherit' }));
const r = await c.callTool({ name: 'macfiles_status', arguments: { self_check: true } }, undefined, { timeout: 600_000 });
const text = r.content.map((x) => x.text).join('\n');
console.log(text);
await c.close();
process.exit(/: PASSED,/.test(text) ? 0 : 1);
