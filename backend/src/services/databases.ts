import fs from 'fs';
import path from 'path';
import mysql, { Pool, RowDataPacket } from 'mysql2/promise';
import type { Writable } from 'stream';
import { config } from '../config';
import { AppError } from '../errors';
import { q, sqlString } from '../schema/ddl';
import { inferGenerator } from '../schema/generators';
import { COLUMN_TYPES, IDENT_RE, type Column, type ColumnType, type ForeignKey, type Schema, type Table } from '../types';

export const SYSTEM_DBS = new Set(['mysql', 'sys', 'information_schema', 'performance_schema']);

export function assertIdent(name: string, what = 'name') {
  if (!IDENT_RE.test(name)) throw new AppError(400, `Invalid ${what} "${name}"`, 'BAD_IDENT');
}
export function assertUserDb(name: string) {
  assertIdent(name, 'database name');
  if (SYSTEM_DBS.has(name.toLowerCase())) throw new AppError(400, `"${name}" is a system database`, 'SYSTEM_DB');
}

export async function listDatabases(pool: Pool) {
  const [rows] = await pool.query<RowDataPacket[]>(
    `SELECT s.SCHEMA_NAME AS name, s.DEFAULT_CHARACTER_SET_NAME AS charset, s.DEFAULT_COLLATION_NAME AS collation FROM information_schema.SCHEMATA s ORDER BY s.SCHEMA_NAME`,
  );
  return rows.map((r) => ({ name: r.name as string, charset: r.charset as string, collation: r.collation as string, system: SYSTEM_DBS.has((r.name as string).toLowerCase()) }));
}

export async function databaseExists(pool: Pool, name: string): Promise<boolean> {
  const [rows] = await pool.query<RowDataPacket[]>('SELECT 1 FROM information_schema.SCHEMATA WHERE SCHEMA_NAME = ?', [name]);
  return rows.length > 0;
}

export async function listCollations(pool: Pool) {
  const [rows] = await pool.query<RowDataPacket[]>(
    `SELECT CHARACTER_SET_NAME AS charset, COLLATION_NAME AS collation, IS_DEFAULT AS isDefault FROM information_schema.COLLATIONS
     WHERE CHARACTER_SET_NAME IN ('utf8mb4','utf8mb3','utf8','latin1','ascii') ORDER BY CHARACTER_SET_NAME, COLLATION_NAME`,
  );
  const map: Record<string, { collations: string[]; default: string }> = {};
  for (const r of rows) {
    const e = (map[r.charset] ??= { collations: [], default: '' });
    e.collations.push(r.collation);
    if (r.isDefault === 'Yes') e.default = r.collation;
  }
  return map;
}

export async function createDatabase(pool: Pool, name: string, charset: string, collation: string) {
  assertUserDb(name);
  if (!/^[a-z0-9_]+$/.test(charset) || !/^[a-z0-9_]+$/.test(collation)) throw new AppError(400, 'Invalid charset/collation');
  await pool.query(`CREATE DATABASE IF NOT EXISTS ${q(name)} CHARACTER SET ${charset} COLLATE ${collation}`);
}

export async function dropDatabase(pool: Pool, name: string) {
  assertUserDb(name);
  await pool.query(`DROP DATABASE IF EXISTS ${q(name)}`);
}

export interface TableInfo {
  name: string;
  rows: number;
  dataBytes: number;
  indexBytes: number;
  engine: string | null;
}

/** Fresh statistics: MySQL 8 caches information_schema stats for 24h by default. */
async function withFreshStats<T>(pool: Pool, fn: (c: mysql.PoolConnection) => Promise<T>): Promise<T> {
  const c = await pool.getConnection();
  try {
    await c.query('SET SESSION information_schema_stats_expiry = 0').catch(() => undefined);
    return await fn(c);
  } finally {
    c.release();
  }
}

