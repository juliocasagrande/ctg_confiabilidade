import { Router, Request, Response } from 'express';
import { requireLakehousePermission } from '../middleware/auth.middleware';
import {
  exportTelemetryRange,
  getPointHealthDetails,
  getTelemetryHistory,
} from '../services/telemetry.service';
import { subscribeTelemetryStream } from '../services/telemetry-broadcaster';
import { createRateLimiter, csvCell, sendInternalError } from '../utils/security';

const MAX_EXPORT_TAGS = Number(process.env.MAX_EXPORT_TAGS || 300);

export const telemetryRouter = Router();

const requirePointHealth = requireLakehousePermission('GERAL:SAUDE_PI_MDM', [
  'VIEWER',
  'ADMIN',
  'SUPERADMIN',
]);

const exportRateLimiter = createRateLimiter({
  windowMs: 60_000,
  maxRequests: Number(process.env.EXPORT_RATE_LIMIT_PER_MIN || 30),
  keyPrefix: 'telemetry_export',
});

telemetryRouter.get('/point-health', requirePointHealth, async (req: Request, res: Response) => {
  const tagId = typeof req.query.tag_id === 'string' ? req.query.tag_id.trim() : '';
  if (!tagId || tagId.length > 100) {
    return res.status(400).json({ error: 'tag_id inválido ou obrigatório' });
  }

  try {
    const details = await getPointHealthDetails(tagId);
    if (!details) {
      return res.status(404).json({ error: 'Ponto não encontrado' });
    }
    return res.json(details);
  } catch (err: unknown) {
    return sendInternalError(res, 'GET /api/telemetry/point-health', err);
  }
});

telemetryRouter.get('/history', async (req: Request, res: Response) => {
  const tagId = typeof req.query.tag_id === 'string' ? req.query.tag_id.trim() : '';
  const limit = req.query.limit ? Number(req.query.limit) : 100;

  if (!tagId || tagId.length > 100) {
    return res.status(400).json({ error: 'tag_id inválido ou obrigatório' });
  }

  try {
    const rows = await getTelemetryHistory(tagId, limit);
    return res.json(rows);
  } catch (err: unknown) {
    return sendInternalError(res, 'GET /api/telemetry/history', err);
  }
});

telemetryRouter.get('/export', exportRateLimiter, async (req: Request, res: Response) => {
  const rawTagIds = typeof req.query.tag_ids === 'string' ? req.query.tag_ids : '';
  const tagIds = rawTagIds
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  if (tagIds.length === 0) {
    return res.status(400).json({ error: 'Selecione ao menos um ativo/tag em tag_ids' });
  }
  if (tagIds.length > MAX_EXPORT_TAGS) {
    return res.status(400).json({
      error: `Exportação limitada a ${MAX_EXPORT_TAGS} tags por requisição (proteção de custo/memória).`,
    });
  }

  const startIso = typeof req.query.start === 'string' && req.query.start ? req.query.start : undefined;
  const endIso = typeof req.query.end === 'string' && req.query.end ? req.query.end : undefined;
  if (startIso && Number.isNaN(Date.parse(startIso))) {
    return res.status(400).json({ error: 'Parâmetro start inválido (use formato ISO-8601).' });
  }
  if (endIso && Number.isNaN(Date.parse(endIso))) {
    return res.status(400).json({ error: 'Parâmetro end inválido (use formato ISO-8601).' });
  }

  const limit = req.query.limit ? Number(req.query.limit) : 20000;
  const format = typeof req.query.format === 'string' ? req.query.format.toLowerCase() : 'json';

  try {
    const rows = await exportTelemetryRange({ tagIds, startIso, endIso, limit });
    if (format === 'ndjson') {
      res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
      res.setHeader('Content-Disposition', 'attachment; filename="telemetria_export.ndjson"');
      for (const r of rows) res.write(`${JSON.stringify(r)}\n`);
      return res.end();
    }
    if (format === 'csv') {
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', 'attachment; filename="telemetria_export.csv"');
      res.write('tag_id,event_time_utc,value,quality_code\n');
      for (const r of rows) {
        res.write(
          `${csvCell(r.tag_id ?? '')},${csvCell(r.event_time_utc)},${csvCell(r.value)},${csvCell(r.quality_code)}\n`
        );
      }
      return res.end();
    }
    return res.json(rows);
  } catch (err: unknown) {
    const status = typeof (err as { statusCode?: number })?.statusCode === 'number'
      ? (err as { statusCode: number }).statusCode
      : 500;
    if (status === 503) {
      res.setHeader('Retry-After', '2');
      const message = err instanceof Error ? err.message : 'Serviço temporariamente indisponível';
      return res.status(503).json({ error: message });
    }
    return sendInternalError(res, 'GET /api/telemetry/export', err);
  }
});

async function handleSseStream(req: Request, res: Response) {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();
  // Instrui o EventSource a reconectar após 3s em caso de queda
  res.write('retry: 3000\n\n');

  let closed = false;
  let unsubscribe: (() => void) | null = null;

  req.on('close', () => {
    closed = true;
    unsubscribe?.();
    res.end();
  });

  // Polling único compartilhado entre todos os clientes (ver telemetry-broadcaster.ts)
  const unsub = await subscribeTelemetryStream(res);
  if (closed) {
    unsub();
  } else {
    unsubscribe = unsub;
  }
}

telemetryRouter.get('/stream', handleSseStream);
telemetryRouter.get('/live', handleSseStream);
