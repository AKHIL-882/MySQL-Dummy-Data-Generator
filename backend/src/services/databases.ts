import fs from 'fs';
import path from 'path';
import type { Writable } from 'stream';
import { config } from '../config';
import { SYSTEM_DBS as SYSTEM, quoteId } from '../engines/dialect';
import { literal } from '../engines/insert';
import type { DbPool, DbSession, Row } from '../engines/types';
import { AppError } from '../errors';
import { q, schemaStatements } from '../schema/ddl';
import { inferGenerator } from '../schema/generators';
import { COLUMN_TYPES, IDENT_RE, type Column, type ColumnType, type Engine, type ForeignKey, type Schema, type Table } from '../types';

export const isSystemDb = (engine: Engine, name: string) => SYSTEM[engine].has(name.toLowerCase());
/** Union of the system databases of every engine (name checks only). */
export const SYSTEM_DBS = new Set([...SYSTEM.mysql, ...SYSTEM.mssql]);

const ms = (p: DbPool) => p.engine === 'mssql';
const qm = (id: string) => quoteId(id, 'mssql');

export function assertIdent(name: string, what = 'name') {
  if (!IDENT_RE.test(name)) throw new AppError(400, `Invalid ${what} "${name}"`, 'BAD_IDENT');
}
export function assertUserDb(name: string, engine: Engine = 'mysql') {
  assertIdent(name, 'database name');
  if (isSystemDb(engine, name)) throw new AppError(400, `"${name}" is a system database`, 'SYSTEM_DB');
}

export async function listDatabases(pool: DbPool) {
  if (ms(pool)) {
    const rows = await pool.query('SELECT name, collation_name AS collation FROM sys.databases ORDER BY name');
    return rows.map((r) => ({ name: r.name as string, charset: '', collation: (r.collation ?? '') as string, system: isSystemDb('mssql', r.name) }));
  }
  const rows = await pool.query(
    `SELECT s.SCHEMA_NAME AS name, s.DEFAULT_CHARACTER_SET_NAME AS charset, s.DEFAULT_COLLATION_NAME AS collation FROM information_schema.SCHEMATA s ORDER BY s.SCHEMA_NAME`,
  );
  return rows.map((r) => ({ name: r.name as string, charset: r.charset as string, collation: r.collation as string, system: isSystemDb('mysql', r.name) }));
}

export async function databaseExists(pool: DbPool, name: string): Promise<boolean> {
  const rows = ms(pool)
    ? await pool.query('SELECT 1 AS x FROM sys.databases WHERE name = ?', [name])
    : await pool.query('SELECT 1 FROM information_schema.SCHEMATA WHERE SCHEMA_NAME = ?', [name]);
  return rows.length > 0;
}

export async function listCollations(pool: DbPool) {
  const map: Record<string, { collations: string[]; default: string }> = {};
  if (ms(pool)) {
    const rows = await pool.query(
      `SELECT name FROM sys.fn_helpcollations()
       WHERE name LIKE 'SQL_Latin1_General_CP1[_]%' OR name LIKE 'Latin1_General[_]100[_]%' OR name LIKE 'Latin1_General[_]CI[_]%' OR name LIKE 'Latin1_General[_]BIN%'
          OR name LIKE 'Latin1_General[_]CS[_]%' OR name LIKE 'Latin1_General[_]140%' OR name LIKE 'Latin1_General[_]UTF8%' ORDER BY name`,
    );
    map['SQL Server'] = { collations: rows.map((r) => r.name as string), default: 'SQL_Latin1_General_CP1_CI_AS' };
    return map;
  }
  const rows = await pool.query(
    `SELECT CHARACTER_SET_NAME AS charset, COLLATION_NAME AS collation, IS_DEFAULT AS isDefault FROM information_schema.COLLATIONS
     WHERE CHARACTER_SET_NAME IN ('utf8mb4','utf8mb3','utf8','latin1','ascii') ORDER BY CHARACTER_SET_NAME, COLLATION_NAME`,
  );
  for (const r of rows) {
    const e = (map[r.charset] ??= { collations: [], default: '' });
    e.collations.push(r.collation);
    if (r.isDefault === 'Yes') e.default = r.collation;
  }
  return map;
}

