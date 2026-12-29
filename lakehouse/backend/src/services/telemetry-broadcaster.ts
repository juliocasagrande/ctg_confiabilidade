import { Response } from 'express';
import { getLatestTelemetrySnapshot } from './telemetry.service';

/**
 * Broadcaster SSE compartilhado (FinOps / escalabilidade):
 * em vez de cada cliente conectado executar seu próprio polling de 1s no PostgreSQL
 * (N clientes => N queries/s), um único loop consulta os deltas de `telemetry_latest`
 * e distribui o mesmo payload serializado para todos os assinantes.
 */

const POLL_INTERVAL_MS = Number(process.env.SSE_POLL_INTERVAL_MS || 1000);
const HEARTBEAT_INTERVAL_MS = 15000;
const OVERLAP_MS = 1500;
const FULL_SNAPSHOT_CACHE_MS = 2000;
const CLIENT_DRAIN_TIMEOUT_MS = 5000;

const clients = new Set<Response>();
const waitingForDrain = new Map<Response, () => void>();
let slowDisconnects = 0;
let pollTimer: NodeJS.Timeout | null = null;
let heartbeatTimer: NodeJS.Timeout | null = null;
let lastCheckUtc: Date | null = null;
let polling = false;
let fullSnapshotCache: { at: number; payload: string | null } | null = null;
let fullSnapshotLoad: Promise<string | null> | null = null;

function removeClient(res: Response) {
  clients.delete(res);
  waitingForDrain.get(res)?.();
  stopLoopsIfIdle();
}

function disconnectSlowClient(res: Response) {
  slowDisconnects += 1;
  removeClient(res);
  res.destroy();
}

function writeSafe(res: Response, chunk: string) {
  if (res.destroyed || res.writableEnded) {
    removeClient(res);
    return;
  }
  if (waitingForDrain.has(res)) {
    // O EventSource reconecta e recebe um snapshot completo em vez de perder deltas.
    disconnectSlowClient(res);
    return;
  }
  try {
    if (res.write(chunk)) return;
    const cleanup = () => {
      clearTimeout(timer);
      res.off('drain', cleanup);
      waitingForDrain.delete(res);
    };
    const timer = setTimeout(() => disconnectSlowClient(res), CLIENT_DRAIN_TIMEOUT_MS);
    timer.unref();
    waitingForDrain.set(res, cleanup);
    res.once('drain', cleanup);
  } catch {
    removeClient(res);
    res.destroy();
  }
}

function getFullSnapshotPayload(): Promise<string | null> {
  if (fullSnapshotCache && Date.now() - fullSnapshotCache.at < FULL_SNAPSHOT_CACHE_MS) {
    return Promise.resolve(fullSnapshotCache.payload);
  }
  fullSnapshotLoad ??= getLatestTelemetrySnapshot().then(rows => {
    const payload = rows.length ? 'data: ' + JSON.stringify(rows) + '\n\n' : null;
    fullSnapshotCache = { at: Date.now(), payload };
    return payload;
  }).finally(() => { fullSnapshotLoad = null; });
  return fullSnapshotLoad;
}

async function tick() {
  if (polling || clients.size === 0) return;
  polling = true;
  try {
    const checkStart = new Date(Date.now() - OVERLAP_MS);
    const since = lastCheckUtc ?? checkStart;
    const rows = await getLatestTelemetrySnapshot(since);
    lastCheckUtc = checkStart;
    if (rows.length > 0) {
      const payload = `data: ${JSON.stringify(rows)}\n\n`;
      for (const res of clients) writeSafe(res, payload);
    }
  } catch {
    // Silencia erros transitórios de banco; próximo ciclo tenta novamente
  } finally {
    polling = false;
  }
}

function ensureLoops() {
  if (!pollTimer) {
    lastCheckUtc = new Date(Date.now() - OVERLAP_MS);
    pollTimer = setInterval(tick, POLL_INTERVAL_MS);
  }
  if (!heartbeatTimer) {
    // Comentário SSE mantém a conexão viva através de proxies/load balancers
    heartbeatTimer = setInterval(() => {
      for (const res of clients) writeSafe(res, ': ping\n\n');
    }, HEARTBEAT_INTERVAL_MS);
  }
}

function stopLoopsIfIdle() {
  if (clients.size > 0) return;
  stopTelemetryBroadcaster();
}

export function stopTelemetryBroadcaster() {
  if (pollTimer) clearInterval(pollTimer);
  if (heartbeatTimer) clearInterval(heartbeatTimer);
  pollTimer = null;
  heartbeatTimer = null;
  lastCheckUtc = null;
}

export async function subscribeTelemetryStream(res: Response): Promise<() => void> {
  const unsubscribe = () => {
    res.off('close', unsubscribe);
    removeClient(res);
  };
  if (res.destroyed || res.writableEnded) return unsubscribe;
  clients.add(res);
  res.once('close', unsubscribe);
  ensureLoops();

  try {
    const initial = await getFullSnapshotPayload();
    if (initial && clients.has(res)) writeSafe(res, initial);
  } catch {
    // Cliente ainda receberá os deltas subsequentes
  }

  return unsubscribe;
}

export function getTelemetryStreamStats() {
  return { subscribers: clients.size, polling_active: pollTimer !== null, slow_disconnects: slowDisconnects };
}
