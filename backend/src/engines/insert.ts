import mysql from 'mysql2/promise';
import { quoteId } from './dialect';
import type { DbSession } from './types';
import type { Engine } from '../types';

const pad = (n: number, w = 2) => String(n).padStart(w, '0');

/** SQL Server literal for one value (strings are N'' Unicode, binary is 0x…, no backslash escaping). */
export function mssqlLiteral(v: unknown): string {
  if (v === null || v === undefined) return 'NULL';
  if (Buffer.isBuffer(v)) return v.length ? `0x${v.toString('hex')}` : '0x';
  if (typeof v === 'number') return Number.isFinite(v) ? String(v) : 'NULL';
  if (typeof v === 'bigint') return v.toString();
  if (typeof v === 'boolean') return v ? '1' : '0';
  if (v instanceof Date) {
    return `'${v.getUTCFullYear()}-${pad(v.getUTCMonth() + 1)}-${pad(v.getUTCDate())} ${pad(v.getUTCHours())}:${pad(v.getUTCMinutes())}:${pad(v.getUTCSeconds())}.${pad(v.getUTCMilliseconds(), 3)}'`;
  }
  return "N'" + String(v).replace(/'/g, "''") + "'";
}

export function mysqlLiteral(v: unknown): string {
  if (v === null || v === undefined) return 'NULL';
  if (Buffer.isBuffer(v)) return v.length ? `0x${v.toString('hex')}` : "''";
  if (typeof v === 'number') return Number.isFinite(v) ? String(v) : 'NULL';
  if (typeof v === 'boolean') return v ? '1' : '0';
  if (v instanceof Date) return "'" + v.toISOString().slice(0, 19).replace('T', ' ') + "'";
  return mysql.escape(String(v));
}

export const literal = (v: unknown, engine: Engine) => (engine === 'mssql' ? mssqlLiteral(v) : mysqlLiteral(v));

export interface InsertTarget {
  name: string;
  columns: string[];
  /** SQL Server: the table has an IDENTITY column that receives explicit values. */
  identity: boolean;
  pk: string[];
}

const MSSQL_MAX_ROWS = 1000;
const MSSQL_MAX_CHARS = 6_000_000;

export function identityOff(t: InsertTarget): string {
  return `SET IDENTITY_INSERT [dbo].${quoteId(t.name, 'mssql')} OFF;`;
}

/** Multi-row INSERT batches for SQL Server (≤1000 rows each, bounded text size). `ignore` skips rows whose key already exists. */
export function mssqlInsertBatches(t: InsertTarget, rows: unknown[][], ignore: boolean): string[] {
  const E: Engine = 'mssql';
  const tn = `[dbo].${quoteId(t.name, E)}`;
  const cols = t.columns.map((c) => quoteId(c, E)).join(', ');
  const out: string[] = [];
  const emit = (tuples: string[]) => {
    let stmt: string;
    if (ignore && t.pk.length) {
      const on = t.pk.map((k) => `x.${quoteId(k, E)} = v.${quoteId(k, E)}`).join(' AND ');
      const sel = t.columns.map((c) => `v.${quoteId(c, E)}`).join(', ');
      stmt = `INSERT INTO ${tn} (${cols}) SELECT ${sel} FROM (VALUES\n${tuples.join(',\n')}) AS v (${cols}) WHERE NOT EXISTS (SELECT 1 FROM ${tn} x WHERE ${on});`;
    } else stmt = `INSERT INTO ${tn} (${cols}) VALUES\n${tuples.join(',\n')};`;
    out.push(t.identity ? `SET IDENTITY_INSERT ${tn} ON;\n${stmt}\n${identityOff(t)}` : stmt);
  };
  let tuples: string[] = [];
  let size = 0;
  for (const r of rows) {
    const tuple = `(${r.map(mssqlLiteral).join(', ')})`;
    if (tuples.length && (tuples.length >= MSSQL_MAX_ROWS || size + tuple.length > MSSQL_MAX_CHARS)) { emit(tuples); tuples = []; size = 0; }
    tuples.push(tuple);
    size += tuple.length;
  }
  if (tuples.length) emit(tuples);
  return out;
}

/** Insert rows on an open session (the caller owns the transaction). */
export async function insertRows(s: DbSession, engine: Engine, t: InsertTarget, rows: unknown[][], ignore: boolean): Promise<void> {
  if (engine === 'mssql') {
    for (const stmt of mssqlInsertBatches(t, rows, ignore)) await s.query(stmt);
    return;
  }
  const cols = t.columns.map((c) => quoteId(c)).join(', ');
  await s.query(`INSERT ${ignore ? 'IGNORE ' : ''}INTO ${quoteId(t.name)} (${cols}) VALUES ?`, [rows]);
}
