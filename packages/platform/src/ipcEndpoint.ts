// Where the hook and MCP channel listens: a named pipe on Windows, a unix socket elsewhere.
import { createHash } from 'node:crypto';
import { posix, win32 } from 'node:path';
import { currentOs, type Os } from './os.ts';

/** sun_path is 104 bytes on macOS (108 on Linux); keep room for the terminating NUL. */
export const UNIX_SOCKET_MAX_PATH = 103;

export interface IpcEndpointOptions {
  /** Short, stable id, e.g. the product id plus a workspace id. */
  name: string;
  /** Preferred folder for the unix socket (the app's data folder). */
  dataDir: string;
  /** Fallback folder when dataDir is too deep (the OS temp folder). */
  tmpDir: string;
  os?: Os;
}

export function ipcEndpoint({ name, dataDir, tmpDir, os = currentOs() }: IpcEndpointOptions): string {
  if (!/^[A-Za-z0-9._-]+$/.test(name)) throw new Error(`Invalid endpoint name: ${name}`);

  if (os === 'windows') return win32.join('\\\\.\\pipe', name);

  const preferred = posix.join(dataDir, `${name}.sock`);
  if (Buffer.byteLength(preferred) <= UNIX_SOCKET_MAX_PATH) return preferred;

  // Stable per data folder, so a restart finds the same socket.
  const hash = createHash('sha256').update(dataDir).digest('hex').slice(0, 12);
  return posix.join(tmpDir, `${name}-${hash}.sock`);
}
