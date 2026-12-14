import { z } from 'zod';
import { usesEngineeringSql, queryLakehouseRows } from '../db/engineeringSql';
import { pgPool } from '../db/postgres';
import { standardizeCatalogAndSimulator } from './catalog-standardizer';
import { validateExternalHttpUrl } from '../utils/security';

export const EndpointSchema = z.object({
  endpoint_id: z
    .string()
    .min(2)
    .max(50)
    .regex(/^[A-Za-z0-9_.-]+$/, 'Use apenas letras, números, _, . ou -'),
  name: z.string().min(2).max(120),
  protocol: z.enum(['PI_AFSDK', 'PI_WEB_API', 'PI_SQL_RDBMS', 'OPC_CLASSIC', 'OPC_UA', 'MODBUS_TCP', 'MODBUS_RTU']),
  host: z.string().min(1).max(150),
  port: z.coerce.number().int().positive().nullable().optional(),
  unit_id: z.coerce.number().int().nonnegative().nullable().optional(),
  polling_default_ms: z.coerce.number().int().positive().default(1000),
  enabled: z.boolean().default(true),
  notes: z.string().max(300).nullable().optional(),
});

export async function ensureLakehouseSchema(): Promise<void> {
  if (usesEngineeringSql()) return;

  await pgPool.query(`
    CREATE TABLE IF NOT EXISTS acquisition_endpoints (
      endpoint_id VARCHAR(50) PRIMARY KEY,
      name VARCHAR(120) NOT NULL,
      protocol VARCHAR(30) NOT NULL CHECK (protocol IN ('PI_AFSDK', 'PI_WEB_API', 'PI_SQL_RDBMS', 'OPC_CLASSIC', 'OPC_UA', 'MODBUS_TCP', 'MODBUS_RTU')),
      host VARCHAR(150) NOT NULL,
      port INTEGER,
      unit_id INTEGER,
      polling_default_ms INTEGER NOT NULL DEFAULT 1000,
      enabled BOOLEAN DEFAULT true,
      notes TEXT,
      created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
    );
    DELETE FROM acquisition_endpoints WHERE endpoint_id = 'SIM_SYNTHETIC' OR protocol = 'SYNTHETIC_SIM';
    ALTER TABLE acquisition_endpoints DROP CONSTRAINT IF EXISTS acquisition_endpoints_protocol_check;
    ALTER TABLE acquisition_endpoints ADD CONSTRAINT acquisition_endpoints_protocol_check
      CHECK (protocol IN ('PI_AFSDK', 'PI_WEB_API', 'PI_SQL_RDBMS', 'OPC_CLASSIC', 'OPC_UA', 'MODBUS_TCP', 'MODBUS_RTU'));
  `);

  const countRes = await pgPool.query('SELECT COUNT(*)::int AS cnt FROM acquisition_endpoints');
  if (countRes.rows[0].cnt === 0) {
    await pgPool.query(
      `INSERT INTO acquisition_endpoints (endpoint_id, name, protocol, host, port, unit_id, polling_default_ms, enabled, notes)
       VALUES
         ('PI_ILSVPPI01', 'Servidor PI Produção (ILSVPPI01)', 'PI_AFSDK', 'ILSVPPI01', 5450, NULL, 5000, true, 'Coleta real via OSIsoft PI AF SDK no servidor ILSVPPI01')
       ON CONFLICT (endpoint_id) DO NOTHING;`
    );
  }

  await pgPool.query(`
    CREATE TABLE IF NOT EXISTS medallion_rules (
      rule_id SERIAL PRIMARY KEY,
      layer VARCHAR(10) NOT NULL CHECK (layer IN ('SILVER', 'GOLD')),
      name VARCHAR(120) NOT NULL,
      plant_id VARCHAR(50) NOT NULL DEFAULT 'ALL',
      deduplicate BOOLEAN DEFAULT true,
      only_good_quality BOOLEAN DEFAULT false,
      min_quality_pct NUMERIC(5,2) DEFAULT 0,
      aggregation_bucket VARCHAR(20) DEFAULT 'hour' CHECK (aggregation_bucket IN ('15m', 'hour', 'day')),
      compute_avg BOOLEAN DEFAULT true,
      compute_min_max BOOLEAN DEFAULT true,
      compute_stddev BOOLEAN DEFAULT true,
      enabled BOOLEAN DEFAULT true,
      updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
    );
  `);

  const rulesCnt = await pgPool.query('SELECT COUNT(*)::int AS cnt FROM medallion_rules');
  if (rulesCnt.rows[0].cnt === 0) {
    await pgPool.query(
      `INSERT INTO medallion_rules (
        layer, name, plant_id, deduplicate, only_good_quality, min_quality_pct,
        aggregation_bucket, compute_avg, compute_min_max, compute_stddev, enabled
      ) VALUES
        ('SILVER', 'Deduplicação & Tipagem Padrão (WAP)', 'ALL', true, false, 80.00, 'hour', true, true, true, true),
        ('GOLD', 'KPIs Horários Industriais (WAP)', 'ALL', true, false, 80.00, 'hour', true, true, true, true);`
    );
  }

  await pgPool.query(`
    CREATE TABLE IF NOT EXISTS medallion_models (
      model_id SERIAL PRIMARY KEY,
      model_name VARCHAR(80) UNIQUE NOT NULL,
      layer VARCHAR(10) NOT NULL CHECK (layer IN ('SILVER', 'GOLD')),
      materialization VARCHAR(10) NOT NULL CHECK (materialization IN ('VIEW', 'TABLE')),
      description TEXT,
      sql_query TEXT NOT NULL,
      is_pipeline_active BOOLEAN DEFAULT false,
      last_run_at TIMESTAMP WITH TIME ZONE,
      last_run_rows INTEGER,
      last_publish_uri TEXT,
      created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
    );
    ALTER TABLE medallion_models
    ADD COLUMN IF NOT EXISTS is_pipeline_active BOOLEAN DEFAULT false;
  `);

  await pgPool.query(`
    CREATE TABLE IF NOT EXISTS finops_tiers (
      tier_code VARCHAR(50) PRIMARY KEY,
      label VARCHAR(120) NOT NULL,
      description TEXT,
      default_ingestion_policy VARCHAR(40) NOT NULL DEFAULT 'POLL_OPERATIONAL',
      default_sampling_ms INTEGER NOT NULL DEFAULT 5000,
      default_enabled BOOLEAN NOT NULL DEFAULT true,
      created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
    );
  `);

  await pgPool.query(`
    INSERT INTO finops_tiers (tier_code, label, description, default_ingestion_policy, default_sampling_ms, default_enabled)
    VALUES
      ('TIER_1_CRITICAL_EVENT', 'Tier 1 · Evento Crítico (5s COV)', 'Proteção, Trip, Relés 86, Emergência e Disjuntores em Change-on-Value (5s).', 'CHANGE_ON_VALUE', 5000, true),
      ('TIER_2_SWITCHING', 'Tier 2 · Manobra & Equipamentos (10s COV)', 'Seccionadoras, Atuadores (Freio, Comporta, Válvula, Bomba, Excitação) e Sequências em Change-on-Value (10s).', 'CHANGE_ON_VALUE', 10000, true),
      ('TIER_2_OPERATIONAL', 'Tier 2 · Operacional (30s)', 'Variáveis-chave de geração e rede (MW, Hz, RPM) em 30s com Deadband.', 'DEADBAND_HYBRID', 30000, true),
      ('TIER_3_LOW_FREQ', 'Tier 3 · Baixa Frequência (60s)', 'Demais elétricas/mecânicas, Temperaturas (°C) em 60s com Deadband e Modos/Status em COV.', 'DEADBAND_HYBRID', 60000, true),
      ('TIER_3_BATCH', 'Tier 3 · Lote / Hidrologia (5 min)', 'Hidrologia, Reservatório, Sub-Bacias e Totalizadores (MWh) em janela de 5 minutos.', 'LOW_FREQ_POLL', 300000, true),
      ('TIER_4_DIAGNOSTIC', 'Tier 4 · Diagnóstico TI/PI (60s)', 'Infraestrutura PI, Ping ICMP, OPC Status e Watchdogs a 60s.', 'LOW_FREQ_POLL', 60000, true),
      ('TIER_4_EXCLUDED', 'Tier 4 · Excluído (FinOps)', 'Tags de teste, Scan=0, Archiving=0 ou internas do PI isoladas da ingestão.', 'DO_NOT_INGEST', 60000, false)
    ON CONFLICT (tier_code) DO UPDATE SET
      label = EXCLUDED.label,
      description = EXCLUDED.description,
      default_ingestion_policy = EXCLUDED.default_ingestion_policy,
      default_sampling_ms = EXCLUDED.default_sampling_ms,
      default_enabled = EXCLUDED.default_enabled,
      updated_at = CURRENT_TIMESTAMP;

    DELETE FROM finops_tiers
    WHERE tier_code = 'TIER_1_REALTIME'
      AND NOT EXISTS (SELECT 1 FROM tag_catalog WHERE finops_tier = 'TIER_1_REALTIME');
  `);

  await pgPool.query(`
    CREATE TABLE IF NOT EXISTS lakehouse_pipeline_runs (
      run_id VARCHAR(64) PRIMARY KEY,
      status VARCHAR(20) NOT NULL,
      pipeline_name VARCHAR(80) NOT NULL,
      partition_date VARCHAR(20),
      start_time TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
      end_time TIMESTAMP WITH TIME ZONE,
      error_summary TEXT,
      steps JSONB NOT NULL DEFAULT '[]'::jsonb
    );
  `);

  try {
    const stdResult = await standardizeCatalogAndSimulator();
    console.log(
      stdResult.skipped
        ? '[CatalogStandardizer] Catálogo ISA-95 já padronizado (seed inalterado); boot rápido sem reprocessar tags.'
        : `[CatalogStandardizer] Árvore ISA-95 padronizada: ${stdResult.plants} usinas, ${stdResult.units} áreas/UGs, ${stdResult.equipments} subsistemas, ${stdResult.tagsUpdated} tags.`
    );
  } catch (err) {
    console.error('[CatalogStandardizer] Erro ao padronizar catálogo na inicialização:', err);
  }
}

