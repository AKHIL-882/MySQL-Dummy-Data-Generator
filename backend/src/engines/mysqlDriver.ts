import mysql from 'mysql2/promise';
import { config } from '../config';
import type { ConnParams, DbPool, DbSession, PoolOpts, Row } from './types';

/** Inside Docker, "localhost" is the container itself; send it to the host machine instead. */
export function resolveHost(host: string): string {
  const h = host.trim().toLowerCase();
  // The whole 127.0.0.0/8 block is loopback (e.g. 127.0.0.2), not just 127.0.0.1.
  const isLoopback = ['localhost', '::1', '0.0.0.0'].includes(h) || /^127(\.\d{1,3}){3}$/.test(h);
  return config.localhostAlias && isLoopback ? config.localhostAlias : host;
}

export function mysqlOptions(p: ConnParams, database?: string, limit = 5): mysql.PoolOptions {
  let ssl: mysql.PoolOptions['ssl'];
  if (p.ssl.mode === 'required') ssl = { rejectUnauthorized: false };
  else if (p.ssl.mode === 'verify-ca') ssl = { ca: p.ssl.ca, rejectUnauthorized: true };
  return {
    host: resolveHost(p.host),
    port: p.port,
    user: p.username,
    password: p.password,
    database,
    ssl,
    // MySQL 8 default auth (caching_sha2_password) needs the server's RSA key when TLS is off.
    // Fine for trusted networks / Docker; use SSL mode "required" for untrusted links.
    ...({ allowPublicKeyRetrieval: p.ssl.mode === 'disabled' } as object),
    connectTimeout: p.connectTimeoutMs,
    connectionLimit: limit,
    waitForConnections: true,
    queueLimit: 0,
    dateStrings: true,
    supportBigNumbers: true,
    bigNumberStrings: true,
    multipleStatements: false,
  };
}

const asRows = (r: unknown): Row[] => (Array.isArray(r) ? (r as Row[]) : []);

export function createMysqlPool(p: ConnParams, o: PoolOpts = {}): DbPool {
  const pool = mysql.createPool(mysqlOptions(p, o.database, o.limit ?? 5));
  if (o.bulk) {
    // Referential integrity is guaranteed by construction, so per-row checks are skipped while bulk loading.
    pool.on('connection', (c: { query(sql: string): void }) => c.query('SET SESSION foreign_key_checks = 0, unique_checks = 0'));
  }
  if (o.onOpen) pool.on('connection', o.onOpen);
  return {
    engine: 'mysql',
    async query(sql, params) {
      const [rows] = await pool.query(sql, params);
      return asRows(rows);
    },
    async queryColumns(sql, params) {
      const [rows, fields] = await pool.query(sql, params);
      return { rows: asRows(rows), columns: ((fields ?? []) as mysql.FieldPacket[]).map((f) => f.name) };
    },
    async session(): Promise<DbSession> {
      const c = await pool.getConnection();
      return {
        async query(sql, params) { const [rows] = await c.query(sql, params); return asRows(rows); },
        begin: () => c.beginTransaction(),
        commit: () => c.commit(),
        rollback: () => c.rollback(),
        release: () => c.release(),
      };
    },
    async *stream(sql) {
      const c = await pool.getConnection();
      try {
        const s = (c.connection as unknown as { query(sql: string): { stream(o: object): AsyncIterable<Row> } }).query(sql).stream({ highWaterMark: 1000 });
        for await (const row of s) yield row;
      } finally {
        c.release();
      }
    },
    end: () => pool.end(),
  };
}

export async function testMysql(p: ConnParams): Promise<{ version: string; comment: string }> {
  const conn = await mysql.createConnection(mysqlOptions(p) as mysql.ConnectionOptions);
  try {
    const [rows] = await conn.query('SELECT VERSION() AS v, @@version_comment AS c');
    const r = (rows as { v: string; c: string }[])[0];
    return { version: r.v, comment: r.c };
  } finally {
    await conn.end().catch(() => undefined);
  }
}
