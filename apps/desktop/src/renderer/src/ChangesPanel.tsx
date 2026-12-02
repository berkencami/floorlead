// The working tree's changes (docs/DESIGN.md §12): what the team changed, file by file, with the
// diff and a way to throw a file's changes away.
import { useEffect, useState } from 'react';

interface Change {
  path: string;
  status: string;
}

const LABEL: Record<string, string> = { M: 'modified', A: 'added', D: 'deleted', R: 'renamed', '?': 'new' };
const label = (status: string) => LABEL[status.trim()[0] ?? ''] ?? status.trim();

/** `refreshKey` changes whenever something may have changed files (new activity). */
export function ChangesPanel({ officeId, refreshKey }: { officeId: string; refreshKey: number }) {
  const api = window.floorlead;
  const [changes, setChanges] = useState<Change[]>([]);
  const [open, setOpen] = useState<string | null>(null);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    let live = true;
    // Activity can come in bursts; look once it settles.
    const t = setTimeout(() => {
      void api.listChanges(officeId).then((c) => {
        if (live) setChanges(c);
      });
    }, 400);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [api, officeId, refreshKey, tick]);

  return (
    <section aria-label="Changes">
      <h2>
        Changes {changes.length > 0 && <span className="muted">({changes.length})</span>}
        <button className="link-button" onClick={() => setTick((n) => n + 1)} title="Look again">
          ↻
        </button>
      </h2>
      {changes.length === 0 ? (
        <p className="muted">No uncommitted changes.</p>
      ) : (
        <ul className="changes">
          {changes.map((c) => (
            <li key={c.path}>
              <button className="change" onClick={() => setOpen(c.path)} title={`Show the diff of ${c.path}`}>
                <span className={`change-status s-${label(c.status)}`}>{label(c.status)}</span>
                <span className="change-path">{c.path}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {open && (
        <DiffDialog
          officeId={officeId}
          path={open}
          onClose={(reverted) => {
            setOpen(null);
            if (reverted) setTick((n) => n + 1);
          }}
        />
      )}
    </section>
  );
}

function DiffDialog({
  officeId,
  path,
  onClose,
}: {
  officeId: string;
  path: string;
  onClose: (reverted: boolean) => void;
}) {
  const api = window.floorlead;
  const [diff, setDiff] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void api.fileDiff(officeId, path).then(setDiff);
  }, [api, officeId, path]);

  const revert = async () => {
    if (!window.confirm(`Throw away all changes to ${path}? This cannot be undone.`)) return;
    const err = await api.revertFile(officeId, path);
    if (err) setError(err);
    else onClose(true);
  };

  return (
    <div className="modal-backdrop" role="presentation" onClick={() => onClose(false)}>
      <div
        className="modal diff-modal"
        role="dialog"
        aria-modal="true"
        aria-label={`Changes to ${path}`}
        onClick={(e) => e.stopPropagation()}
      >
        <h2 className="diff-title">{path}</h2>
        <pre className="diff">
          {diff === null
            ? 'Loading…'
            : diff.split('\n').map((line, i) => (
                <span
                  key={i}
                  className={
                    line.startsWith('+') && !line.startsWith('+++')
                      ? 'add'
                      : line.startsWith('-') && !line.startsWith('---')
                        ? 'del'
                        : line.startsWith('@@')
                          ? 'hunk'
                          : ''
                  }
                >
                  {line}
                  {'\n'}
                </span>
              ))}
        </pre>
        {error && <div className="error">{error}</div>}
        <div className="modal-actions">
          <button onClick={() => void revert()}>Revert this file</button>
          <button className="primary" onClick={() => onClose(false)}>
            Close
          </button>
        </div>
      </div>
    </div>
  );
}