export async function createDatabase(pool: DbPool, name: string, charset: string, collation: string) {
  assertUserDb(name, pool.engine);
  if (ms(pool)) {
    if (collation && !/^[A-Za-z0-9_]+$/.test(collation)) throw new AppError(400, 'Invalid collation');
    await pool.query(`IF DB_ID(N'${name}') IS NULL CREATE DATABASE ${qm(name)}${collation ? ` COLLATE ${collation}` : ''}`);
    return;
  }
  if (!/^[a-z0-9_]+$/.test(charset) || !/^[a-z0-9_]+$/.test(collation)) throw new AppError(400, 'Invalid charset/collation');
  await pool.query(`CREATE DATABASE IF NOT EXISTS ${q(name)} CHARACTER SET ${charset} COLLATE ${collation}`);
}

export async function dropDatabase(pool: DbPool, name: string) {
  assertUserDb(name, pool.engine);
  if (ms(pool)) {
    await pool.query(`IF DB_ID(N'${name}') IS NOT NULL BEGIN ALTER DATABASE ${qm(name)} SET SINGLE_USER WITH ROLLBACK IMMEDIATE; DROP DATABASE ${qm(name)}; END`);
    return;
  }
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
async function withFreshStats<T>(pool: DbPool, fn: (c: DbSession) => Promise<T>): Promise<T> {
  const c = await pool.session();
  try {
    await c.query('SET SESSION information_schema_stats_expiry = 0').catch(() => undefined);
    return await fn(c);
  } finally {
    c.release();
  }
}

export async function listTables(pool: DbPool, db: string): Promise<TableInfo[]> {
  assertIdent(db, 'database name');
  if (ms(pool)) {
    const d = qm(db);
    const rows = await pool.query(
      `SELECT t.name AS name,
         (SELECT SUM(p.rows) FROM ${d}.sys.partitions p WHERE p.object_id = t.object_id AND p.index_id IN (0, 1)) AS tableRows,
         (SELECT SUM(CAST(a.used_pages AS bigint)) FROM ${d}.sys.partitions p JOIN ${d}.sys.allocation_units a ON a.container_id = CASE WHEN a.type = 2 THEN p.partition_id ELSE p.hobt_id END
            WHERE p.object_id = t.object_id AND p.index_id IN (0, 1)) * 8192 AS dataLength,
         (SELECT SUM(CAST(a.used_pages AS bigint)) FROM ${d}.sys.partitions p JOIN ${d}.sys.allocation_units a ON a.container_id = CASE WHEN a.type = 2 THEN p.partition_id ELSE p.hobt_id END
            WHERE p.object_id = t.object_id AND p.index_id > 1) * 8192 AS indexLength
       FROM ${d}.sys.tables t JOIN ${d}.sys.schemas s ON s.schema_id = t.schema_id WHERE s.name = 'dbo' ORDER BY t.name`,
    );
    return rows.map((r) => ({ name: r.name, rows: Number(r.tableRows ?? 0), dataBytes: Number(r.dataLength ?? 0), indexBytes: Number(r.indexLength ?? 0), engine: null }));
  }
  return withFreshStats(pool, async (c) => {
    const rows = await c.query(
      `SELECT TABLE_NAME AS name, TABLE_ROWS AS tableRows, DATA_LENGTH AS dataLength, INDEX_LENGTH AS indexLength, ENGINE AS engine
       FROM information_schema.TABLES WHERE TABLE_SCHEMA = ? AND TABLE_TYPE = 'BASE TABLE' ORDER BY TABLE_NAME`,
      [db],
    );
    return rows.map((r) => ({ name: r.name, rows: Number(r.tableRows ?? 0), dataBytes: Number(r.dataLength ?? 0), indexBytes: Number(r.indexLength ?? 0), engine: r.engine }));
  });
}

export async function databaseSize(pool: DbPool, db: string): Promise<number> {
  if (ms(pool)) {
    const tables = await listTables(pool, db);
    return tables.reduce((s, t) => s + t.dataBytes + t.indexBytes, 0);
  }
  return withFreshStats(pool, async (c) => {
    const rows = await c.query('SELECT COALESCE(SUM(DATA_LENGTH + INDEX_LENGTH), 0) AS size FROM information_schema.TABLES WHERE TABLE_SCHEMA = ?', [db]);
    return Number(rows[0].size);
  });
}

async function assertTable(pool: DbPool, db: string, table: string) {
  assertIdent(db, 'database name');
  assertIdent(table, 'table name');
  const rows = ms(pool)
    ? await pool.query(`SELECT 1 AS x FROM ${qm(db)}.INFORMATION_SCHEMA.TABLES WHERE TABLE_SCHEMA = 'dbo' AND TABLE_NAME = ?`, [table])
    : await pool.query('SELECT 1 FROM information_schema.TABLES WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ?', [db, table]);
  if (!rows.length) throw new AppError(404, `Table ${db}.${table} not found`, 'NOT_FOUND');
}

function display(v: unknown): unknown {
  if (Buffer.isBuffer(v)) return `<BINARY ${v.length} bytes>`;
  if (v instanceof Date) return v.toISOString().slice(0, 19).replace('T', ' ');
  if (typeof v === 'string' && v.length > 300) return v.slice(0, 300) + '…';
  return v;
}

export async function previewTable(pool: DbPool, db: string, table: string, limit = 50, offset = 0) {
  await assertTable(pool, db, table);
  limit = Math.min(Math.max(1, Math.floor(limit)), 500);
  offset = Math.max(0, Math.floor(offset));
  let res: { rows: Row[]; columns: string[] };
  let approx = 0;
  if (ms(pool)) {
    const d = qm(db);
    res = await pool.queryColumns(`SELECT * FROM ${d}.[dbo].${qm(table)} ORDER BY (SELECT NULL) OFFSET ${offset} ROWS FETCH NEXT ${limit} ROWS ONLY`);
    const est = await pool.query(`SELECT SUM(p.rows) AS n FROM ${d}.sys.partitions p WHERE p.object_id = OBJECT_ID(N'${db}.dbo.${table}') AND p.index_id IN (0, 1)`);
    approx = Number(est[0]?.n ?? 0);
    if (!res.columns.length && res.rows[0]) res.columns = Object.keys(res.rows[0]);
  } else {
    res = await pool.queryColumns(`SELECT * FROM ${q(db)}.${q(table)} LIMIT ? OFFSET ?`, [limit, offset]);
    const est = await pool.query('SELECT TABLE_ROWS AS n FROM information_schema.TABLES WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ?', [db, table]);
    approx = Number(est[0]?.n ?? 0);
  }
  return {
    columns: res.columns,
    rows: res.rows.map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, display(v)]))),
    approxTotal: approx,
    limit,
    offset,
  };
}

