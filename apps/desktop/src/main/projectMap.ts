// The project map's store (docs/DESIGN.md §18): one folder per project under the app's data
// folder, never in the project. A git project is known by its first commit, so moving or renaming
// the folder keeps its map; a project without git by its path.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { cleanMap, type ProjectMapInfo } from '@floorlead/core';
import { Git, type GitDeps } from './git.ts';

/** Changed files kept; a prompt names fewer. */
const MAX_CHANGED = 500;
const MAP_FILE = 'PROJECT.md';
const META_FILE = 'map.json';

interface MapMeta {
  at: number;
  commit: string;
  /** The folder it was made in, for people looking around the data folder. */
  workspace: string;
}

export interface ProjectMapDeps {
  /** `<userData>/projects`. */
  dir: string;
  root: () => string | null;
  git: () => Promise<Omit<GitDeps, 'cwd'>>;
  now?: () => number;
}

export class ProjectMapStore {
  private cached: { root: string; folder: string; info: ProjectMapInfo | null } | null = null;

  constructor(private readonly deps: ProjectMapDeps) {}

  /** The map as of the last refresh, for prompts (which are built without waiting). */
  current(): ProjectMapInfo | null {
    const root = this.deps.root();
    return root && this.cached?.root === root ? this.cached.info : null;
  }

  /** Reads the map again and works out what changed since it was made. */
  async refresh(): Promise<ProjectMapInfo | null> {
    const root = this.deps.root();
    if (!root) {
      this.cached = null;
      return null;
    }
    const git = await this.repo(root);
    const folder = join(this.deps.dir, await this.key(root, git));
    let info: ProjectMapInfo | null = null;
    const meta = readMeta(folder);
    const file = join(folder, MAP_FILE);
    if (meta && existsSync(file)) {
      info = {
        text: readFileSync(file, 'utf8'),
        at: meta.at,
        commit: meta.commit,
        changed: git && meta.commit ? await changedSince(git, meta.commit) : [],
      };
    }
    this.cached = { root, folder, info };
    return info;
  }

  /** Keeps a mapper's map, as of the commit the project is at now. */
  async save(text: string): Promise<ProjectMapInfo> {
    const root = this.deps.root();
    if (!root) throw new Error('No workspace is open.');
    const git = await this.repo(root);
    const commit = git
      ? await git.run(['rev-parse', 'HEAD']).then(
          (s) => s.trim(),
          () => '',
        )
      : '';
    return this.write(root, git, cleanMap(text), commit);
  }

  /** The user's own changes to the map: what it describes stays as it was. */
  async edit(text: string): Promise<ProjectMapInfo> {
    const root = this.deps.root();
    if (!root) throw new Error('No workspace is open.');
    const git = await this.repo(root);
    const old = this.current();
    return this.write(root, git, cleanMap(text), old?.commit ?? '');
  }

  private async write(root: string, git: Git | null, text: string, commit: string): Promise<ProjectMapInfo> {
    const folder = join(this.deps.dir, await this.key(root, git));
    mkdirSync(folder, { recursive: true });
    const meta: MapMeta = { at: (this.deps.now ?? Date.now)(), commit, workspace: root };
    atomicWrite(join(folder, MAP_FILE), text.endsWith('\n') ? text : `${text}\n`);
    atomicWrite(join(folder, META_FILE), `${JSON.stringify(meta, null, 2)}\n`);
    return (await this.refresh()) as ProjectMapInfo;
  }

  private async repo(root: string): Promise<Git | null> {
    const git = new Git({ ...(await this.deps.git()), cwd: root });
    return (await git.isRepo()) ? git : null;
  }

  private async key(root: string, git: Git | null): Promise<string> {
    if (this.cached?.root === root) return this.cached.folder.slice(this.deps.dir.length + 1);
    if (git) {
      const roots = await git.run(['rev-list', '--max-parents=0', 'HEAD']).catch(() => '');
      const first = roots.split('\n').filter(Boolean).sort()[0];
      if (first) return `git-${first.slice(0, 16)}`;
    }
    return `path-${createHash('sha256').update(resolve(root).toLowerCase()).digest('hex').slice(0, 16)}`;
  }
}

function readMeta(folder: string): MapMeta | null {
  try {
    const m = JSON.parse(readFileSync(join(folder, META_FILE), 'utf8')) as Partial<MapMeta>;
    return typeof m.at === 'number'
      ? { at: m.at, commit: m.commit ?? '', workspace: m.workspace ?? '' }
      : null;
  } catch {
    return null;
  }
}

/** Files that differ from `commit` now: committed since, changed in the working tree, or new. */
async function changedSince(git: Git, commit: string): Promise<string[]> {
  try {
    const diff = await git.run(['diff', '--name-only', '-z', commit]);
    const untracked = await git.run(['ls-files', '--others', '--exclude-standard', '-z']);
    const paths = new Set([...diff.split('\0'), ...untracked.split('\0')]);
    return [...paths].filter((p) => p && !p.startsWith('.floorlead/')).slice(0, MAX_CHANGED);
  } catch {
    // The commit is gone (history was rewritten): the whole map is in doubt.
    return [`(the commit the map describes, ${commit.slice(0, 7)}, is no longer in this repository)`];
  }
}

function atomicWrite(file: string, content: string): void {
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, content, 'utf8');
  renameSync(tmp, file);
}
