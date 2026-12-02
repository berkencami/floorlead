// The brief (docs/DESIGN.md §17): what the user brings to the work. Specs to build from,
// references to look like and assets to use, copied into the project (out of git). The manager
// plans from them; a designer places the assets in the project.
import { useEffect, useState } from 'react';
import type { BriefItem, BriefKind } from '../../shared/api.ts';

const api = window.floorlead;

const KINDS: Array<{ kind: BriefKind; label: string; hint: string; empty: string }> = [
  {
    kind: 'spec',
    label: 'Specs',
    hint: 'What to build: a PRD, a GDD, a technical spec. PDF, Markdown or text.',
    empty: 'No specs yet. Drop a PDF or a Markdown file here.',
  },
  {
    kind: 'reference',
    label: 'References',
    hint: 'How it should look: mockups, screenshots, pictures of other apps.',
    empty: 'No references yet. Drop images here.',
  },
  {
    kind: 'assets',
    label: 'Assets',
    hint: 'Files to use: exported icons, sprites, fonts, sounds. A designer puts them in the project.',
    empty: 'No assets yet. Drop files or a whole folder here.',
  },
];

const size = (b: number) =>
  b >= 1024 * 1024 ? `${(b / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`;

function facts(i: BriefItem): string {
  if (i.files !== undefined) return `${i.files} files · ${size(i.bytes)}`;
  if (i.pages) return `${i.pages} pages · ${size(i.bytes)}`;
  if (i.width && i.height) return `${i.width}×${i.height} · ${size(i.bytes)}`;
  return size(i.bytes);
}

function Thumb({ officeId, item }: { officeId: string; item: BriefItem }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (item.kind !== 'reference') return;
    let live = true;
    void api.briefThumb(officeId, item.id).then((u) => live && setUrl(u));
    return () => {
      live = false;
    };
  }, [officeId, item.id, item.kind, item.path]);
  if (url) return <img className="brief-thumb" src={url} alt="" />;
  return (
    <span className="brief-thumb brief-thumb-kind">
      {item.files !== undefined ? 'DIR' : (item.name.split('.').at(-1) ?? '').slice(0, 4).toUpperCase()}
    </span>
  );
}

function Row({
  officeId,
  item,
  onError,
}: {
  officeId: string;
  item: BriefItem;
  onError: (e: string | null) => void;
}) {
  const [note, setNote] = useState(item.note);
  useEffect(() => setNote(item.note), [item.note]);
  const save = () => {
    if (note.trim() !== item.note) void api.updateBrief(officeId, item.id, { note }).then(onError);
  };
  return (
    <li className={`brief-item${item.active ? '' : ' off'}`}>
      <Thumb officeId={officeId} item={item} />
      <div className="brief-main">
        <div className="brief-name" title={item.path}>
          {item.name}
          <span className="muted"> · {item.id}</span>
        </div>
        <div className="muted brief-facts">{facts(item)}</div>
        <input
          className="brief-note"
          value={note}
          maxLength={400}
          placeholder="A note for the team, e.g. “the combat chapter matters”"
          onChange={(e) => setNote(e.target.value)}
          onBlur={save}
          onKeyDown={(e) => {
            if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
          }}
        />
      </div>
      <div className="brief-actions">
        <label
          className="brief-use"
          title="Switch off what this work does not need: the team will not use it"
        >
          <input
            type="checkbox"
            checked={item.active}
            onChange={(e) =>
              void api.updateBrief(officeId, item.id, { active: e.target.checked }).then(onError)
            }
          />
          Use
        </label>
        <button
          className="link-button"
          title="Remove it from the brief"
          aria-label={`Remove ${item.name}`}
          onClick={() => api.removeBrief(officeId, item.id)}
        >
          ×
        </button>
      </div>
    </li>
  );
}

export function BriefPanel({
  officeId,
  items,
  error,
  onError,
}: {
  officeId: string;
  items: BriefItem[];
  error: string | null;
  onError: (e: string | null) => void;
}) {
  const [tab, setTab] = useState<BriefKind>('spec');
  const [over, setOver] = useState(false);
  const current = KINDS.find((k) => k.kind === tab)!;
  const shown = items.filter((i) => i.kind === tab);

  return (
    <section
      className={`brief${over ? ' drop-over' : ''}`}
      onDragOver={(e) => {
        e.preventDefault();
        e.stopPropagation();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        e.stopPropagation();
        setOver(false);
        const paths = [...e.dataTransfer.files].map((f) => api.pathForFile(f)).filter(Boolean);
        if (paths.length) void api.addBrief(officeId, paths, tab).then(onError);
      }}
    >
      <div className="brief-tabs" role="tablist">
        {KINDS.map((k) => {
          const n = items.filter((i) => i.kind === k.kind).length;
          return (
            <button
              key={k.kind}
              role="tab"
              aria-selected={tab === k.kind}
              className={`brief-tab${tab === k.kind ? ' active' : ''}`}
              onClick={() => setTab(k.kind)}
            >
              {k.label}
              {n > 0 && <span className="muted"> {n}</span>}
            </button>
          );
        })}
      </div>
      <p className="muted brief-hint">{current.hint}</p>
      {error && <p className="error brief-error">{error}</p>}
      {shown.length === 0 ? (
        <p className="empty-note">{current.empty}</p>
      ) : (
        <ul className="brief-list">
          {shown.map((i) => (
            <Row key={i.id} officeId={officeId} item={i} onError={onError} />
          ))}
        </ul>
      )}
      <div className="brief-foot">
        <button onClick={() => void api.pickBrief(officeId, tab).then(onError)}>
          Attach {current.label.toLowerCase()}…
        </button>
        <span className="muted">
          Copied into .floorlead/brief, kept out of git. Agents read it, never change it.
        </span>
      </div>
    </section>
  );
}