function removeFiles(db: string, table?: string) {
  const dir = path.join(config.filesDir, db, ...(table ? [table] : []));
  fs.rmSync(dir, { recursive: true, force: true });
}

/** SQL Server: drop the foreign keys that point at these tables, then the tables (children first). */
export async function mssqlDropTables(pool: DbPool | DbSession, db: string, names: string[]) {
  if (!names.length) return;
  const d = qm(db);
  const list = names.map((n) => `N'${n.replace(/'/g, "''")}'`).join(', ');
  await pool.query(
    `DECLARE @s nvarchar(max) = N'';
     SELECT @s += N'ALTER TABLE ${d}.' + QUOTENAME(ps.name) + N'.' + QUOTENAME(pt.name) + N' DROP CONSTRAINT ' + QUOTENAME(fk.name) + N';'
       FROM ${d}.sys.foreign_keys fk
       JOIN ${d}.sys.tables pt ON pt.object_id = fk.parent_object_id JOIN ${d}.sys.schemas ps ON ps.schema_id = pt.schema_id
       JOIN ${d}.sys.tables rt ON rt.object_id = fk.referenced_object_id
      WHERE rt.name IN (${list}) OR pt.name IN (${list});
     EXEC sp_executesql @s;`,
  );
  for (const n of names) await pool.query(`IF OBJECT_ID(N'${db}.dbo.${n.replace(/'/g, "''")}', N'U') IS NOT NULL DROP TABLE ${d}.[dbo].${qm(n)}`);
}

