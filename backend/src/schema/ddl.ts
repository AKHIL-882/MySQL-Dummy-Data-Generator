import { quoteId, quoteString } from '../engines/dialect';
import type { Column, Engine, Schema, Table, ForeignKey } from '../types';

export function q(id: string, engine: Engine = 'mysql'): string {
  return quoteId(id, engine);
}
export function sqlString(s: string, engine: Engine = 'mysql'): string {
  return quoteString(s, engine);
}

const INT_TYPES = ['TINYINT', 'SMALLINT', 'INT', 'BIGINT'];
export const isInt = (t: string) => INT_TYPES.includes(t);
export const isBlob = (t: string) => ['BLOB', 'MEDIUMBLOB', 'LONGBLOB'].includes(t);
export const isStringType = (t: string) => ['CHAR', 'VARCHAR', 'TEXT', 'LONGTEXT'].includes(t);

/** A BLOB column that stores files on disk is a VARCHAR path in the database. */
export function effectiveColumn(c: Column): Column {
  if (isBlob(c.type) && c.storage === 'filesystem') return { ...c, type: 'VARCHAR', length: 255 };
  return c;
}

export function typeSql(input: Column, engine: Engine = 'mysql'): string {
  const c = effectiveColumn(input);
  if (engine === 'mssql') return mssqlType(c);
  let t: string;
  switch (c.type) {
    case 'VARCHAR': t = `VARCHAR(${c.length ?? 255})`; break;
    case 'CHAR': t = `CHAR(${c.length ?? 1})`; break;
    case 'DECIMAL': t = `DECIMAL(${c.precision ?? 10},${c.scale ?? 2})`; break;
    case 'ENUM': t = `ENUM(${(c.enumValues?.length ? c.enumValues : ['a']).map((v) => sqlString(v)).join(',')})`; break;
    case 'BOOLEAN': t = 'TINYINT(1)'; break;
    default: t = c.type;
  }
  if (c.unsigned && (isInt(c.type) || ['DECIMAL', 'FLOAT', 'DOUBLE'].includes(c.type))) t += ' UNSIGNED';
  return t;
}

/** SQL Server type mapping. Text is Unicode (NVARCHAR) so any generated string round-trips. */
function mssqlType(c: Column): string {
  switch (c.type) {
    case 'TINYINT': return 'SMALLINT'; // T-SQL TINYINT is unsigned 0-255; SMALLINT also holds negative values
    case 'SMALLINT': return 'SMALLINT';
    case 'INT': return 'INT';
    case 'BIGINT': return 'BIGINT';
    case 'DECIMAL': { const p = Math.min(c.precision ?? 10, 38); return `DECIMAL(${p},${Math.min(c.scale ?? 2, p)})`; }
    case 'FLOAT': return 'REAL';
    case 'DOUBLE': return 'FLOAT(53)';
    case 'CHAR': { const n = c.length ?? 1; return n <= 4000 ? `NCHAR(${n})` : 'NVARCHAR(MAX)'; }
    case 'VARCHAR': { const n = c.length ?? 255; return n <= 4000 ? `NVARCHAR(${n})` : 'NVARCHAR(MAX)'; }
    case 'TEXT': case 'LONGTEXT': case 'JSON': return 'NVARCHAR(MAX)';
    case 'DATE': return 'DATE';
    case 'DATETIME': case 'TIMESTAMP': return 'DATETIME2(0)'; // T-SQL TIMESTAMP is a row-version, not a date
    case 'TIME': return 'TIME(0)';
    case 'YEAR': return 'SMALLINT';
    case 'BOOLEAN': return 'BIT';
    case 'ENUM': { const n = Math.min(4000, Math.max(1, ...(c.enumValues?.length ? c.enumValues : ['a']).map((v) => v.length))); return `NVARCHAR(${n})`; }
    case 'BLOB': case 'MEDIUMBLOB': case 'LONGBLOB': return 'VARBINARY(MAX)';
    default: return 'NVARCHAR(255)';
  }
}

