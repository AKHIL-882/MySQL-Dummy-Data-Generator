import type { Engine, Estimate, Job, Meta, PublicConnection, Schema, TestResult, DbInfo, TableInfo } from './types';

export class ApiError extends Error {
  constructor(message: string, public status: number, public details?: unknown) { super(message); }
}

async function req<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`/api${path}`, {
    ...init,
    headers: { ...(init?.body ? { 'Content-Type': 'application/json' } : {}), ...init?.headers },
  });
  if (res.status === 204) return undefined as T;
  const text = await res.text();
  let data: any = undefined;
  try { data = text ? JSON.parse(text) : undefined; } catch { /* non-json */ }
  if (!res.ok) {
    const msg = data?.error?.message ?? `Request failed (${res.status})`;
    const d = data?.error?.details;
    const extra = Array.isArray(d) ? ': ' + d.map((x: any) => (typeof x === 'string' ? x : `${x.path} ${x.message}`)).slice(0, 4).join('; ') : '';
    throw new ApiError(msg + extra, res.status, d);
  }
  return data as T;
}
const post = <T>(p: string, body?: unknown) => req<T>(p, { method: 'POST', body: JSON.stringify(body ?? {}) });

export interface ConnectionInput {
  engine: Engine;
  name: string; host: string; port: number; username: string; password?: string;
  ssl: { mode: 'disabled' | 'required' | 'verify-ca'; ca?: string }; connectTimeoutMs: number;
}
export interface DbOptions { charset: string; collation: string; engine?: Engine }
const enc = encodeURIComponent;

export const api = {
  meta: () => req<Meta>('/meta'),
  health: () => req<{ ok: boolean; redis: boolean; uptime: number; version: string }>('/health'),
  stats: () => req<{ connections: number; jobs: number; active: number; completed: number; failed: number; totalRowsInserted: number }>('/stats'),

  connections: () => req<PublicConnection[]>('/connections'),
  testConnection: (b: ConnectionInput & { id?: string }) => post<TestResult>('/connections/test', b),
  createConnection: (b: ConnectionInput) => post<PublicConnection>('/connections', b),
  updateConnection: (id: string, b: ConnectionInput) => req<PublicConnection>(`/connections/${id}`, { method: 'PUT', body: JSON.stringify(b) }),
  deleteConnection: (id: string) => req<void>(`/connections/${id}`, { method: 'DELETE' }),
  recheckConnection: (id: string) => post<TestResult>(`/connections/${id}/test`),

  databases: (id: string) => req<DbInfo[]>(`/connections/${id}/databases`),
  collations: (id: string) => req<Record<string, { collations: string[]; default: string }>>(`/connections/${id}/collations`),
  checkDatabase: (id: string, name: string) => req<{ name: string; exists: boolean; system: boolean }>(`/connections/${id}/databases/check?name=${enc(name)}`),
  createDatabase: (id: string, b: { name: string } & DbOptions) => post<{ name: string }>(`/connections/${id}/databases`, b),
  dropDatabase: (id: string, db: string) => req<void>(`/connections/${id}/databases/${enc(db)}`, { method: 'DELETE' }),
  databaseSql: (b: { name: string } & DbOptions) => post<{ sql: string }>('/sql/database', b),
  tables: (id: string, db: string) => req<TableInfo[]>(`/connections/${id}/databases/${enc(db)}/tables`),
  preview: (id: string, db: string, table: string, limit: number, offset: number) =>
    req<{ columns: string[]; rows: Record<string, unknown>[]; approxTotal: number; limit: number; offset: number }>(
      `/connections/${id}/databases/${enc(db)}/tables/${enc(table)}/preview?limit=${limit}&offset=${offset}`),
  cleanup: (id: string, db: string, mode: 'truncate' | 'drop', tables?: string[]) => post<{ affected: string[] }>(`/connections/${id}/databases/${enc(db)}/cleanup`, { mode, tables }),
  introspect: (id: string, db: string) => req<Schema>(`/connections/${id}/databases/${enc(db)}/schema`),
  exportUrl: (id: string, db: string, data = true, maxRows?: number) => `/api/connections/${id}/databases/${enc(db)}/export?data=${data ? 1 : 0}${maxRows ? `&maxRows=${maxRows}` : ''}`,

  template: (id: string, records?: number) => req<Schema>(`/templates/${id}${records ? `?records=${records}` : ''}`),
  autoSchema: (b: { tables: number; totalRecords: number; seed?: number; includeJson: boolean; includeBlob: boolean; blobStorage: 'database' | 'filesystem'; blobSizeMin?: number; blobSizeMax?: number }) => post<Schema>('/schema/auto', b),
  importSql: (sql: string) => post<{ schema: Schema; warnings: string[] }>('/schema/import-sql', { sql }),
  scale: (schema: Schema, totalRecords: number) => post<Schema>('/schema/scale', { schema, totalRecords }),
  cap: (schema: Schema) => post<Schema>('/schema/cap', { schema }),
  schemaSql: (schema: Schema, database: string, o: DbOptions) => post<{ sql: string; errors: string[] }>('/schema/sql', { schema, database, ...o }),
  estimate: (schema: Schema) => post<Estimate>('/schema/estimate', { schema }),

  jobs: () => req<Job[]>('/jobs'),
  job: (id: string) => req<Job>(`/jobs/${id}`),
  startJob: (b: Record<string, unknown>) => post<Job>('/jobs', b),
  rerun: (id: string) => post<Job>(`/jobs/${id}/rerun`),
  jobAction: (id: string, a: 'pause' | 'resume' | 'cancel') => post<Job>(`/jobs/${id}/${a}`),
  deleteJob: (id: string) => req<void>(`/jobs/${id}`, { method: 'DELETE' }),
};
