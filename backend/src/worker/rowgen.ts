import { isBlob, isInt, isStringType } from '../schema/ddl';
import { GENERATORS, keyString, resolveGenerator, type GenFn, type IO } from '../schema/generators';
import type { Column, Table } from '../types';
import { Rng } from '../utils/prng';

/** Describes the primary keys of a table for this run, so children can reference them without loading them in memory. */
export interface KeySource {
  count: number;
  at(j: number): unknown;
}

export interface TableRun {
  table: Table;
  /** Rows (or max id) that existed before this run. New keys start after it. */
  offset: number;
  rows: number;
  keys: KeySource;
}

export interface Compiled {
  columns: string[];
  make(start: number, count: number, seed: number, io: IO): unknown[][];
}

/** The column whose values identify a row: the single primary key, or (for key-less tables) the identity column. */
export function pkColumn(t: Table): Column | null {
  const pks = t.columns.filter((c) => c.primaryKey);
  if (pks.length === 1) return pks[0];
  if (!pks.length) return t.columns.find((c) => c.autoIncrement && !c.computed) ?? null;
  return null;
}

/** A hash prefix needs ~8 chars to stay unique; shorter string keys (e.g. CHAR(2) state codes) use a base-36 counter instead. */
const SHORT_KEY = 8;
const isShortKey = (pk: Column | null) => !!pk && isStringType(pk.type) && (pk.length ?? 36) < SHORT_KEY;
/** How many distinct keys the primary key column can hold (Infinity when not limited by its length). */
export function keyCapacity(table: Table): number {
  const pk = pkColumn(table);
  return isShortKey(pk) ? 36 ** (pk!.length ?? 36) : Infinity;
}

