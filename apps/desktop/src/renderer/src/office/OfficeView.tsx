import { useEffect, useMemo, useRef } from 'react';
import type { Snapshot } from '../../../shared/api.ts';
import { floorleadPack } from '../art/floorlead/pack.ts';
import type { Presence } from './Character.ts';
import { MANAGER_ID, OfficeScene, type OfficeSceneData } from './OfficeScene.ts';

/** The art pack the office is drawn with. */
export const ART_PACK = floorleadPack;

/** What the office shows for a snapshot of the app state. */
export function sceneData(snap: Snapshot, selectedId: string | null): OfficeSceneData {
  const asking = new Set(snap.approvals.map((a) => a.agentId));
  const m = snap.manager;
  const managerPresence: Presence =
    m.status !== 'running' && m.status !== 'starting'
      ? 'away'
      : asking.has(MANAGER_ID)
        ? 'waiting'
        : m.status === 'running' && m.activity === 'working'
          ? 'working'
          : 'idle';
  return {
    manager: { label: 'Manager', presence: managerPresence },
    workers: snap.workers
      .filter((w) => w.status !== 'stopped')
      .map((w) => ({
        id: w.id,
        presence: asking.has(w.id)
          ? 'waiting'
          : w.status === 'working'
            ? 'working'
            : w.report && !w.report.ok
              ? 'blocked'
              : 'idle',
        ...(w.report?.ok ? { doneAt: w.report.at } : {}),
      })),
    activity: snap.activity,
    selectedId,
    // A run: the lights go down; paused at the usage limit: the team naps.
    mode:
      snap.run?.status === 'paused'
        ? 'nap'
        : snap.run?.status === 'running' || snap.run?.status === 'finishing'
          ? 'night'
          : 'day',
  };
}

interface Props {
  snapshot: Snapshot;
  selectedId: string | null;
  onSelect: (id: string) => void;
}

export function OfficeView({ snapshot, selectedId, onSelect }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const scene = useRef<OfficeScene | null>(null);
  const select = useRef(onSelect);
  select.current = onSelect;
  const data = useMemo(() => sceneData(snapshot, selectedId), [snapshot, selectedId]);

  useEffect(() => {
    const el = host.current;
    if (!el) return;
    const s = new OfficeScene(el, ART_PACK, (id) => select.current(id));
    scene.current = s;
    return () => {
      s.destroy();
      scene.current = null;
    };
  }, []);

  useEffect(() => {
    scene.current?.setData(data);
  }, [data]);

  return (
    <div
      className="office"
      ref={host}
      role="img"
      aria-label="The office: the manager and the workers at their desks"
    >
      <span className="office-hint" aria-hidden="true">
        Scroll to zoom · drag to move · double-click to reset
      </span>
    </div>
  );
}
