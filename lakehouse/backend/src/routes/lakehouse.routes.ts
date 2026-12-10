import express, { Router, Request, Response } from 'express';
import { z } from 'zod';
import { isDuplicateLakehouseKey } from '../db/engineeringSql';
import {
  AuthenticatedRequest,
  requireAuth,
  requireLakehousePermission,
} from '../middleware/auth.middleware';
import { exportCatalogWorkbook, importCatalogWorkbook } from '../services/catalog-xlsx.service';
import {
  getMLOpsOverview,
  runBaselineEvaluationSnapshot,
  updateLifecyclePolicy,
  updateModelStage,
} from '../services/mlops.service';
import {
  applyFinOpsTierPolicy,
  createEndpoint,
  createMedallionModel,
  createMedallionRule,
  deleteEndpoint,
  deleteFinOpsTier,
  deleteMedallionModel,
  deleteMedallionRule,
  EndpointSchema,
  FinOpsTierSchema,
  getAddressCatalog,
  getFinOpsSummary,
  getMedallionSummary,
  getPipelineAnalysis,
  listEndpoints,
  listFinOpsTiers,
  listMedallionModels,
  listMedallionRules,
  materializeMedallionModel,
  MedallionModelSchema,
  MedallionRuleSchema,
  previewDuckSql,
  renameCatalogNode,
  testPiWebApiConnection,
  toggleCatalogScope,
  toggleEndpoint,
  toggleMedallionModelPipeline,
  triggerDagsterPartition,
  updateCatalogTagInline,
  updateMedallionRule,
  upsertFinOpsTier,
} from '../services/lakehouse.service';
import { createRateLimiter, isSafeIdentifier, sendInternalError } from '../utils/security';

export const lakehouseRouter = Router();

const requireDataRead = requireLakehousePermission('LAKEHOUSE_DADOS:VISUALIZAR', ['SUPERADMIN']);
const requireDataAdmin = requireLakehousePermission('LAKEHOUSE_DADOS:ADMINISTRAR_LAKEHOUSE', [
  'SUPERADMIN',
]);

lakehouseRouter.use(requireAuth, (req: AuthenticatedRequest, res: Response, next) => {
  if (req.method === 'GET' || req.method === 'HEAD') {
    return requireDataRead(req, res, next);
  }
  return requireDataAdmin(req, res, next);
});

const sqlPreviewRateLimiter = createRateLimiter({
  windowMs: 60_000,
  maxRequests: Number(process.env.SQL_PREVIEW_RATE_LIMIT_PER_MIN || 30),
  keyPrefix: 'sql_preview',
});

const xlsxImportRateLimiter = createRateLimiter({
  windowMs: 60_000,
  maxRequests: Number(process.env.XLSX_IMPORT_RATE_LIMIT_PER_MIN || 10),
  keyPrefix: 'xlsx_import',
});

lakehouseRouter.get('/endpoints', async (_req: Request, res: Response) => {
  try {
    const rows = await listEndpoints();
    return res.json(rows);
  } catch (err: unknown) {
    return sendInternalError(res, 'GET /api/lakehouse/endpoints', err);
  }
});

lakehouseRouter.post('/endpoints', async (req: Request, res: Response) => {
  const parsed = EndpointSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Payload inválido', details: parsed.error.flatten() });
  }

  try {
    const created = await createEndpoint(parsed.data);
    return res.status(201).json(created);
  } catch (err: unknown) {
    if (isDuplicateLakehouseKey(err)) {
      return res.status(409).json({ error: 'Endpoint já cadastrado com este ID.' });
    }
    return sendInternalError(res, 'POST /api/lakehouse/endpoints', err);
  }
});

lakehouseRouter.patch('/endpoints/:endpoint_id/toggle', async (req: Request, res: Response) => {
  if (!isSafeIdentifier(req.params.endpoint_id)) {
    return res.status(400).json({ error: 'endpoint_id inválido' });
  }
  const parsed = z.object({ enabled: z.boolean() }).safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Campo enabled obrigatório' });
  }

  try {
    const updated = await toggleEndpoint(req.params.endpoint_id, parsed.data.enabled);
    if (!updated) return res.status(404).json({ error: 'Endpoint não encontrado' });
    return res.json(updated);
  } catch (err: unknown) {
    return sendInternalError(res, 'PATCH /api/lakehouse/endpoints/:endpoint_id/toggle', err);
  }
});

