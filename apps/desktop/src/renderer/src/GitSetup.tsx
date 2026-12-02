// "Set up git" for a folder that is not a repository: init, a .gitignore, a first commit.
import { useState } from 'react';

export function GitSetupButton({ officeId }: { officeId: string }) {
  const api = window.floorlead;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const setUp = async () => {
    if (
      !window.confirm(
        'Put this folder under git? Floorlead runs git init, adds a .gitignore for dependency and build ' +
          'folders if there is none, and commits the files as they are now, as you.',
      )
    ) {
      return;
    }
    setBusy(true);
    setError(null);
    const err = await api.initGit(officeId);
    setBusy(false);
    if (err) setError(err);
  };

  return (
    <>
      <button className="small-button" disabled={busy} onClick={() => void setUp()}>
        {busy ? 'Setting up…' : 'Set up git'}
      </button>
      {error && <span className="warn wrap"> {error}</span>}
    </>
  );
}