function defaultSql(c: Column, engine: Engine): string | null {
  if (c.defaultValue === undefined || c.defaultValue === null || c.autoIncrement) return null;
  const d = c.defaultValue;
  if (/^CURRENT_TIMESTAMP(\(\d*\))?$/i.test(d)) return engine === 'mssql' ? 'SYSDATETIME()' : d;
  if (/^NULL$/i.test(d) || /^-?\d+(\.\d+)?$/.test(d)) return d;
  if (engine === 'mssql' && /^(true|false)$/i.test(d) && c.type === 'BOOLEAN') return /true/i.test(d) ? '1' : '0';
  return sqlString(d, engine);
}

export function columnSql(input: Column, engine: Engine = 'mysql'): string {
  const c = effectiveColumn(input);
  const nul = c.nullable && !c.primaryKey ? 'NULL' : 'NOT NULL';
  const def = defaultSql(c, engine);
  if (engine === 'mssql') {
    const parts = [q(c.name, engine), typeSql(c, engine)];
    if (def !== null) parts.push('DEFAULT ' + def);
    if (c.autoIncrement) parts.push('IDENTITY(1,1)');
    parts.push(nul);
    return parts.join(' ');
  }
  const parts = [q(c.name), typeSql(c), nul];
  if (c.autoIncrement) parts.push('AUTO_INCREMENT');
  if (def !== null) parts.push('DEFAULT ' + def);
  return parts.join(' ');
}

/** Fill implicit details: FK indexes, junction flags, default charset-safe types. Returns a copy. */
export function normalizeSchema(schema: Schema): Schema {
  const tables: Table[] = schema.tables.map((t0) => {
    let t = t0;
    const indexes = [...t.indexes];
    // A column that references itself carries no information (and would make its own key values collide).
    const foreignKeys = t.foreignKeys.filter((fk) => !(fk.refTable === t.name && fk.refColumn === fk.column));
    t = { ...t, foreignKeys };
    const covered = (col: string) => indexes.some((i) => i.columns[0] === col) || t.columns.some((c) => c.name === col && (c.primaryKey && t.columns.filter((x) => x.primaryKey).length === 1));
    for (const fk of t.foreignKeys) {
      if (!covered(fk.column)) indexes.push({ name: `idx_${t.name}_${fk.column}`.slice(0, 64), columns: [fk.column], unique: fk.relation === 'one-to-one' });
    }
    return { ...t, indexes, columns: t.columns.map((c) => ({ ...c })) };
  });
  return { tables };
}

export function validateSchema(schema: Schema, engine: Engine = 'mysql'): string[] {
  const errs: string[] = [];
  const names = new Set<string>();
  const byName = new Map(schema.tables.map((t) => [t.name.toLowerCase(), t]));
  for (const t of schema.tables) {
    const tn = t.name.toLowerCase();
    if (names.has(tn)) errs.push(`Duplicate table name "${t.name}"`);
    names.add(tn);
    const cols = new Set<string>();
    for (const c of t.columns) {
      const cn = c.name.toLowerCase();
      if (cols.has(cn)) errs.push(`${t.name}: duplicate column "${c.name}"`);
      cols.add(cn);
      if (c.autoIncrement && !isInt(c.type)) errs.push(`${t.name}.${c.name}: AUTO_INCREMENT requires an integer type`);
      if (c.type === 'ENUM' && !c.enumValues?.length) errs.push(`${t.name}.${c.name}: ENUM needs at least one value`);
    }
    if (engine === 'mssql' && t.columns.filter((c) => c.autoIncrement).length > 1) errs.push(`${t.name}: SQL Server allows only one IDENTITY (auto-increment) column per table`);
    const pks = t.columns.filter((c) => c.primaryKey);
    if (pks.length === 0) errs.push(`${t.name}: no primary key (required for referential integrity)`);
    for (const i of t.indexes) for (const c of i.columns) if (!cols.has(c.toLowerCase())) errs.push(`${t.name}: index ${i.name} references unknown column "${c}"`);
    for (const fk of t.foreignKeys) {
      if (!cols.has(fk.column.toLowerCase())) errs.push(`${t.name}: FK column "${fk.column}" not found`);
      const ref = byName.get(fk.refTable.toLowerCase());
      if (!ref) errs.push(`${t.name}.${fk.column}: references unknown table "${fk.refTable}"`);
      else if (!ref.columns.some((c) => c.name.toLowerCase() === fk.refColumn.toLowerCase())) errs.push(`${t.name}.${fk.column}: unknown referenced column ${fk.refTable}.${fk.refColumn}`);
    }
  }
  return errs;
}