export async function listEndpoints() {
  return queryLakehouseRows(
    'SELECT * FROM acquisition_endpoints ORDER BY created_at DESC, endpoint_id ASC',
    'SELECT * FROM dbo.ENG_LAKEHOUSE_ENDPOINTS ORDER BY CREATED_AT DESC, ENDPOINT_ID ASC'
  );
}

export async function createEndpoint(input: z.infer<typeof EndpointSchema>) {
  const rows = await queryLakehouseRows(
    `INSERT INTO acquisition_endpoints (
      endpoint_id, name, protocol, host, port, unit_id, polling_default_ms, enabled, notes
    ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
    RETURNING *`,
    `INSERT dbo.ENG_LAKEHOUSE_ENDPOINTS (
      ENDPOINT_ID, NAME, PROTOCOL, HOST, PORT, UNIT_ID, POLLING_DEFAULT_MS, ENABLED, NOTES
    )
    OUTPUT inserted.*
    VALUES (@p1, @p2, @p3, @p4, @p5, @p6, @p7, @p8, @p9)`,
    [
      input.endpoint_id.trim().toUpperCase(),
      input.name.trim(),
      input.protocol,
      input.host.trim(),
      input.port ?? null,
      input.unit_id ?? null,
      input.polling_default_ms,
      input.enabled,
      input.notes?.trim() || null,
    ]
  );
  return rows[0];
}