async function mssqlFkPairs(pool: DbPool, db: string): Promise<{ child: string; parent: string }[]> {
  const d = qm(db);
  const rows = await pool.query(
    `SELECT pt.name AS child, rt.name AS parent FROM ${d}.sys.foreign_keys fk
     JOIN ${d}.sys.tables pt ON pt.object_id = fk.parent_object_id JOIN ${d}.sys.tables rt ON rt.object_id = fk.referenced_object_id`,
  );
  return rows.map((r) => ({ child: r.child as string, parent: r.parent as string }));
}

/** Children before parents, so rows can be deleted / tables dropped without violating foreign keys. */
function childrenFirst(names: string[], pairs: { child: string; parent: string }[]): string[] {
  const out: string[] = [];
  const left = new Set(names);
  while (left.size) {
    const ready = [...left].filter((n) => !pairs.some((p) => p.parent === n && p.child !== n && left.has(p.child)));
    const batch = ready.length ? ready : [...left]; // cycle: fall back to arbitrary order
    for (const n of batch) { out.push(n); left.delete(n); }
  }
  return out;
}

export async function cleanupTables(pool: DbPool, db: string, mode: 'truncate' | 'drop', tables?: string[]) {
  assertUserDb(db, pool.engine);
  const existing = (await listTables(pool, db)).map((t) => t.name);
  const targets = tables?.length ? tables.filter((t) => existing.includes(t)) : existing;
  if (ms(pool)) {
    const pairs = await mssqlFkPairs(pool, db);
    const ordered = childrenFirst(targets, pairs);
    if (mode === 'drop') await mssqlDropTables(pool, db, ordered);
    else {
      const d = qm(db);
      const referenced = new Set(pairs.filter((p) => p.child !== p.parent).map((p) => p.parent));
      for (const t of ordered) {
        const full = `${d}.[dbo].${qm(t)}`;
        if (referenced.has(t)) {
          await pool.query(`DELETE FROM ${full}`);
          await pool.query(`IF OBJECTPROPERTY(OBJECT_ID(N'${db}.dbo.${t}'), 'TableHasIdentity') = 1 DBCC CHECKIDENT (N'${db}.dbo.${t}', RESEED, 0) WITH NO_INFOMSGS`);
        } else await pool.query(`TRUNCATE TABLE ${full}`);
      }
    }
    for (const t of targets) removeFiles(db, t);
    if (!tables?.length) removeFiles(db);
    return targets;
  }
  const c = await pool.session();
  try {
    await c.query('SET FOREIGN_KEY_CHECKS = 0');
    for (const t of targets) {
      await c.query(`${mode === 'drop' ? 'DROP TABLE' : 'TRUNCATE TABLE'} ${q(db)}.${q(t)}`);
      removeFiles(db, t);
    }
  } finally {
    await c.query('SET FOREIGN_KEY_CHECKS = 1').catch(() => undefined);
    c.release();
  }
  if (!tables?.length) removeFiles(db);
  return targets;
}

// ------------------------------------------------------------------ introspection
interface RawCol {
  t: string; name: string; type: ColumnType; nullable: boolean; pk: boolean; auto: boolean; unique: boolean;
  length?: number; precision?: number; scale?: number; unsigned?: boolean; enumValues?: string[]; def?: string | null;
}
interface RawIdx { t: string; name: string; unique: boolean; col: string }
interface RawFk { t: string; col: string; rt: string; rc: string; dr: string }