/** Tables ordered so parents come first. Tables in FK cycles keep their relative order at the end. */
export function orderTables(schema: Schema): Table[] {
  const byName = new Map(schema.tables.map((t) => [t.name, t]));
  const done = new Set<string>();
  const out: Table[] = [];
  const visiting = new Set<string>();
  const visit = (t: Table) => {
    if (done.has(t.name) || visiting.has(t.name)) return;
    visiting.add(t.name);
    for (const fk of t.foreignKeys) {
      const p = byName.get(fk.refTable);
      if (p && p.name !== t.name) visit(p);
    }
    visiting.delete(t.name);
    if (!done.has(t.name)) { done.add(t.name); out.push(t); }
  };
  schema.tables.forEach(visit);
  return out;
}

/** SQL Server forbids multiple cascade paths, so cascading actions are only kept where that is impossible. */
function onDelete(t: Table, fk: ForeignKey, engine: Engine): string {
  if (engine !== 'mssql') return fk.onDelete;
  if (fk.onDelete === 'RESTRICT') return 'NO ACTION';
  if ((fk.onDelete === 'CASCADE' || fk.onDelete === 'SET NULL') && (t.foreignKeys.length !== 1 || fk.refTable === t.name)) return 'NO ACTION';
  return fk.onDelete;
}

function fkSql(t: Table, fk: ForeignKey, engine: Engine = 'mysql'): string {
  const name = q(`fk_${t.name}_${fk.column}`.slice(0, engine === 'mssql' ? 128 : 64), engine);
  const ref = engine === 'mssql' ? `${q('dbo', engine)}.${q(fk.refTable, engine)}` : q(fk.refTable);
  return `CONSTRAINT ${name} FOREIGN KEY (${q(fk.column, engine)}) REFERENCES ${ref} (${q(fk.refColumn, engine)}) ON DELETE ${onDelete(t, fk, engine)}`;
}

export function createTableSql(t: Table, charset: string, collation: string, fks: ForeignKey[], ifNotExists = false, engine: Engine = 'mysql'): string {
  if (engine === 'mssql') return createTableMssql(t, fks, ifNotExists);
  const lines: string[] = t.columns.map((c) => '  ' + columnSql(c));
  const pk = t.columns.filter((c) => c.primaryKey).map((c) => q(c.name));
  if (pk.length) lines.push(`  PRIMARY KEY (${pk.join(', ')})`);
  for (const c of t.columns) if (c.unique && !c.primaryKey) lines.push(`  UNIQUE KEY ${q(`uq_${t.name}_${c.name}`.slice(0, 64))} (${q(c.name)})`);
  for (const i of t.indexes) lines.push(`  ${i.unique ? 'UNIQUE ' : ''}KEY ${q(i.name)} (${i.columns.map((x) => q(x)).join(', ')})`);
  for (const fk of fks) lines.push('  ' + fkSql(t, fk));
  return `CREATE TABLE ${ifNotExists ? 'IF NOT EXISTS ' : ''}${q(t.name)} (\n${lines.join(',\n')}\n) ENGINE=InnoDB DEFAULT CHARSET=${charset} COLLATE=${collation};`;
}

