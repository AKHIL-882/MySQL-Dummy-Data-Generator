import { z } from 'zod';

export const IDENT_RE = /^[A-Za-z0-9_$]{1,64}$/;
const ident = z.string().regex(IDENT_RE, 'Only letters, digits, _ and $ (max 64 chars)');

export const COLUMN_TYPES = [
  'TINYINT', 'SMALLINT', 'INT', 'BIGINT', 'DECIMAL', 'FLOAT', 'DOUBLE',
  'CHAR', 'VARCHAR', 'TEXT', 'LONGTEXT',
  'DATE', 'DATETIME', 'TIMESTAMP', 'TIME', 'YEAR',
  'BOOLEAN', 'ENUM', 'JSON', 'BLOB', 'MEDIUMBLOB', 'LONGBLOB',
] as const;
export type ColumnType = (typeof COLUMN_TYPES)[number];

export const columnSchema = z.object({
  name: ident,
  type: z.enum(COLUMN_TYPES),
  length: z.number().int().min(1).max(65535).optional(),
  precision: z.number().int().min(1).max(65).optional(),
  scale: z.number().int().min(0).max(30).optional(),
  unsigned: z.boolean().optional(),
  nullable: z.boolean().default(false),
  primaryKey: z.boolean().default(false),
  autoIncrement: z.boolean().default(false),
  unique: z.boolean().default(false),
  /** T-SQL computed-column expression (kept as-is on SQL Server; stored as an ordinary column elsewhere). */
  computed: z.string().max(4000).optional(),
  defaultValue: z.string().max(255).nullable().optional(),
  enumValues: z.array(z.string().max(100)).max(200).optional(),
  generator: z.string().max(40).optional(),
  nullRate: z.number().min(0).max(1).optional(),
  min: z.number().optional(),
  max: z.number().optional(),
  distribution: z.enum(['uniform', 'normal', 'skewed']).optional(),
  /** BLOB/JSON payload size range in bytes. */
  sizeMin: z.number().int().min(0).max(100_000_000).optional(),
  sizeMax: z.number().int().min(0).max(100_000_000).optional(),
  /** Where BLOB payloads live: inside the table or as files on disk (path stored in the column). */
  storage: z.enum(['database', 'filesystem']).optional(),
});
export type Column = z.infer<typeof columnSchema>;

export const foreignKeySchema = z.object({
  column: ident,
  refTable: ident,
  refColumn: ident,
  onDelete: z.enum(['CASCADE', 'SET NULL', 'RESTRICT', 'NO ACTION']).default('CASCADE'),
  relation: z.enum(['one-to-many', 'one-to-one']).default('one-to-many'),
  distribution: z.enum(['uniform', 'normal', 'skewed']).optional(),
});
export type ForeignKey = z.infer<typeof foreignKeySchema>;

export const indexSchema = z.object({
  name: ident,
  columns: z.array(ident).min(1).max(16),
  unique: z.boolean().default(false),
});
export type IndexDef = z.infer<typeof indexSchema>;

export const tableSchema = z.object({
  name: ident,
  rows: z.number().int().min(0).max(1_000_000_000),
  columns: z.array(columnSchema).min(1).max(1024),
  indexes: z.array(indexSchema).max(64).default([]),
  foreignKeys: z.array(foreignKeySchema).max(64).default([]),
  /** Many-to-many link table: its two foreign keys form unique pairs. */
  junction: z.boolean().optional(),
});
export type Table = z.infer<typeof tableSchema>;

export const schemaSchema = z.object({
  tables: z.array(tableSchema).min(1).max(500),
});
export type Schema = z.infer<typeof schemaSchema>;

export const ENGINES = ['mysql', 'mssql'] as const;
export type Engine = (typeof ENGINES)[number];

