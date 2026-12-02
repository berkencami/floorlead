import { describe, expect, it } from 'vitest';
import { decideToolUse, wastefulReadReason, type FileInfo, type ReadGuard } from '../src/index.ts';

const files: Record<string, FileInfo> = {
  'docs/BIG.md': { bytes: 400_000, lines: 9000, headings: ['Intro', 'API', 'FAQ'] },
  'src/small.ts': { bytes: 2_000, lines: 80, headings: [] },
};
const guard: ReadGuard = { maxWholeReadBytes: 96 * 1024, info: (p) => files[p] ?? null };
const read = (input: Record<string, unknown>) => wastefulReadReason('Read', input, guard);

describe('wasteful reads', () => {
  it('refuses a whole read of a large file and points at its sections', () => {
    expect(read({ file_path: 'docs/BIG.md' })).toMatch(
      /9000 lines, 391 KB[\s\S]*offset and limit[\s\S]*Intro \| API \| FAQ/,
    );
    expect(read({ file_path: 'docs/BIG.md', offset: 100, limit: 200 })).toBeNull();
    expect(read({ file_path: 'src/small.ts' })).toBeNull();
    expect(read({ file_path: 'unknown.ts' })).toBeNull();
  });

  it('refuses lock files and bundles read whole, but not in ranges', () => {
    expect(read({ file_path: 'pnpm-lock.yaml' })).toMatch(/lock file/);
    expect(read({ file_path: 'public/app.min.js' })).toMatch(/generated bundle/);
    expect(read({ file_path: 'dist/app.js.map' })).toMatch(/generated bundle/);
    expect(read({ file_path: 'pnpm-lock.yaml', limit: 50 })).toBeNull();
  });

  it('refuses searches through dependency and build folders, not single files in them', () => {
    expect(wastefulReadReason('Grep', { pattern: 'x', path: 'node_modules' })).toMatch(
      /generated or installed/,
    );
    expect(wastefulReadReason('Glob', { pattern: '**/*.js', path: 'apps/web/.next' })).not.toBeNull();
    expect(wastefulReadReason('LS', { path: 'C:\\proj\\dist' })).not.toBeNull();
    expect(wastefulReadReason('Grep', { pattern: 'x', path: 'src' })).toBeNull();
    expect(wastefulReadReason('Grep', { pattern: 'x' })).toBeNull();
    expect(read({ file_path: 'node_modules/zod/package.json' })).toBeNull();
    expect(wastefulReadReason('Grep', { pattern: 'x', path: 'src/distance' })).toBeNull();
  });

  it('knows Gemini CLI tool and field names', () => {
    expect(wastefulReadReason('read_file', { file_path: 'docs/BIG.md' }, guard)).toMatch(/large/);
    expect(
      wastefulReadReason('read_file', { file_path: 'docs/BIG.md', start_line: 1, end_line: 80 }, guard),
    ).toBeNull();
    expect(wastefulReadReason('grep_search', { pattern: 'x', dir_path: 'node_modules' })).not.toBeNull();
    expect(wastefulReadReason('list_directory', { dir_path: 'dist' })).not.toBeNull();
  });

  it('applies to the manager and to workers through decideToolUse', () => {
    const call = { name: 'Read', class: 'read' as const, input: { file_path: 'docs/BIG.md' } };
    expect(decideToolUse({ kind: 'manager', reads: guard }, call)).toMatchObject({ action: 'deny' });
    expect(
      decideToolUse({ kind: 'worker', isInsideWorkspace: () => true, reads: guard }, call),
    ).toMatchObject({ action: 'deny' });
    expect(decideToolUse({ kind: 'manager' }, call)).toEqual({ action: 'allow' });
  });
});
