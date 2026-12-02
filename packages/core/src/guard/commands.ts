// What a parsed shell command does, as far as the policy cares: does it change git state,
// and does it write files? Best effort by design (docs/DESIGN.md §8).
import { parseShell, type ShellDialect, type SimpleCommand } from './shell.ts';

/** Program name without directory and Windows extension, lowercased. */
export function programName(token: string): string {
  const base = token.split(/[\\/]/).pop() ?? token;
  return base.toLowerCase().replace(/\.(exe|cmd|bat|com|ps1)$/, '');
}

const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;

/** Programs that run the rest of their arguments as another command. */
const WRAPPERS = new Set([
  'sudo',
  'doas',
  'command',
  'builtin',
  'exec',
  'nohup',
  'time',
  'nice',
  'ionice',
  'env',
  'stdbuf',
  'timeout',
  'xargs',
  'watch',
  'caffeinate',
  'npx',
  'pnpx',
  'bunx',
  'call',
  'start',
]);

/** Wrapper options that take a value as the next token. */
const WRAPPER_VALUE_OPTS: Record<string, Set<string>> = {
  sudo: new Set(['-u', '-g', '-C', '-D', '-h', '-p', '-r', '-t', '-U']),
  nice: new Set(['-n']),
  ionice: new Set(['-c', '-n', '-p']),
  env: new Set(['-u', '-C', '-S']),
  timeout: new Set(['-s', '-k']),
  xargs: new Set(['-I', '-L', '-n', '-P', '-s', '-d', '-E', '-a']),
  watch: new Set(['-n', '-d']),
  npx: new Set(['-p', '--package']),
};

/** Strip variable assignments and wrapper programs; return the program that really runs. */
export function unwrap(argv: readonly string[]): string[] {
  const rest = [...argv];
  for (let guard = 0; guard < 16; guard++) {
    while (rest.length && ASSIGNMENT.test(rest[0] as string)) rest.shift();
    const head = rest[0];
    if (head === undefined) return rest;
    const prog = programName(head);
    if (!WRAPPERS.has(prog)) return rest;
    rest.shift();
    const valueOpts = WRAPPER_VALUE_OPTS[prog];
    while (rest.length) {
      const t = rest[0] as string;
      if (prog === 'env' && ASSIGNMENT.test(t)) rest.shift();
      else if (t === '--') {
        rest.shift();
        break;
      } else if (t.startsWith('-') || (prog === 'start' && t.startsWith('/'))) {
        rest.shift();
        if (valueOpts?.has(t)) rest.shift();
      } else break;
    }
    // `timeout 10 cmd`, `watch 2 cmd`: a leading duration is not the program.
    if ((prog === 'timeout' || prog === 'watch') && rest[0] && /^\d+(\.\d+)?[smhd]?$/.test(rest[0])) {
      rest.shift();
    }
  }
  return rest;
}

const POSIX_SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh', 'fish', 'ash']);
const POWERSHELLS = new Set(['pwsh', 'powershell']);

/** If the command runs another shell with an inline script, that script. */
export function innerScript(argv: readonly string[]): string | null {
  const [head, ...args] = argv;
  if (head === undefined) return null;
  const prog = programName(head);

  if (POSIX_SHELLS.has(prog)) {
    const at = args.findIndex((a) => /^-[a-zA-Z]*c[a-zA-Z]*$/.test(a));
    if (at < 0) return null;
    return args.slice(at + 1).find((a) => !a.startsWith('-')) ?? '';
  }
  if (POWERSHELLS.has(prog)) {
    const at = args.findIndex((a) => /^-(c|command)$/i.test(a));
    if (at < 0) return null;
    return args.slice(at + 1).join(' ');
  }
  if (prog === 'cmd') {
    const at = args.findIndex((a) => /^\/[ck]$/i.test(a));
    if (at < 0) return null;
    return args.slice(at + 1).join(' ');
  }
  if (prog === 'eval' || prog === 'invoke-expression' || prog === 'iex') return args.join(' ');
  return null;
}

