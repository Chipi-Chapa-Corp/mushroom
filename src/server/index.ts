import { existsSync } from 'node:fs';
import { extname, join, resolve } from 'node:path';
import type { ServerWebSocket } from 'bun';
import { computeWorldMetrics } from '../shared/metrics';
import { serializeWorld, shakeMushroom, stepWorld } from '../shared/simulation';
import {
  formatSyncHeader,
  WorldSyncTracker,
  type WsClientMessage,
  type WsServerMessage,
} from '../shared/sync';
import { loadOrCreateWorld, saveWorldAtomic } from './store';
import { fetchCzechWeather } from './weather';

const PORT = Number(process.env.PORT ?? 3000);
const DATA_DIR = resolve(process.env.MUSHROOM_DATA_DIR ?? join(process.cwd(), 'data'));
const DIST_DIR = resolve(process.env.MUSHROOM_DIST_DIR ?? join(process.cwd(), 'dist'));
const WEATHER_INTERVAL_MS = 10 * 60 * 1000;
const SAVE_INTERVAL_MS = 30 * 1000;
const IDLE_TRACKER_GRACE_MS = 15 * 1000;

interface WsClientData {
  resumeBootId: string | null;
  resumeSeq: number | null;
}

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg',
};

const { state, geology } = loadOrCreateWorld(DATA_DIR, Date.now());
const clients = new Set<ServerWebSocket<WsClientData>>();
const syncTracker = new WorldSyncTracker();
let lastHttpSyncMs = 0;

function sendToAllClients(payload: string): void {
  for (const ws of clients) {
    try {
      ws.send(payload);
    } catch {
      clients.delete(ws);
    }
  }
}

function broadcastUpdate(): void {
  if (clients.size === 0) {
    if (!syncTracker.isInitialized) return;
    if (Date.now() - lastHttpSyncMs > IDLE_TRACKER_GRACE_MS) {
      syncTracker.invalidate();
      return;
    }
    if (!syncTracker.isSyncedTo(state)) {
      syncTracker.advance(state);
    }
    return;
  }
  const { serialized } = syncTracker.advance(state);
  sendToAllClients(serialized);
}

function ensureSyncedToCurrentState(): number {
  if (syncTracker.isSyncedTo(state)) {
    return syncTracker.seq;
  }
  if (clients.size > 0) {
    broadcastUpdate();
    return syncTracker.seq;
  }
  if (syncTracker.isInitialized) {
    return syncTracker.advance(state).seq;
  }
  return syncTracker.resetBaseline(state);
}

function broadcastShake(): void {
  if (clients.size === 0) return;
  const msg: WsServerMessage = { type: 'shake', count: state.mushroom.shakeCount };
  sendToAllClients(JSON.stringify(msg));
}

function jsonResponse(req: Request, body: unknown, extraHeaders?: Record<string, string>): Response {
  const json = JSON.stringify(body);
  const headers: Record<string, string> = {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    Vary: 'Accept-Encoding',
    ...extraHeaders,
  };
  const acceptEncoding = req.headers.get('accept-encoding');
  if (acceptEncoding && acceptEncoding.includes('gzip') && json.length >= 1024) {
    headers['Content-Encoding'] = 'gzip';
    return new Response(Bun.gzipSync(Buffer.from(json)), { headers });
  }
  return new Response(json, { headers });
}

async function syncWeather(): Promise<void> {
  state.weather = await fetchCzechWeather(state.weather);
  broadcastUpdate();
}

void syncWeather();

let lastStepMs = Date.now();
let tickCount = 0;

const simTimer = setInterval(() => {
  const now = Date.now();
  const dtSec = Math.min(30, Math.max(0.1, (now - lastStepMs) / 1000));
  lastStepMs = now;
  stepWorld(state, geology, dtSec, now);
  tickCount++;

  // Push faster when worms are actively moving so livestream looks fluid; otherwise every 2s
  if (state.worms.length > 0 || tickCount % 2 === 0) {
    broadcastUpdate();
  }
}, 1000);

const weatherTimer = setInterval(() => {
  void syncWeather();
}, WEATHER_INTERVAL_MS);

const saveTimer = setInterval(() => {
  try {
    saveWorldAtomic(DATA_DIR, state);
  } catch (err) {
    console.error('[store] Periodic save failed:', err);
  }
}, SAVE_INTERVAL_MS);