lakehouseRouter.delete('/endpoints/:endpoint_id', async (req: Request, res: Response) => {
  if (!isSafeIdentifier(req.params.endpoint_id)) {
    return res.status(400).json({ error: 'endpoint_id inválido' });
  }
  try {
    const ok = await deleteEndpoint(req.params.endpoint_id);
    if (!ok) return res.status(404).json({ error: 'Endpoint não encontrado' });
    return res.json({ ok: true });
  } catch (err: unknown) {
    return sendInternalError(res, 'DELETE /api/lakehouse/endpoints/:endpoint_id', err);
  }
});

lakehouseRouter.get('/address-catalog', async (_req: Request, res: Response) => {
  try {
    const rows = await getAddressCatalog();
    return res.json(rows);
  } catch (err: unknown) {
    return sendInternalError(res, 'GET /api/lakehouse/address-catalog', err);
  }
});

lakehouseRouter.get('/medallion-summary', async (_req: Request, res: Response) => {
  try {
    const summary = await getMedallionSummary();
    return res.json(summary);
  } catch (err: unknown) {
    return sendInternalError(res, 'GET /api/lakehouse/medallion-summary', err);
  }
});

lakehouseRouter.get('/pipeline-analysis', async (_req: Request, res: Response) => {
  try {
    const analysis = await getPipelineAnalysis();
    return res.json(analysis);
  } catch (err: unknown) {
    return sendInternalError(res, 'GET /api/lakehouse/pipeline-analysis', err);
  }
});

lakehouseRouter.post('/materialize', async (req: Request, res: Response) => {
  const parsed = z
    .object({ partition_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) })
    .safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Informe partition_date no formato YYYY-MM-DD' });
  }

  try {
    const result = await triggerDagsterPartition(parsed.data.partition_date);
    return res.json(result);
  } catch (err: unknown) {
    return res.status(502).json({
      error: err instanceof Error ? err.message : 'Falha ao acionar Dagster',
    });
  }
});

lakehouseRouter.get('/rules', async (_req: Request, res: Response) => {
  try {
    const rules = await listMedallionRules();
    return res.json(rules);
  } catch (err: unknown) {
    return sendInternalError(res, 'GET /api/lakehouse/rules', err);
  }
});

lakehouseRouter.post('/rules', async (req: Request, res: Response) => {
  const parsed = MedallionRuleSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Payload inválido', details: parsed.error.flatten() });
  }

  try {
    const created = await createMedallionRule(parsed.data);
    return res.status(201).json(created);
  } catch (err: unknown) {
    return sendInternalError(res, 'POST /api/lakehouse/rules', err);
  }
});

lakehouseRouter.put('/rules/:rule_id', async (req: Request, res: Response) => {
  const ruleId = Number(req.params.rule_id);
  if (!Number.isInteger(ruleId)) {
    return res.status(400).json({ error: 'rule_id inválido' });
  }

  const parsed = MedallionRuleSchema.partial().safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Payload inválido', details: parsed.error.flatten() });
  }

  try {
    const updated = await updateMedallionRule(ruleId, parsed.data);
    if (!updated) return res.status(404).json({ error: 'Regra não encontrada' });
    return res.json(updated);
  } catch (err: unknown) {
    return sendInternalError(res, 'PUT /api/lakehouse/rules/:rule_id', err);
  }
});

lakehouseRouter.delete('/rules/:rule_id', async (req: Request, res: Response) => {
  const ruleId = Number(req.params.rule_id);
  if (!Number.isInteger(ruleId)) {
    return res.status(400).json({ error: 'rule_id inválido' });
  }

  try {
    const ok = await deleteMedallionRule(ruleId);
    if (!ok) return res.status(404).json({ error: 'Regra não encontrada' });
    return res.json({ ok: true });
  } catch (err: unknown) {
    return sendInternalError(res, 'DELETE /api/lakehouse/rules/:rule_id', err);
  }
});

