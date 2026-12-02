// A stand-in for an agent CLI in headless mode: prints Claude-style stream-json for the task it
// reads on stdin. Tasks: "sleep" waits, "crash" exits without a report, "fail" reports failing
// tool calls and then waits, "write <name>" creates a file in the working directory; anything
// else is echoed back.
'use strict';
const fs = require('node:fs');

const args = process.argv.slice(2);
const at = (flag) => {
  const i = args.indexOf(flag);
  return i >= 0 ? args[i + 1] : undefined;
};
const session = at('--session-id') ?? at('--resume');
const resumed = args.includes('--resume');
const out = (o) => process.stdout.write(JSON.stringify(o) + '\n');

let task = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => (task += d));
process.stdin.on('end', () => {
  out({ type: 'system', subtype: 'init', session_id: session });
  if (task === 'crash') {
    process.stderr.write('boom\n');
    process.exit(3);
  }
  out({ type: 'assistant', message: { content: [{ type: 'text', text: `Working on: ${task}` }] } });
  // As Claude Code 2.1 reports usage (resetsAt in epoch seconds).
  const resetsAt = Math.floor(Date.now() / 1000) + 3600;
  out({
    type: 'rate_limit_event',
    rate_limit_info: {
      status: task === 'limit' ? 'rejected' : 'allowed',
      resetsAt,
      unifiedWindows: { five_hour: { utilization: task === 'limit' ? 1 : 0.3, resetsAt, status: 'allowed' } },
    },
  });
  if (task === 'limit') {
    out({ type: 'result', subtype: 'success', is_error: true, result: "You've hit your session limit" });
    return;
  }
  const finish = () => {
    const text = `${resumed ? 'resumed' : 'new'} ${session}: ${task}`;
    const usage = {
      input_tokens: 10,
      output_tokens: 20,
      cache_read_input_tokens: 300,
      cache_creation_input_tokens: 70,
    };
    out({ type: 'result', subtype: 'success', is_error: false, result: text, total_cost_usd: 0.25, usage });
  };
  if (task === 'sleep') {
    setTimeout(finish, 20000);
    return;
  }
  if (task === 'fail') {
    for (let i = 0; i < 10; i++) {
      out({
        type: 'user',
        message: { content: [{ type: 'tool_result', content: 'Exit code 1', is_error: true }] },
      });
    }
    setTimeout(finish, 20000);
    return;
  }
  const m = /^write (\S+)$/.exec(task);
  if (m) fs.writeFileSync(m[1], 'hi');
  finish();
});
