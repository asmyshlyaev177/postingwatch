import { createServer, STATUS_CODES } from 'node:http';
import type { IncomingMessage, RequestListener, Server } from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocket, WebSocketServer } from 'ws';
import { log } from '@postingwatch/core/debug';
import { fetchRunQuery } from './contract.js';
import type { FetchRunQuery, JobEvent } from './contract.js';
import { subscribeFetchRun } from './fetch-run.js';

/** The dashboards' live updates: WebSockets, which the browser pools apart from page requests. */
export interface LiveUpdates {
  /** Push a job event to every open dashboard. */
  broadcast(event: JobEvent): void;
  /** The HTTP server for the app, which also opens `/api/events` and `/api/fetch/log`. */
  createServer(): Server;
}

/** Where a socket opens: the server that holds it, and what it reads once open. */
interface Route {
  sockets: WebSocketServer;
  open?: (socket: WebSocket) => void;
}

// The dashboard only listens: a socket that sends more than this is cut off.
const MAX_PAYLOAD = 1024;

/**
 * CORS does not cover WebSockets, so any page could open one here and read what it pushes. A
 * browser names the page in `Origin`; a client that names none is a script no browser rule stops.
 */
function isSameOrigin({ headers }: IncomingMessage): boolean {
  if (headers.origin === undefined) return true;
  try {
    return new URL(headers.origin).host === headers.host?.toLowerCase();
  } catch {
    return false;
  }
}

// With an upgrade listener, Node sends it every request naming an Upgrade, h2c too.
const isWebSocketUpgrade = (req: IncomingMessage): boolean =>
  req.headers.upgrade?.toLowerCase() === 'websocket';

/** Answers the handshake with a status alone: a browser reports a failed socket and no more. */
function refuse(socket: Duplex, status: number): void {
  // Handed over by the server, the socket has no error listener left, and an unheard one ends the API.
  socket.on('error', () => socket.destroy());
  socket.end(`HTTP/1.1 ${status} ${STATUS_CODES[status]}\r\nConnection: close\r\n\r\n`);
}

export function createLiveUpdates(app: RequestListener): LiveUpdates {
  // ws drops each of these as it closes, so the set is always who a job event goes to.
  const dashboards = new WebSocketServer({ noServer: true, maxPayload: MAX_PAYLOAD });
  const logReaders = new WebSocketServer({
    noServer: true,
    maxPayload: MAX_PAYLOAD,
    clientTracking: false,
  });

  // Not folded into /api/events: that one broadcasts to every dashboard alike,
  // and a log reader needs its own cursor to resume instead of replaying.
  const readLog = (query: FetchRunQuery) => (socket: WebSocket) => {
    const unsubscribe = subscribeFetchRun(query, (state) => socket.send(JSON.stringify(state)));
    socket.on('close', unsubscribe);
  };

  /** Where a socket for this request opens, or the status that refuses it. */
  const routeOf = (req: IncomingMessage): Route | number => {
    if (!isSameOrigin(req)) return 403;
    // An absolute-form target can fail to parse (`GET http://a:b/…`), and a throw here ends the API.
    const url = URL.parse(req.url ?? '/', 'http://localhost');
    if (url === null) return 400;
    if (url.pathname === '/api/events') return { sockets: dashboards };
    if (url.pathname !== '/api/fetch/log') return 404;
    const query = fetchRunQuery.safeParse(Object.fromEntries(url.searchParams));
    return query.success ? { sockets: logReaders, open: readLog(query.data) } : 400;
  };

  const handleUpgrade = (req: IncomingMessage, socket: Duplex, head: Buffer): void => {
    const route = routeOf(req);
    if (typeof route === 'number') {
      refuse(socket, route);
      return;
    }
    route.sockets.handleUpgrade(req, socket, head, (opened) => {
      opened.on('error', (err) => log(`[api] socket ${req.url}: ${err.message}`, 'warn'));
      route.open?.(opened);
    });
  };

  return {
    broadcast(event) {
      const payload = JSON.stringify(event);
      for (const socket of dashboards.clients) {
        if (socket.readyState === WebSocket.OPEN) socket.send(payload);
      }
    },
    createServer() {
      const server = createServer({ shouldUpgradeCallback: isWebSocketUpgrade }, app);
      server.on('upgrade', handleUpgrade);
      return server;
    },
  };
}
