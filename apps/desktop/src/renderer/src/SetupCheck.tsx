// What this computer has: the agent CLIs, git and the GitHub CLI (docs/DESIGN.md §12 setup).
import { useEffect, useState } from 'react';
import type { ToolCheck } from '../../shared/api.ts';

const INSTALL: Record<string, string> = {
  claude: 'npm install -g @anthropic-ai/claude-code',
  gemini: 'npm install -g @google/gemini-cli',
  git: 'https://git-scm.com/downloads',
  gh: 'https://cli.github.com',
};

export function SetupCheck({ compact = false }: { compact?: boolean }) {
  const api = window.floorlead;
  const [tools, setTools] = useState<ToolCheck[] | null>(null);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    setTools(null);
    void api.checkSetup().then(setTools);
  }, [api, tick]);

  if (!tools) return <p className="muted">Looking for the tools Floorlead uses…</p>;
  const missing = tools.filter((t) => t.required && !t.path);
  if (compact && missing.length === 0) return null;

  return (
    <div className="setup-check">
      {compact && <p className="warn">Floorlead needs these before the manager can start:</p>}
      <table className="settings-table">
        <tbody>
          {(compact ? missing : tools).map((t) => (
            <tr key={t.name}>
              <td>
                <span
                  className={`status ${t.path ? (t.supported ? 'waiting' : 'stopped') : t.required ? 'error' : 'stopped'}`}
                />
                <strong>{t.label}</strong>
              </td>
              <td className="muted">{t.purpose}</td>
              <td>
                {t.path ? (
                  <span title={t.path}>{t.version ?? 'found'}</span>
                ) : (
                  <span className={t.required ? 'warn' : 'muted'}>
                    not found
                    {INSTALL[t.name] ? (
                      <>
                        {' '}
                        · <code>{INSTALL[t.name]}</code>
                      </>
                    ) : null}
                  </span>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <button onClick={() => setTick((n) => n + 1)}>Check again</button>
    </div>
  );
}
