// Commits made by Floorlead follow Conventional Commits (docs/DESIGN.md §7).
// They carry no AI attribution: the author is the user, from their own git config.

export const COMMIT_TYPES = [
  'feat',
  'fix',
  'chore',
  'docs',
  'refactor',
  'test',
  'perf',
  'build',
  'ci',
  'style',
  'revert',
] as const;

export type CommitType = (typeof COMMIT_TYPES)[number];

export interface CommitMessage {
  type: CommitType;
  scope?: string;
  breaking?: boolean;
  subject: string;
  body?: string;
}

export type CommitParseResult = { ok: true; message: CommitMessage } | { ok: false; error: string };

const HEADER = /^(?<type>[a-z]+)(?:\((?<scope>[a-z0-9][a-z0-9._/-]*)\))?(?<breaking>!)?: (?<subject>\S.*)$/;
const MAX_HEADER = 100;

/** Trailers that would credit an agent instead of the user. */
const ATTRIBUTION = /^(co-authored-by|generated-by|assisted-by):/im;

const isCommitType = (t: string): t is CommitType => (COMMIT_TYPES as readonly string[]).includes(t);

export function parseCommitMessage(text: string): CommitParseResult {
  const normalized = text.replace(/\r\n/g, '\n').trim();
  const [header = '', ...rest] = normalized.split('\n');

  if (header.length > MAX_HEADER)
    return { ok: false, error: `Header is longer than ${MAX_HEADER} characters.` };

  const m = HEADER.exec(header);
  if (!m?.groups) {
    return {
      ok: false,
      error: 'Header must look like "type(scope): subject", e.g. "feat(export): add CSV".',
    };
  }
  const { type = '', scope, breaking, subject = '' } = m.groups;
  if (!isCommitType(type))
    return { ok: false, error: `Unknown type "${type}". Use one of: ${COMMIT_TYPES.join(', ')}.` };
  if (subject.endsWith('.')) return { ok: false, error: 'Subject must not end with a period.' };

  if (rest.length > 0 && rest[0] !== '')
    return { ok: false, error: 'Leave a blank line between header and body.' };
  const body = rest.slice(1).join('\n').trim();
  if (ATTRIBUTION.test(body)) return { ok: false, error: 'Commits must not credit an agent or model.' };

  const message: CommitMessage = { type, subject };
  if (scope) message.scope = scope;
  if (breaking) message.breaking = true;
  if (body) message.body = body;
  return { ok: true, message };
}

export function formatCommitMessage(msg: CommitMessage): string {
  const header = `${msg.type}${msg.scope ? `(${msg.scope})` : ''}${msg.breaking ? '!' : ''}: ${msg.subject}`;
  const text = msg.body ? `${header}\n\n${msg.body}` : header;
  const parsed = parseCommitMessage(text);
  if (!parsed.ok) throw new Error(parsed.error);
  return text;
}
