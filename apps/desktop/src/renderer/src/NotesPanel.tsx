// What the office knows about the project. Notes (.floorlead/memory.md): what the manager and the
// user learned; the manager adds with `remember`, the user adds and removes. The project map
// (docs/DESIGN.md §18): what a mapper learned by reading the project, kept by the app.
import { useEffect, useState } from 'react';
import type { ProjectMapSummary } from '../../shared/api.ts';

const api = window.floorlead;

type Tab = 'notes' | 'map';

export function NotesPanel({
  officeId,
  notes,
  map,
}: {
  officeId: string;
  notes: string[];
  map: ProjectMapSummary | undefined;
}) {
  const [tab, setTab] = useState<Tab>('notes');
  return (
    <section className="notes">
      {map && (
        <div className="brief-tabs" role="tablist">
          <button
            role="tab"
            aria-selected={tab === 'notes'}
            className={`brief-tab${tab === 'notes' ? ' active' : ''}`}
            onClick={() => setTab('notes')}
          >
            Notes{notes.length > 0 && <span className="muted"> {notes.length}</span>}
          </button>
          <button
            role="tab"
            aria-selected={tab === 'map'}
            className={`brief-tab${tab === 'map' ? ' active' : ''}`}
            onClick={() => setTab('map')}
          >
            Project map
            {map.exists && map.changed > 0 && <span className="muted"> · {map.changed} changed</span>}
          </button>
        </div>
      )}
      {tab === 'map' && map ? (
        <MapView officeId={officeId} map={map} />
      ) : (
        <NotesView officeId={officeId} notes={notes} />
      )}
    </section>
  );
}

function NotesView({ officeId, notes }: { officeId: string; notes: string[] }) {
  const [draft, setDraft] = useState('');
  const add = () => {
    const note = draft.trim();
    if (!note) return;
    api.addNote(officeId, note);
    setDraft('');
  };
  return (
    <>
      <p className="muted notes-intro">
        What the manager and you learned about this project. The manager and every worker read these at the
        start of a session.
      </p>
      {notes.length === 0 ? (
        <p className="empty-note">
          No notes yet. The manager adds one when it learns something lasting, like how tests run or what you
          prefer.
        </p>
      ) : (
        <ul className="notes-list">
          {notes.map((n, i) => (
            <li key={`${i}-${n}`} className="note">
              <span>{n}</span>
              <button
                className="link-button"
                title="Remove this note"
                aria-label="Remove this note"
                onClick={() => api.removeNote(officeId, i)}
              >
                ×
              </button>
            </li>
          ))}
        </ul>
      )}
      <form
        className="note-add"
        onSubmit={(e) => {
          e.preventDefault();
          add();
        }}
      >
        <input
          value={draft}
          maxLength={400}
          placeholder="Add a note, e.g. “Tests run with pnpm test”"
          onChange={(e) => setDraft(e.target.value)}
        />
        <button type="submit" disabled={!draft.trim()}>
          Add
        </button>
      </form>
    </>
  );
}

function when(at: number): string {
  const d = new Date(at);
  const today = new Date().toDateString() === d.toDateString();
  return today
    ? `today at ${d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`
    : d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
}

function MapView({ officeId, map }: { officeId: string; map: ProjectMapSummary }) {
  const [text, setText] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Read it again whenever it is saved (by a mapper or by the user).
  useEffect(() => {
    let live = true;
    void api.mapText(officeId).then((t) => live && setText(t));
    return () => {
      live = false;
    };
  }, [officeId, map.at, map.exists]);

  const start = () => void api.startMap(officeId).then(setError);
  const save = () => {
    if (editing === null) return;
    void api.saveMap(officeId, editing).then((e) => {
      setError(e);
      if (!e) setEditing(null);
    });
  };

  const status = map.mapping
    ? 'A mapper is reading the project now.'
    : !map.exists
      ? 'No map yet.'
      : `Made ${when(map.at ?? 0)}${map.commit ? ` at ${map.commit.slice(0, 7)}` : ''} · ${map.lines} lines · ${
          map.changed === 0
            ? 'up to date'
            : `${map.changed} file${map.changed === 1 ? '' : 's'} changed since`
        }`;

  return (
    <>
      <p className="muted notes-intro">
        A mapper reads the project once and writes down how it is built, where things live and what to watch
        out for. The manager and every worker start from this map instead of reading the project again. Kept
        on this computer, not in the project.
      </p>
      <div className="map-status">
        <span>{status}</span>
        {editing === null && (
          <span className="map-actions">
            {map.exists && !map.mapping && (
              <button className="link-button" onClick={() => setEditing(text ?? '')}>
                Edit
              </button>
            )}
            <button onClick={start} disabled={map.mapping}>
              {map.exists ? 'Update' : 'Map the project'}
            </button>
          </span>
        )}
      </div>
      {error && <p className="error">{error}</p>}
      {editing !== null ? (
        <>
          <textarea
            className="map-text map-edit"
            value={editing}
            spellCheck={false}
            onChange={(e) => setEditing(e.target.value)}
          />
          <div className="map-actions">
            <button className="link-button" onClick={() => setEditing(null)}>
              Cancel
            </button>
            <button onClick={save} disabled={!editing.trim()}>
              Save
            </button>
          </div>
        </>
      ) : (
        text && <pre className="map-text">{text}</pre>
      )}
    </>
  );
}
