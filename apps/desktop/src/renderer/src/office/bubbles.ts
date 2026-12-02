// What a character says when something happens to its agent: short, human lines, never raw
// commands (the activity panel has those). Pure and deterministic (the variant comes from the
// item id), so it is unit-tested.
import type { ActivityItem } from '../../../shared/api.ts';

const MCP_PREFIX = /^mcp__[^_]+__/;
const MAX_NAME = 28;

/** Pick one of several lines, the same one for the same item. */
const pick = (id: number, lines: readonly string[]) => lines[Math.abs(id) % lines.length] as string;

/** A file's name, never its path; long names are cut. */
function fileName(detail: string | undefined): string | null {
  if (!detail || /\s/.test(detail.trim())) return null;
  const name = detail.trim().split(/[\\/]/).pop() ?? '';
  if (!name) return null;
  return name.length > MAX_NAME ? `${name.slice(0, MAX_NAME - 1)}…` : name;
}

/** What a shell command is for, in a few words. */
function commandLine(cmd: string, id: number): string {
  const c = cmd.toLowerCase();
  if (/\b(test|vitest|jest|pytest|mocha|spec)\b/.test(c))
    return pick(id, ['🧪 Running the tests', '🧪 Testing…', '🧪 Fingers crossed…']);
  if (/\b(lint|eslint|ruff|clippy|prettier|format)\b/.test(c))
    return pick(id, ['🧹 Tidying up', '🧹 Linting']);
  if (/\b(tsc|typecheck|mypy)\b/.test(c)) return '🔎 Checking types';
  if (/\b(build|compile|bundle|make|cargo build|gradle)\b/.test(c))
    return pick(id, ['🏗️ Building', '🏗️ Compiling…']);
  if (/\b(install|add|i)\b/.test(c) && /\b(npm|pnpm|yarn|bun|pip|uv|cargo|go)\b/.test(c))
    return '📦 Getting packages';
  if (/\bgit\s+(diff|status|log|show)\b/.test(c))
    return pick(id, ['🔍 Looking at the changes', '🔍 What changed?']);
  if (/\b(dev|start|serve|run)\b/.test(c)) return '▶️ Starting it up';
  if (/\b(ls|dir|find|tree|get-childitem)\b/.test(c)) return '🗂️ Looking around';
  if (/\b(curl|wget|invoke-webrequest)\b/.test(c)) return '🌐 Fetching something';
  return pick(id, ['⌨️ Running a command', '⌨️ Typing away', '⌨️ On the terminal']);
}

/** The line for a tool call. */
function toolLine(tool: string, detail: string | undefined, id: number): string {
  const file = fileName(detail);
  switch (tool) {
    case 'Read':
    case 'read_file':
    case 'read_many_files':
      return file ? `👀 Reading ${file}` : '👀 Reading';
    case 'Edit':
    case 'MultiEdit':
    case 'replace':
    case 'NotebookEdit':
      return file ? `✏️ Editing ${file}` : '✏️ Editing';
    case 'Write':
    case 'write_file':
      return file ? `📝 Writing ${file}` : '📝 Writing';
    case 'Grep':
    case 'Glob':
    case 'LS':
    case 'grep_search':
    case 'glob':
    case 'list_directory':
      return pick(id, ['🔍 Looking for something', '🔍 Searching the code', '🗂️ Looking around']);
    case 'Bash':
    case 'PowerShell':
    case 'run_shell_command':
      return commandLine(detail ?? '', id);
    case 'WebFetch':
    case 'WebSearch':
    case 'web_fetch':
    case 'google_web_search':
      return pick(id, ['🌐 Reading the docs', '🌐 Looking it up']);
    case 'TodoWrite':
    case 'write_todos':
      return '📝 Making a to-do list';
    case 'Task':
    case 'invoke_agent':
      return '🤝 Asking a helper';
    case 'Skill':
    case 'activate_skill':
      return '📚 Checking the playbook';
    // The manager's Floorlead tools.
    case 'list_roles':
      return '📇 Who can I hire?';
    case 'hire':
      return pick(id, ['🤝 Hiring someone', '🤝 Calling in help']);
    case 'assign':
      return pick(id, ['📋 Handing out a task', '📋 Here is your task']);
    case 'wait':
      return pick(id, ['⏳ Waiting for the team', '☕ Coffee while they work', '⏳ Any news?']);
    case 'list_workers':
      return '👥 Checking on the team';
    case 'read_report':
      return '📄 Reading a report';
    case 'dismiss':
      return '👋 Thanks, see you';
    case 'check_plan':
      return '🗺️ Checking the plan';
    case 'propose_run':
      return '🗺️ The plan is ready!';
    case 'commit':
      return '📦 Committing';
    case 'push':
      return '🚀 Pushing';
    case 'open_pr':
      return '📬 Opening a pull request';
    case 'note_for_user':
      return '🗒️ A note for you';
    case 'finish_run':
      return '🎉 All done!';
    default:
      return pick(id, ['🔧 Working on it', '🔧 Busy…']);
  }
}

/** The bubble for one activity item, or null when the character stays quiet. */
export function bubbleFor(item: ActivityItem): string | null {
  switch (item.kind) {
    case 'tool': {
      const tool = item.text.replace(/ \(approved by you\)$/, '').replace(MCP_PREFIX, '');
      return toolLine(tool, item.detail, item.id);
    }
    case 'denied':
      return pick(item.id, ['⛔ Not allowed, trying another way', '⛔ Oops, not allowed']);
    case 'approval':
      return '✋ Needs your OK';
    case 'hired':
      return pick(item.id, ['👋 Hi!', '👋 Reporting for work!', '👋 Hello, team!']);
    case 'task':
      return pick(item.id, ['📋 On it!', '📋 Got it', '📋 New task!']);
    case 'report':
      return item.text.startsWith('Finished')
        ? pick(item.id, ['✅ Done!', '✅ Finished!'])
        : '❌ Could not finish';
    case 'prompt':
      return pick(item.id, ['💭 Let me think', '💭 On it']);
    case 'dismissed':
      return '👋 Bye!';
    case 'commit':
      return '📦 Saved a commit';
    case 'run':
      return '🌙 Night shift';
    case 'limit':
      return '😴 Out of usage, napping';
    case 'note':
      return '📝 Noted that down';
    case 'breaker':
      return item.text.startsWith('Stopped') ? '🛑 Stopped: going in circles' : '🔁 Trying another way';
    default:
      return null;
  }
}
