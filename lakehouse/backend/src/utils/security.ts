import dns from 'dns/promises';
import net from 'net';
import { NextFunction, Request, Response } from 'express';

const SAFE_ID_REGEX = /^[A-Za-z0-9_.-]+$/;
const SAFE_MODEL_NAME_REGEX = /^[a-z][a-z0-9_]*$/;

export function isSafeIdentifier(value: string): boolean {
  return SAFE_ID_REGEX.test(value) && !value.includes('..');
}

export function isSafeTagId(value: string): boolean {
  if (!value || value.length > 100) return false;
  if (/[\x00-\x1f\x7f]/.test(value)) return false;
  if (value.includes('/') || value.includes('\\') || value.includes('..')) return false;
  return true;
}

export function isSafeModelName(value: string): boolean {
  return SAFE_MODEL_NAME_REGEX.test(value);
}

/**
 * Remove literais de string mantendo uma versão estrutural para análise de palavras-chave SQL
 * e valida balanceamento de aspas, parênteses, comentários e funções perigosas no DuckDB.
 */
export function assertReadOnlyDuckSql(rawSql: string): string {
  const trimmed = rawSql.trim().replace(/;+\s*$/, '');
  if (!trimmed) {
    throw new Error('Informe uma query SQL.');
  }
  if (trimmed.length > 10000) {
    throw new Error('Query SQL excede o tamanho máximo permitido (10.000 caracteres).');
  }
  if (/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(trimmed)) {
    throw new Error('Query SQL contém caracteres de controle inválidos.');
  }

  let stripped = '';
  let parenDepth = 0;
  let inSingle = false;
  let inDouble = false;

  for (let i = 0; i < trimmed.length; i += 1) {
    const ch = trimmed[i];
    const next = trimmed[i + 1] ?? '';

    if (inSingle) {
      if (ch === "'" && next === "'") {
        i += 1;
        continue;
      }
      if (ch === "'") {
        inSingle = false;
        stripped += ' ';
      }
      continue;
    }

    if (inDouble) {
      if (ch === '"' && next === '"') {
        i += 1;
        continue;
      }
      if (ch === '"') {
        inDouble = false;
        stripped += ' ';
      }
      continue;
    }

    if (ch === '-' && next === '-') {
      throw new Error('Comentários SQL (--) não são permitidos no SQL Studio.');
    }
    if (ch === '/' && next === '*') {
      throw new Error('Comentários SQL (/* */) não são permitidos no SQL Studio.');
    }
    if (ch === ';') {
      throw new Error('Apenas uma instrução SQL por execução é permitida.');
    }
    if (ch === "'") {
      inSingle = true;
      continue;
    }
    if (ch === '"') {
      inDouble = true;
      continue;
    }
    if (ch === '(') {
      parenDepth += 1;
    } else if (ch === ')') {
      parenDepth -= 1;
      if (parenDepth < 0) {
        throw new Error('Parênteses desbalanceados na query SQL.');
      }
    }

    stripped += ch;
  }

  if (inSingle || inDouble) {
    throw new Error('Aspas não fechadas na query SQL.');
  }
  if (parenDepth !== 0) {
    throw new Error('Parênteses desbalanceados na query SQL.');
  }

  const normalized = stripped.trim();
  if (!/^(SELECT|WITH)\b/i.test(normalized)) {
    throw new Error('Apenas consultas de leitura (SELECT / WITH) são permitidas no Studio.');
  }

  const forbiddenKeywords =
    /\b(INSERT|UPDATE|DELETE|DROP|ALTER|CREATE|COPY|ATTACH|DETACH|PRAGMA|CALL|EXPORT|IMPORT|SET|RESET|USE|LOAD|INSTALL|DESCRIBE|SUMMARIZE|EXPLAIN|VACUUM|CHECKPOINT|FORCE|PIVOT|UNPIVOT)\b/i;
  if (forbiddenKeywords.test(normalized)) {
    throw new Error('Comando não permitido no modo de pré-visualização.');
  }

  const forbiddenFunctions =
    /\b(duckdb_[a-z0-9_]*|pragma_[a-z0-9_]*|current_setting|getenv|system|read_csv|read_csv_auto|read_text|read_blob|read_json|read_json_auto|read_ndjson|read_ndjson_auto|read_ndjson_objects|read_parquet|parquet_scan|parquet_metadata|parquet_schema|parquet_file_metadata|parquet_kv_metadata|glob|ls|http_get|http_post|iceberg_scan|delta_scan|sqlite_scan|postgres_scan|mysql_scan|excel_scan|st_read|read_xlsx)\b/i;
  if (forbiddenFunctions.test(normalized)) {
    throw new Error('Função de sistema, arquivo externo ou rede não permitida no SQL Studio. Utilize as views do workspace.');
  }

  if (/\b(s3|https?|file|hf|gs|az|abfss):\/\//i.test(trimmed)) {
    throw new Error('Acesso direto a URIs externas não é permitido no SQL Studio. Utilize as views bronze_raw, silver_telemetry ou gold_hourly_kpis.');
  }

  return trimmed;
}