export async function listTables(pool: Pool, db: string): Promise<TableInfo[]> {
  assertIdent(db, 'database name');
  return withFreshStats(pool, async (c) => {
    const [rows] = await c.query<RowDataPacket[]>(
      `SELECT TABLE_NAME AS name, TABLE_ROWS AS tableRows, DATA_LENGTH AS dataLength, INDEX_LENGTH AS indexLength, ENGINE AS engine
       FROM information_schema.TABLES WHERE TABLE_SCHEMA = ? AND TABLE_TYPE = 'BASE TABLE' ORDER BY TABLE_NAME`,
      [db],
    );
    return rows.map((r) => ({ name: r.name, rows: Number(r.tableRows ?? 0), dataBytes: Number(r.dataLength ?? 0), indexBytes: Number(r.indexLength ?? 0), engine: r.engine }));
  });
}

export async function databaseSize(pool: Pool, db: string): Promise<number> {
  return withFreshStats(pool, async (c) => {
    const [rows] = await c.query<RowDataPacket[]>(
      'SELECT COALESCE(SUM(DATA_LENGTH + INDEX_LENGTH), 0) AS size FROM information_schema.TABLES WHERE TABLE_SCHEMA = ?', [db]);
    return Number(rows[0].size);
  });
}

async function assertTable(pool: Pool, db: string, table: string) {
  assertIdent(db, 'database name');
  assertIdent(table, 'table name');
  const [rows] = await pool.query<RowDataPacket[]>('SELECT 1 FROM information_schema.TABLES WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ?', [db, table]);
  if (!rows.length) throw new AppError(404, `Table ${db}.${table} not found`, 'NOT_FOUND');
}

function display(v: unknown): unknown {
  if (Buffer.isBuffer(v)) return `<BINARY ${v.length} bytes>`;
  if (typeof v === 'string' && v.length > 300) return v.slice(0, 300) + '…';
  return v;
}

export async function previewTable(pool: Pool, db: string, table: string, limit = 50, offset = 0) {
  await assertTable(pool, db, table);
  limit = Math.min(Math.max(1, Math.floor(limit)), 500);
  offset = Math.max(0, Math.floor(offset));
  const [rows, fields] = await pool.query<RowDataPacket[]>(`SELECT * FROM ${q(db)}.${q(table)} LIMIT ? OFFSET ?`, [limit, offset]);
  const [est] = await pool.query<RowDataPacket[]>('SELECT TABLE_ROWS AS n FROM information_schema.TABLES WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ?', [db, table]);
  return {
    columns: (fields as mysql.FieldPacket[]).map((f) => f.name),
    rows: rows.map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, display(v)]))),
    approxTotal: Number(est[0]?.n ?? 0),
    limit,
    offset,
  };
}

function removeFiles(db: string, table?: string) {
  const dir = path.join(config.filesDir, db, ...(table ? [table] : []));
  fs.rmSync(dir, { recursive: true, force: true });
}

/** Run statements with FK checks disabled on a single connection. */
async function withoutFkChecks(pool: Pool, fn: (c: mysql.PoolConnection) => Promise<void>) {
  const c = await pool.getConnection();
  try {
    await c.query('SET FOREIGN_KEY_CHECKS = 0');
    await fn(c);
  } finally {
    await c.query('SET FOREIGN_KEY_CHECKS = 1').catch(() => undefined);
    c.release();
  }
}

export async function cleanupTables(pool: Pool, db: string, mode: 'truncate' | 'drop', tables?: string[]) {
  assertUserDb(db);
  const existing = (await listTables(pool, db)).map((t) => t.name);
  const targets = tables?.length ? tables.filter((t) => existing.includes(t)) : existing;
  await withoutFkChecks(pool, async (c) => {
    for (const t of targets) {
      await c.query(`${mode === 'drop' ? 'DROP TABLE' : 'TRUNCATE TABLE'} ${q(db)}.${q(t)}`);
      removeFiles(db, t);
    }
  });
  if (!tables?.length) removeFiles(db);
  return targets;
}

