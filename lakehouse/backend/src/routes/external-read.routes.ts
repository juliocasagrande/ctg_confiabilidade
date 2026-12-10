import { Request, Response, Router } from 'express';
import { queryEngineeringSql, usesEngineeringSql } from '../db/engineeringSql';
import { pgPool } from '../db/postgres';
import { verifyCtgProxyContext } from '../services/auth.service';

export const externalReadRouter = Router();
const PERMISSION = 'API_LEITURA:CONSULTAR';
const MAX_ACTIVE = 2;
let active = 0;

const TAG_SOURCE = ' FROM tag_catalog t JOIN equipment e ON e.equipment_id = t.equipment_id'
  + ' JOIN generation_unit u ON u.unit_id = e.unit_id';
const TAG_COLUMNS = 't.tag_id, u.plant_id, u.unit_id, t.tag_type, t.engineering_unit';
const SQL_SERVER_TAGS = `
  FROM dbo.ENG_LAKEHOUSE_TAGS t
  JOIN dbo.ENG_LAKEHOUSE_EQUIPAMENTOS e ON e.EQUIPMENT_ID = t.EQUIPMENT_ID
  JOIN dbo.ENG_LAKEHOUSE_UNIDADES u ON u.UNIT_ID = e.UNIT_ID
`;
const SQL_SERVER_TAG_COLUMNS = `
  t.TAG_ID AS tag_id, u.PLANT_ID AS plant_id, u.UNIT_ID AS unit_id,
  t.TAG_TYPE AS tag_type, t.ENGINEERING_UNIT AS engineering_unit
`;
const SCOPED_PLANTS = `SELECT [value] COLLATE Latin1_General_100_BIN2 FROM OPENJSON(@plants)`;

async function readFromSqlServer(
  resource: string,
  plantIds: string[],
  after: string,
  limit: number,
  plantId: string | null,
  tagId: string | null
) {
  const plants = JSON.stringify(plantIds);
  if (resource === 'latest') {
    return queryEngineeringSql(`
      SELECT ${SQL_SERVER_TAG_COLUMNS}, l.EVENT_TIME_UTC AS event_time_utc,
             CONVERT(nvarchar(32), l.VALUE) AS value, l.QUALITY_CODE AS quality_code
      ${SQL_SERVER_TAGS}
      JOIN dbo.ENG_LAKEHOUSE_ULTIMA_LEITURA l ON l.TAG_ID = t.TAG_ID
      WHERE t.TAG_ID = @tagId AND u.PLANT_ID IN (${SCOPED_PLANTS}) AND t.ENABLED = 1
    `, { plants, tagId }, 2000);
  }
  if (resource === 'plants') {
    return queryEngineeringSql(`
      SELECT TOP (@limit) PLANT_ID AS plant_id, NAME AS name
      FROM dbo.ENG_LAKEHOUSE_USINAS
      WHERE PLANT_ID IN (${SCOPED_PLANTS}) AND PLANT_ID > @after
      ORDER BY PLANT_ID
    `, { plants, after, limit }, 2000);
  }
  return queryEngineeringSql(`
    SELECT TOP (@limit) ${SQL_SERVER_TAG_COLUMNS}, LEFT(t.DESCRIPTION, 256) AS description
    ${SQL_SERVER_TAGS}
    WHERE u.PLANT_ID IN (${SCOPED_PLANTS}) AND t.TAG_ID > @after AND t.ENABLED = 1
      AND (@plantId IS NULL OR u.PLANT_ID = @plantId)
    ORDER BY t.TAG_ID
  `, { plants, after, limit, plantId }, 2000);
}

function sendRows(res: Response, resource: string, rows: Record<string, unknown>[], limit: number) {
  if (resource === 'latest') return res.json({ data: rows[0] ?? null });
  const key = resource === 'plants' ? 'plant_id' : 'tag_id';
  const data = rows.slice(0, limit);
  return res.json({ data, next_cursor: rows.length > limit ? data[data.length - 1][key] : null });
}

