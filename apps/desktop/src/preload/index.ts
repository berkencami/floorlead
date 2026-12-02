import { contextBridge, ipcRenderer, webUtils, type IpcRendererEvent } from 'electron';
import { IPC, type AppSnapshot, type FloorleadApi } from '../shared/api.ts';

function subscribe<A extends unknown[]>(channel: string, cb: (...args: A) => void): () => void {
  const listener = (_e: IpcRendererEvent, ...args: unknown[]) => cb(...(args as A));
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

const api: FloorleadApi = {
  appInfo: () => ipcRenderer.invoke(IPC.appInfo),
  snapshot: () => ipcRenderer.invoke(IPC.snapshot),
  onSnapshot: (cb) => subscribe<[AppSnapshot]>(IPC.snapshotChanged, cb),
  openWorkspace: () => ipcRenderer.invoke(IPC.openWorkspace),
  closeWorkspace: (officeId) => ipcRenderer.invoke(IPC.closeWorkspace, officeId),
  selectOffice: (officeId) => ipcRenderer.send(IPC.selectOffice, officeId),
  startManager: (officeId) => ipcRenderer.invoke(IPC.managerStart, officeId),
  stopManager: (officeId) => ipcRenderer.invoke(IPC.managerStop, officeId),
  managerBuffer: (officeId) => ipcRenderer.invoke(IPC.managerBuffer, officeId),
  onManagerData: (cb) => subscribe<[string, string]>(IPC.managerData, cb),
  managerInput: (officeId, data) => ipcRenderer.send(IPC.managerInput, officeId, data),
  managerResize: (officeId, cols, rows) => ipcRenderer.send(IPC.managerResize, officeId, cols, rows),
  answerApproval: (officeId, id, approved) => ipcRenderer.send(IPC.approvalAnswer, officeId, id, approved),
  listChanges: (officeId) => ipcRenderer.invoke(IPC.changesList, officeId),
  fileDiff: (officeId, path) => ipcRenderer.invoke(IPC.changesDiff, officeId, path),
  revertFile: (officeId, path) => ipcRenderer.invoke(IPC.changesRevert, officeId, path),
  initGit: (officeId) => ipcRenderer.invoke(IPC.gitInit, officeId),
  checkSetup: () => ipcRenderer.invoke(IPC.setupCheck),
  getSettings: () => ipcRenderer.invoke(IPC.settingsGet),
  saveSettings: (settings) => ipcRenderer.invoke(IPC.settingsSave, settings),
  acceptProposal: (officeId, minutes) => ipcRenderer.invoke(IPC.proposalAccept, officeId, minutes),
  declineProposal: (officeId, note) => ipcRenderer.send(IPC.proposalDecline, officeId, note),
  stopRun: (officeId) => ipcRenderer.invoke(IPC.runStop, officeId),
  resumeRun: (officeId) => ipcRenderer.invoke(IPC.runResume, officeId),
  closeRunReport: (officeId) => ipcRenderer.send(IPC.runCloseReport, officeId),
  reopenRunReport: (officeId) => ipcRenderer.send(IPC.runReopenReport, officeId),
  addNote: (officeId, note) => ipcRenderer.send(IPC.noteAdd, officeId, note),
  removeNote: (officeId, index) => ipcRenderer.send(IPC.noteRemove, officeId, index),
  mapText: (officeId) => ipcRenderer.invoke(IPC.mapText, officeId),
  startMap: (officeId) => ipcRenderer.invoke(IPC.mapStart, officeId),
  saveMap: (officeId, text) => ipcRenderer.invoke(IPC.mapSave, officeId, text),
  addBrief: (officeId, paths, kind) => ipcRenderer.invoke(IPC.briefAdd, officeId, paths, kind),
  pickBrief: (officeId, kind) => ipcRenderer.invoke(IPC.briefPick, officeId, kind),
  updateBrief: (officeId, id, change) => ipcRenderer.invoke(IPC.briefUpdate, officeId, id, change),
  removeBrief: (officeId, id) => ipcRenderer.send(IPC.briefRemove, officeId, id),
  briefThumb: (officeId, id) => ipcRenderer.invoke(IPC.briefThumb, officeId, id),
  pathForFile: (file) => webUtils.getPathForFile(file),
  clipboardRead: () => ipcRenderer.invoke(IPC.clipboardRead),
  clipboardWrite: (text) => ipcRenderer.send(IPC.clipboardWrite, text),
};

contextBridge.exposeInMainWorld('floorlead', api);