// ------------------------------------------------------------------ introspection
export async function introspectSchema(pool: Pool, db: string): Promise<Schema> {
  assertIdent(db, 'database name');
  const [tbls] = await pool.query<RowDataPacket[]>(`SELECT TABLE_NAME AS name, TABLE_ROWS AS n FROM information_schema.TABLES WHERE TABLE_SCHEMA = ? AND TABLE_TYPE = 'BASE TABLE' ORDER BY TABLE_NAME`, [db]);
  const [cols] = await pool.query<RowDataPacket[]>(
    `SELECT TABLE_NAME t, COLUMN_NAME name, DATA_TYPE dt, COLUMN_TYPE ct, CHARACTER_MAXIMUM_LENGTH len, NUMERIC_PRECISION np, NUMERIC_SCALE ns,
            IS_NULLABLE nul, COLUMN_KEY ckey, EXTRA extra, COLUMN_DEFAULT def
     FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = ? ORDER BY TABLE_NAME, ORDINAL_POSITION`, [db]);
  const [stats] = await pool.query<RowDataPacket[]>(
    `SELECT TABLE_NAME t, INDEX_NAME name, NON_UNIQUE nu, COLUMN_NAME col, SEQ_IN_INDEX seq FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = ? AND INDEX_NAME <> 'PRIMARY' ORDER BY TABLE_NAME, INDEX_NAME, SEQ_IN_INDEX`, [db]);
  const [fks] = await pool.query<RowDataPacket[]>(
    `SELECT k.TABLE_NAME t, k.COLUMN_NAME col, k.REFERENCED_TABLE_NAME rt, k.REFERENCED_COLUMN_NAME rc, r.DELETE_RULE dr
     FROM information_schema.KEY_COLUMN_USAGE k JOIN information_schema.REFERENTIAL_CONSTRAINTS r
       ON r.CONSTRAINT_SCHEMA = k.TABLE_SCHEMA AND r.CONSTRAINT_NAME = k.CONSTRAINT_NAME AND r.TABLE_NAME = k.TABLE_NAME
     WHERE k.TABLE_SCHEMA = ? AND k.REFERENCED_TABLE_NAME IS NOT NULL`, [db]);
  const tables: Table[] = tbls.map((tr) => {
    const t = tr.name as string;
    const columns: Column[] = cols.filter((c) => c.t === t).map((c) => {
      let type = String(c.dt).toUpperCase() as ColumnType;
      if (type === ('TINYINT' as string) && /tinyint\(1\)/i.test(c.ct)) type = 'BOOLEAN';
      const alias: Record<string, ColumnType> = { MEDIUMINT: 'INT', TINYTEXT: 'TEXT', MEDIUMTEXT: 'LONGTEXT', TINYBLOB: 'BLOB', BINARY: 'BLOB', VARBINARY: 'BLOB', NUMERIC: 'DECIMAL', BIT: 'BOOLEAN', SET: 'VARCHAR' };
      type = alias[type] ?? type;
      if (!COLUMN_TYPES.includes(type)) type = 'VARCHAR';
      const col: Column = { name: c.name, type, nullable: c.nul === 'YES', primaryKey: c.ckey === 'PRI', autoIncrement: /auto_increment/i.test(c.extra ?? ''), unique: c.ckey === 'UNI', unsigned: /unsigned/i.test(c.ct) || undefined };
      if (['CHAR', 'VARCHAR'].includes(type)) col.length = Math.min(Number(c.len ?? 255), 65535);
      if (type === 'DECIMAL') { col.precision = Number(c.np); col.scale = Number(c.ns); }
      if (type === 'ENUM') col.enumValues = [...String(c.ct).matchAll(/'((?:[^']|'')*)'/g)].map((m) => m[1].replace(/''/g, "'"));
      if (c.def !== null && c.def !== undefined && !col.autoIncrement && !/^CURRENT_TIMESTAMP/i.test(String(c.def)) ) col.defaultValue = String(c.def);
      col.generator = inferGenerator(col);
      return col;
    });
    const byIdx = new Map<string, { unique: boolean; columns: string[] }>();
    for (const s of stats.filter((x) => x.t === t)) {
      const e = byIdx.get(s.name) ?? { unique: Number(s.nu) === 0, columns: [] };
      e.columns.push(s.col);
      byIdx.set(s.name, e);
    }
    const foreignKeys: ForeignKey[] = fks.filter((f) => f.t === t).map((f) => ({
      column: f.col, refTable: f.rt, refColumn: f.rc, onDelete: String(f.dr).toUpperCase() as ForeignKey['onDelete'], relation: 'one-to-many' as const,
    }));
    for (const fk of foreignKeys) {
      const c = columns.find((x) => x.name === fk.column);
      if (c) { c.generator = 'integer'; if (c.unique || (c.primaryKey && columns.filter((x) => x.primaryKey).length === 1)) fk.relation = 'one-to-one'; }
    }
    const pks = columns.filter((c) => c.primaryKey);
    const indexes = [...byIdx.entries()].filter(([, v]) => !(v.unique && v.columns.length === 1 && columns.find((c) => c.name === v.columns[0])?.unique)).map(([name, v]) => ({ name, columns: v.columns, unique: v.unique }));
    return { name: t, rows: Math.max(0, Math.min(Number(tr.n ?? 0), 1000)) || 1000, columns, indexes, foreignKeys, junction: pks.length > 1 && pks.every((p) => foreignKeys.some((f) => f.column === p.name)) || undefined };
  });
  return { tables };
}

