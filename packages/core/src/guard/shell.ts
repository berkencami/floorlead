// A small shell parser for policy checks (docs/DESIGN.md §8).
//
// It understands enough of POSIX sh, bash and PowerShell command lines to find the programs
// a command runs and the files it redirects into: quotes, escapes, separators, pipes,
// redirects, heredocs, $(...) and `...` substitutions. Nested shells (`bash -c`, `pwsh -Command`,
// `cmd /c`, `eval`) are parsed recursively by the analysis in policy code.
//
// It is not a full shell: variable expansion, aliases and functions are not evaluated.

export interface Redirect {
  /** `>`, `>>`, `>|`, `&>`, `&>>`, `<`, `<<`, `<<<`, `>&`, `<&`, possibly with a leading fd. */
  op: string;
  target: string;
}

export interface SimpleCommand {
  argv: string[];
  redirects: Redirect[];
}

export class ShellParseError extends Error {}

const MAX_DEPTH = 6;
const MAX_LENGTH = 100_000;

type Token =
  { kind: 'word'; value: string } | { kind: 'op'; value: string } | { kind: 'redir'; value: string };

const CONTROL_OPS = ['&&', '||', '|&', ';;', '|', ';', '&', '(', ')', '{', '}'];

interface Tokenized {
  tokens: Token[];
  substitutions: string[];
}

/**
 * `posix`: backslash escapes the next character (sh, bash, zsh). `powershell`: backslash is a
 * plain character, as in Windows paths (PowerShell escapes with a backtick; cmd with ^).
 */
export type ShellDialect = 'posix' | 'powershell';