/** Unique string key of at most `len` characters. Short keys cannot be hashed without collisions, so they count in base 36. */
function strKey(seed: number, scope: string, idx: number, len: number): string {
  if (len >= 12) return keyString(seed, scope, idx).slice(0, len);
  let n = idx, out = '';
  do { out = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ'[n % 36] + out; n = Math.floor(n / 36); } while (n > 0);
  return out.padStart(Math.min(len, 2), '0').slice(-len);
}

/** Sequential, collision-free values for a non-key column that other tables reference (e.g. a UNIQUE column). */
export function colKeySource(table: Table, col: Column, seed: number, offset: number, rows: number): KeySource {
  if (isStringType(col.type)) return { count: rows, at: (j) => strKey(seed, `${table.name}.${col.name}`, offset + j, col.length ?? 36) };
  return { count: rows, at: (j) => offset + j + 1 };
}

const KEYABLE: string[] = ['TINYINT', 'SMALLINT', 'INT', 'BIGINT', 'CHAR', 'VARCHAR'];

export function makeKeySource(table: Table, seed: number, offset: number, rows: number): KeySource {
  const pk = pkColumn(table);
  if (isShortKey(pk)) return { count: rows, at: (j) => (offset + j).toString(36).toUpperCase().padStart(pk!.length!, '0') };
  if (pk && isStringType(pk.type)) return { count: rows, at: (j) => keyString(seed, table.name, offset + j).slice(0, pk.length ?? 36) };
  return { count: rows, at: (j) => offset + j + 1 };
}

function clampFn(col: Column, fn: GenFn): GenFn {
  const unsigned = !!col.unsigned;
  let lo: number | undefined, hi: number | undefined;
  switch (col.type) {
    case 'TINYINT': lo = unsigned ? 0 : -128; hi = unsigned ? 255 : 127; break;
    case 'SMALLINT': lo = unsigned ? 0 : -32768; hi = unsigned ? 65535 : 32767; break;
    case 'INT': lo = unsigned ? 0 : -2147483648; hi = unsigned ? 4294967295 : 2147483647; break;
    case 'DECIMAL': {
      const p = col.precision ?? 10, s = col.scale ?? 2;
      hi = Math.pow(10, p - s) - Math.pow(10, -s);
      lo = unsigned ? 0 : -hi;
      break;
    }
    default: if (unsigned) lo = 0;
  }
  if (lo === undefined && hi === undefined) {
    // Safety net for every string generator: a value longer than the column fails the whole batch.
    const max = (col.type === 'VARCHAR' || col.type === 'CHAR') ? col.length : undefined;
    if (!max) return fn;
    return (r, g, io) => {
      const v = fn(r, g, io);
      return typeof v === 'string' && v.length > max ? v.slice(0, max) : v;
    };
  }
  return (r, g, io) => {
    const v = fn(r, g, io);
    if (typeof v !== 'number') return v;
    return Math.min(hi ?? Infinity, Math.max(lo ?? -Infinity, v));
  };
}

/** Make text fit its column: ask the generator again for a value that fits; tiny columns get a compact code. */
function fitToLength(fn: GenFn, max: number): GenFn {
  const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ', ALNUM = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
  const code = (r: Rng, n: number) => { let o = r.pick(LETTERS.split('')); for (let i = 1; i < n; i++) o += r.pick(ALNUM.split('')); return o; };
  return (r, g, io) => {
    let v = fn(r, g, io);
    if (typeof v !== 'string' || v.length <= max) return v;
    for (let i = 0; i < 6; i++) { v = fn(r, g, io); if (typeof v !== 'string' || v.length <= max) return v; }
    if (max <= 3) return code(r, max); // e.g. CHAR(1) flags, 2-letter codes
    const text = v as string;
    if (/^[+\d\-\s().]+$/.test(text)) { const d = text.replace(/\D/g, ''); return (d.length > max ? d.slice(-max) : d); } // phone-like: keep digits only
    return text.slice(0, max).trimEnd();
  };
}

export interface MessyOpts { nullRate: number; orphanRate: number; dirtyRate: number }

const PLACEHOLDERS = ['N/A', 'n/a', 'null', 'NULL', 'unknown', '?', '-', 'TBD', 'none'];
function dirty(fn: GenFn, rate: number, maxLen?: number): GenFn {
  return (r, g, io) => {
    const v = fn(r, g, io);
    if (typeof v !== 'string' || r.float() >= rate) return v;
    let out: string;
    switch (r.int(0, 5)) {
      case 0: out = ''; break;
      case 1: out = '   '; break;
      case 2: out = r.pick(PLACEHOLDERS); break;
      case 3: out = `  ${v}  `; break;
      case 4: out = v.toUpperCase(); break;
      default: out = v.toLowerCase().replace(/[aeiou]/g, (c) => (r.bool(0.4) ? '' : c));
    }
    return maxLen ? out.slice(0, maxLen) : out;
  };
}

export function compileTable(table: Table, runs: Map<string, TableRun>, seed: number, messy?: MessyOpts): Compiled {
  const run = runs.get(table.name)!;
  const fkByCol = new Map(table.foreignKeys.map((fk) => [fk.column, fk]));
  const junctionCols = table.junction ? table.foreignKeys.slice(0, 2).map((f) => f.column) : [];
  const pk = pkColumn(table);
  const fns: GenFn[] = [];

  for (const col of table.columns) {
    const fk = fkByCol.get(col.name);
    // A key column that references itself (e.g. an id with a self-FK) simply carries the row's own key.
    if (fk && fk.refTable === table.name && fk.refColumn === col.name && pk && pk.name === col.name) { fns.push((_r, g) => run.keys.at(g - run.offset)); continue; }
    if (fk) {
      const parent = runs.get(fk.refTable);
      if (!parent) throw new Error(`${table.name}.${col.name}: parent table ${fk.refTable} is not part of the schema`);
      const self = fk.refTable === table.name;
      const parentKey = pkColumn(parent.table);
      let pkeys = parent.keys;
      if (!parentKey || parentKey.name !== fk.refColumn) {
        const target = parent.table.columns.find((c) => c.name === fk.refColumn);
        if (target && KEYABLE.includes(target.type)) pkeys = colKeySource(parent.table, target, seed, parent.offset, pkeys.count);
        else { fns.push(() => null); continue; } // a column the generator does not control: no valid value can be drawn
      }
      const nullRate = col.nullable ? col.nullRate ?? 0 : 0;
      if (junctionCols.length === 2 && junctionCols.includes(col.name)) {
        const other = runs.get(table.foreignKeys.find((f) => f.column === junctionCols.find((c) => c !== col.name))!.refTable)!;
        const isFirst = col.name === junctionCols[0];
        const A = Math.max(1, isFirst ? pkeys.count : other.keys.count);
        const B = Math.max(1, isFirst ? other.keys.count : pkeys.count);
        // Unique (a, b) pairs: row i -> a = i mod A, b = (floor(i / A) + a) mod B
        fns.push((_r, g) => {
          const i = g - run.offset;
          const a = i % A;
          const b = (Math.floor(i / A) + a) % B;
          return pkeys.at(isFirst ? a : b);
        });
        continue;
      }
      if (fk.relation === 'one-to-one' && !self) {
        fns.push((_r, g) => { const i = g - run.offset; return i < pkeys.count ? pkeys.at(i) : null; });
        continue;
      }
      if (self) {
        fns.push((r, g) => {
          const i = g - run.offset;
          if (i === 0) return col.nullable ? null : run.keys.at(0);
          if (nullRate && r.float() < nullRate) return null;
          return run.keys.at(r.dist(fk.distribution, 0, i - 1));
        });
        continue;
      }
      if (pkeys.count === 0) { fns.push(() => null); continue; }
      const orphan = messy?.orphanRate ?? 0;
      const orphanCap = col.type === 'TINYINT' ? (col.unsigned ? 255 : 127) : col.type === 'SMALLINT' ? (col.unsigned ? 65535 : 32767) : col.type === 'INT' ? (col.unsigned ? 4294967295 : 2147483647) : Number.MAX_SAFE_INTEGER;
      const lastKey = pkeys.at(pkeys.count - 1);
      const fkNull = col.nullable && messy ? Math.max(nullRate, messy.nullRate) : nullRate;
      fns.push((r) => {
        if (fkNull && r.float() < fkNull) return null;
        if (orphan && r.float() < orphan) return typeof lastKey === 'number' ? Math.min(orphanCap, lastKey + 1 + r.int(0, 1_000_000)) : strKey(seed, `orphan:${fk.refTable}`, r.int(0, 2 ** 30), col.length ?? 36);
        return pkeys.at(r.dist(fk.distribution, 0, pkeys.count - 1));
      });
      continue;
    }
    if (pk && pk.name === col.name) {
      fns.push((_r, g) => run.keys.at(g - run.offset));
      continue;
    }
    if (col.unique && !col.autoIncrement && KEYABLE.includes(col.type) && [...runs.values()].some((r) => r.table.foreignKeys.some((f) => f.refTable === table.name && f.refColumn === col.name))) {
      const src = colKeySource(table, col, seed, run.offset, run.rows);
      fns.push((_r, g) => src.at(g - run.offset));
      continue;
    }
    let base: GenFn;
    if (!col.generator || col.generator === 'auto') {
      if (col.type === 'TIME') base = (r) => `${String(r.int(0, 23)).padStart(2, '0')}:${String(r.int(0, 59)).padStart(2, '0')}:00`;
      else if (col.type === 'YEAR') base = (r) => r.int(1990, 2025);
      else base = resolveGenerator(col).build(col, { table: table.name });
    } else {
      const def = GENERATORS.get(col.generator);
      base = (def ?? resolveGenerator(col)).build(col, { table: table.name });
    }
    if ((col.type === 'VARCHAR' || col.type === 'CHAR') && col.length) base = fitToLength(base, col.length);
    base = clampFn(col, base); // last-resort truncation for anything still too long
    if (col.type === 'ENUM' && col.enumValues?.length) {
      const vals = col.enumValues; const inner = base;
      base = (r, g, io) => { const v = inner(r, g, io); return typeof v === 'string' && vals.includes(v) ? v : vals[r.int(0, vals.length - 1)]; };
    }
    if (col.nullable && !col.unique && !col.primaryKey) {
      const rate = messy ? messy.nullRate : col.nullRate ?? 0.05;
      if (rate > 0) { const inner = base; base = (r, g, io) => (r.float() < rate ? null : inner(r, g, io)); }
    }
    if (messy && messy.dirtyRate > 0 && isStringType(col.type) && !col.unique) base = dirty(base, messy.dirtyRate, col.type === 'VARCHAR' || col.type === 'CHAR' ? col.length : undefined);
    // BLOB columns that are not file-backed must receive Buffers; strings/ints would be a type error.
    if (isBlob(col.type) && col.storage !== 'filesystem' && !isInt(col.type)) { /* handled by generator */ }
    fns.push(base);
  }

  const columns = table.columns.map((c) => c.name);
  return {
    columns,
    make(start, count, batchSeed, io) {
      const rng = new Rng(batchSeed);
      const out: unknown[][] = new Array(count);
      const n = fns.length;
      for (let k = 0; k < count; k++) {
        const g = run.offset + start + k;
        const row = new Array(n);
        for (let c = 0; c < n; c++) row[c] = fns[c](rng, g, io);
        out[k] = row;
      }
      return out;
    },
  };
}