// ------------------------------------------------------------------ dump export
function literal(v: unknown): string {
  if (v === null || v === undefined) return 'NULL';
  if (Buffer.isBuffer(v)) return v.length ? `0x${v.toString('hex')}` : "''";
  if (typeof v === 'number') return Number.isFinite(v) ? String(v) : 'NULL';
  if (typeof v === 'boolean') return v ? '1' : '0';
  if (v instanceof Date) return sqlString(v.toISOString().slice(0, 19).replace('T', ' '));
  return mysql.escape(String(v));
}

export async function exportDump(pool: Pool, db: string, out: Writable, opts: { data?: boolean; maxRowsPerTable?: number; tables?: string[] } = {}) {
  assertIdent(db, 'database name');
  const write = (s: string) => new Promise<void>((resolve, reject) => {
    if (out.write(s)) resolve(); else { out.once('drain', resolve); out.once('error', reject); }
  });
  const tables = (await listTables(pool, db)).map((t) => t.name).filter((t) => !opts.tables?.length || opts.tables.includes(t));
  await write(`-- DatabaseForge dump of ${db}\n-- Generated ${new Date().toISOString()}\nSET NAMES utf8mb4;\nSET FOREIGN_KEY_CHECKS=0;\nSET UNIQUE_CHECKS=0;\n\nCREATE DATABASE IF NOT EXISTS ${q(db)};\nUSE ${q(db)};\n\n`);
  for (const t of tables) {
    const [r] = await pool.query<RowDataPacket[]>(`SHOW CREATE TABLE ${q(db)}.${q(t)}`);
    const ddl = String(Object.values(r[0])[1]).replace(/^CREATE TABLE/, 'CREATE TABLE IF NOT EXISTS');
    await write(`DROP TABLE IF EXISTS ${q(t)};\n${ddl};\n\n`);
  }
  if (opts.data !== false) {
    for (const t of tables) {
      const conn = await pool.getConnection();
      try {
        const sql = `SELECT * FROM ${q(db)}.${q(t)}${opts.maxRowsPerTable ? ` LIMIT ${Math.floor(opts.maxRowsPerTable)}` : ''}`;
        const stream = (conn.connection as unknown as { query(sql: string): { stream(o: object): AsyncIterable<Record<string, unknown>> } }).query(sql).stream({ highWaterMark: 1000 });
        let buf: string[] = [], cols: string | null = null, bytes = 0;
        const flush = async () => {
          if (buf.length) await write(`INSERT INTO ${q(t)} (${cols}) VALUES\n${buf.join(',\n')};\n`);
          buf = []; bytes = 0;
        };
        for await (const row of stream) {
          cols ??= Object.keys(row).map(q).join(', ');
          const vals = `(${Object.values(row).map(literal).join(', ')})`;
          buf.push(vals); bytes += vals.length;
          if (buf.length >= 500 || bytes > 1_000_000) await flush();
        }
        await flush();
        await write('\n');
      } finally {
        conn.release();
      }
    }
  }
  await write('SET FOREIGN_KEY_CHECKS=1;\nSET UNIQUE_CHECKS=1;\n');
}