lakehouseRouter.post('/sql/preview', sqlPreviewRateLimiter, async (req: Request, res: Response) => {
  const parsed = z.object({ sql: z.string().min(1).max(10000) }).safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Informe uma query SQL válida.' });
  }

  try {
    const result = await previewDuckSql(parsed.data.sql);
    return res.json(result);
  } catch (err: unknown) {
    return res.status(400).json({ error: err instanceof Error ? err.message : 'Erro ao executar SQL no DuckDB' });
  }
});

lakehouseRouter.get('/models', async (_req: Request, res: Response) => {
  try {
    const rows = await listMedallionModels();
    return res.json(rows);
  } catch (err: unknown) {
    return sendInternalError(res, 'GET /api/lakehouse/models', err);
  }
});

lakehouseRouter.post('/models', async (req: Request, res: Response) => {
  const parsed = MedallionModelSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Modelo inválido', details: parsed.error.flatten() });
  }

  try {
    const saved = await createMedallionModel(parsed.data);
    return res.status(201).json(saved);
  } catch (err: unknown) {
    return res.status(400).json({ error: err instanceof Error ? err.message : 'Erro ao salvar modelo' });
  }
});

lakehouseRouter.post('/models/:model_id/materialize', async (req: Request, res: Response) => {
  const modelId = Number(req.params.model_id);
  if (!Number.isInteger(modelId)) {
    return res.status(400).json({ error: 'model_id inválido' });
  }

  try {
    const updated = await materializeMedallionModel(modelId);
    if (!updated) return res.status(404).json({ error: 'Modelo não encontrado' });
    return res.json(updated);
  } catch (err: unknown) {
    return res.status(400).json({ error: err instanceof Error ? err.message : 'Erro ao materializar modelo' });
  }
});

lakehouseRouter.post('/models/:model_id/toggle-pipeline', async (req: Request, res: Response) => {
  const modelId = Number(req.params.model_id);
  if (!Number.isInteger(modelId)) {
    return res.status(400).json({ error: 'model_id inválido' });
  }

  const parsed = z.object({ active: z.boolean() }).safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Campo active obrigatório' });
  }

  try {
    const updated = await toggleMedallionModelPipeline(modelId, parsed.data.active);
    if (!updated) return res.status(404).json({ error: 'Modelo não encontrado' });
    return res.json(updated);
  } catch (err: unknown) {
    return sendInternalError(res, 'POST /api/lakehouse/models/:model_id/toggle-pipeline', err);
  }
});

lakehouseRouter.delete('/models/:model_id', async (req: Request, res: Response) => {
  const modelId = Number(req.params.model_id);
  if (!Number.isInteger(modelId)) {
    return res.status(400).json({ error: 'model_id inválido' });
  }

  try {
    const ok = await deleteMedallionModel(modelId);
    if (!ok) return res.status(404).json({ error: 'Modelo não encontrado' });
    return res.json({ ok: true });
  } catch (err: unknown) {
    return sendInternalError(res, 'DELETE /api/lakehouse/models/:model_id', err);
  }
});

lakehouseRouter.get('/finops', async (_req: Request, res: Response) => {
  try {
    const summary = await getFinOpsSummary();
    return res.json(summary);
  } catch (err: unknown) {
    return sendInternalError(res, 'GET /api/lakehouse/finops', err);
  }
});

lakehouseRouter.get('/finops/tiers', async (_req: Request, res: Response) => {
  try {
    const tiers = await listFinOpsTiers();
    return res.json(tiers);
  } catch (err: unknown) {
    return sendInternalError(res, 'GET /api/lakehouse/finops/tiers', err);
  }
});

lakehouseRouter.post('/finops/tiers', async (req: Request, res: Response) => {
  const parsed = FinOpsTierSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Payload inválido para Tier FinOps', details: parsed.error.flatten() });
  }
  try {
    const saved = await upsertFinOpsTier(parsed.data);
    return res.json(saved);
  } catch (err: unknown) {
    return sendInternalError(res, 'POST /api/lakehouse/finops/tiers', err);
  }
});