function assemble(tbls: { name: string; n: number }[], cols: RawCol[], idx: RawIdx[], fks: RawFk[]): Schema {
  const tables: Table[] = tbls.map((tr) => {
    const t = tr.name;
    const columns: Column[] = cols.filter((c) => c.t === t).map((c) => {
      const col: Column = { name: c.name, type: c.type, nullable: c.nullable, primaryKey: c.pk, autoIncrement: c.auto, unique: c.unique, unsigned: c.unsigned || undefined };
      if (c.length !== undefined && ['CHAR', 'VARCHAR'].includes(c.type)) col.length = c.length;
      if (c.type === 'DECIMAL') { col.precision = c.precision; col.scale = c.scale; }
      if (c.type === 'ENUM') col.enumValues = c.enumValues;
      if (c.def !== null && c.def !== undefined && !col.autoIncrement && !/^CURRENT_TIMESTAMP|^\(?getdate|^\(?sysdatetime/i.test(String(c.def))) col.defaultValue = String(c.def);
      col.generator = inferGenerator(col);
      return col;
    });
    const byIdx = new Map<string, { unique: boolean; columns: string[] }>();
    for (const s of idx.filter((x) => x.t === t)) {
      const e = byIdx.get(s.name) ?? { unique: s.unique, columns: [] };
      e.columns.push(s.col);
      byIdx.set(s.name, e);
    }
    const foreignKeys: ForeignKey[] = fks.filter((f) => f.t === t).map((f) => {
      const dr = String(f.dr).toUpperCase().replace(/_/g, ' ');
      return { column: f.col, refTable: f.rt, refColumn: f.rc, onDelete: (['CASCADE', 'SET NULL', 'RESTRICT', 'NO ACTION'].includes(dr) ? dr : 'NO ACTION') as ForeignKey['onDelete'], relation: 'one-to-many' as const };
    });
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

const MYSQL_ALIAS: Record<string, ColumnType> = { MEDIUMINT: 'INT', TINYTEXT: 'TEXT', MEDIUMTEXT: 'LONGTEXT', TINYBLOB: 'BLOB', BINARY: 'BLOB', VARBINARY: 'BLOB', NUMERIC: 'DECIMAL', BIT: 'BOOLEAN', SET: 'VARCHAR' };

async function introspectMysql(pool: DbPool, db: string): Promise<Schema> {
  const tbls = await pool.query(`SELECT TABLE_NAME AS name, TABLE_ROWS AS n FROM information_schema.TABLES WHERE TABLE_SCHEMA = ? AND TABLE_TYPE = 'BASE TABLE' ORDER BY TABLE_NAME`, [db]);
  const cols = await pool.query(
    `SELECT TABLE_NAME t, COLUMN_NAME name, DATA_TYPE dt, COLUMN_TYPE ct, CHARACTER_MAXIMUM_LENGTH len, NUMERIC_PRECISION np, NUMERIC_SCALE ns,
            IS_NULLABLE nul, COLUMN_KEY ckey, EXTRA extra, COLUMN_DEFAULT def
     FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = ? ORDER BY TABLE_NAME, ORDINAL_POSITION`, [db]);
  const stats = await pool.query(
    `SELECT TABLE_NAME t, INDEX_NAME name, NON_UNIQUE nu, COLUMN_NAME col, SEQ_IN_INDEX seq FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = ? AND INDEX_NAME <> 'PRIMARY' ORDER BY TABLE_NAME, INDEX_NAME, SEQ_IN_INDEX`, [db]);
  const fks = await pool.query(
    `SELECT k.TABLE_NAME t, k.COLUMN_NAME col, k.REFERENCED_TABLE_NAME rt, k.REFERENCED_COLUMN_NAME rc, r.DELETE_RULE dr
     FROM information_schema.KEY_COLUMN_USAGE k JOIN information_schema.REFERENTIAL_CONSTRAINTS r
       ON r.CONSTRAINT_SCHEMA = k.TABLE_SCHEMA AND r.CONSTRAINT_NAME = k.CONSTRAINT_NAME AND r.TABLE_NAME = k.TABLE_NAME
     WHERE k.TABLE_SCHEMA = ? AND k.REFERENCED_TABLE_NAME IS NOT NULL`, [db]);
  const raw: RawCol[] = cols.map((c) => {
    let type = String(c.dt).toUpperCase() as ColumnType;
    if (type === ('TINYINT' as string) && /tinyint\(1\)/i.test(c.ct)) type = 'BOOLEAN';
    type = MYSQL_ALIAS[type] ?? type;
    if (!COLUMN_TYPES.includes(type)) type = 'VARCHAR';
    return {
      t: c.t, name: c.name, type, nullable: c.nul === 'YES', pk: c.ckey === 'PRI', auto: /auto_increment/i.test(c.extra ?? ''), unique: c.ckey === 'UNI',
      unsigned: /unsigned/i.test(c.ct), length: Math.min(Number(c.len ?? 255), 65535), precision: Number(c.np), scale: Number(c.ns), def: c.def,
      enumValues: type === 'ENUM' ? [...String(c.ct).matchAll(/'((?:[^']|'')*)'/g)].map((m) => m[1].replace(/''/g, "'")) : undefined,
    };
  });
  return assemble(
    tbls.map((r) => ({ name: r.name, n: Number(r.n ?? 0) })), raw,
    stats.map((s) => ({ t: s.t, name: s.name, unique: Number(s.nu) === 0, col: s.col })),
    fks.map((f) => ({ t: f.t, col: f.col, rt: f.rt, rc: f.rc, dr: f.dr })),
  );
}

const MSSQL_TYPES: Record<string, ColumnType> = {
  tinyint: 'SMALLINT', smallint: 'SMALLINT', int: 'INT', bigint: 'BIGINT', bit: 'BOOLEAN', decimal: 'DECIMAL', numeric: 'DECIMAL', money: 'DECIMAL', smallmoney: 'DECIMAL',
  float: 'DOUBLE', real: 'FLOAT', char: 'CHAR', nchar: 'CHAR', varchar: 'VARCHAR', nvarchar: 'VARCHAR', text: 'TEXT', ntext: 'TEXT', xml: 'TEXT', sysname: 'VARCHAR',
  date: 'DATE', datetime: 'DATETIME', datetime2: 'DATETIME', smalldatetime: 'DATETIME', datetimeoffset: 'DATETIME', time: 'TIME',
  uniqueidentifier: 'CHAR', binary: 'BLOB', varbinary: 'BLOB', image: 'BLOB', timestamp: 'BLOB', rowversion: 'BLOB',
};

async function introspectMssql(pool: DbPool, db: string): Promise<Schema> {
  const d = qm(db);
  const base = `${d}.sys.tables t JOIN ${d}.sys.schemas s ON s.schema_id = t.schema_id AND s.name = 'dbo'`;
  const tbls = await pool.query(`SELECT t.name AS name, (SELECT SUM(p.rows) FROM ${d}.sys.partitions p WHERE p.object_id = t.object_id AND p.index_id IN (0, 1)) AS n FROM ${base} ORDER BY t.name`);
  const cols = await pool.query(
    `SELECT t.name AS t, c.name AS name, ty.name AS dt, c.max_length AS len, c.precision AS np, c.scale AS ns, c.is_nullable AS nul, c.is_identity AS ident, dc.definition AS def
     FROM ${base} JOIN ${d}.sys.columns c ON c.object_id = t.object_id JOIN ${d}.sys.types ty ON ty.user_type_id = c.user_type_id
     LEFT JOIN ${d}.sys.default_constraints dc ON dc.object_id = c.default_object_id ORDER BY t.name, c.column_id`);
  const idx = await pool.query(
    `SELECT t.name AS t, i.name AS name, i.is_unique AS uq, i.is_primary_key AS pk, c.name AS col, ic.key_ordinal AS seq
     FROM ${base} JOIN ${d}.sys.indexes i ON i.object_id = t.object_id AND i.type > 0
     JOIN ${d}.sys.index_columns ic ON ic.object_id = i.object_id AND ic.index_id = i.index_id AND ic.is_included_column = 0
     JOIN ${d}.sys.columns c ON c.object_id = ic.object_id AND c.column_id = ic.column_id ORDER BY t.name, i.name, ic.key_ordinal`);
  const fks = await pool.query(
    `SELECT pt.name AS t, pc.name AS col, rt.name AS rt, rc.name AS rc, fk.delete_referential_action_desc AS dr
     FROM ${d}.sys.foreign_keys fk JOIN ${d}.sys.foreign_key_columns fkc ON fkc.constraint_object_id = fk.object_id
     JOIN ${d}.sys.tables pt ON pt.object_id = fk.parent_object_id JOIN ${d}.sys.columns pc ON pc.object_id = fkc.parent_object_id AND pc.column_id = fkc.parent_column_id
     JOIN ${d}.sys.tables rt ON rt.object_id = fk.referenced_object_id JOIN ${d}.sys.columns rc ON rc.object_id = fkc.referenced_object_id AND rc.column_id = fkc.referenced_column_id`);

  const pkCols = new Set(idx.filter((i) => i.pk).map((i) => `${i.t}.${i.col}`));
  const uniqSingle = new Map<string, number>();
  for (const i of idx.filter((x) => x.uq && !x.pk)) uniqSingle.set(`${i.t}.${i.name}`, (uniqSingle.get(`${i.t}.${i.name}`) ?? 0) + 1);
  const uniqCols = new Set(idx.filter((i) => i.uq && !i.pk && uniqSingle.get(`${i.t}.${i.name}`) === 1).map((i) => `${i.t}.${i.col}`));

  const raw: RawCol[] = cols.map((c) => {
    const dt = String(c.dt).toLowerCase();
    let type: ColumnType = MSSQL_TYPES[dt] ?? 'VARCHAR';
    const unicode = dt.startsWith('n');
    let length = c.len === -1 ? undefined : Number(c.len) / (unicode ? 2 : 1);
    if (['CHAR', 'VARCHAR'].includes(type) && length === undefined) type = 'TEXT'; // (n)varchar(max)
    if (dt === 'uniqueidentifier') length = 36;
    if (dt === 'varbinary' && c.len === -1) type = 'LONGBLOB';
    const def = c.def === null || c.def === undefined ? null : String(c.def).replace(/^\(+|\)+$/g, '').replace(/^N?'(.*)'$/s, '$1');
    return {
      t: c.t, name: c.name, type, nullable: !!c.nul, pk: pkCols.has(`${c.t}.${c.name}`), auto: !!c.ident, unique: uniqCols.has(`${c.t}.${c.name}`),
      length: length ? Math.min(length, 65535) : undefined, precision: Number(c.np), scale: Number(c.ns), def,
    };
  });
  return assemble(
    tbls.map((r) => ({ name: r.name, n: Number(r.n ?? 0) })), raw,
    idx.filter((i) => !i.pk).map((i) => ({ t: i.t, name: i.name, unique: !!i.uq, col: i.col })),
    fks.map((f) => ({ t: f.t, col: f.col, rt: f.rt, rc: f.rc, dr: f.dr })),
  );
}

export async function introspectSchema(pool: DbPool, db: string): Promise<Schema> {
  assertIdent(db, 'database name');
  return ms(pool) ? introspectMssql(pool, db) : introspectMysql(pool, db);
}

// ------------------------------------------------------------------ dump export
export async function exportDump(pool: DbPool, db: string, out: Writable, opts: { data?: boolean; maxRowsPerTable?: number; tables?: string[] } = {}) {
  assertIdent(db, 'database name');
  const engine = pool.engine;
  const E = (id: string) => quoteId(id, engine);
  const write = (s: string) => new Promise<void>((resolve, reject) => {
    if (out.write(s)) resolve(); else { out.once('drain', resolve); out.once('error', reject); }
  });
  const tables = (await listTables(pool, db)).map((t) => t.name).filter((t) => !opts.tables?.length || opts.tables.includes(t));

  if (engine === 'mssql') {
    await write(`-- DatabaseForge dump of ${db} (SQL Server)\n-- Generated ${new Date().toISOString()}\n\nIF DB_ID(N'${db}') IS NULL CREATE DATABASE ${E(db)};\nGO\nUSE ${E(db)};\nGO\n\n`);
    const schema = await introspectMssql(pool, db);
    const sub: Schema = { tables: schema.tables.filter((t) => tables.includes(t.name)) };
    for (const t of [...sub.tables].reverse()) await write(`IF OBJECT_ID(N'dbo.${t.name}', N'U') IS NOT NULL DROP TABLE [dbo].${E(t.name)};\nGO\n`);
    await write('\n');
    for (const stmt of schemaStatements(sub, '', '', { engine })) await write(stmt + '\nGO\n\n');
    if (opts.data !== false) {
      for (const t of sub.tables) {
        const identity = t.columns.some((c) => c.autoIncrement);
        const top = opts.maxRowsPerTable ? `TOP (${Math.floor(opts.maxRowsPerTable)}) ` : '';
        let buf: string[] = [], cols: string | null = null, bytes = 0;
        const flush = async () => {
          if (!buf.length) return;
          await write(`${identity ? `SET IDENTITY_INSERT [dbo].${E(t.name)} ON;\n` : ''}INSERT INTO [dbo].${E(t.name)} (${cols}) VALUES\n${buf.join(',\n')};\n${identity ? `SET IDENTITY_INSERT [dbo].${E(t.name)} OFF;\n` : ''}GO\n`);
          buf = []; bytes = 0;
        };
        for await (const row of pool.stream(`SELECT ${top}* FROM ${E(db)}.[dbo].${E(t.name)}`)) {
          cols ??= Object.keys(row).map(E).join(', ');
          const vals = `(${Object.values(row).map((v) => literal(v, engine)).join(', ')})`;
          buf.push(vals); bytes += vals.length;
          if (buf.length >= 500 || bytes > 1_000_000) await flush();
        }
        await flush();
        await write('\n');
      }
    }
    return;
  }

  await write(`-- DatabaseForge dump of ${db}\n-- Generated ${new Date().toISOString()}\nSET NAMES utf8mb4;\nSET FOREIGN_KEY_CHECKS=0;\nSET UNIQUE_CHECKS=0;\n\nCREATE DATABASE IF NOT EXISTS ${q(db)};\nUSE ${q(db)};\n\n`);
  for (const t of tables) {
    const r = await pool.query(`SHOW CREATE TABLE ${q(db)}.${q(t)}`);
    const ddl = String(Object.values(r[0])[1]).replace(/^CREATE TABLE/, 'CREATE TABLE IF NOT EXISTS');
    await write(`DROP TABLE IF EXISTS ${q(t)};\n${ddl};\n\n`);
  }
  if (opts.data !== false) {
    for (const t of tables) {
      const sql = `SELECT * FROM ${q(db)}.${q(t)}${opts.maxRowsPerTable ? ` LIMIT ${Math.floor(opts.maxRowsPerTable)}` : ''}`;
      let buf: string[] = [], cols: string | null = null, bytes = 0;
      const flush = async () => {
        if (buf.length) await write(`INSERT INTO ${q(t)} (${cols}) VALUES\n${buf.join(',\n')};\n`);
        buf = []; bytes = 0;
      };
      for await (const row of pool.stream(sql)) {
        cols ??= Object.keys(row).map((x) => q(x)).join(', ');
        const vals = `(${Object.values(row).map((v) => literal(v, engine)).join(', ')})`;
        buf.push(vals); bytes += vals.length;
        if (buf.length >= 500 || bytes > 1_000_000) await flush();
      }
      await flush();
      await write('\n');
    }
  }
  await write('SET FOREIGN_KEY_CHECKS=1;\nSET UNIQUE_CHECKS=1;\n');
}
