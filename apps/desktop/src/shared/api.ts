// The API the preload script exposes to the renderer as `window.floorlead`.
// Keep it small and typed; the main process validates everything it receives.

export interface AppInfo {
  name: string;
  version: string;
  os: 'windows' | 'macos' | 'linux';
}

export type BriefKind = 'spec' | 'reference' | 'assets';

/** A file or folder the user attached for the work (see @floorlead/core brief.ts). */
export interface BriefItem {
  id: string;
  kind: BriefKind;
  /** Where its copy is, relative to the workspace. */
  path: string;
  name: string;
  note: string;
  /** Whether agents use it. */
  active: boolean;
  addedAt: number;
  bytes: number;
  pages?: number | undefined;
  text?: string | undefined;
  width?: number | undefined;
  height?: number | undefined;
  files?: number | undefined;
  listing?: string | undefined;
}

export interface WorkspaceInfo {
  path: string;
  name: string;
  isGitRepo: boolean;
}

export type ManagerState =
  | { status: 'stopped' }
  | { status: 'starting' }
  | { status: 'running'; activity: 'working' | 'waiting' }
  | { status: 'exited'; exitCode: number | null }
  | { status: 'error'; message: string };

export interface ActivityItem {
  id: number;
  at: number;
  agentId: string;
  kind:
    | 'denied'
    | 'tool'
    | 'prompt'
    | 'turn_end'
    | 'notification'
    | 'session'
    | 'hired'
    | 'task'
    | 'report'
    | 'dismissed'
    | 'approval'
    | 'commit'
    | 'run'
    | 'limit'
    | 'breaker'
    | 'note';
  text: string;
  detail?: string;
}

export interface WorkerInfo {
  id: string;
  role: string;
  cli: string;
  model: string;
  status: 'idle' | 'working' | 'stopped';
  /** The task it works on, or worked on last. */
  task?: string;
  /** The plan task that is (T3), when the manager said so: the board follows it. */
  taskId?: string;
  /** The latest thing it said while working. */
  lastText?: string;
  /** Its latest final report. */
  report?: { ok: boolean; text: string; at: number };
  costUsd: number;
  /** Tokens it used so far: input, output and cache reads/writes together. */
  tokens: number;
  /** Files it changed in its last task (as Floorlead saw them). */
  filesChanged?: number;
  tasksDone: number;
}

/** One usage window of the user's account; `utilization` is 0..1, `resetsAt` epoch ms. */
export interface UsageWindow {
  utilization: number;
  resetsAt: number;
}

/** One provider's usage (Claude, Gemini, …) as its CLI last reported it. Shared by every open office. */
export interface AccountUsage {
  /** `allowed`, `allowed_warning` or `rejected`. */
  status: string;
  fiveHour?: UsageWindow;
  weekly?: UsageWindow;
  /** Set while the account is at its limit: work resumes after this time (epoch ms). */
  limitedUntil?: number;
  at: number;
}

export interface RunForYou {
  at: number;
  agentId: string;
  what: string;
  why: string;
}

export interface RunCommit {
  at: number;
  hash: string;
  header: string;
}

/** An autonomous run (docs/DESIGN.md §16). */
export interface RunInfo {
  goal: string;
  plan: string;
  startedAt: number;
  /** When the time box ends (epoch ms). */
  endsAt: number;
  /** The run's own branch; empty when the folder is not a git repository. */
  branch: string;
  baseBranch: string;
  status: 'running' | 'paused' | 'finishing' | 'done' | 'stopped' | 'tripped' | 'interrupted';
  /** Why it paused or ended, in plain words. */
  reason?: string;
  /** While paused for the account limit: when it resumes (epoch ms). */
  resumesAt?: number;
  endedAt?: number;
  commits: RunCommit[];
  /** Files the workers changed (workspace-relative), as the hooks saw them. */
  files: string[];
  forYou: RunForYou[];
  /** Worker reports that did not finish, in a row (a breaker trips at a limit). */
  failuresInRow: number;
  tasksDone: number;
  tasksFailed: number;
  tokens: number;
  /** The manager's closing summary. */
  summary?: string;
  /** The user closed the report card; it opens again from the HUD until the next run. */
  reportClosed?: boolean;
}

/** A run that starts by itself at a set time (see @floorlead/core schedule.ts). */
export interface ScheduledRunSetting {
  id: string;
  workspace: string;
  goal: string;
  /** "HH:MM", local time. */
  time: string;
  /** 0 = Sunday … 6 = Saturday. */
  days: number[];
  hours: number;
  enabled: boolean;
}

