import { randomBytes } from 'node:crypto';
import net from 'node:net';
import WebSocket from 'ws';

export interface OpenSocket {
  /** Resolves with every message so far, parsed, once `isEnough` holds for them. */
  until(isEnough: (messages: unknown[]) => boolean): Promise<unknown[]>;
  send(data: string): void;
  /** Resolves with the close code once the socket has closed. */
  closed: Promise<number>;
  close(): void;
  /** Drops the connection without a close frame, as a killed tab does. */
  terminate(): void;
}

export type Handshake = { opened: OpenSocket } | { refused: number };

/**
 * Opens a socket the way a browser does, naming `origin` as the page that opened it. Messages
 * are kept from the handshake on: the log's backlog can arrive before `open` is handled.
 */
export function connect(url: string, origin?: string): Promise<Handshake> {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url, { origin });
    const messages: unknown[] = [];
    const waiters = new Set<() => void>();
    socket.on('message', (data) => {
      messages.push(JSON.parse(String(data)));
      for (const check of waiters) check();
    });
    const until = (isEnough: (messages: unknown[]) => boolean) =>
      new Promise<unknown[]>((done) => {
        const check = () => {
          if (!isEnough(messages)) return;
          waiters.delete(check);
          done(messages);
        };
        waiters.add(check);
        check();
      });
    const closed = new Promise<number>((done) => socket.on('close', (code) => done(code)));
    socket.on('open', () =>
      resolve({
        opened: {
          until,
          send: (data) => socket.send(data),
          closed,
          close: () => socket.close(),
          terminate: () => socket.terminate(),
        },
      }),
    );
    socket.on('unexpected-response', (request, response) => {
      response.resume();
      request.destroy();
      resolve({ refused: response.statusCode ?? 0 });
    });
    socket.on('error', reject);
  });
}

/** The socket of a handshake the test expects to succeed. */
export function openedOf(handshake: Handshake): OpenSocket {
  if ('refused' in handshake) throw new Error(`the socket was refused with ${handshake.refused}`);
  return handshake.opened;
}

/** Sends a WebSocket handshake for `target` exactly as written; resolves the status line it gets. */
export function sendRawHandshake(base: string, target: string): Promise<string> {
  const { hostname, port } = new URL(base);
  const request = [
    `GET ${target} HTTP/1.1`,
    `Host: ${hostname}:${port}`,
    'Connection: Upgrade',
    'Upgrade: websocket',
    'Sec-WebSocket-Version: 13',
    `Sec-WebSocket-Key: ${randomBytes(16).toString('base64')}`,
  ];
  return new Promise((resolve, reject) => {
    const socket = net.connect(Number(port), hostname, () =>
      socket.write(`${request.join('\r\n')}\r\n\r\n`),
    );
    let received = '';
    socket.on('data', (chunk) => (received += String(chunk)));
    socket.on('close', () => resolve(received.split('\r\n')[0]));
    socket.on('error', reject);
  });
}