function serveStatic(pathname: string): Response {
  const rel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
  const candidate = resolve(DIST_DIR, rel);
  if (!candidate.startsWith(DIST_DIR)) {
    return new Response('Forbidden', { status: 403 });
  }
  const target = existsSync(candidate) ? candidate : join(DIST_DIR, 'index.html');
  if (!existsSync(target)) {
    return new Response('Frontend build missing. Run `bun run build`.', { status: 503 });
  }
  const ext = extname(target);
  const contentType = MIME_TYPES[ext] ?? 'application/octet-stream';
  const cacheControl =
    pathname.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache';
  return new Response(Bun.file(target), {
    headers: {
      'Content-Type': contentType,
      'Cache-Control': cacheControl,
    },
  });
}

const server = Bun.serve<WsClientData>({
  port: PORT,
  hostname: '0.0.0.0',
  fetch(req, srv) {
    const url = new URL(req.url);

    if (url.pathname === '/ws') {
      const resumeBootId = url.searchParams.get('boot');
      const seqParam = url.searchParams.get('seq');
      const parsedSeq = seqParam !== null ? Number(seqParam) : NaN;
      const resumeSeq = Number.isInteger(parsedSeq) && parsedSeq >= 0 ? parsedSeq : null;
      if (srv.upgrade(req, { data: { resumeBootId, resumeSeq } })) return undefined;
      return new Response('WebSocket upgrade failed', { status: 400 });
    }

    if (url.pathname === '/api/health') {
      return Response.json({
        ok: true,
        ageSec: Math.round(state.mushroom.ageSec),
        stage: state.mushroom.stage,
        nodes: state.nodes.length,
        worms: state.worms.length,
        raining: state.weather.raining,
        rainStations: state.weather.rainingStations.length,
      });
    }

    if (url.pathname === '/api/state') {
      const seq = ensureSyncedToCurrentState();
      lastHttpSyncMs = Date.now();
      return jsonResponse(req, serializeWorld(state), {
        'X-Mushroom-Sync': formatSyncHeader(syncTracker.bootId, seq),
      });
    }

    if (url.pathname === '/api/metrics') {
      return jsonResponse(req, computeWorldMetrics(state, geology, Date.now()));
    }

    if (url.pathname === '/api/shake' && req.method === 'POST') {
      const detached = shakeMushroom(state, Date.now());
      broadcastShake();
      broadcastUpdate();
      return Response.json({
        ok: true,
        detachedCount: detached.length,
        remainingDroplets: state.mushroom.droplets.length,
        shakeCount: state.mushroom.shakeCount,
      });
    }

    return serveStatic(url.pathname);
  },
  websocket: {
    perMessageDeflate: true,
    open(ws) {
      const { resumeBootId, resumeSeq } = ws.data;
      ensureSyncedToCurrentState();
      clients.add(ws);

      if (resumeBootId === syncTracker.bootId && resumeSeq !== null) {
        const missed = syncTracker.getDeltasSince(resumeSeq);
        if (missed !== null) {
          for (let i = 0; i < missed.length; i++) {
            ws.send(missed[i]!);
          }
          return;
        }
      }

      ws.send(syncTracker.captureSnapshotMessage(state).serialized);
    },
    close(ws) {
      clients.delete(ws);
      if (clients.size === 0) {
        lastHttpSyncMs = Date.now();
      }
    },
    message(ws, message) {
      try {
        const parsed = JSON.parse(String(message)) as WsClientMessage;
        if (parsed.type === 'resync') {
          ensureSyncedToCurrentState();
          ws.send(syncTracker.captureSnapshotMessage(state).serialized);
        }
      } catch {
        // Ignore malformed client frame
      }
    },
  },
});

console.log(
  `[mushroom] Live terrarium listening on http://0.0.0.0:${server.port} (data: ${DATA_DIR}, age: ${Math.round(state.mushroom.ageSec)}s)`,
);

function shutdown(signal: string): void {
  console.log(`[mushroom] Received ${signal}, saving world state...`);
  clearInterval(simTimer);
  clearInterval(weatherTimer);
  clearInterval(saveTimer);
  try {
    saveWorldAtomic(DATA_DIR, state);
  } catch (err) {
    console.error('[store] Shutdown save failed:', err);
  }
  server.stop(true);
  process.exit(0);
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
