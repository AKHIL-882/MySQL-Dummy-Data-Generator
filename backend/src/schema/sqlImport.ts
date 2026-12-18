import type { Column, ColumnType, ForeignKey, IndexDef, Schema, Table } from '../types';
import { COLUMN_TYPES } from '../types';
import { inferGenerator } from './generators';

/** Accept T-SQL dumps too: [bracketed] names, GO separators, CLUSTERED / ON [PRIMARY] / WITH (...) noise. */
function normalizeTsql(sql: string): string {
  return sql
    .replace(/^\s*GO\s*$/gim, ';')
    .replace(/\[([^\]\n]+)\]/g, '`$1`')
    .replace(/\bWITH\s*\([^)]*\)/gi, ' ')
    .replace(/\b(?:NON)?CLUSTERED\b/gi, ' ')
    .replace(/\bTEXTIMAGE_ON\s+`?\w+`?/gi, ' ')
    .replace(/\)[ \t]*ON[ \t]+`?\w+`?[ \t]*(?=;|\r?\n|$)/gim, ')')
    .replace(/\bN'/g, "'")
    .replace(/\bSET\s+(?:ANSI_NULLS|QUOTED_IDENTIFIER|IDENTITY_INSERT)[^;\n]*/gi, ' ')
    .replace(/\bUSE\s+`?[\w$]+`?/gi, ' ');
}

function stripComments(sql: string): string {
  return normalizeTsql(sql).replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/(^|\s)--[^\n]*/g, ' ').replace(/^\s*#[^\n]*/gm, ' ');
}