export const connectionInputSchema = z.object({
  /** Database engine; defaults to MySQL so older clients keep working. */
  engine: z.enum(ENGINES).default('mysql'),
  name: z.string().trim().min(1).max(80),
  host: z.string().trim().min(1).max(255),
  port: z.number().int().min(1).max(65535).optional(),
  username: z.string().trim().min(1).max(100),
  /** Omitted on update = keep existing password. */
  password: z.string().max(500).optional(),
  ssl: z
    .object({
      mode: z.enum(['disabled', 'required', 'verify-ca']).default('disabled'),
      ca: z.string().max(20000).optional(),
    })
    .default({ mode: 'disabled' }),
  connectTimeoutMs: z.number().int().min(500).max(120000).default(10000),
});
export type ConnectionInput = z.infer<typeof connectionInputSchema>;

export const defaultPort = (e: Engine) => (e === 'mssql' ? 1433 : 3306);

export interface ConnectionRecord {
  id: string;
  engine: Engine;
  name: string;
  host: string;
  port: number;
  username: string;
  passwordEnc: string;
  ssl: { mode: 'disabled' | 'required' | 'verify-ca'; ca?: string };
  connectTimeoutMs: number;
  createdAt: string;
  updatedAt: string;
  lastStatus?: { ok: boolean; version?: string; checkedAt: string; error?: string };
}

export type DataType = 'structured' | 'unstructured';

export const messySchema = z.object({
  /** Share of values set to NULL in nullable columns (unstructured only). */
  nullRate: z.number().min(0).max(0.9).default(0.15),
  /** Share of foreign-key values pointing at a parent row that does not exist. */
  orphanRate: z.number().min(0).max(0.5).default(0.05),
  /** Share of text values replaced with blanks, whitespace, placeholders or noisy casing. */
  dirtyRate: z.number().min(0).max(0.5).default(0.05),
});
export type Messy = z.infer<typeof messySchema>;

export type JobStatus = 'queued' | 'running' | 'paused' | 'completed' | 'failed' | 'cancelled';
export type TableStatus = 'pending' | 'running' | 'done' | 'failed' | 'skipped';

export interface TableProgress {
  name: string;
  planned: number;
  inserted: number;
  status: TableStatus;
  retries: number;
  errors: number;
  startedAt?: string;
  finishedAt?: string;
}

export interface JobError {
  time: string;
  table: string;
  message: string;
  attempt: number;
  fatal: boolean;
}

export interface JobRecord {
  id: string;
  engine: Engine;
  connectionId: string;
  connectionName: string;
  database: string;
  status: JobStatus;
  createdAt: string;
  startedAt?: string;
  finishedAt?: string;
  seed: number;
  batchSize: number;
  insertConcurrency: number;
  maxRetries: number;
  applySchema: boolean;
  dropExisting: boolean;
  charset: string;
  collation: string;
  dataType: DataType;
  messy: Messy;
  schema: Schema;
  tables: TableProgress[];
  totalPlanned: number;
  totalInserted: number;
  percent: number;
  rps: number;
  etaSeconds: number | null;
  dbSizeBytes: number | null;
  estimatedBytes: number;
  retries: number;
  errors: JobError[];
  warnings: string[];
  /** Rolling samples for charts: [epochMs, rowsPerSecond]. */
  history: [number, number][];
}

export const jobInputSchema = z.object({
  connectionId: z.string().min(1),
  database: ident,
  schema: schemaSchema,
  /** MySQL character set (ignored for SQL Server). */
  charset: z.string().regex(/^[A-Za-z0-9_]*$/).default('utf8mb4'),
  collation: z.string().regex(/^[A-Za-z0-9_]+$/).default('utf8mb4_unicode_ci'),
  seed: z.number().int().min(0).max(4294967295).optional(),
  batchSize: z.number().int().min(50).max(20000).default(2000),
  insertConcurrency: z.number().int().min(1).max(8).default(2),
  maxRetries: z.number().int().min(0).max(10).default(3),
  dataType: z.enum(['structured', 'unstructured']).default('structured'),
  messy: messySchema.default({}),
  applySchema: z.boolean().default(true),
  dropExisting: z.boolean().default(false),
});
export type JobInput = z.infer<typeof jobInputSchema>;
