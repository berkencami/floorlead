// One request per connection: the client writes a JSON line, the server answers with a JSON
// line and closes. Simple enough for a dependency-free hook shim to implement.
import { rm } from 'node:fs/promises';
import { createConnection, createServer, type Socket } from 'node:net';

const MAX_MESSAGE_BYTES = 4 * 1024 * 1024;

export type JsonLineHandler = (message: unknown) => Promise<unknown> | unknown;

export interface JsonLineServer {
  endpoint: string;
  close(): Promise<void>;
}

const isNamedPipe = (endpoint: string) =>
  endpoint.startsWith('\\\\.\\pipe\\') || endpoint.startsWith('//./pipe/');

function readLine(socket: Socket, onLine: (line: string) => void, onError: (e: Error) => void): void {
  let buf = '';
  socket.setEncoding('utf8');
  socket.on('data', (chunk: string) => {
    buf += chunk;
    if (buf.length > MAX_MESSAGE_BYTES) {
      onError(new Error('Message too large.'));
      socket.destroy();
      return;
    }
    const nl = buf.indexOf('\n');
    if (nl >= 0) {
      socket.removeAllListeners('data');
      onLine(buf.slice(0, nl));
    }
  });
}

export async function listenJsonLines(endpoint: string, handler: JsonLineHandler): Promise<JsonLineServer> {
  // A unix socket file left over from a crash blocks listen(); named pipes vanish with their owner.
  if (!isNamedPipe(endpoint)) await rm(endpoint, { force: true });

  const sockets = new Set<Socket>();
  const server = createServer((socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => socket.destroy());
    readLine(
      socket,
      (line) => {
        void (async () => {
          let reply: unknown;
          try {
            reply = await handler(JSON.parse(line));
          } catch (e) {
            reply = { error: e instanceof Error ? e.message : String(e) };
          }
          socket.end(`${JSON.stringify(reply ?? null)}\n`);
        })();
      },
      () => undefined,
    );
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(endpoint, () => {
      server.off('error', reject);
      resolve();
    });
  });

  return {
    endpoint,
    close: () =>
      new Promise<void>((resolve) => {
        for (const s of sockets) s.destroy();
        server.close(() => {
          if (isNamedPipe(endpoint)) resolve();
          else void rm(endpoint, { force: true }).finally(resolve);
        });
      }),
  };
}

export function requestJsonLine(endpoint: string, message: unknown, timeoutMs = 10_000): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const socket = createConnection(endpoint);
    const timer = setTimeout(() => {
      socket.destroy();
      reject(new Error('Timed out.'));
    }, timeoutMs);
    const fail = (e: Error) => {
      clearTimeout(timer);
      socket.destroy();
      reject(e);
    };
    socket.on('error', fail);
    socket.on('connect', () => socket.write(`${JSON.stringify(message)}\n`));
    readLine(
      socket,
      (line) => {
        clearTimeout(timer);
        socket.destroy();
        try {
          resolve(JSON.parse(line));
        } catch (e) {
          reject(e instanceof Error ? e : new Error(String(e)));
        }
      },
      fail,
    );
  });
}