/** Split on top level commas (outside parentheses and quotes). */
function splitTop(s: string): string[] {
  const out: string[] = [];
  let depth = 0, cur = '', quote: string | null = null;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (quote) {
      cur += ch;
      if (ch === '\\') cur += s[++i] ?? '';
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') { quote = ch; cur += ch; continue; }
    if (ch === '(') depth++;
    if (ch === ')') depth--;
    if (ch === ',' && depth === 0) { out.push(cur.trim()); cur = ''; continue; }
    cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

function splitStatements(sql: string): string[] {
  const out: string[] = [];
  let cur = '', quote: string | null = null;
  for (let i = 0; i < sql.length; i++) {
    const ch = sql[i];
    if (quote) { cur += ch; if (ch === '\\') cur += sql[++i] ?? ''; else if (ch === quote) quote = null; continue; }
    if (ch === "'" || ch === '"' || ch === '`') { quote = ch; cur += ch; continue; }
    if (ch === ';') { if (cur.trim()) out.push(cur.trim()); cur = ''; continue; }
    cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

const unq = (s: string) => s.replace(/^[`"']|[`"']$/g, '');
const cols = (s: string) => s.split(',').map((x) => unq(x.trim().replace(/\(\d+\)$/, '')));

const TYPE_ALIASES: Record<string, ColumnType> = {
  INTEGER: 'INT', MEDIUMINT: 'INT', NUMERIC: 'DECIMAL', DEC: 'DECIMAL', REAL: 'DOUBLE', 'DOUBLE PRECISION': 'DOUBLE', BOOL: 'BOOLEAN',
  TINYTEXT: 'TEXT', MEDIUMTEXT: 'LONGTEXT', TINYBLOB: 'BLOB', BINARY: 'BLOB', VARBINARY: 'BLOB', BIT: 'BOOLEAN',
  // SQL Server names
  NVARCHAR: 'VARCHAR', NCHAR: 'CHAR', NTEXT: 'TEXT', DATETIME2: 'DATETIME', SMALLDATETIME: 'DATETIME', DATETIMEOFFSET: 'DATETIME',
  MONEY: 'DECIMAL', SMALLMONEY: 'DECIMAL', UNIQUEIDENTIFIER: 'CHAR', IMAGE: 'BLOB', XML: 'TEXT', ROWVERSION: 'BLOB',
};

export interface ImportResult {
  schema: Schema;
  warnings: string[];
}

export function importSql(sql: string, defaultRows = 1000): ImportResult {
  const warnings: string[] = [];
  const tables: Table[] = [];
  for (const stmt of splitStatements(stripComments(sql))) {
    const m = /^CREATE\s+(?:TEMPORARY\s+)?TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?(?:`?[\w$]+`?\.)?`?([\w$]+)`?\s*\(([\s\S]*)\)\s*[^)]*$/i.exec(stmt);
    if (!m) {
      if (/^CREATE\s+TABLE/i.test(stmt)) warnings.push(`Could not parse: ${stmt.slice(0, 60)}…`);
      continue;
    }
    const table: Table = { name: m[1], rows: defaultRows, columns: [], indexes: [], foreignKeys: [] };
    const pkCols: string[] = [];
    for (const item of splitTop(m[2])) {
      let r: RegExpExecArray | null;
      if ((r = /^(?:CONSTRAINT\s+`?[\w$]+`?\s+)?PRIMARY\s+KEY\s*\(([^)]+)\)/i.exec(item))) { pkCols.push(...cols(r[1])); continue; }
      if ((r = /^(?:CONSTRAINT\s+`?[\w$]+`?\s+)?FOREIGN\s+KEY\s*(?:`?[\w$]+`?\s*)?\(([^)]+)\)\s*REFERENCES\s+(?:`?[\w$]+`?\.)?`?([\w$]+)`?\s*\(([^)]+)\)([\s\S]*)$/i.exec(item))) {
        const c = cols(r[1]), rc = cols(r[3]);
        const del = /ON\s+DELETE\s+(CASCADE|SET\s+NULL|RESTRICT|NO\s+ACTION)/i.exec(r[4]);
        c.forEach((col, i) => table.foreignKeys.push({ column: col, refTable: r![2], refColumn: rc[i] ?? rc[0], onDelete: (del ? del[1].toUpperCase().replace(/\s+/g, ' ') : 'RESTRICT') as ForeignKey['onDelete'], relation: 'one-to-many' }));
        continue;
      }
      if ((r = /^(UNIQUE\s+)?(?:KEY|INDEX)\s+(?:`?([\w$]+)`?\s*)?\(([^)]+)\)/i.exec(item)) || (r = /^(UNIQUE)\s+(?:KEY|INDEX)?\s*(?:`?([\w$]+)`?\s*)?\(([^)]+)\)/i.exec(item))) {
        const idx: IndexDef = { name: r[2] ?? `idx_${table.name}_${table.indexes.length + 1}`, columns: cols(r[3]), unique: !!r[1] };
        table.indexes.push(idx);
        continue;
      }
      if (/^(FULLTEXT|SPATIAL|CHECK|CONSTRAINT)\b/i.test(item)) { warnings.push(`${table.name}: ignored "${item.slice(0, 40)}"`); continue; }
      r = /^`?([\w$]+)`?\s+([A-Za-z]+(?:\s+PRECISION)?)\s*(?:\(([^)]*)\))?\s*([\s\S]*)$/.exec(item);
      if (!r) { warnings.push(`${table.name}: could not parse column "${item.slice(0, 40)}"`); continue; }
      const [, name, rawType, args, rest] = r;
      let type = rawType.toUpperCase() as ColumnType;
      type = (TYPE_ALIASES[type] ?? type) as ColumnType;
      if (!COLUMN_TYPES.includes(type)) { warnings.push(`${table.name}.${name}: unsupported type ${rawType}, using VARCHAR(255)`); type = 'VARCHAR'; }
      const col: Column = { name, type, nullable: !/NOT\s+NULL/i.test(rest), primaryKey: false, autoIncrement: /AUTO_INCREMENT|\bIDENTITY\b/i.test(rest), unique: /\bUNIQUE\b/i.test(rest) };
      if (/\bUNSIGNED\b/i.test(rest)) col.unsigned = true;
      if (/PRIMARY\s+KEY/i.test(rest)) { col.primaryKey = true; col.nullable = false; }
      const upper = rawType.toUpperCase();
      if (/^max$/i.test(args?.trim() ?? '')) { if (type === 'VARCHAR' || type === 'CHAR') type = 'TEXT'; else if (type === 'BLOB') type = 'LONGBLOB'; col.type = type; }
      if (upper === 'UNIQUEIDENTIFIER') { col.type = 'CHAR'; col.length = 36; }
      if (upper === 'MONEY' || upper === 'SMALLMONEY') { col.precision = 19; col.scale = 4; }
      if (type === 'ENUM' && args) col.enumValues = [...args.matchAll(/'((?:[^'\\]|\\.|'')*)'/g)].map((x) => x[1]);
      else if (type === 'DECIMAL' && args) { const [p, s] = args.split(',').map((x) => parseInt(x, 10)); col.precision = p || 10; col.scale = s || 0; }
      else if (args && /^\d+$/.test(args.trim())) {
        const n = parseInt(args, 10);
        if (rawType.toUpperCase() === 'TINYINT' && n === 1) col.type = 'BOOLEAN';
        else if (['CHAR', 'VARCHAR'].includes(type)) col.length = n;
      }
      if (['CHAR', 'VARCHAR'].includes(col.type) && !col.length) col.length = 255;
      const d = /DEFAULT\s+('(?:[^'\\]|\\.)*'|\(.*?\)\)?|[^\s,]+)/i.exec(rest);
      if (d && !/^NULL$/i.test(d[1])) {
        const raw = d[1].replace(/^\((.*)\)$/s, '$1');
        if (/getdate|sysdatetime|current_timestamp/i.test(raw)) col.defaultValue = 'CURRENT_TIMESTAMP';
        else if (!/newid|newsequentialid|\(/.test(raw)) col.defaultValue = unq(raw);
      }
      col.generator = inferGenerator(col);
      table.columns.push(col);
    }
    for (const c of table.columns) if (pkCols.includes(c.name)) { c.primaryKey = true; c.nullable = false; }
    // Composite PK made only of FK columns => many-to-many junction table.
    const pks = table.columns.filter((c) => c.primaryKey);
    if (pks.length > 1 && pks.every((c) => table.foreignKeys.some((f) => f.column === c.name))) table.junction = true;
    for (const fk of table.foreignKeys) {
      const c = table.columns.find((x) => x.name === fk.column);
      if (c) { c.generator = 'integer'; if (table.junction) c.nullable = false; }
    }
    if (!table.columns.length) { warnings.push(`${table.name}: no columns parsed`); continue; }
    tables.push(table);
  }
  if (!tables.length) throw new Error('No CREATE TABLE statements found');
  // one-to-one detection: FK column that is unique / sole PK
  for (const tb of tables) for (const fk of tb.foreignKeys) {
    const c = tb.columns.find((x) => x.name === fk.column);
    if (c && (c.unique || (c.primaryKey && tb.columns.filter((x) => x.primaryKey).length === 1))) fk.relation = 'one-to-one';
  }
  return { schema: { tables }, warnings };
}