function tokenize(s: string, dialect: ShellDialect = 'posix'): Tokenized {
  const tokens: Token[] = [];
  const substitutions: string[] = [];
  const pendingHeredocs: { delimiter: string; stripTabs: boolean }[] = [];
  let word = '';
  let inWord = false;
  let i = 0;

  const endWord = () => {
    if (inWord) {
      // The word right after `<<` / `<<-` is a heredoc delimiter (quotes already removed).
      const prev = tokens[tokens.length - 1];
      if (prev?.kind === 'redir' && /<<-?$/.test(prev.value)) {
        pendingHeredocs.push({ delimiter: word, stripTabs: prev.value.endsWith('-') });
      }
      tokens.push({ kind: 'word', value: word });
    }
    word = '';
    inWord = false;
  };

  /** Find the `)` closing a `$(` that starts at `start` (index after `$(`). */
  const matchParen = (start: number): number => {
    let depth = 1;
    let j = start;
    while (j < s.length) {
      const c = s[j];
      if (c === '\\') j += 2;
      else if (c === "'") {
        const end = s.indexOf("'", j + 1);
        if (end < 0) throw new ShellParseError('Unterminated quote.');
        j = end + 1;
      } else if (c === '"') {
        j++;
        while (j < s.length && s[j] !== '"') j += s[j] === '\\' ? 2 : 1;
        j++;
      } else {
        if (c === '(') depth++;
        else if (c === ')') {
          depth--;
          if (depth === 0) return j;
        }
        j++;
      }
    }
    throw new ShellParseError('Unterminated $(...).');
  };

  const readSubstitution = (): void => {
    // At `$(`
    const end = matchParen(i + 2);
    substitutions.push(s.slice(i + 2, end));
    word += '$(…)';
    inWord = true;
    i = end + 1;
  };

  const readBacktick = (): void => {
    const end = s.indexOf('`', i + 1);
    if (end < 0) throw new ShellParseError('Unterminated backtick.');
    substitutions.push(s.slice(i + 1, end));
    word += '`…`';
    inWord = true;
    i = end + 1;
  };

  const consumeHeredocBodies = (): void => {
    // `i` is just after a newline.
    for (const { delimiter, stripTabs } of pendingHeredocs) {
      while (i < s.length) {
        const nl = s.indexOf('\n', i);
        const lineEnd = nl < 0 ? s.length : nl;
        let line = s.slice(i, lineEnd).replace(/\r$/, '');
        if (stripTabs) line = line.replace(/^\t+/, '');
        i = nl < 0 ? s.length : nl + 1;
        if (line === delimiter) break;
      }
    }
    pendingHeredocs.length = 0;
  };

  while (i < s.length) {
    const c = s[i] as string;

    if (c === '\n') {
      endWord();
      tokens.push({ kind: 'op', value: ';' });
      i++;
      if (pendingHeredocs.length) consumeHeredocBodies();
      continue;
    }
    if (c === ' ' || c === '\t' || c === '\r') {
      endWord();
      i++;
      continue;
    }
    if (c === '#' && !inWord) {
      while (i < s.length && s[i] !== '\n') i++;
      continue;
    }
    if (c === '\\' && dialect === 'posix') {
      if (s[i + 1] === '\n') i += 2;
      else {
        word += s[i + 1] ?? '';
        inWord = true;
        i += 2;
      }
      continue;
    }
    if (c === "'") {
      const end = s.indexOf("'", i + 1);
      if (end < 0) throw new ShellParseError('Unterminated quote.');
      word += s.slice(i + 1, end);
      inWord = true;
      i = end + 1;
      continue;
    }
    if (c === '"') {
      inWord = true;
      i++;
      while (i < s.length && s[i] !== '"') {
        const d = s[i] as string;
        if (d === '\\' && i + 1 < s.length && '"\\$`\n'.includes(s[i + 1] as string)) {
          if (s[i + 1] !== '\n') word += s[i + 1];
          i += 2;
        } else if (d === '$' && s[i + 1] === '(') readSubstitution();
        else if (d === '`') readBacktick();
        else {
          word += d;
          i++;
        }
      }
      if (i >= s.length) throw new ShellParseError('Unterminated quote.');
      i++;
      continue;
    }
    if (c === '$' && s[i + 1] === '(') {
      readSubstitution();
      continue;
    }
    if (c === '`') {
      readBacktick();
      continue;
    }

    // Redirects, optionally with a numeric fd prefix (`2>`, `1>>`) or `&>`.
    if (c === '>' || c === '<' || (c === '&' && s[i + 1] === '>')) {
      let op = '';
      if (inWord && /^\d+$/.test(word)) {
        op = word;
        word = '';
        inWord = false;
      } else endWord();
      const rest = s.slice(i);
      const m = /^(&>>|&>|>>|>\||>&|>|<<<|<<-|<<|<&|<>|<)/.exec(rest);
      op += m?.[1] ?? c;
      i += (m?.[1] ?? c).length;
      tokens.push({ kind: 'redir', value: op });
      continue;
    }

    const control = CONTROL_OPS.find((o) => s.startsWith(o, i));
    // `{` and `}` are only control words when they stand alone.
    if (control && !((control === '{' || control === '}') && inWord)) {
      if ((control === '{' || control === '}') && !/[\s;]/.test(s[i + 1] ?? ' ')) {
        word += c;
        inWord = true;
        i++;
        continue;
      }
      endWord();
      tokens.push({ kind: 'op', value: control });
      i += control.length;
      continue;
    }

    word += c;
    inWord = true;
    i++;
  }
  endWord();
  return { tokens, substitutions };
}

function group(tokens: Token[]): SimpleCommand[] {
  const out: SimpleCommand[] = [];
  let cur: SimpleCommand = { argv: [], redirects: [] };
  const flush = () => {
    if (cur.argv.length || cur.redirects.length) out.push(cur);
    cur = { argv: [], redirects: [] };
  };
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i] as Token;
    if (t.kind === 'op') flush();
    else if (t.kind === 'redir') {
      const next = tokens[i + 1];
      if (next?.kind === 'word') {
        cur.redirects.push({ op: t.value, target: next.value });
        i++;
      } else cur.redirects.push({ op: t.value, target: '' });
    } else cur.argv.push(t.value);
  }
  flush();
  return out;
}

/** Parse a command line into simple commands, including those inside substitutions. */
export function parseShell(script: string, depth = 0, dialect: ShellDialect = 'posix'): SimpleCommand[] {
  if (depth > MAX_DEPTH) throw new ShellParseError('Command is nested too deeply to check.');
  if (script.length > MAX_LENGTH) throw new ShellParseError('Command is too long to check.');
  const { tokens, substitutions } = tokenize(script, dialect);
  const commands = group(tokens);
  for (const sub of substitutions) commands.push(...parseShell(sub, depth + 1, dialect));
  return commands;
}
