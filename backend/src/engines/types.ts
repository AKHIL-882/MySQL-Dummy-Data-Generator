import type { Engine } from '../types';

export type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

/** One checked-out connection. Used for transactions and per-connection state. */
export interface DbSession {
  query(sql: string, params?: unknown[]): Promise<Row[]>;
  begin(): Promise<void>;
  commit(): Promise<void>;
  rollback(): Promise<void>;
  release(): void;
}

/** Engine-neutral connection pool. Placeholders in `params` are always `?`. */
export interface DbPool {
  engine: Engine;
  query(sql: string, params?: unknown[]): Promise<Row[]>;
  queryColumns(sql: string, params?: unknown[]): Promise<{ rows: Row[]; columns: string[] }>;
  session(): Promise<DbSession>;
  /** Streams rows of one SELECT on a dedicated connection without buffering the result set. */
  stream(sql: string): AsyncIterable<Row>;
  end(): Promise<void>;
}

export interface ConnParams {
  engine: Engine;
  host: string;
  port: number;
  username: string;
  password: string;
  ssl: { mode: 'disabled' | 'required' | 'verify-ca'; ca?: string };
  connectTimeoutMs: number;
}

export interface PoolOpts {
  database?: string;
  limit?: number;
  /** Bulk-load tuning: MySQL skips FK/unique checks per session (integrity is guaranteed by construction). */
  bulk?: boolean;
  onOpen?: () => void;
}