/** The settings file's shape, as `@floorlead/core` defines it (kept loose here for the renderer). */
export interface AppSettings {
  manager: { cli: string; model: string };
  roles: Record<string, { cli: string; model: string }>;
  fallback: string[];
  limits: {
    maxWorkers: number;
    hiring: 'auto' | 'ask';
    modelOverride: 'forbidden' | 'ask' | 'allowed';
    dailyBudgetUsd: number | null;
    workerTokenCap: number | null;
  };
  git: {
    commit: 'never' | 'ask' | 'auto';
    push: 'never' | 'ask' | 'auto';
    protectedBranches: string[];
    openPr: 'never' | 'ask';
    commitGranularity: 'task' | 'wave' | 'plan';
  };
  runs: {
    fiveHourHeadroom: number;
    weeklyHeadroom: number;
    maxFailuresInRow: number;
    noProgressMinutes: number;
    graceMinutes: number;
  };
  tokens: {
    wholeReadLimitKb: number;
    maxTurnsPerTask: number;
    stallReads: number;
    workerSubagentModel: string;
  };
  schedules: ScheduledRunSetting[];
  [key: string]: unknown;
}

/** One program Floorlead uses, and whether this computer has it. */
export interface ToolCheck {
  name: string;
  label: string;
  purpose: string;
  required: boolean;
  /** Floorlead can use it (an adapter exists). */
  supported: boolean;
  path: string | null;
  version: string | null;
}

export interface SettingsView {
  settings: AppSettings;
  /** Why the saved file could not be used (defaults are shown instead). */
  error?: string;
  /** Where the settings file is. */
  path: string;
  /** The agent CLIs Floorlead has adapters for. */
  clis: string[];
}

/** A plan the manager put forward for a run. */
export interface RunProposal {
  goal: string;
  plan: string;
  at: number;
}

export interface StartRunRequest {
  goal: string;
  plan: string;
  /** Length of the time box in minutes. */
  minutes: number;
}

export interface ApprovalRequest {
  id: string;
  agentId: string;
  /** What is asked: a risky tool call, hiring, a non-default CLI, or a commit. */
  kind?: 'tool' | 'hire' | 'cli' | 'commit' | 'push';
  title: string;
  detail?: string;
  at: number;
}

/** One office: a workspace with its manager, workers, approvals and activity. */
export interface Snapshot {
  id: string;
  workspace: WorkspaceInfo | null;
  manager: ManagerState;
  managerCli: string;
  workers: WorkerInfo[];
  approvals: ApprovalRequest[];
  activity: ActivityItem[];
  /** The current or last autonomous run of this workspace. */
  run: RunInfo | null;
  /** A plan the manager proposed, waiting for the user to start it as a run. */
  proposal: RunProposal | null;
  /** Tokens the manager used in this office (all its sessions), from its transcript. */
  managerTokens: number;
  /** The project's notes (.floorlead/memory.md): what the manager and the user learned. */
  notes: string[];
  /** What the user attached for the work (.floorlead/brief/). */
  brief: BriefItem[];
  /** The plan's tasks and how far each is (the proposed plan, or the run's). */
  board: TaskBoard | null;
  /** The project map (docs/DESIGN.md §18); absent when the office keeps none. */
  projectMap?: ProjectMapSummary;
}

export interface ProjectMapSummary {
  exists: boolean;
  /** A mapper is making or updating it now. */
  mapping: boolean;
  at?: number;
  commit?: string;
  /** Files changed since it was made. */
  changed: number;
  lines: number;
}

export type TaskStatus = 'todo' | 'doing' | 'done' | 'stuck';

export interface BoardTask {
  id: string;
  role: string;
  title: string;
  wave: number;
  status: TaskStatus;
  /** Who works on it, or worked on it last. */
  worker?: string;
  /** The brief items it works from. */
  brief?: string[];
}

export interface TaskBoard {
  goal: string;
  tasks: BoardTask[];
}

/** Every open office, in tab order, and the one on screen. */
export interface AppSnapshot {
  offices: Snapshot[];
  activeId: string | null;
  /** Usage per provider (CLI id), for the providers heard from so far. */
  usage: Record<string, AccountUsage>;
}

export type Unsubscribe = () => void;

/** Calls that act on one office take its id first. */
export interface FloorleadApi {
  appInfo(): Promise<AppInfo>;
  snapshot(): Promise<AppSnapshot>;
  onSnapshot(cb: (s: AppSnapshot) => void): Unsubscribe;

  /** Asks for a folder and opens its office (or switches to it if it is open). Returns its id. */
  openWorkspace(): Promise<string | null>;
  /** Stops the office's manager and workers and closes it. */
  closeWorkspace(officeId: string): Promise<void>;
  selectOffice(officeId: string): void;

  startManager(officeId: string): Promise<void>;
  stopManager(officeId: string): Promise<void>;
  /** Everything the manager's terminal printed so far (bounded), to restore the view. */
  managerBuffer(officeId: string): Promise<string>;
  onManagerData(cb: (officeId: string, data: string) => void): Unsubscribe;
  managerInput(officeId: string, data: string): void;
  managerResize(officeId: string, cols: number, rows: number): void;

