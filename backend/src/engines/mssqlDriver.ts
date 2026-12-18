import sql from 'mssql';
import { resolveHost } from './mysqlDriver';
import type { ConnParams, DbPool, DbSession, PoolOpts, Row } from './types';

export function mssqlConfig(p: ConnParams, database?: string, limit = 5): sql.config {
  return {
    server: resolveHost(p.host),
    port: p.port,
    user: p.username,
    password: p.password,
    database,
    connectionTimeout: p.connectTimeoutMs,
    requestTimeout: 0,
    pool: { max: limit, min: 0, idleTimeoutMillis: 30000 },
    options: {
      encrypt: p.ssl.mode !== 'disabled',
      trustServerCertificate: p.ssl.mode !== 'verify-ca',
      cryptoCredentialsDetails: p.ssl.mode === 'verify-ca' && p.ssl.ca ? { ca: p.ssl.ca } : undefined,
      enableArithAbort: true,
      useUTC: true,
    },
  };
}

/** Convert `?` placeholders (outside string literals) to @p0, @p1 … and bind the values. */
function bind(req: sql.Request, text: string, params?: unknown[]): string {
  if (!params?.length) return text;
  let i = 0, out = '', quote = false;
  for (let k = 0; k < text.length; k++) {
    const ch = text[k];
    if (ch === "'") quote = !quote;
    if (ch === '?' && !quote) { out += `@p${i}`; i++; } else out += ch;
  }
  params.forEach((v, n) => req.input(`p${n}`, v as never));
  return out;
}

const rowsOf = (r: sql.IResult<unknown>): Row[] => ((r.recordset ?? []) as unknown as Row[]);
const colsOf = (r: sql.IResult<unknown>): string[] => Object.keys((r.recordset as unknown as { columns?: Record<string, unknown> })?.columns ?? {});

export async function createMssqlPool(p: ConnParams, o: PoolOpts = {}): Promise<DbPool> {
  const pool = new sql.ConnectionPool(mssqlConfig(p, o.database, o.limit ?? 5));
  pool.on('error', () => undefined);
  await pool.connect();
  if (o.onOpen) o.onOpen();
  return wrapMssql(pool);
}

function wrapMssql(pool: sql.ConnectionPool): DbPool {
  return {
    engine: 'mssql',
    async query(text, params) {
      const req = pool.request();
      return rowsOf(await req.query(bind(req, text, params)));
    },
    async queryColumns(text, params) {
      const req = pool.request();
      const r = await req.query(bind(req, text, params));
      return { rows: rowsOf(r), columns: colsOf(r) };
    },
    async session(): Promise<DbSession> {
      // Statements run autocommit on the pool until begin(); a transaction pins one connection until commit/rollback.
      let tx: sql.Transaction | null = null;
      return {
        async query(text, params) {
          const req = tx ? new sql.Request(tx) : pool.request();
          return rowsOf(await req.query(bind(req, text, params)));
        },
        async begin() { tx = new sql.Transaction(pool); await tx.begin(); },
        async commit() { const t = tx; tx = null; if (t) await t.commit(); },
        async rollback() { const t = tx; tx = null; if (t) await t.rollback().catch(() => undefined); },
        release() { const t = tx; tx = null; if (t) void t.rollback().catch(() => undefined); },
      };
    },
    async *stream(text) {
      const req = pool.request();
      req.stream = true;
      const queue: Row[] = [];
      let done = false, failure: Error | null = null, wake: (() => void) | null = null;
      const poke = () => { wake?.(); wake = null; };
      req.on('row', (row: Row) => { queue.push(row); if (queue.length >= 2000) req.pause(); poke(); });
      req.on('error', (e: Error) => { failure = e; poke(); });
      req.on('done', () => { done = true; poke(); });
      req.query(text);
      try {
        for (;;) {
          if (queue.length) { yield queue.shift()!; if (queue.length < 500) req.resume(); continue; }
          if (failure) throw failure;
          if (done) return;
          await new Promise<void>((r) => { wake = r; });
        }
      } finally {
        if (!done) req.cancel();
      }
    },
    end: () => pool.close(),
  };
}

export async function testMssql(p: ConnParams): Promise<{ version: string; comment: string }> {
  const pool = new sql.ConnectionPool(mssqlConfig(p, undefined, 1));
  pool.on('error', () => undefined);
  await pool.connect();
  try {
    const r = await pool.request().query("SELECT CAST(SERVERPROPERTY('ProductVersion') AS nvarchar(50)) AS v, CAST(SERVERPROPERTY('Edition') AS nvarchar(100)) AS c, CAST(SERVERPROPERTY('ProductLevel') AS nvarchar(50)) AS l");
    const row = r.recordset[0] as { v: string; c: string; l: string };
    return { version: row.v, comment: `SQL Server ${row.c} (${row.l})` };
  } finally {
    await pool.close().catch(() => undefined);
  }
}
