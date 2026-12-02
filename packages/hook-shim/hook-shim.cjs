#!/usr/bin/env node
// Floorlead hook shim. Agent CLIs run it for every hook event: it forwards the event to the
// Floorlead app over the local channel and relays the app's answer (stdout + exit code).
//
// No dependencies: it runs on Electron's own Node (ELECTRON_RUN_AS_NODE) from a minimal PATH.
// Protocol: packages/transport/src/hookProtocol.ts.
//
// Fail closed: if the app cannot be reached, a tool request (PreToolUse / BeforeTool) is
// blocked with exit code 2, which every supported CLI treats as "deny". Other events pass.
'use strict';

const net = require('node:net');

// Just under the CLI hook timeout (600 s): long enough for the user to answer an approval.
const TIMEOUT_MS = 590000;
const BLOCKING_EVENTS = new Set(['PreToolUse', 'BeforeTool']);

const cliArg = process.argv.find((a) => a.startsWith('--cli='));
const cli = cliArg ? cliArg.slice('--cli='.length) : 'unknown';

let raw = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => {
  raw += d;
});
process.stdin.on('end', run);

function run() {
  let payload = null;
  try {
    payload = JSON.parse(raw || 'null');
  } catch {
    payload = null;
  }
  const event = payload && typeof payload === 'object' ? payload.hook_event_name : undefined;
  const blocking = BLOCKING_EVENTS.has(event);

  const fail = (why) => {
    if (blocking) {
      process.stderr.write(`Floorlead could not check this action (${why}), so it was blocked.\n`);
      process.exit(2);
    }
    process.exit(0);
  };

  const endpoint = process.env.FLOORLEAD_HOOK_ENDPOINT;
  const token = process.env.FLOORLEAD_HOOK_TOKEN;
  const agentId = process.env.FLOORLEAD_AGENT_ID;
  if (!endpoint || !token || !agentId) return fail('not started by Floorlead');

  const timer = setTimeout(() => fail('timed out'), TIMEOUT_MS);
  let reply = '';
  const socket = net.createConnection(endpoint, () => {
    socket.write(JSON.stringify({ v: 1, token, agentId, cli, payload }) + '\n');
  });
  socket.setEncoding('utf8');
  socket.on('error', () => fail('Floorlead is not reachable'));
  socket.on('data', (d) => {
    reply += d;
  });
  socket.on('end', () => {
    clearTimeout(timer);
    let res;
    try {
      res = JSON.parse(reply);
    } catch {
      return fail('unreadable answer');
    }
    if (!res || typeof res.exitCode !== 'number')
      return fail(res && res.error ? res.error : 'invalid answer');
    const done = () => process.exit(res.exitCode);
    if (typeof res.stderr === 'string' && res.stderr) process.stderr.write(res.stderr);
    if (typeof res.stdout === 'string' && res.stdout) process.stdout.write(res.stdout, done);
    else done();
  });
}
