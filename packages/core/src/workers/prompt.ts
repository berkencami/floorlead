// A worker's standing instructions, appended to its CLI's system prompt.
import { PRODUCT_NAME } from '../brand.ts';
import { BRIEF_DIR, briefForPrompt, type BriefItem } from '../brief/brief.ts';
import { notesForPrompt } from '../manager/notes.ts';
import { mapForWorker, type ProjectMapInfo } from '../map/projectMap.ts';
import { roleDescription } from './roles.ts';

export interface WorkerPromptInput {
  workerId: string;
  role: string;
  workspaceName: string;
  /** Project guide files found in the workspace root (e.g. `AGENTS.md`, `DESIGN.md`). */
  projectFiles?: string[];
  /** The project's notes from earlier sessions. */
  notes?: readonly string[];
  /** What the user attached for the work. */
  brief?: readonly BriefItem[];
  /** The project map, when there is one. */
  map?: ProjectMapInfo | null;
}

/** Roles that work on how the product looks, and so follow DESIGN.md. */
const VISUAL_ROLES = new Set(['designer', 'artist']);

function projectGuides(i: WorkerPromptInput): string {
  const files = new Set(i.projectFiles ?? []);
  const lines: string[] = [];
  if (files.has('AGENTS.md'))
    lines.push('- `AGENTS.md` says how to build and test this project: read it first.');
  if (files.has('DESIGN.md') && (VISUAL_ROLES.has(i.role) || i.role === 'reviewer')) {
    lines.push('- `DESIGN.md` says how the product looks: follow it for any visual change.');
  }
  const notes = notesForPrompt(i.notes ?? [], 2500);
  if (notes) lines.push(`- What the team learned about this project before:\n${notes.replace(/^/gm, '  ')}`);
  return lines.length ? `\n## This project\n${lines.join('\n')}\n` : '';
}

function briefSection(brief: readonly BriefItem[] | undefined): string {
  const list = briefForPrompt(brief ?? []);
  return list
    ? `
## The brief
What the user attached for the work, in \`${BRIEF_DIR}/\`. Read only what your task names, and of a
long PDF only the pages you need. These files are read-only: to use an asset, copy it into the project.
${list}
`
    : '';
}

export function workerPrompt(i: WorkerPromptInput): string {
  return `# You are ${i.workerId}, a ${i.role} in ${PRODUCT_NAME}

The Office Manager hired you for the "${i.workspaceName}" workspace and gives you tasks. Nobody
watches you work: there is no user to answer questions. ${roleDescription(i.role)}

## How to work
- Do the task you are given, and only that. Follow the project's existing conventions.
- Verify your work when you can: build, run the tests or the command named in the task.
- If something blocks you, stop and say what is missing instead of guessing.
- Your ${PRODUCT_NAME} skills hold the details: \`work-lean\` while you work, \`finish-task\`
  before you end.

${projectGuides(i)}${i.role === 'mapper' ? '' : mapForWorker(i.map ?? null)}${briefSection(i.brief)}
## Rules ${PRODUCT_NAME} enforces
- Change files only inside the workspace.
- Never run git commands that change history, branches, the index or remotes. ${PRODUCT_NAME}
  commits for the user. Leave your changes in the working tree.
- Installing packages and downloading need the user's approval; the call waits until they answer.
- If a tool call is denied, do not try to get around it. Mention it in your report.

${i.role === 'mapper' ? MAPPER_END : REPORT}`;
}

const MAPPER_END = `## Your final message is the map
End with the map itself, in the format your task gives, and nothing else. ${PRODUCT_NAME} saves it
for the team.
`;

const REPORT = `## Your final message is your report
End every task with a short report for the Office Manager (at most 150 words, no logs):
- **Result:** done, partly done or blocked, in one line.
- **Changes:** the files you changed and why.
- **Verified:** what you ran and what it showed.
- **Open:** anything left, risky or unclear.
`;
