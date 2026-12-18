import { describe, expect, it } from 'vitest';
import { Rng, seedFor } from '../src/utils/prng';
import { decrypt, encrypt } from '../src/utils/crypto';
import { generateAutoSchema, scaleRows } from '../src/schema/builder';
import { buildTemplate, listTemplates } from '../src/schema/templates';
import { fullScript, normalizeSchema, orderTables, schemaStatements, validateSchema } from '../src/schema/ddl';
import { estimateSchema } from '../src/schema/estimator';
import { importSql } from '../src/schema/sqlImport';
import { compileTable, makeKeySource, type TableRun } from '../src/worker/rowgen';
import type { IO } from '../src/schema/generators';
import type { Schema } from '../src/types';

const io: IO = { write() {} };

function runsFor(schema: Schema, seed = 1) {
  const runs = new Map<string, TableRun>();
  for (const t of schema.tables) runs.set(t.name, { table: t, offset: 0, rows: t.rows, keys: makeKeySource(t, seed, 0, t.rows) });
  return runs;
}

describe('prng', () => {
  it('is deterministic per seed', () => {
    const a = new Rng(seedFor(42, 'x')), b = new Rng(seedFor(42, 'x'));
    expect(Array.from({ length: 5 }, () => a.float())).toEqual(Array.from({ length: 5 }, () => b.float()));
  });
  it('respects ranges and distributions', () => {
    const r = new Rng(1);
    for (const d of ['uniform', 'normal', 'skewed'] as const) for (let i = 0; i < 500; i++) { const v = r.dist(d, 3, 9); expect(v).toBeGreaterThanOrEqual(3); expect(v).toBeLessThanOrEqual(9); }
  });
});

describe('crypto', () => {
  it('round-trips and rejects tampering', () => {
    const enc = encrypt('s3cret', 'key');
    expect(enc).not.toContain('s3cret');
    expect(decrypt(enc, 'key')).toBe('s3cret');
    expect(() => decrypt(enc, 'other')).toThrow();
  });
});

describe('templates & auto schema', () => {
  it('all templates are valid and produce DDL', () => {
    for (const t of listTemplates()) {
      const s = buildTemplate(t.id, 50_000);
      expect(validateSchema(s), t.id).toEqual([]);
      expect(schemaStatements(s, 'utf8mb4', 'utf8mb4_unicode_ci').length).toBeGreaterThanOrEqual(s.tables.length);
      const total = s.tables.reduce((n, x) => n + x.rows, 0);
      expect(total).toBeGreaterThan(40_000);
      expect(total).toBeLessThan(60_000);
    }
  });
  it.each([5, 10, 20, 40, 100])('auto schema with %i tables is valid', (n) => {
    const s = generateAutoSchema({ tables: n, totalRecords: 100_000, seed: 7, includeJson: true, includeBlob: true });
    expect(s.tables).toHaveLength(n);
    expect(validateSchema(s)).toEqual([]);
    expect(new Set(s.tables.map((t) => t.name)).size).toBe(n);
  });
  it('orders parents before children', () => {
    const s = buildTemplate('ecommerce');
    const order = orderTables(s).map((t) => t.name);
    for (const t of s.tables) for (const fk of t.foreignKeys) expect(order.indexOf(fk.refTable)).toBeLessThanOrEqual(order.indexOf(t.name));
  });
  it('scales row counts', () => {
    const s = scaleRows(buildTemplate('crm', 10_000), 100_000);
    const total = s.tables.reduce((n, x) => n + x.rows, 0);
    expect(total).toBeGreaterThan(90_000);
    expect(total).toBeLessThan(110_000);
  });
  it('emits a full script', () => {
    const sql = fullScript('shop', buildTemplate('ecommerce'), 'utf8mb4', 'utf8mb4_unicode_ci');
    expect(sql).toContain('CREATE DATABASE IF NOT EXISTS `shop`');
    expect(sql).toContain('FOREIGN KEY (`customer_id`) REFERENCES `customers`');
  });
});