const BLOCKED_INTERNAL_HOSTS = new Set([
  'localhost',
  'localhost.localdomain',
  'postgres',
  'minio',
  'dagster',
  'dagster-daemon',
  'backend',
  'frontend',
  'ingestion-worker',
  'metadata.google.internal',
  'metadata',
]);

function isBlockedIpAddress(ip: string): boolean {
  const clean = ip.toLowerCase().replace(/^::ffff:/, '');
  const version = net.isIP(clean);
  if (version === 4) {
    const parts = clean.split('.').map(Number);
    if (parts.length !== 4 || parts.some((n) => Number.isNaN(n))) return true;
    const [a, b] = parts;
    if (a === 0 || a === 127) return true; // Unspecified / Loopback
    if (a === 169 && b === 254) return true; // Link-local / Cloud metadata
    if (a === 255) return true;
    return false;
  }
  if (version === 6) {
    if (clean === '::' || clean === '::1') return true;
    if (clean.startsWith('fe80:')) return true; // Link-local
    return false;
  }
  return true;
}

/**
 * Valida URL externa para evitar SSRF contra loopback, metadados cloud e serviços internos Docker.
 * Se a origem coincidir com a URL configurada no servidor (.env), permite a conexão normalmente.
 */
export async function validateExternalHttpUrl(rawUrl: string, configuredUrl?: string): Promise<URL> {
  const parsed = new URL(rawUrl);
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('URL inválida: utilize http:// ou https://');
  }
  if (parsed.username || parsed.password) {
    throw new Error('Credenciais embutidas na URL não são permitidas.');
  }

  if (configuredUrl) {
    try {
      const configuredOrigin = new URL(configuredUrl).origin;
      if (parsed.origin === configuredOrigin) {
        return parsed;
      }
    } catch {
      // ignora configuredUrl inválida
    }
  }

  const host = parsed.hostname.toLowerCase();
  if (!host || BLOCKED_INTERNAL_HOSTS.has(host)) {
    throw new Error('Destino não permitido para teste de conexão.');
  }

  if (net.isIP(host)) {
    if (isBlockedIpAddress(host)) {
      throw new Error('Endereço IP de destino não permitido (loopback/metadados).');
    }
    return parsed;
  }

  const resolved = await dns.lookup(host, { all: true });
  if (resolved.length === 0 || resolved.some((entry) => isBlockedIpAddress(entry.address))) {
    throw new Error('Host de destino resolve para endereço não permitido.');
  }
  return parsed;
}

/**
 * Serializa célula CSV com escape RFC 4180 e mitigação de CSV Formula Injection (CWE-1236).
 */
export function csvCell(value: unknown): string {
  if (value === null || value === undefined) return '""';
  if (typeof value === 'number') {
    return Number.isFinite(value) ? String(value) : '""';
  }
  let text = String(value);
  if (/^[=+\-@\t\r]/.test(text)) {
    text = `'${text}`;
  }
  return `"${text.replace(/"/g, '""')}"`;
}

export function sendInternalError(res: Response, context: string, err: unknown): Response {
  console.error(`[API Error] ${context}:`, err);
  if (res.headersSent) return res;
  return res.status(500).json({ error: 'Erro interno no servidor.' });
}

export function createRateLimiter(options: {
  windowMs: number;
  maxRequests: number;
  keyPrefix: string;
  message?: string;
}) {
  const buckets = new Map<string, { count: number; resetAt: number }>();

  return (req: Request, res: Response, next: NextFunction) => {
    const now = Date.now();
    const key = `${options.keyPrefix}:${req.ip || 'unknown'}`;
    const existing = buckets.get(key);

    if (!existing || now >= existing.resetAt) {
      buckets.set(key, { count: 1, resetAt: now + options.windowMs });
      if (buckets.size > 10000) {
        for (const [k, v] of buckets) {
          if (now >= v.resetAt) buckets.delete(k);
        }
      }
      return next();
    }

    existing.count += 1;
    if (existing.count > options.maxRequests) {
      const retrySec = Math.max(1, Math.ceil((existing.resetAt - now) / 1000));
      res.setHeader('Retry-After', String(retrySec));
      return res.status(429).json({
        error: options.message || 'Limite de requisições excedido. Tente novamente em instantes.',
      });
    }

    return next();
  };
}
