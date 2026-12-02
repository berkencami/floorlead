import { describe, expect, it } from 'vitest';
import { parseShell, ShellParseError } from '../src/guard/shell.ts';

const argvs = (s: string) => parseShell(s).map((c) => c.argv);

describe('parseShell', () => {
  it('splits on separators, pipes and newlines', () => {
    expect(argvs('a 1 && b 2 || c; d | e & f\ng')).toEqual([
      ['a', '1'],
      ['b', '2'],
      ['c'],
      ['d'],
      ['e'],
      ['f'],
      ['g'],
    ]);
  });

  it('handles quotes and escapes', () => {
    expect(argvs(`echo 'a b' "c \\"d\\" $x" e\\ f`)).toEqual([['echo', 'a b', 'c "d" $x', 'e f']]);
  });

  it('keeps operators inside quotes as text', () => {
    expect(argvs(`echo "a && git commit" 'b; c'`)).toEqual([['echo', 'a && git commit', 'b; c']]);
  });

  it('collects $(...) and backtick substitutions as commands', () => {
    expect(argvs('echo $(git commit -m x) `rm -rf y`')).toEqual([
      ['echo', '$(…)', '`…`'],
      ['git', 'commit', '-m', 'x'],
      ['rm', '-rf', 'y'],
    ]);
  });

  it('finds substitutions inside double quotes, not single quotes', () => {
    expect(argvs(`echo "$(git push)" '$(git push)'`)).toEqual([
      ['echo', '$(…)', '$(git push)'],
      ['git', 'push'],
    ]);
  });

  it('records redirects with fd prefixes and dups', () => {
    const [cmd] = parseShell('make build > out.log 2>&1 >> all.log &> both 2>/dev/null');
    expect(cmd?.argv).toEqual(['make', 'build']);
    expect(cmd?.redirects).toEqual([
      { op: '>', target: 'out.log' },
      { op: '2>&', target: '1' },
      { op: '>>', target: 'all.log' },
      { op: '&>', target: 'both' },
      { op: '2>', target: '/dev/null' },
    ]);
  });

  it('skips heredoc bodies', () => {
    const s = "cat <<EOF > notes.md\ngit commit -m 'not a command'\nEOF\necho done";
    expect(argvs(s)).toEqual([['cat'], ['echo', 'done']]);
    expect(parseShell(s)[0]?.redirects).toContainEqual({ op: '>', target: 'notes.md' });
  });

  it('skips heredoc bodies with quoted and tab-stripped delimiters', () => {
    expect(argvs("cat <<'EOF'\nrm -rf /\nEOF\nls")).toEqual([['cat'], ['ls']]);
    expect(argvs('cat <<-END\n\trm x\n\tEND\nls')).toEqual([['cat'], ['ls']]);
  });

  it('ignores comments', () => {
    expect(argvs('ls # git push')).toEqual([['ls']]);
  });

  it('treats braces and subshells as grouping', () => {
    expect(argvs('{ git status; } && (cd x && ls)')).toEqual([['git', 'status'], ['cd', 'x'], ['ls']]);
    expect(argvs('echo ${HOME}')).toEqual([['echo', '${HOME}']]);
  });

  it('handles Windows paths and CRLF', () => {
    expect(argvs('"C:\\Program Files\\Git\\bin\\git.exe" status\r\ndir')).toEqual([
      ['C:\\Program Files\\Git\\bin\\git.exe', 'status'],
      ['dir'],
    ]);
  });

  it('rejects what it cannot check', () => {
    expect(() => parseShell(`echo 'unterminated`)).toThrow(ShellParseError);
    expect(() => parseShell('echo $(ls')).toThrow(ShellParseError);
    expect(() => parseShell('$('.repeat(10) + 'x' + ')'.repeat(10))).toThrow(/nested/);
  });
});
