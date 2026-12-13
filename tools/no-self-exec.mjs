// Makes this Node behave as the Claude app's built-in Node does: it refuses to start Node again as a new program
// (process.execPath, a command named node, or child_process.fork). Loaded with --import by tools/selfcheck-run.mjs
// into the copy of the connector it starts, so that the tests see what the app sees. Not part of the connector.
import { createRequire, syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import util from 'node:util';

const require = createRequire(import.meta.url);
const cp = require('node:child_process');
const self = process.execPath;
const isNode = (cmd) => {
  if (typeof cmd !== 'string') return false;
  const c = cmd.trim();
  return c === self || path.resolve(c) === self || /^(.*\/)?node(js)?$/i.test(c);
};
class SelfExecBlockedError extends Error {
  constructor() {
    super('The built-in Node.js runtime cannot start Node.js as a subprocess (child_process.fork or process.execPath). (Stand-in for the Claude app, made by tools/no-self-exec.mjs.)');
    this.name = 'SelfExecBlockedError';
  }
}
const block = (name, orig, commandOf) => {
  const f = function (...args) {
    if (name === 'fork' || isNode(commandOf(args))) throw new SelfExecBlockedError();
    return orig.apply(this, args);
  };
  if (orig[util.promisify.custom]) {
    const p = orig[util.promisify.custom];
    f[util.promisify.custom] = (...args) => {
      if (isNode(commandOf(args))) return Promise.reject(new SelfExecBlockedError());
      return p(...args);
    };
  }
  return f;
};
for (const name of ['spawn', 'spawnSync', 'execFile', 'execFileSync']) cp[name] = block(name, cp[name], (a) => a[0]);
for (const name of ['exec', 'execSync']) cp[name] = block(name, cp[name], (a) => String(a[0]).trim().split(/\s+/)[0]);
cp.fork = block('fork', cp.fork, () => '');
syncBuiltinESMExports();
