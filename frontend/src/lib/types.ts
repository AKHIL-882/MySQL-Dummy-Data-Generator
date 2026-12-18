export type Distribution = 'uniform' | 'normal' | 'skewed';

export interface Column {
  name: string;
  type: string;
  length?: number;
  precision?: number;
  scale?: number;
  unsigned?: boolean;
  nullable: boolean;
  primaryKey: boolean;
  autoIncrement: boolean;
  unique: boolean;
  defaultValue?: string | null;
  enumValues?: string[];
  generator?: string;
  nullRate?: number;
  min?: number;
  max?: number;
  distribution?: Distribution;
  sizeMin?: number;
  sizeMax?: number;
  storage?: 'database' | 'filesystem';
}
export interface ForeignKey {
  column: string;
  refTable: string;
  refColumn: string;
  onDelete: 'CASCADE' | 'SET NULL' | 'RESTRICT' | 'NO ACTION';
  relation: 'one-to-many' | 'one-to-one';
  distribution?: Distribution;
}
export interface IndexDef { name: string; columns: string[]; unique: boolean }
export interface Table {
  name: string;
  rows: number;
  columns: Column[];
  indexes: IndexDef[];
  foreignKeys: ForeignKey[];
  junction?: boolean;
}
export interface Schema { tables: Table[] }

export type Engine = 'mysql' | 'mssql';
export const ENGINE_LABEL: Record<Engine, string> = { mysql: 'MySQL', mssql: 'SQL Server' };
export const ENGINE_DEFAULTS: Record<Engine, { port: number; username: string; charset: string; collation: string; host: string }> = {
  mysql: { port: 3306, username: 'root', charset: 'utf8mb4', collation: 'utf8mb4_unicode_ci', host: 'localhost' },
  mssql: { port: 1433, username: 'sa', charset: '', collation: 'SQL_Latin1_General_CP1_CI_AS', host: 'localhost' },
};

export interface PublicConnection {
  id: string; engine: Engine; name: string; host: string; port: number; username: string; hasPassword: boolean;
  ssl: { mode: string; hasCa: boolean }; connectTimeoutMs: number; createdAt: string; updatedAt: string;
  lastStatus?: { ok: boolean; version?: string; checkedAt: string; error?: string };
}
export interface TestResult { ok: boolean; version?: string; versionComment?: string; latencyMs?: number; error?: string }

export interface GeneratorMeta { id: string; label: string; category: string; sqlType: string; length?: number; avgLen: number }
export interface Meta { generators: GeneratorMeta[]; columnTypes: string[]; templates: { id: string; name: string; description: string; tables: number; defaultRecords: number }[] }

export interface TableEstimate { name: string; rows: number; rowBytes: number; dataBytes: number; indexBytes: number; jsonBytes: number; blobBytes: number; fileBytes: number; totalBytes: number }
export interface Estimate {
  tables: TableEstimate[]; totalRows: number; dataBytes: number; indexBytes: number; jsonBytes: number; blobBytes: number; fileBytes: number;
  databaseBytes: number; totalBytes: number; recommendedDiskBytes: number;
}

export type JobStatus = 'queued' | 'running' | 'paused' | 'completed' | 'failed' | 'cancelled';
export interface TableProgress { name: string; planned: number; inserted: number; status: string; retries: number; errors: number; startedAt?: string; finishedAt?: string }
export interface Job {
  id: string; connectionId: string; connectionName: string; database: string; status: JobStatus; createdAt: string; startedAt?: string; finishedAt?: string;
  seed: number; batchSize: number; insertConcurrency: number; maxRetries: number; applySchema: boolean; dropExisting: boolean; charset: string; collation: string;
  dataType?: 'structured' | 'unstructured';
  tables: TableProgress[]; totalPlanned: number; totalInserted: number; percent: number; rps: number; etaSeconds: number | null;
  dbSizeBytes: number | null; estimatedBytes: number; retries: number;
  errors: { time: string; table: string; message: string; attempt: number; fatal: boolean }[]; warnings: string[]; history: [number, number][];
  schema?: Schema;
}

export interface DbInfo { name: string; charset: string; collation: string; system: boolean }
export interface TableInfo { name: string; rows: number; dataBytes: number; indexBytes: number; engine: string | null }