describe('row generation', () => {
  it('keeps FK values inside parent key space and is reproducible', () => {
    const s = normalizeSchema(buildTemplate('ecommerce', 5000));
    const runs = runsFor(s, 99);
    const orders = s.tables.find((t) => t.name === 'orders')!;
    const c = compileTable(orders, runs, 99);
    const a = c.make(0, 200, 5, io), b = c.make(0, 200, 5, io);
    expect(a).toEqual(b);
    const ci = c.columns.indexOf('customer_id');
    const max = runs.get('customers')!.rows;
    for (const row of a) { expect(row[ci]).toBeGreaterThanOrEqual(1); expect(row[ci]).toBeLessThanOrEqual(max); }
  });
  it('generates unique values for unique columns', () => {
    const s = normalizeSchema(buildTemplate('ecommerce', 5000));
    const customers = s.tables.find((t) => t.name === 'customers')!;
    const c = compileTable(customers, runsFor(s), 1);
    const rows = c.make(0, 1500, 3, io);
    const ei = c.columns.indexOf('email');
    expect(new Set(rows.map((r) => r[ei])).size).toBe(rows.length);
  });
  it('junction tables produce unique pairs', () => {
    const s = normalizeSchema(buildTemplate('hospital', 3000));
    const t = s.tables.find((x) => x.name === 'prescription_items')!;
    const runs = runsFor(s);
    const c = compileTable(t, runs, 1);
    const rows = c.make(0, t.rows, 1, io);
    const a = c.columns.indexOf('prescription_id'), b = c.columns.indexOf('medicine_id');
    expect(new Set(rows.map((r) => `${r[a]}:${r[b]}`)).size).toBe(rows.length);
  });
  it('self references only point to earlier rows', () => {
    const s = normalizeSchema(buildTemplate('hrms', 3000));
    const emp = s.tables.find((t) => t.name === 'employees')!;
    const c = compileTable(emp, runsFor(s), 1);
    const rows = c.make(0, emp.rows, 1, io);
    const mi = c.columns.indexOf('manager_id'), id = c.columns.indexOf('id');
    for (const r of rows) if (r[mi] !== null) expect(r[mi] as number).toBeLessThan(r[id] as number);
  });
  it('writes files for filesystem BLOBs', () => {
    const s = normalizeSchema(generateAutoSchema({ tables: 10, totalRecords: 1000, includeBlob: true, blobStorage: 'filesystem', blobSizeMin: 100, blobSizeMax: 200 }));
    const t = s.tables.find((x) => x.columns.some((c) => c.name === 'attachment'))!;
    const writes: string[] = [];
    const c = compileTable(t, runsFor(s), 1);
    c.make(0, 5, 1, { write: (p) => writes.push(p) });
    expect(writes.length).toBeGreaterThan(0);
  });
});

describe('estimator', () => {
  it('grows with rows and counts blobs/json/files', () => {
    const small = estimateSchema(buildTemplate('ecommerce', 10_000));
    const big = estimateSchema(buildTemplate('ecommerce', 1_000_000));
    expect(big.totalBytes).toBeGreaterThan(small.totalBytes * 50);
    expect(big.blobBytes).toBeGreaterThan(0);
    expect(big.jsonBytes).toBeGreaterThan(0);
    expect(big.indexBytes).toBeGreaterThan(0);
    expect(big.recommendedDiskBytes).toBeGreaterThan(big.totalBytes);
    const fsSchema = generateAutoSchema({ tables: 12, totalRecords: 10_000, includeBlob: true, blobStorage: 'filesystem' });
    expect(estimateSchema(fsSchema).fileBytes).toBeGreaterThan(0);
  });
});

describe('sql import', () => {
  const sql = `
  -- demo
  CREATE TABLE \`authors\` (
    \`id\` int unsigned NOT NULL AUTO_INCREMENT,
    \`email\` varchar(120) NOT NULL,
    \`bio\` text,
    \`status\` enum('a','b') NOT NULL DEFAULT 'a',
    PRIMARY KEY (\`id\`),
    UNIQUE KEY \`uq_email\` (\`email\`)
  ) ENGINE=InnoDB;
  CREATE TABLE books (
    id INT AUTO_INCREMENT PRIMARY KEY,
    author_id INT NOT NULL,
    title VARCHAR(200) NOT NULL,
    price DECIMAL(8,2),
    KEY idx_author (author_id),
    CONSTRAINT fk_b FOREIGN KEY (author_id) REFERENCES authors(id) ON DELETE CASCADE
  );
  CREATE TABLE book_tags (book_id INT NOT NULL, tag_id INT NOT NULL, PRIMARY KEY (book_id, tag_id),
    FOREIGN KEY (book_id) REFERENCES books(id), FOREIGN KEY (tag_id) REFERENCES books(id));`;
  it('parses tables, keys, indexes and relationships', () => {
    const { schema } = importSql(sql);
    expect(schema.tables.map((t) => t.name)).toEqual(['authors', 'books', 'book_tags']);
    const authors = schema.tables[0];
    expect(authors.columns.find((c) => c.name === 'id')).toMatchObject({ primaryKey: true, autoIncrement: true, unsigned: true });
    expect(authors.columns.find((c) => c.name === 'status')?.enumValues).toEqual(['a', 'b']);
    expect(authors.indexes[0]).toMatchObject({ name: 'uq_email', unique: true });
    const books = schema.tables[1];
    expect(books.foreignKeys[0]).toMatchObject({ column: 'author_id', refTable: 'authors', onDelete: 'CASCADE' });
    expect(books.columns.find((c) => c.name === 'price')).toMatchObject({ precision: 8, scale: 2 });
    expect(schema.tables[2].junction).toBe(true);
    expect(validateSchema(schema)).toEqual([]);
  });
  it('rejects input without tables', () => {
    expect(() => importSql('SELECT 1; SELECT 2;')).toThrow();
  });
});

