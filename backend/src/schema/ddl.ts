import type { Column, Schema, Table, ForeignKey } from '../types';

export function q(id: string): string {
  return '`' + id.replace(/`/g, '``') + '`';
}
export function sqlString(s: string): string {
  return "'" + s.replace(/\\/g, '\\\\').replace(/'/g, "''") + "'";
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

export function typeSql(input: Column): string {
  const c = effectiveColumn(input);
  let t: string;
  switch (c.type) {
    case 'VARCHAR': t = `VARCHAR(${c.length ?? 255})`; break;
    case 'CHAR': t = `CHAR(${c.length ?? 1})`; break;
    case 'DECIMAL': t = `DECIMAL(${c.precision ?? 10},${c.scale ?? 2})`; break;
    case 'ENUM': t = `ENUM(${(c.enumValues?.length ? c.enumValues : ['a']).map(sqlString).join(',')})`; break;
    case 'BOOLEAN': t = 'TINYINT(1)'; break;
    default: t = c.type;
  }
  if (c.unsigned && (isInt(c.type) || ['DECIMAL', 'FLOAT', 'DOUBLE'].includes(c.type))) t += ' UNSIGNED';
  return t;
}

export function columnSql(input: Column): string {
  const c = effectiveColumn(input);
  const parts = [q(c.name), typeSql(c), c.nullable && !c.primaryKey ? 'NULL' : 'NOT NULL'];
  if (c.autoIncrement) parts.push('AUTO_INCREMENT');
  if (c.defaultValue !== undefined && c.defaultValue !== null && !c.autoIncrement) {
    const d = c.defaultValue;
    parts.push('DEFAULT ' + (/^(CURRENT_TIMESTAMP|NULL)$/i.test(d) || /^-?\d+(\.\d+)?$/.test(d) ? d : sqlString(d)));
  }
  return parts.join(' ');
}

/** Fill implicit details: FK indexes, junction flags, default charset-safe types. Returns a copy. */
export function normalizeSchema(schema: Schema): Schema {
  const tables: Table[] = schema.tables.map((t) => {
    const indexes = [...t.indexes];
    const covered = (col: string) => indexes.some((i) => i.columns[0] === col) || t.columns.some((c) => c.name === col && (c.primaryKey && t.columns.filter((x) => x.primaryKey).length === 1));
    for (const fk of t.foreignKeys) {
      if (!covered(fk.column)) indexes.push({ name: `idx_${t.name}_${fk.column}`.slice(0, 64), columns: [fk.column], unique: fk.relation === 'one-to-one' });
    }
    return { ...t, indexes, columns: t.columns.map((c) => ({ ...c })) };
  });
  return { tables };
}

export function validateSchema(schema: Schema): string[] {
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

function fkSql(t: Table, fk: ForeignKey): string {
  return `CONSTRAINT ${q(`fk_${t.name}_${fk.column}`.slice(0, 64))} FOREIGN KEY (${q(fk.column)}) REFERENCES ${q(fk.refTable)} (${q(fk.refColumn)}) ON DELETE ${fk.onDelete}`;
}

export function createTableSql(t: Table, charset: string, collation: string, fks: ForeignKey[], ifNotExists = false): string {
  const lines: string[] = t.columns.map((c) => '  ' + columnSql(c));
  const pk = t.columns.filter((c) => c.primaryKey).map((c) => q(c.name));
  if (pk.length) lines.push(`  PRIMARY KEY (${pk.join(', ')})`);
  const seen = new Set<string>();
  for (const c of t.columns) if (c.unique && !c.primaryKey) { lines.push(`  UNIQUE KEY ${q(`uq_${t.name}_${c.name}`.slice(0, 64))} (${q(c.name)})`); seen.add(c.name); }
  for (const i of t.indexes) lines.push(`  ${i.unique ? 'UNIQUE ' : ''}KEY ${q(i.name)} (${i.columns.map(q).join(', ')})`);
  for (const fk of fks) lines.push('  ' + fkSql(t, fk));
  return `CREATE TABLE ${ifNotExists ? 'IF NOT EXISTS ' : ''}${q(t.name)} (\n${lines.join(',\n')}\n) ENGINE=InnoDB DEFAULT CHARSET=${charset} COLLATE=${collation};`;
}

/** Ordered DDL statements. FKs that point at not-yet-created tables are deferred into ALTER TABLE statements. */
export function schemaStatements(input: Schema, charset: string, collation: string, opts: { ifNotExists?: boolean; noForeignKeys?: boolean } = {}): string[] {
  const schema = normalizeSchema(input);
  const ordered = orderTables(schema);
  const created = new Set<string>();
  const create: string[] = [];
  const alter: string[] = [];
  for (const t of ordered) {
    if (opts.noForeignKeys) { create.push(createTableSql(t, charset, collation, [], opts.ifNotExists)); created.add(t.name); continue; }
    const inline = t.foreignKeys.filter((fk) => fk.refTable === t.name || created.has(fk.refTable));
    const deferred = t.foreignKeys.filter((fk) => !inline.includes(fk));
    create.push(createTableSql(t, charset, collation, inline, opts.ifNotExists));
    created.add(t.name);
    for (const fk of deferred) alter.push(`ALTER TABLE ${q(t.name)} ADD ${fkSql(t, fk)};`);
  }
  return [...create, ...alter];
}

export function databaseSql(name: string, charset: string, collation: string): string {
  return `CREATE DATABASE IF NOT EXISTS ${q(name)} CHARACTER SET ${charset} COLLATE ${collation};`;
}

export function fullScript(db: string, schema: Schema, charset: string, collation: string): string {
  return [databaseSql(db, charset, collation), `USE ${q(db)};`, '', ...schemaStatements(schema, charset, collation, { ifNotExists: true }).map((s) => s + '\n')].join('\n');
}