  answerApproval(officeId: string, id: string, approved: boolean): void;

  /** Changed files in the office's working tree (porcelain status, repo-relative paths). */
  listChanges(officeId: string): Promise<Array<{ path: string; status: string }>>;
  /** The diff of one changed file. */
  fileDiff(officeId: string, path: string): Promise<string>;
  /** Throws away the changes to one file; resolves to an error message, or null. */
  revertFile(officeId: string, path: string): Promise<string | null>;
  /** Puts a folder under git (init, .gitignore, first commit); resolves to an error, or null. */
  initGit(officeId: string): Promise<string | null>;

  /** Which agent CLIs, git and gh this computer has. */
  checkSetup(): Promise<ToolCheck[]>;

  /** The app settings (docs/DESIGN.md §6); `error` when the file on disk was invalid. */
  getSettings(): Promise<SettingsView>;
  /** Validates and saves; resolves to an error message, or null. New agents use the new settings. */
  saveSettings(settings: AppSettings): Promise<string | null>;

  /**
   * Starts the manager's proposed plan as an autonomous run, for at most `minutes`; resolves to an
   * error message, or null when it started.
   */
  acceptProposal(officeId: string, minutes: number): Promise<string | null>;
  /** Sends the plan back to the manager with the user's note. */
  declineProposal(officeId: string, note: string): void;
  stopRun(officeId: string): Promise<void>;
  /** Picks up an interrupted run (after a restart) with a new manager session. */
  resumeRun(officeId: string): Promise<string | null>;
  /** Hides the report of a finished run. */
  closeRunReport(officeId: string): void;
  /** Shows the last run's report again. */
  reopenRunReport(officeId: string): void;

  /** Adds a note to the project's notes. */
  addNote(officeId: string, note: string): void;
  /** Removes the note at `index` of the snapshot's `notes`. */
  removeNote(officeId: string, index: number): void;

  /** The project map's text, or null when there is none. */
  mapText(officeId: string): Promise<string | null>;
  /** Has a mapper make or update the map; resolves to an error message, or null. */
  startMap(officeId: string): Promise<string | null>;
  /** Saves the user's changes to the map; resolves to an error message, or null. */
  saveMap(officeId: string, text: string): Promise<string | null>;

  /** Attaches files or folders to the brief; resolves to an error message, or null. */
  addBrief(officeId: string, paths: string[], kind?: BriefKind): Promise<string | null>;
  /** Opens a file picker and attaches what the user picks; resolves to an error message, or null. */
  pickBrief(officeId: string, kind: BriefKind): Promise<string | null>;
  updateBrief(
    officeId: string,
    id: string,
    change: { note?: string; active?: boolean; kind?: BriefKind },
  ): Promise<string | null>;
  removeBrief(officeId: string, id: string): void;
  /** A small picture of a reference image, as a data URL, or null. */
  briefThumb(officeId: string, id: string): Promise<string | null>;
  /** The path of a file dropped on the window. */
  pathForFile(file: File): string;

  clipboardRead(): Promise<string>;
  clipboardWrite(text: string): void;
}

export const IPC = {
  appInfo: 'app:info',
  snapshot: 'state:snapshot',
  snapshotChanged: 'state:changed',
  openWorkspace: 'workspace:open',
  closeWorkspace: 'workspace:close',
  selectOffice: 'office:select',
  managerStart: 'manager:start',
  managerStop: 'manager:stop',
  managerBuffer: 'manager:buffer',
  managerData: 'manager:data',
  managerInput: 'manager:input',
  managerResize: 'manager:resize',
  approvalAnswer: 'approval:answer',
  changesList: 'changes:list',
  changesDiff: 'changes:diff',
  changesRevert: 'changes:revert',
  gitInit: 'git:init',
  setupCheck: 'setup:check',
  settingsGet: 'settings:get',
  settingsSave: 'settings:save',
  proposalAccept: 'proposal:accept',
  proposalDecline: 'proposal:decline',
  runStop: 'run:stop',
  runResume: 'run:resume',
  runCloseReport: 'run:close-report',
  runReopenReport: 'run:reopen-report',
  noteAdd: 'note:add',
  noteRemove: 'note:remove',
  mapText: 'map:text',
  mapStart: 'map:start',
  mapSave: 'map:save',
  briefAdd: 'brief:add',
  briefPick: 'brief:pick',
  briefUpdate: 'brief:update',
  briefRemove: 'brief:remove',
  briefThumb: 'brief:thumb',
  clipboardRead: 'clipboard:read',
  clipboardWrite: 'clipboard:write',
} as const;