describe('unstructured (messy) data', () => {
  it('produces NULLs, orphan keys and dirty strings; structured stays clean', () => {
    const s = normalizeSchema(buildTemplate('ecommerce', 5000));
    const runs = runsFor(s, 5);
    const orders = s.tables.find((t) => t.name === 'orders')!;
    const clean = compileTable(orders, runs, 5).make(0, 500, 1, io);
    const messy = compileTable(orders, runs, 5, { nullRate: 0.3, orphanRate: 0.2, dirtyRate: 0.3 }).make(0, 500, 1, io);
    const cols = compileTable(orders, runs, 5).columns;
    const ci = cols.indexOf('customer_id'), ni = cols.indexOf('shipping_address_id'), si = cols.indexOf('status');
    const max = runs.get('customers')!.rows;
    expect(clean.every((r) => (r[ci] as number) >= 1 && (r[ci] as number) <= max)).toBe(true);
    expect(messy.some((r) => r[ni] === null)).toBe(true);
    expect(messy.some((r) => typeof r[ci] === 'number' && (r[ci] as number) > max)).toBe(true);
    expect(messy.some((r) => r[si] === '' || r[si] === '   ' || /^\s|\s$/.test(String(r[si])))).toBe(true);
  });
  it('can omit foreign keys from DDL', () => {
    const s = buildTemplate('ecommerce');
    const sql = schemaStatements(s, 'utf8mb4', 'utf8mb4_unicode_ci', { noForeignKeys: true }).join('\n');
    expect(sql).not.toContain('FOREIGN KEY');
  });
});

