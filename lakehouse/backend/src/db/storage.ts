import fs from 'node:fs';
import path from 'node:path';

export type StorageBackend = 'local' | 's3';

const DEFAULT_BUCKETS = ['bronze', 'silver', 'gold', 'raw-binaries', 'ml-artifacts'] as const;

export function getStorageBackend(): StorageBackend {
  const raw = String(process.env.STORAGE_BACKEND || '').trim().toLowerCase();
  if (raw === 's3' || raw === 'minio') return 's3';
  if (raw === 'local' || raw === 'fs' || raw === 'filesystem') return 'local';
  // Se LAKEHOUSE_DATA_DIR estiver definido ou não houver MINIO_ENDPOINT explícito, usa disco local (sem Docker/MinIO)
  if (process.env.LAKEHOUSE_DATA_DIR || !process.env.MINIO_ENDPOINT) {
    return 'local';
  }
  return 's3';
}

export function isLocalStorage(): boolean {
  return getStorageBackend() === 'local';
}

/** Diretório raiz local para camadas Parquet (bronze/silver/gold/raw-binaries/ml-artifacts). */
export function getLocalStorageRoot(): string {
  const configured = String(process.env.LAKEHOUSE_DATA_DIR || '').trim();
  const resolved = configured
    ? path.resolve(configured)
    : path.resolve(__dirname, '..', '..', '..', 'data', 'storage');
  return resolved;
}

export function toDuckPath(filePath: string): string {
  return filePath.replace(/\\/g, '/');
}

/** Garante a existência dos diretórios de camada quando operando em modo local. */
export function ensureLocalBuckets(): void {
  if (!isLocalStorage()) return;
  const root = getLocalStorageRoot();
  for (const bucket of DEFAULT_BUCKETS) {
    fs.mkdirSync(path.join(root, bucket), { recursive: true });
  }
}

/** Monta a URI DuckDB (caminho POSIX local ou s3://bucket/...) de acordo com STORAGE_BACKEND. */
export function storageUri(bucket: string, relativePath = ''): string {
  const cleanBucket = bucket.replace(/^\/+|\/+$/g, '');
  const cleanRel = relativePath.replace(/^\/+/, '').replace(/\\/g, '/');
  if (!isLocalStorage()) {
    return cleanRel ? `s3://${cleanBucket}/${cleanRel}` : `s3://${cleanBucket}`;
  }
  const rootPosix = toDuckPath(getLocalStorageRoot()).replace(/\/+$/, '');
  return cleanRel ? `${rootPosix}/${cleanBucket}/${cleanRel}` : `${rootPosix}/${cleanBucket}`;
}

/** Cria diretórios pai no disco antes de gravar Parquet via DuckDB COPY TO. */
export function ensureStorageParentDir(uri: string): void {
  if (!isLocalStorage()) return;
  if (uri.startsWith('s3://')) return;
  fs.mkdirSync(path.dirname(uri), { recursive: true });
}

/** Valida se uma URI publicada de modelo pertence à camada silver/gold do backend configurado. */
export function isSafePublishedModelUri(uri: string): boolean {
  if (/^s3:\/\/(silver|gold)\/models\/[a-z][a-z0-9_]*\.parquet$/.test(uri)) {
    return true;
  }
  if (!isLocalStorage()) return false;
  const rootPosix = toDuckPath(getLocalStorageRoot()).replace(/\/+$/, '');
  const normalized = toDuckPath(uri);
  if (!normalized.startsWith(`${rootPosix}/`)) return false;
  const rel = normalized.slice(rootPosix.length + 1);
  return /^(silver|gold)\/models\/[a-z][a-z0-9_]*\.parquet$/.test(rel);
}