export async function toggleEndpoint(endpointId: string, enabled: boolean) {
  const rows = await queryLakehouseRows(
    'UPDATE acquisition_endpoints SET enabled = $1 WHERE endpoint_id = $2 RETURNING *',
    'UPDATE dbo.ENG_LAKEHOUSE_ENDPOINTS SET ENABLED = @p1 OUTPUT inserted.* WHERE ENDPOINT_ID = @p2',
    [enabled, endpointId]
  );
  return rows[0] || null;
}

export async function deleteEndpoint(endpointId: string) {
  const rows = await queryLakehouseRows(
    'DELETE FROM acquisition_endpoints WHERE endpoint_id = $1 RETURNING endpoint_id',
    'DELETE dbo.ENG_LAKEHOUSE_ENDPOINTS OUTPUT deleted.ENDPOINT_ID WHERE ENDPOINT_ID = @p1',
    [endpointId]
  );
  return rows.length > 0;
}

export async function testPiWebApiConnection(inputUrl?: string) {
  const configuredUrl = (process.env.PI_WEB_API_URL || '').trim().replace(/\/+$/, '');
  const targetUrl = (inputUrl || configuredUrl).trim().replace(/\/+$/, '');
  if (!targetUrl) {
    return {
      ok: false,
      configured: false,
      message: 'PI_WEB_API_URL não configurada no ambiente (.env). Sistema operando em modo SIMULATION.',
    };
  }
  if (!/^https?:\/\//i.test(targetUrl)) {
    return {
      ok: false,
      configured: Boolean(configuredUrl),
      message: 'URL inválida: utilize http:// ou https://',
    };
  }

  let validatedUrl: URL;
  try {
    validatedUrl = await validateExternalHttpUrl(targetUrl, configuredUrl || undefined);
  } catch (err: unknown) {
    return {
      ok: false,
      configured: Boolean(configuredUrl),
      message: err instanceof Error ? err.message : 'URL de destino bloqueada pela política de segurança.',
    };
  }

  const headers: Record<string, string> = {
    Accept: 'application/json',
    'X-Requested-With': 'XMLHttpRequest',
  };
  const authType = (process.env.PI_WEB_API_AUTH_TYPE || 'BASIC').toUpperCase();
  const username = process.env.PI_WEB_API_USERNAME || '';
  const password = process.env.PI_WEB_API_PASSWORD || '';
  // Segurança: só envia credenciais do serviço para a MESMA origem configurada no .env,
  // evitando vazamento de usuário/senha para URLs arbitrárias informadas na UI.
  let sameOriginAsConfigured = false;
  try {
    sameOriginAsConfigured = Boolean(configuredUrl) && validatedUrl.origin === new URL(configuredUrl).origin;
  } catch {
    sameOriginAsConfigured = false;
  }
  if (authType === 'BASIC' && username && sameOriginAsConfigured) {
    const token = Buffer.from(`${username}:${password}`).toString('base64');
    headers.Authorization = `Basic ${token}`;
  }

  const startedAt = Date.now();
  try {
    const resp = await fetch(`${validatedUrl.toString().replace(/\/+$/, '')}/system/versions`, {
      headers,
      redirect: 'manual',
      signal: AbortSignal.timeout(5000),
    });
    const latencyMs = Date.now() - startedAt;
    if (!resp.ok) {
      return {
        ok: false,
        configured: true,
        status: resp.status,
        latency_ms: latencyMs,
        message: `PI Web API respondeu HTTP ${resp.status}`,
      };
    }
    const payload = await resp.json().catch(() => ({}));
    return {
      ok: true,
      configured: true,
      status: resp.status,
      latency_ms: latencyMs,
      versions: payload,
      message: 'Conexão com PI Web API validada com sucesso.',
    };
  } catch (err: unknown) {
    return {
      ok: false,
      configured: true,
      latency_ms: Date.now() - startedAt,
      message: err instanceof Error ? err.message : 'Falha ao conectar no PI Web API',
    };
  }
}