describe('SQL Server dialect', () => {
  const engine = 'mssql' as const;

  it('every template produces T-SQL DDL without MySQL syntax', () => {
    for (const t of listTemplates()) {
      const schema = buildTemplate(t.id);
      expect(validateSchema(schema, engine)).toEqual([]);
      const sql = schemaStatements(schema, '', 'SQL_Latin1_General_CP1_CI_AS', { engine, ifNotExists: true }).join('\n');
      expect(sql).toContain('IF OBJECT_ID');
      expect(sql).toMatch(/\[dbo\]\.\[/);
      expect(sql).not.toMatch(/AUTO_INCREMENT|ENGINE=|`|UNSIGNED|TINYINT\(1\)|\bTIMESTAMP\b|\bDATETIME\b(?!2)/);
    }
  });

  it('never creates multiple cascade paths', () => {
    for (const t of listTemplates()) {
      const schema = normalizeSchema(buildTemplate(t.id));
      const sql = schemaStatements(schema, '', '', { engine }).join('\n');
      for (const tb of schema.tables) {
        const cascades = (sql.match(new RegExp(`CONSTRAINT \\[fk_${tb.name}_[^\\]]+\\][^;]*?ON DELETE (CASCADE|SET NULL)`, 'g')) ?? []).length;
        if (tb.foreignKeys.length > 1) expect(cascades).toBe(0);
      }
    }
  });

  it('uses IDENTITY, NVARCHAR and DATETIME2', () => {
    const schema: Schema = { tables: [{ name: 't', rows: 1, indexes: [{ name: 'ix_t_n', columns: ['n'], unique: false }], foreignKeys: [], columns: [
      { name: 'id', type: 'INT', primaryKey: true, autoIncrement: true, nullable: false, unique: false },
      { name: 'n', type: 'VARCHAR', length: 100, nullable: true, primaryKey: false, autoIncrement: false, unique: false },
      { name: 'big', type: 'VARCHAR', length: 9000, nullable: true, primaryKey: false, autoIncrement: false, unique: false },
      { name: 'at', type: 'TIMESTAMP', nullable: false, primaryKey: false, autoIncrement: false, unique: false },
      { name: 'ok', type: 'BOOLEAN', nullable: false, primaryKey: false, autoIncrement: false, unique: false, defaultValue: 'true' },
      { name: 'j', type: 'JSON', nullable: true, primaryKey: false, autoIncrement: false, unique: false },
      { name: 'b', type: 'BLOB', nullable: true, primaryKey: false, autoIncrement: false, unique: false },
    ] }] };
    const sql = schemaStatements(schema, '', '', { engine }).join('\n');
    expect(sql).toContain('[id] INT IDENTITY(1,1) NOT NULL');
    expect(sql).toContain('[n] NVARCHAR(100) NULL');
    expect(sql).toContain('[big] NVARCHAR(MAX) NULL');
    expect(sql).toContain('[at] DATETIME2(0) NOT NULL');
    expect(sql).toContain('[ok] BIT DEFAULT 1 NOT NULL');
    expect(sql).toContain('ISJSON([j]) = 1');
    expect(sql).toContain('[b] VARBINARY(MAX) NULL');
    expect(sql).toContain('CREATE INDEX [ix_t_n] ON [dbo].[t] ([n]);');
  });

  it('builds IF DB_ID create-database and a GO separated script', () => {
    const script = fullScript('shop', buildTemplate(listTemplates()[0].id), '', 'SQL_Latin1_General_CP1_CI_AS', engine);
    expect(script).toContain("IF DB_ID(N'shop') IS NULL CREATE DATABASE [shop] COLLATE SQL_Latin1_General_CP1_CI_AS;");
    expect(script).toContain('USE [shop];');
    expect(script).toContain('\nGO\n');
  });

  it('quotes values as T-SQL literals and batches INSERTs ≤1000 rows', async () => {
    const { mssqlLiteral, mssqlInsertBatches } = await import('../src/engines/insert');
    expect(mssqlLiteral("O'Brien \\ ünï")).toBe("N'O''Brien \\ ünï'");
    expect(mssqlLiteral(Buffer.from([1, 255]))).toBe('0x01ff');
    expect(mssqlLiteral(Buffer.alloc(0))).toBe('0x');
    expect(mssqlLiteral(null)).toBe('NULL');
    expect(mssqlLiteral(true)).toBe('1');
    const rows = Array.from({ length: 2500 }, (_, i) => [i + 1, `n${i}`]);
    const target = { name: 'users', columns: ['id', 'name'], identity: true, pk: ['id'] };
    const b = mssqlInsertBatches(target, rows, false);
    expect(b).toHaveLength(3);
    expect(b[0]).toMatch(/^SET IDENTITY_INSERT \[dbo\]\.\[users\] ON;/);
    expect(b[0]).toMatch(/SET IDENTITY_INSERT \[dbo\]\.\[users\] OFF;$/);
    const ignore = mssqlInsertBatches(target, rows.slice(0, 2), true)[0];
    expect(ignore).toContain('WHERE NOT EXISTS (SELECT 1 FROM [dbo].[users] x WHERE x.[id] = v.[id])');
  });

  it('imports T-SQL CREATE TABLE statements', () => {
    const r = importSql(`
      CREATE TABLE [dbo].[Customers] (
        [Id] INT IDENTITY(1,1) NOT NULL,
        [Name] NVARCHAR(100) NOT NULL,
        [Notes] NVARCHAR(MAX) NULL,
        [Created] DATETIME2(0) NOT NULL DEFAULT (getdate()),
        [IsActive] BIT NOT NULL,
        CONSTRAINT [PK_Customers] PRIMARY KEY CLUSTERED ([Id])
      ) ON [PRIMARY]
      GO
      CREATE TABLE [dbo].[Orders] (
        [Id] INT IDENTITY(1,1) NOT NULL PRIMARY KEY,
        [CustomerId] INT NOT NULL,
        CONSTRAINT [FK_Orders_C] FOREIGN KEY ([CustomerId]) REFERENCES [dbo].[Customers] ([Id]) ON DELETE CASCADE
      )
      GO`);
    expect(r.schema.tables.map((t) => t.name)).toEqual(['Customers', 'Orders']);
    const c = r.schema.tables[0].columns;
    expect(c[0]).toMatchObject({ name: 'Id', autoIncrement: true, primaryKey: true });
    expect(c[1]).toMatchObject({ type: 'VARCHAR', length: 100 });
    expect(c[2].type).toBe('TEXT');
    expect(c[3].defaultValue).toBe('CURRENT_TIMESTAMP');
    expect(c[4].type).toBe('BOOLEAN');
    expect(r.schema.tables[1].foreignKeys[0]).toMatchObject({ column: 'CustomerId', refTable: 'Customers', onDelete: 'CASCADE' });
  });
});
