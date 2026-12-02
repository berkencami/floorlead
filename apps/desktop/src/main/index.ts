import { randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { PRODUCT_NAME, type BriefKind } from '@floorlead/core';
import shimSource from '@floorlead/hook-shim/hook-shim.cjs?raw';
import bridgeSource from '@floorlead/hook-shim/mcp-bridge.cjs?raw';
import { currentOs, hookLauncher, ipcEndpoint } from '@floorlead/platform';
import { listenJsonLines, type JsonLineServer } from '@floorlead/transport';
import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  ipcMain,
  nativeImage,
  Notification,
  powerSaveBlocker,
  shell,
} from 'electron';
import { adapterIds } from '@floorlead/adapters';
import { IPC, type AppInfo, type SettingsView } from '../shared/api.ts';
import { GitError } from './git.ts';
import { HookRouter } from './hookRouter.ts';
import { Offices } from './offices.ts';
import { RunError } from './run.ts';
import { checkSetup } from './setupCheck.ts';
import { agentBaseEnv } from './environment.ts';
import { UsageMonitor } from './usage.ts';
import { Store } from './store.ts';

// One data folder named after the product, in dev and in packaged builds.
app.setName(PRODUCT_NAME);
app.setPath('userData', join(app.getPath('appData'), PRODUCT_NAME));

let mainWindow: BrowserWindow | null = null;
let hookServer: JsonLineServer | null = null;

function createWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 900,
    minHeight: 600,
    title: PRODUCT_NAME,
    show: false,
    backgroundColor: '#4a3038',
    // No native title bar or menu bar: the app's top bar is the title bar (DESIGN.md). On
    // Windows and Linux the system draws its window buttons over the right end of the top bar,
    // in the top bar's colours; on macOS the traffic lights sit at its left end.
    titleBarStyle: 'hidden',
    ...(currentOs() === 'macos'
      ? { trafficLightPosition: { x: 14, y: 15 } }
      : { titleBarOverlay: { color: '#4a3038', symbolColor: '#f6e3bd', height: 39 } }),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  });

  win.once('ready-to-show', () => win.show());
  // macOS keeps its app menu (Cmd+C/V and Quit live there); elsewhere there is no menu bar.
  if (currentOs() !== 'macos') win.setMenu(null);

  // Never open other windows or navigate away; external links go to the browser.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (event) => event.preventDefault());
  win.webContents.on('render-process-gone', (_event, details) => {
    console.error(`Renderer gone: ${details.reason} (exit code ${details.exitCode})`);
  });

  const devUrl = process.env['ELECTRON_RENDERER_URL'];
  if (!app.isPackaged && devUrl) void win.loadURL(devUrl);
  else void win.loadFile(join(__dirname, '../renderer/index.html'));

  win.on('closed', () => {
    if (mainWindow === win) mainWindow = null;
  });
  return win;
}

function send(channel: string, ...args: unknown[]): void {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(channel, ...args);
}

/**
 * The hook shim with its launcher, and the manager's MCP bridge, rewritten on every start so they
 * match this app version.
 */
function installAgentScripts(binDir: string): { hookCommand: string; bridgePath: string } {
  const launcher = hookLauncher({ binDir, runtimePath: process.execPath, shimSource });
  const bridgePath = join(binDir, 'mcp-bridge.cjs');
  for (const f of [...launcher.files, { path: bridgePath, content: bridgeSource }]) {
    mkdirSync(dirname(f.path), { recursive: true });
    writeFileSync(f.path, f.content, 'utf8');
    if ('mode' in f && f.mode !== undefined) chmodSync(f.path, f.mode);
  }
  return { hookCommand: launcher.command, bridgePath };
}

