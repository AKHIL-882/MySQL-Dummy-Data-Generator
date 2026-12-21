import type { Column, ColumnType, ForeignKey, IndexDef, Schema, Table } from '../types';
import { COLUMN_TYPES } from '../types';
import { inferGenerator } from './generators';

/** Accept T-SQL dumps too: [bracketed] names, GO separators, CLUSTERED / ON [PRIMARY] / WITH (...) noise. */
function normalizeTsql(sql: string): string {
  return sql
    .replace(/^\s*GO\s*$/gim, ';')
    .replace(/\[([^\]\n]+)\]/g, (_m, n: string) => '`' + n.trim().replace(/[^\w$]+/g, '_').slice(0, 64) + '`')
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
const cols = (s: string) => s.split(',').map((x) => unq(x.trim().replace(/\s+(ASC|DESC)\s*$/i, '').replace(/\(\d+\)$/, '').trim()));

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
    const pendingUnique: string[] = [];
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
      if ((r = /^CONSTRAINT\s+`?([\w$]+)`?\s+UNIQUE\s*\(([^)]+)\)/i.exec(item))) {
        const uc = cols(r[2]);
        if (uc.length === 1) pendingUnique.push(uc[0]); else table.indexes.push({ name: r[1], columns: uc, unique: true });
        continue;
      }
      if (/^(FULLTEXT|SPATIAL|CHECK|CONSTRAINT)\b/i.test(item)) { warnings.push(`${table.name}: ignored "${item.slice(0, 40)}"`); continue; }
      r = /^`?([\w$]+)`?\s+`?([A-Za-z]+(?:\s+PRECISION)?)`?\s*(?:\(([^)]*)\))?\s*([\s\S]*)$/.exec(item);
      if (!r) { warnings.push(`${table.name}: could not parse column "${item.slice(0, 40)}"`); continue; }
      const [, name, rawType, args, rest] = r;
      if (rawType.toUpperCase() === 'AS') { warnings.push(`${table.name}.${name}: computed column skipped`); continue; }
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
      for (let n = 2; table.columns.some((x) => x.name.toLowerCase() === col.name.toLowerCase()); n++) col.name = `${name.slice(0, 60)}_${n}`; // long names are cut to 64 chars
      table.columns.push(col);
    }
    for (const c of table.columns) if (pkCols.includes(c.name)) { c.primaryKey = true; c.nullable = false; }
    for (const c of table.columns) if (pendingUnique.includes(c.name)) c.unique = true;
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
  // SSMS-style scripts add keys, defaults and indexes in separate statements after the tables.
  const byName = new Map(tables.map((t) => [t.name.toLowerCase(), t]));
  const tbl = (n: string) => byName.get(n.toLowerCase());
  const ident = '(?:`?[\\w$]+`?\\.)?`?([\\w$]+)`?';
  for (const stmt of splitStatements(stripComments(sql))) {
    let m: RegExpExecArray | null;
    if ((m = new RegExp(`^ALTER\\s+TABLE\\s+${ident}\\s+(?:WITH\\s+(?:NO)?CHECK\\s+)?ADD\\s+(?:CONSTRAINT\\s+\`?[\\w$]+\`?\\s+)?FOREIGN\\s+KEY\\s*\\(([^)]+)\\)\\s*REFERENCES\\s+${ident}\\s*\\(([^)]+)\\)([\\s\\S]*)$`, 'i').exec(stmt))) {
      const t = tbl(m[1]); if (!t) continue;
      const c = cols(m[2]), rc = cols(m[4]);
      const del = /ON\s+DELETE\s+(CASCADE|SET\s+NULL|NO\s+ACTION)/i.exec(m[5]);
      c.forEach((col, i) => { if (!t.foreignKeys.some((f) => f.column === col)) t.foreignKeys.push({ column: col, refTable: m![3], refColumn: rc[i] ?? rc[0], onDelete: (del ? del[1].toUpperCase().replace(/\s+/g, ' ') : 'NO ACTION') as ForeignKey['onDelete'], relation: 'one-to-many' }); });
    } else if ((m = new RegExp(`^ALTER\\s+TABLE\\s+${ident}\\s+ADD\\s+(?:CONSTRAINT\\s+\`?[\\w$]+\`?\\s+)?PRIMARY\\s+KEY\\s*\\(([^)]+)\\)`, 'i').exec(stmt))) {
      const t = tbl(m[1]); if (!t) continue;
      for (const n of cols(m[2])) { const c = t.columns.find((x) => x.name === n); if (c) { c.primaryKey = true; c.nullable = false; } }
    } else if ((m = new RegExp(`^ALTER\\s+TABLE\\s+${ident}\\s+ADD\\s+(?:CONSTRAINT\\s+\`?([\\w$]+)\`?\\s+)?UNIQUE\\s*\\(([^)]+)\\)`, 'i').exec(stmt))) {
      const t = tbl(m[1]); if (!t) continue;
      const cc = cols(m[3]);
      if (cc.length === 1) { const c = t.columns.find((x) => x.name === cc[0]); if (c) c.unique = true; } else t.indexes.push({ name: m[2] ?? `uq_${t.name}_${t.indexes.length + 1}`, columns: cc, unique: true });
    } else if ((m = new RegExp(`^ALTER\\s+TABLE\\s+${ident}\\s+ADD\\s+(?:CONSTRAINT\\s+\`?[\\w$]+\`?\\s+)?DEFAULT\\s+([\\s\\S]+?)\\s+FOR\\s+\`?([\\w$]+)\`?\\s*$`, 'i').exec(stmt))) {
      const c = tbl(m[1])?.columns.find((x) => x.name === m![3]); if (!c) continue;
      const raw = m[2].trim().replace(/^\(+|\)+$/g, '');
      if (/getdate|sysdatetime|current_timestamp/i.test(raw)) c.defaultValue = 'CURRENT_TIMESTAMP';
      else if (!/newid|newsequentialid|\(/.test(raw)) c.defaultValue = unq(raw);
    } else if ((m = new RegExp(`^CREATE\\s+(UNIQUE\\s+)?INDEX\\s+\`?([\\w$]+)\`?\\s+ON\\s+${ident}\\s*\\(([^)]+)\\)`, 'i').exec(stmt))) {
      const t = tbl(m[3]); if (!t || t.indexes.some((i) => i.name === m![2])) continue;
      t.indexes.push({ name: m[2], columns: cols(m[4]), unique: !!m[1] });
    }
  }
  let addedKeys = 0;
  for (const t of tables) {
    if (!t.columns.some((c) => c.primaryKey)) {
      const ident = t.columns.find((c) => c.autoIncrement);
      if (ident) { ident.primaryKey = true; ident.nullable = false; continue; } // an IDENTITY column already is a natural key
      // A column that other tables reference is the table's real key, even if the script never declared it.
      const refd = tables.flatMap((x) => x.foreignKeys).filter((f) => f.refTable.toLowerCase() === t.name.toLowerCase()).map((f) => f.refColumn);
      const candidates = t.columns.filter((c) => refd.includes(c.name) && !['TEXT', 'LONGTEXT', 'JSON', 'BLOB', 'MEDIUMBLOB', 'LONGBLOB', 'FLOAT', 'DOUBLE'].includes(c.type));
      const natural = candidates.find((c) => ['TINYINT', 'SMALLINT', 'INT', 'BIGINT'].includes(c.type)) ?? candidates[0];
      if (natural) { natural.primaryKey = true; natural.nullable = false; continue; }
      // Needed for referential integrity and resumable loading; the new database gets a surrogate key.
      const name = t.columns.some((c) => c.name === 'forge_row_id') ? 'forge_row_id_2' : 'forge_row_id';
      t.columns.unshift({ name, type: 'BIGINT', nullable: false, primaryKey: true, autoIncrement: true, unique: false, generator: 'integer' });
      addedKeys++;
    }
  }
  // Generated child keys are drawn from the parent's primary key, so a foreign key must point at that single
  // key column with a compatible type. Anything else cannot be satisfied (SQL Server enforces it): repoint or drop.
  const INTS = ['TINYINT', 'SMALLINT', 'INT', 'BIGINT'];
  let dropped = 0;
  for (const t of tables) {
    t.foreignKeys = t.foreignKeys.filter((fk) => {
      const parent = tbl(fk.refTable);
      const child = t.columns.find((c) => c.name === fk.column);
      if (!parent || !child) return false;
      const pk = parent.columns.filter((c) => c.primaryKey);
      if (pk.length === 1 && pk[0].name === fk.refColumn) return true;
      const target = pk.length === 1 ? pk[0] : undefined;
      const compatible = target && (target.type === child.type || (INTS.includes(target.type) && INTS.includes(child.type)));
      if (target && compatible) { fk.refColumn = target.name; return true; }
      dropped++;
      return false;
    });
  }
  if (dropped) warnings.push(`${dropped} foreign key(s) were skipped because they do not point at the parent's single primary-key column (or the types differ).`);
  if (addedKeys) warnings.push(`${addedKeys} table(s) had no primary key – added an auto-increment "forge_row_id" column to each.`);
  for (const t of tables) {
    const pks = t.columns.filter((c) => c.primaryKey);
    if (pks.length > 1 && pks.every((c) => t.foreignKeys.some((f) => f.column === c.name))) t.junction = true;
    for (const fk of t.foreignKeys) { const c = t.columns.find((x) => x.name === fk.column); if (c) { c.generator = 'integer'; if (t.junction) c.nullable = false; } }
  }
  if (!tables.length) throw new Error('No CREATE TABLE statements found');
  // one-to-one detection: FK column that is unique / sole PK
  for (const tb of tables) for (const fk of tb.foreignKeys) {
    const c = tb.columns.find((x) => x.name === fk.column);
    if (c && (c.unique || (c.primaryKey && tb.columns.filter((x) => x.primaryKey).length === 1))) fk.relation = 'one-to-one';
  }
  return { schema: { tables }, warnings };
}
