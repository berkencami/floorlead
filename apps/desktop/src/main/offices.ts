// Every open office, one per workspace, side by side. They share the hook channel; each office's
// agents go by `<office id>/<agent id>` on it, and events are routed back by that prefix.
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { dayKey, dueSchedules, type AgentEvent } from '@floorlead/core';
import { currentOs } from '@floorlead/platform';
import type { AppSnapshot } from '../shared/api.ts';
import type { RoutedEvent } from './hookRouter.ts';
import { Office, workspaceInfo, type OfficeDeps } from './office.ts';

export interface OfficesDeps extends Omit<OfficeDeps, 'id' | 'onChange' | 'onManagerData' | 'keepAwake'> {
  onChange: () => void;
  onManagerData: (officeId: string, data: string) => void;
  /** Keep the machine awake while any office runs unattended. */
  keepAwake?: (on: boolean) => void;
}

/** Splits `<office id>/<agent id>`; null when it is not an office agent. */
export function splitAgentKey(key: string): { officeId: string; agentId: string } | null {
  const at = key.indexOf('/');
  return at > 0 && at < key.length - 1 ? { officeId: key.slice(0, at), agentId: key.slice(at + 1) } : null;
}

const pathKey = (p: string) => {
  const r = resolve(p);
  return currentOs() === 'windows' ? r.toLowerCase() : r;
};

export class Offices {
  private readonly offices = new Map<string, Office>();
  private active: string | null = null;
  private next = 1;
  private readonly awake = new Set<string>();

  /** Offices whose manager the user stopped: they stay stopped until the user starts them. */
  private readonly stoppedByUser = new Set<string>();
  private autoStartOn = false;
  /** Per schedule id: the day it last fired (so it fires once a day). */
  private readonly firedOn: Record<string, string> = {};

  /**
   * Starts the scheduled runs that are due: opens the project if it is not open, and hands the goal
   * to its manager. The app calls this every half minute.
   */
  checkSchedules(now = new Date()): void {
    for (const s of dueSchedules(this.deps.settings().schedules, now, this.firedOn)) {
      this.firedOn[s.id] = dayKey(now);
      if (!existsSync(s.workspace)) continue;
      const office = this.get(this.open(s.workspace));
      void office?.startScheduled(s);
    }
  }

  constructor(private readonly deps: OfficesDeps) {}

  /** The office on screen gets its manager session without the user asking for one. */
  private autoStart(id: string): void {
    const office = this.offices.get(id);
    if (!this.autoStartOn || !office || this.stoppedByUser.has(id)) return;
    if (!office.isManagerRunning) void office.startManager();
  }

  /**
   * From now on the office on screen starts its manager by itself (the app turns this on after
   * reopening the last session's tabs, so only the visible one starts).
   */
  enableAutoStart(): void {
    this.autoStartOn = true;
    if (this.active) this.autoStart(this.active);
  }

  startManager(id: string): Promise<void> | undefined {
    this.stoppedByUser.delete(id);
    return this.offices.get(id)?.startManager();
  }

  stopManager(id: string): void {
    this.stoppedByUser.add(id);
    this.offices.get(id)?.stopManager();
  }

  private setAwake(id: string, on: boolean): void {
    const before = this.awake.size > 0;
    if (on) this.awake.add(id);
    else this.awake.delete(id);
    if (before !== this.awake.size > 0) this.deps.keepAwake?.(this.awake.size > 0);
  }

  get(id: string): Office | undefined {
    return this.offices.get(id);
  }

  get activeId(): string | null {
    return this.active;
  }

  /** Workspace folders of the open offices, in tab order. */
  paths(): string[] {
    return [...this.offices.values()].flatMap((o) => (o.workspacePath ? [o.workspacePath] : []));
  }

  activePath(): string | null {
    return (this.active && this.offices.get(this.active)?.workspacePath) ?? null;
  }

  /** Opens the office of a folder, or finds it if it is already open, and puts it on screen. */
  open(path: string): string {
    const existing = [...this.offices.values()].find(
      (o) => o.workspacePath !== null && pathKey(o.workspacePath) === pathKey(path),
    );
    if (existing) {
      this.select(existing.id);
      this.autoStart(existing.id);
      return existing.id;
    }
    const id = `o${this.next++}`;
    const office = new Office({
      ...this.deps,
      id,
      agentsDir: join(this.deps.agentsDir, id),
      keepAwake: (on) => this.setAwake(id, on),
      onChange: () => this.deps.onChange(),
      onManagerData: (data) => this.deps.onManagerData(id, data),
    });
    office.setWorkspace(workspaceInfo(path));
    this.offices.set(id, office);
    this.active = id;
    this.deps.onChange();
    this.autoStart(id);
    return id;
  }

  /** Stops everything in the office and closes it. */
  close(id: string): void {
    const office = this.offices.get(id);
    if (!office) return;
    office.shutdown();
    this.stoppedByUser.delete(id);
    this.setAwake(id, false);
    const ids = [...this.offices.keys()];
    this.offices.delete(id);
    if (this.active === id) {
      // The tab next to it takes its place.
      const at = ids.indexOf(id);
      this.active = ids[at + 1] ?? ids[at - 1] ?? null;
    }
    this.deps.onChange();
  }

  select(id: string): void {
    if (!this.offices.has(id) || this.active === id) return;
    this.active = id;
    this.deps.onChange();
    this.autoStart(id);
  }

  snapshot(): AppSnapshot {
    return {
      offices: [...this.offices.values()].map((o) => o.snapshot()),
      activeId: this.active,
      usage: this.deps.usage?.snapshot() ?? {},
    };
  }

  /** An agent's turn ended: its office decides whether it keeps working (autonomous runs). */
  continueTurn(agentKey: string): string | null {
    const key = splitAgentKey(agentKey);
    const office = key && this.offices.get(key.officeId);
    return key && office ? office.continueTurn(key.agentId) : null;
  }

  /** A hook event from the shared channel → the office its agent belongs to. */
  onAgentEvent(e: RoutedEvent): void {
    const key = splitAgentKey(e.agentId);
    const office = key && this.offices.get(key.officeId);
    if (key && office) office.onAgentEvent({ ...e, agentId: key.agentId });
  }

  /** A tool request the policy wants the user to decide → that office's approval cards. */
  askUser(agentKey: string, event: AgentEvent, reason: string): Promise<boolean> {
    const key = splitAgentKey(agentKey);
    const office = key && this.offices.get(key.officeId);
    return office && key ? office.askUser(key.agentId, event, reason) : Promise.resolve(false);
  }

  shutdown(): void {
    for (const o of this.offices.values()) o.shutdown();
    this.awake.clear();
    this.deps.keepAwake?.(false);
  }
}