async function start(): Promise<void> {
  const userData = app.getPath('userData');
  const store = new Store(userData);
  const token = randomBytes(32).toString('hex');
  const endpoint = ipcEndpoint({ name: 'floorlead-hooks', dataDir: userData, tmpDir: tmpdir() });

  const scripts = installAgentScripts(join(userData, 'bin'));

  let offices: Offices | null = null;
  const router = new HookRouter(token, (e) => offices?.onAgentEvent(e), {
    ask: (agentKey, event, reason) => offices?.askUser(agentKey, event, reason) ?? Promise.resolve(false),
    continueTurn: (agentKey) => offices?.continueTurn(agentKey) ?? null,
  });
  const usage = new UsageMonitor();
  let awakeBlocker: number | null = null;
  offices = new Offices({
    router,
    endpoint,
    token,
    hookCommand: scripts.hookCommand,
    mcpBridge: { command: process.execPath, args: [scripts.bridgePath] },
    agentsDir: join(userData, 'agents'),
    runsDir: join(userData, 'runs'),
    mapsDir: join(userData, 'projects'),
    userSkillsDir: join(userData, 'skills'),
    usage,
    settings: () => store.settings().settings,
    isPackaged: app.isPackaged,
    keepAwake: (on) => {
      if (on && awakeBlocker === null) awakeBlocker = powerSaveBlocker.start('prevent-app-suspension');
      else if (!on && awakeBlocker !== null) {
        powerSaveBlocker.stop(awakeBlocker);
        awakeBlocker = null;
      }
    },
    notify: (title, body) => {
      if (Notification.isSupported()) new Notification({ title: `${PRODUCT_NAME}: ${title}`, body }).show();
    },
    onChange: () => send(IPC.snapshotChanged, offices?.snapshot()),
    onManagerData: (officeId, data) => send(IPC.managerData, officeId, data),
  });
  usage.onChange(() => send(IPC.snapshotChanged, offices?.snapshot()));
  const all = offices;
  const remember = () =>
    store.saveState({ openWorkspaces: all.paths(), activeWorkspace: all.activePath(), lastWorkspace: null });

  hookServer = await listenJsonLines(endpoint, (msg) => router.handle(msg));

  // Reopen the offices of the last session (folders that still exist).
  const saved = store.state();
  for (const path of saved.openWorkspaces) if (existsSync(path)) all.open(path);
  if (saved.activeWorkspace && existsSync(saved.activeWorkspace)) all.open(saved.activeWorkspace);
  // The manager of the office on screen starts without a click.
  all.enableAutoStart();
  // Scheduled runs: checked every half minute while the app is open.
  const scheduleTimer = setInterval(() => all.checkSchedules(), 30_000);
  app.on('will-quit', () => clearInterval(scheduleTimer));

  /** The office an IPC call names, if it is open. */
  const office = (id: unknown) => (typeof id === 'string' ? all.get(id) : undefined);

  ipcMain.handle(IPC.appInfo, (): AppInfo => ({
    name: PRODUCT_NAME,
    version: app.getVersion(),
    os: currentOs(),
  }));
  ipcMain.handle(IPC.snapshot, () => all.snapshot());
  ipcMain.handle(IPC.openWorkspace, async () => {
    const win = mainWindow;
    const opts = { title: 'Open a project folder', properties: ['openDirectory' as const] };
    const res = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts);
    const path = res.canceled ? undefined : res.filePaths[0];
    if (!path) return null;
    const id = all.open(path);
    remember();
    return id;
  });
  ipcMain.handle(IPC.closeWorkspace, (_e, id: unknown) => {
    if (typeof id !== 'string') return;
    all.close(id);
    remember();
  });
  ipcMain.on(IPC.selectOffice, (_e, id: unknown) => {
    if (typeof id !== 'string') return;
    all.select(id);
    remember();
  });
  ipcMain.handle(IPC.managerStart, (_e, id: unknown) =>
    typeof id === 'string' ? all.startManager(id) : undefined,
  );
  ipcMain.handle(IPC.managerStop, (_e, id: unknown) =>
    typeof id === 'string' ? all.stopManager(id) : undefined,
  );
  ipcMain.handle(IPC.managerBuffer, (_e, id: unknown) => office(id)?.managerOutput ?? '');
  ipcMain.on(IPC.managerInput, (_e, id: unknown, data: unknown) => {
    if (typeof data === 'string' && data.length <= 1_000_000) office(id)?.managerInput(data);
  });
  ipcMain.on(IPC.managerResize, (_e, id: unknown, cols: unknown, rows: unknown) => {
    if (
      typeof cols === 'number' &&
      typeof rows === 'number' &&
      cols > 0 &&
      rows > 0 &&
      cols < 2000 &&
      rows < 2000
    ) {
      office(id)?.resize(cols, rows);
    }
  });

  ipcMain.on(IPC.approvalAnswer, (_e, id: unknown, approvalId: unknown, approved: unknown) => {
    if (typeof approvalId === 'string' && typeof approved === 'boolean') {
      office(id)?.answerApproval(approvalId, approved);
    }
  });

  ipcMain.handle(IPC.changesList, (_e, id: unknown) => office(id)?.changes() ?? []);
  ipcMain.handle(IPC.changesDiff, async (_e, id: unknown, path: unknown) => {
    const o = office(id);
    if (!o || typeof path !== 'string') return '';
    try {
      return await o.diff(path);
    } catch (e) {
      return e instanceof Error ? e.message : String(e);
    }
  });
  ipcMain.handle(IPC.changesRevert, async (_e, id: unknown, path: unknown) => {
    const o = office(id);
    if (!o || typeof path !== 'string') return 'Invalid request.';
    try {
      await o.revert(path);
      return null;
    } catch (e) {
      return e instanceof Error ? e.message : String(e);
    }
  });

  ipcMain.handle(IPC.gitInit, async (_e, id: unknown) => {
    const o = office(id);
    if (!o) return 'That project is not open.';
    try {
      await o.initGit();
      remember();
      return null;
    } catch (e) {
      return e instanceof Error ? e.message : String(e);
    }
  });

  ipcMain.on(IPC.noteAdd, (_e, id: unknown, note: unknown) => {
    if (typeof note === 'string' && note.length <= 2000) office(id)?.addNote(note);
  });
  ipcMain.on(IPC.noteRemove, (_e, id: unknown, index: unknown) => {
    if (typeof index === 'number' && Number.isInteger(index)) office(id)?.removeNote(index);
  });

  // The brief (docs/DESIGN.md §17): files and folders the user attaches for the work.
  const briefKind = (k: unknown): BriefKind | undefined =>
    k === 'spec' || k === 'reference' || k === 'assets' ? k : undefined;
  ipcMain.handle(IPC.briefAdd, (_e, id: unknown, paths: unknown, kind: unknown) => {
    const o = office(id);
    if (!o) return 'That project is not open.';
    if (!Array.isArray(paths) || paths.length > 50 || !paths.every((p) => typeof p === 'string' && p))
      return 'Nothing to attach.';
    return o.addBrief(paths as string[], briefKind(kind));
  });
  ipcMain.handle(IPC.briefPick, async (_e, id: unknown, kind: unknown) => {
    const o = office(id);
    const k = briefKind(kind);
    if (!o || !k) return 'That project is not open.';
    const filters =
      k === 'spec'
        ? [{ name: 'Specs', extensions: ['pdf', 'md', 'markdown', 'txt'] }]
        : k === 'reference'
          ? [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'gif', 'webp'] }]
          : [];
    const opts = {
      title: k === 'assets' ? 'Attach assets' : k === 'spec' ? 'Attach specs' : 'Attach references',
      properties:
        k === 'assets'
          ? (['openFile', 'openDirectory', 'multiSelections'] as const)
          : (['openFile', 'multiSelections'] as const),
      filters,
    };
    const res = mainWindow
      ? await dialog.showOpenDialog(mainWindow, { ...opts, properties: [...opts.properties] })
      : await dialog.showOpenDialog({ ...opts, properties: [...opts.properties] });
    if (res.canceled || res.filePaths.length === 0) return null;
    return o.addBrief(res.filePaths, k);
  });
  ipcMain.handle(IPC.briefUpdate, (_e, id: unknown, itemId: unknown, change: unknown) => {
    const o = office(id);
    if (!o || typeof itemId !== 'string' || !change || typeof change !== 'object') return 'Nothing changed.';
    const c = change as Record<string, unknown>;
    const k = briefKind(c['kind']);
    return o.updateBrief(itemId, {
      ...(typeof c['note'] === 'string' ? { note: c['note'].slice(0, 400) } : {}),
      ...(typeof c['active'] === 'boolean' ? { active: c['active'] } : {}),
      ...(k ? { kind: k } : {}),
    });
  });
  ipcMain.handle(IPC.mapText, async (_e, id: unknown) => (await office(id)?.mapText()) ?? null);
  ipcMain.handle(IPC.mapStart, async (_e, id: unknown) => {
    const o = office(id);
    if (!o) return 'No project is open.';
    try {
      await o.mapProject(true);
      return null;
    } catch (e) {
      return e instanceof Error ? e.message : String(e);
    }
  });
  ipcMain.handle(IPC.mapSave, async (_e, id: unknown, text: unknown) => {
    const o = office(id);
    if (!o || typeof text !== 'string' || !text.trim()) return 'Nothing to save.';
    try {
      await o.editMap(text);
      return null;
    } catch (e) {
      return e instanceof Error ? e.message : String(e);
    }
  });
  ipcMain.on(IPC.briefRemove, (_e, id: unknown, itemId: unknown) => {
    if (typeof itemId === 'string') office(id)?.removeBrief(itemId);
  });
  ipcMain.handle(IPC.briefThumb, async (_e, id: unknown, itemId: unknown) => {
    const path = typeof itemId === 'string' ? office(id)?.brief.pathOf(itemId) : null;
    if (!path) return null;
    const img = nativeImage.createFromPath(path);
    if (img.isEmpty()) return null;
    const { width, height } = img.getSize();
    const scale = Math.min(1, 160 / Math.max(width, height));
    return img.resize({ width: Math.max(1, Math.round(width * scale)), quality: 'good' }).toDataURL();
  });

  ipcMain.handle(IPC.setupCheck, async () => checkSetup(await agentBaseEnv(app.isPackaged)));

  ipcMain.handle(IPC.settingsGet, (): SettingsView => {
    const { settings, error } = store.settings();
    return { settings, ...(error ? { error } : {}), path: store.settingsFile, clis: adapterIds() };
  });
  ipcMain.handle(IPC.settingsSave, (_e, input: unknown) => {
    const err = store.saveSettings(input);
    if (!err) send(IPC.snapshotChanged, all.snapshot());
    return err;
  });

  const runError = (e: unknown) => (e instanceof RunError || e instanceof GitError ? e.message : String(e));
  ipcMain.handle(IPC.proposalAccept, async (_e, id: unknown, minutes: unknown) => {
    const o = office(id);
    if (!o) return 'That project is not open.';
    if (typeof minutes !== 'number' || !Number.isFinite(minutes)) return 'Invalid time box.';
    try {
      await o.acceptProposal(minutes);
      return null;
    } catch (e) {
      return runError(e);
    }
  });
  ipcMain.on(IPC.proposalDecline, (_e, id: unknown, note: unknown) => {
    if (typeof note === 'string') office(id)?.declineProposal(note.slice(0, 5000));
  });
  ipcMain.handle(IPC.runStop, (_e, id: unknown) => office(id)?.stopRun());
  ipcMain.handle(IPC.runResume, async (_e, id: unknown) => {
    const o = office(id);
    if (!o) return 'That project is not open.';
    try {
      await o.resumeRun();
      return null;
    } catch (e) {
      return runError(e);
    }
  });
  ipcMain.on(IPC.runCloseReport, (_e, id: unknown) => office(id)?.closeRunReport());
  ipcMain.on(IPC.runReopenReport, (_e, id: unknown) => office(id)?.reopenRunReport());

  ipcMain.handle(IPC.clipboardRead, () => clipboard.readText());
  ipcMain.on(IPC.clipboardWrite, (_e, text: unknown) => {
    if (typeof text === 'string') clipboard.writeText(text);
  });

  app.on('before-quit', () => {
    all.shutdown();
    void hookServer?.close();
  });

  mainWindow = createWindow();
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    const win = mainWindow;
    if (win) {
      if (win.isMinimized()) win.restore();
      win.focus();
    }
  });

  void app.whenReady().then(async () => {
    try {
      await start();
    } catch (e) {
      dialog.showErrorBox(`${PRODUCT_NAME} could not start`, e instanceof Error ? e.message : String(e));
      app.quit();
      return;
    }
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) mainWindow = createWindow();
    });
  });

  app.on('window-all-closed', () => {
    if (currentOs() !== 'macos') app.quit();
  });
}