/** Every simple command a script runs, with wrappers removed and nested shells expanded. */
export function expandCommands(script: string, depth = 0, dialect: ShellDialect = 'posix'): SimpleCommand[] {
  const out: SimpleCommand[] = [];
  for (const cmd of parseShell(script, depth, dialect)) {
    const argv = unwrap(cmd.argv);
    out.push({ argv, redirects: cmd.redirects });
    const inner = innerScript(argv);
    if (inner === null) continue;
    // PowerShell and cmd keep backslashes (Windows paths); sh-family shells escape with them.
    const prog = programName(argv[0] ?? '');
    const innerDialect: ShellDialect = POSIX_SHELLS.has(prog)
      ? 'posix'
      : POWERSHELLS.has(prog) || prog === 'cmd'
        ? 'powershell'
        : dialect;
    out.push(...expandCommands(inner, depth + 1, innerDialect));
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// git

/** Global git options that take the next token as their value. */
const GIT_VALUE_OPTS = new Set([
  '-C',
  '-c',
  '--git-dir',
  '--work-tree',
  '--namespace',
  '--config-env',
  '--super-prefix',
]);

export function gitSubcommand(argv: readonly string[]): { sub: string; args: string[] } | null {
  const [head, ...rest] = argv;
  if (head === undefined || programName(head) !== 'git') return null;
  let i = 0;
  while (i < rest.length) {
    const t = rest[i] as string;
    if (GIT_VALUE_OPTS.has(t)) i += 2;
    else if (t.startsWith('-')) i += 1;
    else break;
  }
  const sub = rest[i];
  return sub === undefined ? null : { sub, args: rest.slice(i + 1) };
}

const hasAny = (args: readonly string[], flags: readonly string[]) =>
  args.some((a) => flags.some((f) => a === f || a.startsWith(`${f}=`)));
const positionals = (args: readonly string[]) => args.filter((a) => !a.startsWith('-'));

type GitRule = 'deny' | ((args: string[]) => boolean);

/** Subcommands that change history, refs, the index, the working tree or remotes. */
const GIT_RULES: Record<string, GitRule> = {
  add: 'deny',
  am: 'deny',
  apply: (a) => !hasAny(a, ['--check', '--stat', '--numstat', '--summary']),
  bisect: 'deny',
  branch: (a) =>
    hasAny(a, [
      '-d',
      '-D',
      '-m',
      '-M',
      '-c',
      '-C',
      '-f',
      '--delete',
      '--move',
      '--copy',
      '--force',
      '-u',
      '--set-upstream-to',
      '--unset-upstream',
      '--edit-description',
    ]) ||
    (positionals(a).length > 0 &&
      !hasAny(a, ['-l', '--list', '--contains', '--no-contains', '--merged', '--no-merged', '--points-at'])),
  checkout: 'deny',
  'cherry-pick': 'deny',
  clean: 'deny',
  clone: 'deny',
  commit: 'deny',
  config: (a) =>
    !hasAny(a, [
      '--get',
      '--get-all',
      '--get-regexp',
      '--get-urlmatch',
      '-l',
      '--list',
      '--show-origin',
      '--show-scope',
    ]) &&
    !['get', 'list'].includes(a[0] ?? '') &&
    positionals(a).length !== 1,
  fetch: 'deny',
  'filter-branch': 'deny',
  'filter-repo': 'deny',
  gc: 'deny',
  init: 'deny',
  maintenance: 'deny',
  merge: 'deny',
  mv: 'deny',
  notes: (a) => !['list', 'show', undefined].includes(a[0]),
  prune: 'deny',
  pull: 'deny',
  push: 'deny',
  rebase: 'deny',
  reflog: (a) => ['expire', 'delete'].includes(a[0] ?? ''),
  remote: (a) =>
    ['add', 'remove', 'rm', 'rename', 'set-url', 'set-head', 'set-branches', 'prune', 'update'].includes(
      a[0] ?? '',
    ),
  repack: 'deny',
  replace: 'deny',
  reset: 'deny',
  restore: 'deny',
  revert: 'deny',
  rm: 'deny',
  'sparse-checkout': (a) => a[0] !== 'list',
  stash: (a) => !['list', 'show'].includes(a[0] ?? ''),
  submodule: (a) => !['status', 'summary', 'foreach'].includes(a[0] ?? 'status'),
  switch: 'deny',
  'symbolic-ref': (a) => positionals(a).length > 1 || hasAny(a, ['-d', '--delete']),
  tag: (a) =>
    hasAny(a, ['-d', '--delete', '-f', '--force', '-a', '-s', '-m']) ||
    (positionals(a).length > 0 && !hasAny(a, ['-l', '--list', '--contains', '--points-at'])),
  'update-index': 'deny',
  'update-ref': 'deny',
  worktree: (a) => a[0] !== 'list',
};

/** Why a command must not run because it changes git state, or null if it may. */
export function gitWriteReason(argv: readonly string[]): string | null {
  const git = gitSubcommand(argv);
  if (!git) return null;
  const rule = GIT_RULES[git.sub];
  if (!rule) return null;
  const denied = rule === 'deny' || rule(git.args);
  return denied ? `git ${git.sub}` : null;
}

// ---------------------------------------------------------------------------------------------
// file writes

const NULL_TARGETS = new Set(['/dev/null', 'nul', '$null', '/dev/stdout', '/dev/stderr']);

const WRITE_PROGRAMS = new Set([
  'rm',
  'rmdir',
  'unlink',
  'mv',
  'cp',
  'touch',
  'mkdir',
  'tee',
  'truncate',
  'ln',
  'chmod',
  'chown',
  'chgrp',
  'dd',
  'install',
  'patch',
  'unzip',
  'rsync',
  'shred',
  'mktemp',
  // Windows cmd
  'del',
  'erase',
  'rd',
  'md',
  'copy',
  'xcopy',
  'robocopy',
  'move',
  'ren',
  'rename',
  'attrib',
  // PowerShell cmdlets and aliases
  'set-content',
  'add-content',
  'clear-content',
  'out-file',
  'new-item',
  'remove-item',
  'move-item',
  'copy-item',
  'rename-item',
  'set-item',
  'export-csv',
  'export-clixml',
  'expand-archive',
  'compress-archive',
  'sc',
  'ac',
  'clc',
  'ni',
  'ri',
  'mi',
  'cpi',
  'rni',
  'si',
  'cp',
  'mv',
  'rm',
]);

const PACKAGE_MANAGERS: Record<string, readonly string[]> = {
  npm: [
    'install',
    'i',
    'ci',
    'add',
    'uninstall',
    'remove',
    'rm',
    'update',
    'up',
    'upgrade',
    'link',
    'prune',
    'dedupe',
    'init',
    'version',
    'publish',
    'pkg',
  ],
  pnpm: [
    'install',
    'i',
    'add',
    'remove',
    'rm',
    'uninstall',
    'update',
    'up',
    'upgrade',
    'link',
    'prune',
    'dedupe',
    'init',
    'import',
    'publish',
  ],
  yarn: ['install', 'add', 'remove', 'upgrade', 'up', 'link', 'init', 'import', 'publish', 'dedupe'],
  bun: ['install', 'i', 'add', 'remove', 'rm', 'update', 'link', 'init', 'create', 'publish'],
  pip: ['install', 'uninstall', 'download'],
  pip3: ['install', 'uninstall', 'download'],
  uv: ['add', 'remove', 'sync', 'lock', 'init', 'venv', 'pip'],
  poetry: ['add', 'remove', 'install', 'update', 'lock', 'init', 'new'],
  cargo: ['add', 'remove', 'install', 'update', 'new', 'init', 'fix'],
  go: ['get', 'install', 'mod'],
  dotnet: ['add', 'remove', 'new', 'restore'],
};

/** Programs whose `-o`/`-O`/`--output` flag writes a file. */
const DOWNLOADERS = new Set(['curl', 'wget', 'invoke-webrequest', 'iwr']);

/** Formatters and fixers that always rewrite files. */
const ALWAYS_REWRITE = new Set(['black', 'isort', 'rustfmt', 'autopep8', 'yapf']);
/** Formatters and fixers that rewrite files with one of these flags. */
const REWRITE_FLAGS: Record<string, readonly string[]> = {
  prettier: ['--write', '-w'],
  eslint: ['--fix'],
  biome: ['--write', '--fix', '--apply'],
  stylelint: ['--fix'],
  gofmt: ['-w'],
  goimports: ['-w'],
  ruff: ['--fix', 'format'],
  'clang-format': ['-i'],
  cargo: ['fmt', 'fix'],
  dotnet: ['format'],
};

/**
 * Why a command reaches outside the project (installs packages, downloads), or null. Workers may
 * change files, but these need the user's approval.
 */
export function outsideReason(cmd: SimpleCommand): string | null {
  const [head, ...args] = cmd.argv;
  if (head === undefined) return null;
  const prog = programName(head);
  if (DOWNLOADERS.has(prog)) return `${prog} downloads from the network`;
  const pmSubs = PACKAGE_MANAGERS[prog];
  const sub = args.find((a) => !a.startsWith('-'));
  if (pmSubs && sub && pmSubs.includes(sub) && !projectOnlyDotnet(prog, sub, args)) {
    return `${prog} ${sub} changes installed packages`;
  }
  return null;
}

/**
 * dotnet subcommands that only change the project: `dotnet new sln` (but not `new install`), and
 * `dotnet add/remove … reference` (but not `… package`).
 */
function projectOnlyDotnet(prog: string, sub: string, args: readonly string[]): boolean {
  if (prog !== 'dotnet') return false;
  if (sub === 'new') return !args.some((a) => /^(install|uninstall|update)$/.test(a));
  if (sub === 'add' || sub === 'remove') return !args.includes('package');
  return false;
}

/**
 * The paths a file-writing command may change: its output redirects and, for a command that
 * writes files, every argument that is not an option. Over-inclusive by design: an argument that
 * is not a path (a sed script, a message) resolves inside the workspace and does no harm.
 */
export function writeTargets(cmd: SimpleCommand): string[] {
  const out: string[] = [];
  for (const r of cmd.redirects) {
    const fdDup = /&$/.test(r.op) && /^(\d+|-)$/.test(r.target);
    if (/>/.test(r.op) && !fdDup && !NULL_TARGETS.has(r.target.toLowerCase())) out.push(r.target);
  }
  const withoutRedirects = { argv: cmd.argv, redirects: [] };
  if (fileWriteReason(withoutRedirects)) {
    for (const a of cmd.argv.slice(1)) {
      if (!a.startsWith('-') && !(a.startsWith('/') && /^\/[a-z?]$/i.test(a)))
        out.push(a.replace(/^[^=]+=/, (m) => (m.includes('/') ? m : '')));
    }
  }
  return out.filter(Boolean);
}

/** Where a `cd`-like command moves to, or null when it is not one. */
export function changedDirectory(cmd: SimpleCommand): string | null {
  const [head, ...args] = cmd.argv;
  if (head === undefined) return null;
  const prog = programName(head);
  if (!['cd', 'pushd', 'chdir', 'set-location', 'sl'].includes(prog)) return null;
  return args.find((a) => !a.startsWith('-') && !/^\/d$/i.test(a)) ?? '~';
}

/** Why a command writes files, or null if it does not appear to. */
export function fileWriteReason(cmd: SimpleCommand): string | null {
  for (const r of cmd.redirects) {
    const fdDup = /&$/.test(r.op) && /^(\d+|-)$/.test(r.target);
    if (/>/.test(r.op) && !fdDup && !NULL_TARGETS.has(r.target.toLowerCase())) {
      return `writes to ${r.target || 'a file'}`;
    }
  }

  const [head, ...args] = cmd.argv;
  if (head === undefined) return null;
  const prog = programName(head);

  if (WRITE_PROGRAMS.has(prog)) return `${prog} changes files`;
  if (ALWAYS_REWRITE.has(prog)) return `${prog} rewrites files`;
  const rewrite = REWRITE_FLAGS[prog]?.find((f) => args.includes(f));
  if (rewrite) return `${prog} ${rewrite} rewrites files`;
  if (
    (prog === 'sed' || prog === 'gsed') &&
    args.some((a) => /^-[a-zA-Z]*i/.test(a) || a.startsWith('--in-place'))
  ) {
    return `${prog} -i edits files in place`;
  }
  if (prog === 'perl' && args.some((a) => /^-[a-zA-Z]*i/.test(a))) return 'perl -i edits files in place';
  if ((prog === 'awk' || prog === 'gawk') && args.some((a, i) => a === '-i' && args[i + 1] === 'inplace')) {
    return `${prog} -i inplace edits files`;
  }
  if (prog === 'tar') {
    // The mode is the first argument (`xzf`, `-xzf`) or a long option anywhere.
    const mode = args[0] ?? '';
    const writes =
      (/^-?[a-zA-Z]+$/.test(mode) && !mode.startsWith('--') && /[xcru]/.test(mode)) ||
      args.some((a) => /^--(extract|get|create|append|update|delete)$/.test(a));
    if (writes) return 'tar writes files';
  }
  if (
    DOWNLOADERS.has(prog) &&
    args.some(
      (a) => /^(-o|-O|--output|--output-document|-OutFile)$/i.test(a) || /^--output(-document)?=/.test(a),
    )
  ) {
    return `${prog} downloads into a file`;
  }
  const pmSubs = PACKAGE_MANAGERS[prog];
  const sub = args.find((a) => !a.startsWith('-'));
  if (pmSubs && sub && pmSubs.includes(sub)) return `${prog} ${sub} changes files`;
  return null;
}

const COPY_PROGRAMS = new Set(['cp', 'copy', 'copy-item', 'cpi', 'xcopy', 'robocopy', 'rsync']);

/**
 * The arguments a copy command only reads: everything but its destination (the last path, or the
 * one after `-t` / `--target-directory`). Empty for other commands.
 */
export function copySources(cmd: SimpleCommand): string[] {
  const [head, ...args] = cmd.argv;
  if (head === undefined || !COPY_PROGRAMS.has(programName(head))) return [];
  let target: string | null = null;
  const paths: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i] as string;
    if (a === '-t' || a === '--target-directory') target = args[++i] ?? null;
    else if (a.startsWith('--target-directory=')) target = a.slice('--target-directory='.length);
    else if (!a.startsWith('-')) paths.push(a);
  }
  return target !== null ? paths : paths.slice(0, -1);
}