function createTableMssql(t: Table, fks: ForeignKey[], ifNotExists: boolean): string {
  const E: Engine = 'mssql';
  const tn = `${q('dbo', E)}.${q(t.name, E)}`;
  const lines: string[] = t.columns.map((c) => '  ' + columnSql(c, E));
  const pk = t.columns.filter((c) => c.primaryKey).map((c) => q(c.name, E));
  if (pk.length) lines.push(`  CONSTRAINT ${q(`pk_${t.name}`, E)} PRIMARY KEY (${pk.join(', ')})`);
  for (const c of t.columns) if (c.unique && !c.primaryKey) lines.push(`  CONSTRAINT ${q(`uq_${t.name}_${c.name}`, E)} UNIQUE (${q(c.name, E)})`);
  for (const c of t.columns.map((x) => effectiveColumn(x))) {
    if (c.type === 'JSON') lines.push(`  CONSTRAINT ${q(`ck_${t.name}_${c.name}`, E)} CHECK (ISJSON(${q(c.name, E)}) = 1)`);
    if (c.type === 'ENUM' && c.enumValues?.length) lines.push(`  CONSTRAINT ${q(`ck_${t.name}_${c.name}`, E)} CHECK (${q(c.name, E)} IN (${c.enumValues.map((v) => sqlString(v, E)).join(', ')}))`);
  }
  for (const fk of fks) lines.push('  ' + fkSql(t, fk, E));
  const stmts = [`CREATE TABLE ${tn} (\n${lines.join(',\n')}\n);`];
  for (const i of t.indexes) stmts.push(`CREATE ${i.unique ? 'UNIQUE ' : ''}INDEX ${q(i.name, E)} ON ${tn} (${i.columns.map((x) => q(x, E)).join(', ')});`);
  if (!ifNotExists) return stmts.join('\n');
  return `IF OBJECT_ID(N'dbo.${t.name.replace(/'/g, "''")}', N'U') IS NULL\nBEGIN\n${stmts.map((x) => x.split('\n').map((l) => '  ' + l).join('\n')).join('\n')}\nEND;`;
}

/** Ordered DDL statements. FKs that point at not-yet-created tables are deferred into ALTER TABLE statements. */
export function schemaStatements(input: Schema, charset: string, collation: string, opts: { ifNotExists?: boolean; noForeignKeys?: boolean; engine?: Engine } = {}): string[] {
  const engine = opts.engine ?? 'mysql';
  const schema = normalizeSchema(input);
  const ordered = orderTables(schema);
  const created = new Set<string>();
  const create: string[] = [];
  const alter: string[] = [];
  for (const t of ordered) {
    if (opts.noForeignKeys) { create.push(createTableSql(t, charset, collation, [], opts.ifNotExists, engine)); created.add(t.name); continue; }
    const inline = t.foreignKeys.filter((fk) => fk.refTable === t.name || created.has(fk.refTable));
    const deferred = t.foreignKeys.filter((fk) => !inline.includes(fk));
    create.push(createTableSql(t, charset, collation, inline, opts.ifNotExists, engine));
    created.add(t.name);
    for (const fk of deferred) {
      if (engine === 'mssql') {
        const tn = `${q('dbo', engine)}.${q(t.name, engine)}`;
        const name = q(`fk_${t.name}_${fk.column}`.slice(0, 128), engine);
        // Cyclic reference: keep it disabled so rows can be loaded in any order.
        alter.push(`ALTER TABLE ${tn} ADD ${fkSql(t, fk, engine)};\nALTER TABLE ${tn} NOCHECK CONSTRAINT ${name};`);
      } else alter.push(`ALTER TABLE ${q(t.name)} ADD ${fkSql(t, fk)};`);
    }
  }
  return [...create, ...alter];
}

export function databaseSql(name: string, charset: string, collation: string, engine: Engine = 'mysql'): string {
  if (engine === 'mssql') return `IF DB_ID(N'${name.replace(/'/g, "''")}') IS NULL CREATE DATABASE ${q(name, engine)}${collation ? ` COLLATE ${collation}` : ''};`;
  return `CREATE DATABASE IF NOT EXISTS ${q(name)} CHARACTER SET ${charset} COLLATE ${collation};`;
}

export function fullScript(db: string, schema: Schema, charset: string, collation: string, engine: Engine = 'mysql'): string {
  const stmts = schemaStatements(schema, charset, collation, { ifNotExists: true, engine });
  if (engine === 'mssql') return [databaseSql(db, charset, collation, engine), 'GO', `USE ${q(db, engine)};`, 'GO', '', ...stmts.flatMap((s) => [s, 'GO', ''])].join('\n');
  return [databaseSql(db, charset, collation), `USE ${q(db)};`, '', ...stmts.map((s) => s + '\n')].join('\n');
}