function hasAllowedPlantIds(request: Request) {
  const user = verifyCtgProxyContext(request.get('x-ctg-auth-context'), request.get('x-ctg-auth-signature'));
  return user?.permissions?.includes(PERMISSION) ? user.read_plant_ids : undefined;
}

externalReadRouter.get('/:resource', async (req: Request, res: Response) => {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'GET') return res.set('Allow', 'GET').sendStatus(405);
  const plantIds = hasAllowedPlantIds(req);
  if (!plantIds) return res.status(403).json({ error: 'Contexto de leitura autorizado obrigatório.' });
  const resource = req.params.resource;
  const limit = Number(req.query.limit ?? 25);
  const after = typeof req.query.after === 'string' ? req.query.after : '';
  const plantId = typeof req.query.plant_id === 'string' ? req.query.plant_id : null;
  const tagId = typeof req.query.tag_id === 'string' ? req.query.tag_id : null;
  if (!['plants', 'tags', 'latest'].includes(resource)) return res.sendStatus(404);
  if (!Number.isInteger(limit) || limit < 1 || limit > 100 || after.length > 100 || (plantId?.length ?? 0) > 50 ||
      (resource === 'latest' && (!tagId || tagId.length > 100))) {
    return res.status(400).json({ error: 'Parâmetros inválidos.' });
  }
  if (plantIds.length === 0 || (plantId && !plantIds.includes(plantId))) {
    return res.json(resource === 'latest' ? { data: null } : { data: [], next_cursor: null });
  }
  if (active >= MAX_ACTIVE) return res.set('Retry-After', '2').sendStatus(503);

  active += 1;
  try {
    if (usesEngineeringSql()) {
      const rows = await readFromSqlServer(resource, plantIds, after, limit + 1, plantId, tagId);
      return sendRows(res, resource, rows, limit);
    }
    const client = await pgPool.connect();
    try {
      await client.query('BEGIN READ ONLY');
      await client.query("SET LOCAL statement_timeout = '2s'");
      if (resource === 'latest') {
        const result = await client.query(
          'SELECT ' + TAG_COLUMNS + ', l.event_time_utc, l.value, l.quality_code' + TAG_SOURCE
          + ' JOIN telemetry_latest l ON l.tag_id = t.tag_id'
          + ' WHERE t.tag_id = $1 AND u.plant_id = ANY($2::text[]) AND t.enabled IS TRUE',
          [tagId, plantIds]
        );
        return sendRows(res, resource, result.rows, limit);
      }

      const result = resource === 'plants'
        ? await client.query(
          'SELECT plant_id, name FROM plant WHERE plant_id = ANY($1::text[]) AND plant_id > $2 ORDER BY plant_id LIMIT $3',
          [plantIds, after, limit + 1]
        )
        : await client.query(
          'SELECT ' + TAG_COLUMNS + ', LEFT(t.description, 256) AS description' + TAG_SOURCE
          + ' WHERE u.plant_id = ANY($1::text[]) AND t.tag_id > $2 AND t.enabled IS TRUE'
          + ' AND ($4::text IS NULL OR u.plant_id = $4) ORDER BY t.tag_id LIMIT $3',
          [plantIds, after, limit + 1, plantId]
        );
      return sendRows(res, resource, result.rows, limit);
    } finally {
      try {
        await client.query('ROLLBACK');
        client.release();
      } catch {
        client.release(true);
      }
    }
  } catch (error) {
    console.error('Consulta externa Lakehouse falhou:', (error as { code?: string }).code || 'erro de consulta');
    if (!res.headersSent) return res.set('Retry-After', '2').sendStatus(503);
  } finally {
    active -= 1;
  }
});

externalReadRouter.all('/:resource', (_req, res) => res.set('Allow', 'GET').sendStatus(405));
