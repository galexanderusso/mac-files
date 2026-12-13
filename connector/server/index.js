#!/usr/bin/env node
// Mac Files connector for Claude.
// Works with the everyday folders on this Mac (Desktop, Downloads, Documents, iCloud Drive) and copies files into Box
// Drive. Nothing is sent anywhere by this program: it only reads and writes local files.
// The order of the tool lines below is the order of the tool list. Do not sort them.
import './lib/quiet.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { VERSION, HOME, setupProblem, log, fence, testNumber } from './core/setup.js';
import { sweepHolding } from './core/holding.js';
import { server, shutdown } from './core/server.js';
import './tools/list.js';
import './tools/find.js';
import './tools/read.js';
import './tools/save.js';
import './tools/copy-move.js';
import './tools/delete-restore.js';
import './tools/status.js';

process.stdin.on('end', shutdown);
process.stdin.on('close', shutdown);
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
process.on('uncaughtException', (e) => { console.error('uncaught:', e); });
process.on('unhandledRejection', (e) => { console.error('unhandled:', e); });

await server.connect(new StdioServerTransport());
log('START', HOME, `connector ${VERSION}; ${fence.places.length} place(s)${setupProblem ? `; PROBLEM: ${setupProblem}` : ''}`);
console.error(`Mac Files ${VERSION} started. ${fence.places.length} place(s).`);

// The holding area clears itself: shortly after the start and then every six hours.
const first = setTimeout(() => { sweepHolding(); }, testNumber('MACFILES_HOLDING_FIRST_MS', 90_000)); first.unref?.();
const every = setInterval(() => { sweepHolding(); }, 6 * 3_600_000); every.unref?.();
