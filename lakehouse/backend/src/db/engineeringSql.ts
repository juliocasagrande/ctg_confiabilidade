import path from 'node:path';
import type { QueryResultRow } from 'pg';
import { pgPool } from './postgres';

type Binding = string | number | boolean | null;
type Row = Record<string, unknown>;

type SqlRequest = {
  input(name: string, value: Binding): SqlRequest;
  query(query: string): Promise<{ recordset?: Row[]; rowsAffected: number[] }>;
};
type SqlTransaction = {
  begin(): Promise<void>;
  commit(): Promise<void>;
  rollback(): Promise<void>;
};
type SqlPool = { transaction(): SqlTransaction };

function lowercaseFields(rows: Row[]) {
  return rows.map(row => Object.fromEntries(
    Object.entries(row).map(([field, value]) => [field.toLowerCase(), value])
  ));
}

// The same module and .env used by the Engenharia application.
const { sql, getPool, closePool } = require(path.resolve(__dirname, '..', '..', '..', '..', 'backend', 'config', 'database')) as {
  sql: { Request: new (pool: unknown, overrides?: { requestTimeout: number }) => SqlRequest };
  getPool: () => Promise<SqlPool>;
  closePool: () => Promise<void>;
};

export const closeEngineeringSql = closePool;

export function usesEngineeringSql(): boolean {
  return process.env.LAKEHOUSE_DATABASE_ENGINE?.trim().toLowerCase() === 'sqlserver';
}

export function isDuplicateLakehouseKey(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const { code, number } = error as { code?: string; number?: number };
  return code === '23505' || number === 2601 || number === 2627;
}

export async function queryEngineeringSql<Result extends object = Row>(
  query: string,
  bindings: Record<string, Binding>,
  requestTimeout?: number
): Promise<Result[]> {
  return queryOnEngineeringSql(await getPool(), query, bindings, requestTimeout);
}

async function queryOnEngineeringSql<Result extends object = Row>(
  target: SqlPool | SqlTransaction,
  query: string,
  bindings: Record<string, Binding>,
  requestTimeout?: number
): Promise<Result[]> {
  return ((await executeEngineeringSql(target, query, bindings, requestTimeout)).recordset ?? []) as Result[];
}

async function executeEngineeringSql(
  target: SqlPool | SqlTransaction,
  query: string,
  bindings: Record<string, Binding>,
  requestTimeout?: number
) {
  const request = new sql.Request(target, requestTimeout === undefined ? undefined : { requestTimeout });
  for (const [name, value] of Object.entries(bindings)) {
    request.input(name, value);
  }
  return request.query(query);
}

export async function withEngineeringSqlTransaction<Result>(
  run: (query: (text: string, bindings?: Record<string, Binding>) => Promise<Row[]>) => Promise<Result>
): Promise<Result> {
  const tx = (await getPool()).transaction();
  await tx.begin();
  try {
    const result = await run(async (text, bindings = {}) => lowercaseFields(
      await queryOnEngineeringSql(tx, text, bindings)
    ));
    await tx.commit();
    return result;
  } catch (error) {
    await tx.rollback().catch(() => {});
    throw error;
  }
}

export async function queryLakehouseRows(
  postgresQuery: string,
  sqlServerQuery: string,
  values: readonly Binding[] = []
) {
  if (!usesEngineeringSql()) return (await pgPool.query(postgresQuery, [...values])).rows;
  const bindings = Object.fromEntries(values.map((value, index) => [`p${index + 1}`, value]));
  return lowercaseFields(await queryEngineeringSql(sqlServerQuery, bindings));
}

export interface LakehouseTransactionClient {
  query(postgresQuery: string, values?: unknown[], sqlServerQuery?: string):
    Promise<{ rows: QueryResultRow[]; rowCount: number | null }>;
  release(): void;
}

function encodeBinding(value: unknown): Binding {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return value;
  if (value instanceof Date) return value.toISOString();
  return JSON.stringify(value);
}

export async function connectLakehouseTransaction(): Promise<LakehouseTransactionClient> {
  if (!usesEngineeringSql()) {
    const client = await pgPool.connect();
    return {
      query: (postgresQuery, values) => client.query(postgresQuery, values),
      release: () => client.release()
    };
  }
  const tx = (await getPool()).transaction();
  let active = false;
  return {
    async query(postgresQuery, values = [], sqlServerQuery) {
      if (postgresQuery === 'BEGIN') {
        await tx.begin();
        active = true;
        return { rows: [], rowCount: 0 };
      }
      if (postgresQuery === 'COMMIT' || postgresQuery === 'ROLLBACK') {
        if (active) {
          if (postgresQuery === 'COMMIT') await tx.commit();
          else await tx.rollback();
          active = false;
        }
        return { rows: [], rowCount: 0 };
      }
      if (!sqlServerQuery || !active) throw new Error('Consulta SQL Server ausente ou sem transação');
      const bindings = Object.fromEntries(values.map((value, index) => [`p${index + 1}`, encodeBinding(value)]));
      const result = await executeEngineeringSql(tx, sqlServerQuery, bindings);
      const rows = lowercaseFields(result.recordset ?? []);
      for (const row of rows) {
        if (typeof row.state_mapping === 'string') row.state_mapping = JSON.parse(row.state_mapping);
      }
      return { rows, rowCount: result.rowsAffected[0] ?? rows.length };
    },
    release() {
      if (active) void tx.rollback().catch(() => {});
    }
  };
}