lakehouseRouter.delete('/finops/tiers/:tier_code', async (req: Request, res: Response) => {
  if (!/^[A-Za-z0-9_]+$/.test(req.params.tier_code)) {
    return res.status(400).json({ error: 'tier_code inválido' });
  }
  const reassignTo = typeof req.query.reassign_to === 'string' ? req.query.reassign_to : undefined;
  try {
    const result = await deleteFinOpsTier(req.params.tier_code, reassignTo);
    if (!result.deleted) return res.status(404).json({ error: 'Tier não encontrado' });
    return res.json(result);
  } catch (err: unknown) {
    return res.status(400).json({ error: err instanceof Error ? err.message : 'Erro ao excluir tier' });
  }
});

lakehouseRouter.post('/finops/apply-tier', async (req: Request, res: Response) => {
  const parsed = z
    .object({
      finops_tier: z.string().min(2).max(50),
      enabled: z.boolean(),
      sampling_interval_ms: z.coerce.number().int().positive().optional(),
    })
    .safeParse(req.body);

  if (!parsed.success) {
    return res.status(400).json({ error: 'Payload inválido', details: parsed.error.flatten() });
  }

  try {
    const result = await applyFinOpsTierPolicy(
      parsed.data.finops_tier,
      parsed.data.enabled,
      parsed.data.sampling_interval_ms
    );
    return res.json(result);
  } catch (err: unknown) {
    return sendInternalError(res, 'POST /api/lakehouse/finops/apply-tier', err);
  }
});

lakehouseRouter.post('/pi/test-connection', async (req: Request, res: Response) => {
  const url = typeof req.body?.url === 'string' ? req.body.url : undefined;
  try {
    const result = await testPiWebApiConnection(url);
    return res.json(result);
  } catch (err: unknown) {
    return sendInternalError(res, 'POST /api/lakehouse/pi/test-connection', err);
  }
});

lakehouseRouter.put('/finops/lifecycle/:layer', async (req: Request, res: Response) => {
  const parsed = z
    .object({
      retention_days: z.coerce.number().int().min(1).max(3650),
      compaction_enabled: z.boolean(),
    })
    .safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Payload inválido', details: parsed.error.flatten() });
  }
  try {
    const updated = await updateLifecyclePolicy(
      req.params.layer,
      parsed.data.retention_days,
      parsed.data.compaction_enabled
    );
    if (!updated) return res.status(404).json({ error: 'Camada não encontrada' });
    return res.json(updated);
  } catch (err: unknown) {
    return sendInternalError(res, 'PUT /api/lakehouse/finops/lifecycle/:layer', err);
  }
});

lakehouseRouter.get('/mlops/overview', async (_req: Request, res: Response) => {
  try {
    const overview = await getMLOpsOverview();
    return res.json(overview);
  } catch (err: unknown) {
    return sendInternalError(res, 'GET /api/lakehouse/mlops/overview', err);
  }
});

lakehouseRouter.patch('/mlops/models/:model_id/stage', async (req: Request, res: Response) => {
  const modelId = Number(req.params.model_id);
  const parsed = z.object({ stage: z.enum(['STAGING', 'PRODUCTION', 'ARCHIVED']) }).safeParse(req.body);
  if (!Number.isInteger(modelId) || !parsed.success) {
    return res.status(400).json({ error: 'Parâmetros inválidos' });
  }
  try {
    const updated = await updateModelStage(modelId, parsed.data.stage);
    if (!updated) return res.status(404).json({ error: 'Modelo não encontrado' });
    return res.json(updated);
  } catch (err: unknown) {
    return sendInternalError(res, 'PATCH /api/lakehouse/mlops/models/:model_id/stage', err);
  }
});

lakehouseRouter.post('/mlops/run-baseline', async (_req: Request, res: Response) => {
  try {
    const result = await runBaselineEvaluationSnapshot();
    return res.json(result);
  } catch (err: unknown) {
    return sendInternalError(res, 'POST /api/lakehouse/mlops/run-baseline', err);
  }
});

