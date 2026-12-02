#!/usr/bin/env node
// Floorlead MCP bridge. The Office Manager's CLI starts it as its only MCP server (stdio). It
// answers the MCP handshake itself and forwards tool listing and tool calls to the Floorlead app
// over the local channel, so the tools themselves live in the app.
//
// No dependencies: it runs on Electron's own Node (ELECTRON_RUN_AS_NODE).
// Protocol to the app: packages/transport/src/bridgeProtocol.ts.
'use strict';

const net = require('node:net');

const SUPPORTED_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
// Tools such as `wait` block for minutes; the CLI's own MCP timeout is set higher.
const CALL_TIMEOUT_MS = 14 * 60 * 1000;
const LIST_TIMEOUT_MS = 10000;

const endpoint = process.env.FLOORLEAD_HOOK_ENDPOINT;
const token = process.env.FLOORLEAD_HOOK_TOKEN;
const agentId = process.env.FLOORLEAD_AGENT_ID;

function send(message) {
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');
}

/** One request to the app: write a JSON line, read one JSON line back. */
function ask(message, timeoutMs) {
  return new Promise((resolve, reject) => {
    if (!endpoint || !token || !agentId) return reject(new Error('not started by Floorlead'));
    let reply = '';
    const socket = net.createConnection(endpoint, () => {
      socket.write(JSON.stringify({ v: 1, token, agentId, ...message }) + '\n');
    });
    const timer = setTimeout(() => {
      socket.destroy();
      reject(new Error('Floorlead did not answer in time'));
    }, timeoutMs);
    socket.setEncoding('utf8');
    socket.on('error', () => {
      clearTimeout(timer);
      reject(new Error('Floorlead is not reachable'));
    });
    socket.on('data', (d) => {
      reply += d;
    });
    socket.on('end', () => {
      clearTimeout(timer);
      try {
        const res = JSON.parse(reply);
        if (res && typeof res.error === 'string') reject(new Error(res.error));
        else resolve(res);
      } catch {
        reject(new Error('unreadable answer from Floorlead'));
      }
    });
  });
}

async function handle(msg) {
  const { id, method, params } = msg;
  const isRequest = id !== undefined && id !== null;
  try {
    switch (method) {
      case 'initialize': {
        const requested = params && params.protocolVersion;
        const protocolVersion = SUPPORTED_VERSIONS.includes(requested) ? requested : SUPPORTED_VERSIONS[0];
        return send({
          id,
          result: {
            protocolVersion,
            capabilities: { tools: { listChanged: false } },
            serverInfo: { name: 'floorlead', version: '1.0.0' },
          },
        });
      }
      case 'ping':
        return isRequest ? send({ id, result: {} }) : undefined;
      case 'tools/list': {
        const res = await ask({ kind: 'tools/list' }, LIST_TIMEOUT_MS);
        return send({ id, result: { tools: Array.isArray(res && res.tools) ? res.tools : [] } });
      }
      case 'tools/call': {
        const name = params && params.name;
        const args = (params && params.arguments) || {};
        let text;
        let isError;
        try {
          const res = await ask({ kind: 'tools/call', name, arguments: args }, CALL_TIMEOUT_MS);
          text = res && typeof res.text === 'string' ? res.text : '';
          isError = Boolean(res && res.isError);
        } catch (e) {
          text = `Floorlead could not run ${name}: ${e.message}.`;
          isError = true;
        }
        return send({ id, result: { content: [{ type: 'text', text }], isError } });
      }
      default:
        if (isRequest) send({ id, error: { code: -32601, message: `Method not found: ${method}` } });
    }
  } catch (e) {
    if (isRequest) send({ id, error: { code: -32603, message: e.message } });
  }
}

let buf = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  buf += chunk;
  let nl;
  while ((nl = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, nl).trim();
    buf = buf.slice(nl + 1);
    if (!line) continue;
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      send({ id: null, error: { code: -32700, message: 'Parse error' } });
      continue;
    }
    void handle(msg);
  }
});
process.stdin.on('end', () => process.exit(0));