lakehouseRouter.patch(
  '/catalog/toggle-scope',
  requireDataAdmin,
  async (req: Request, res: Response) => {
    const parsed = z
      .object({
        scope: z.enum(['TAG', 'EQUIPMENT', 'UNIT', 'PLANT']),
        id: z.string().trim().min(1).max(160),
        enabled: z.boolean(),
      })
      .safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'Escopo inválido (informe scope, id e enabled).' });
    }
    try {
      const result = await toggleCatalogScope(parsed.data.scope, parsed.data.id, parsed.data.enabled);
      return res.json(result);
    } catch (err: unknown) {
      return sendInternalError(res, 'PATCH /api/lakehouse/catalog/toggle-scope', err);
    }
  }
);

lakehouseRouter.patch(
  '/catalog/rename-node',
  requireDataAdmin,
  async (req: Request, res: Response) => {
    const parsed = z
      .object({
        scope: z.enum(['PLANT', 'UNIT', 'EQUIPMENT']),
        id: z.string().trim().min(1).max(160),
        name: z.string().trim().min(1).max(160),
      })
      .safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'Dados inválidos para renomear nó (informe scope, id e name).' });
    }
    try {
      const updated = await renameCatalogNode(parsed.data.scope, parsed.data.id, parsed.data.name);
      if (!updated) return res.status(404).json({ error: 'Nó não encontrado.' });
      return res.json(updated);
    } catch (err: unknown) {
      return sendInternalError(res, 'PATCH /api/lakehouse/catalog/rename-node', err);
    }
  }
);

lakehouseRouter.patch(
  '/catalog/tag/:tagId',
  requireDataAdmin,
  async (req: Request, res: Response) => {
    const tagId = String(req.params.tagId || '').trim();
    if (!tagId) return res.status(400).json({ error: 'tagId obrigatório.' });
    const parsed = z
      .object({
        description: z.string().trim().min(1).max(255).optional(),
        tag_type: z.enum(['ANALOG', 'DIGITAL']).optional(),
        enabled: z.boolean().optional(),
      })
      .safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'Payload inválido para edição do ponto.' });
    }
    try {
      const updated = await updateCatalogTagInline(tagId, parsed.data);
      if (!updated) return res.status(404).json({ error: 'Ponto não encontrado.' });
      return res.json(updated);
    } catch (err: unknown) {
      return sendInternalError(res, 'PATCH /api/lakehouse/catalog/tag/:tagId', err);
    }
  }
);

lakehouseRouter.get('/catalog/export-xlsx', async (_req: Request, res: Response) => {
  try {
    const buf = await exportCatalogWorkbook();
    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    );
    res.setHeader('Content-Disposition', 'attachment; filename="lakehouse_catalogo_isa95.xlsx"');
    return res.send(buf);
  } catch (err: unknown) {
    return sendInternalError(res, 'GET /api/lakehouse/catalog/export-xlsx', err);
  }
});

lakehouseRouter.post(
  '/catalog/import-xlsx',
  xlsxImportRateLimiter,
  express.json({ limit: '15mb' }),
  async (req: AuthenticatedRequest, res: Response) => {
    const parsed = z
      .object({
        file_base64: z.string().min(10),
        dry_run: z.boolean().optional().default(false),
      })
      .safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'Envie file_base64 (arquivo .xlsx codificado em base64).' });
    }

    try {
      const cleanB64 = parsed.data.file_base64.replace(/^data:[^;]+;base64,/, '');
      const buf = Buffer.from(cleanB64, 'base64');
      const summary = await importCatalogWorkbook(buf, {
        dryRun: parsed.data.dry_run,
        changedBy: `EXCEL_IMPORT:${req.user?.username || 'superadmin'}`,
      });
      if (summary.errors.length > 0 && !parsed.data.dry_run) {
        return res.status(400).json(summary);
      }
      return res.json(summary);
    } catch (err: unknown) {
      return res.status(400).json({ error: err instanceof Error ? err.message : 'Erro ao importar Excel' });
    }
  }
);
