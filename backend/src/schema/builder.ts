import type { Column, ForeignKey, Schema, Table } from '../types';
import { GENERATORS } from './generators';
import { Rng } from '../utils/prng';

/**
 * Compact DSL used by templates and the automatic schema generator.
 *   column: "name:generator(args)flags"   flags: ! unique, ? nullable
 *   args:   "a..b" numeric range (or byte size for blob/json/longText) or "x|y|z" list of choices
 *   fk:     "col->table"  one-to-many,  "col=>table" one-to-one,  trailing ? = nullable
 */
export function parseColumn(spec: string): Column {
  const m = /^([A-Za-z0-9_$]+):([A-Za-z0-9]+)(?:\(([^)]*)\))?([!?]*)$/.exec(spec);
  if (!m) throw new Error(`Bad column spec: ${spec}`);
  const [, name, gen, args, flags] = m;
  const def = GENERATORS.get(gen);
  if (!def) throw new Error(`Unknown generator "${gen}" in ${spec}`);
  const col: Column = {
    name, type: def.sqlType, nullable: flags.includes('?'), primaryKey: false, autoIncrement: false, unique: flags.includes('!'), generator: gen,
  };
  if (def.length) col.length = def.length;
  if (def.precision) { col.precision = def.precision; col.scale = def.scale; }
  if (args) {
    if (args.includes('|')) { col.enumValues = args.split('|'); col.length = Math.max(...col.enumValues.map((s) => s.length), 8); }
    else if (args.includes('..')) {
      const [a, b] = args.split('..').map(Number);
      if (['blob', 'json', 'longText'].includes(gen)) { col.sizeMin = a; col.sizeMax = b; if (gen === 'blob') col.storage = 'database'; }
      else { col.min = a; col.max = b; }
    }
  }
  if (gen === 'blob') col.storage ??= 'database';
  if (gen === 'integer' && col.max !== undefined && col.max > 2_000_000_000) col.type = 'BIGINT';
  return col;
}

export interface TplTable {
  name: string;
  weight: number;
  cols: string[];
  fks?: string[];
  junction?: boolean;
}

export function t(name: string, weight: number, cols: string[], fks: string[] = [], junction = false): TplTable {
  return { name, weight, cols, fks, junction };
}

export function buildTable(tpl: TplTable, rows: number): Table {
  const id: Column = { name: 'id', type: 'INT', nullable: false, primaryKey: true, autoIncrement: true, unique: false, unsigned: true, generator: 'integer' };
  const columns: Column[] = [id];
  const foreignKeys: ForeignKey[] = [];
  for (const spec of tpl.fks ?? []) {
    const m = /^([A-Za-z0-9_$]+)(->|=>)([A-Za-z0-9_$]+)(\?)?$/.exec(spec);
    if (!m) throw new Error(`Bad fk spec: ${spec}`);
    const [, col, arrow, ref, nullable] = m;
    columns.push({ name: col, type: 'INT', unsigned: true, nullable: !!nullable, primaryKey: false, autoIncrement: false, unique: arrow === '=>', generator: 'integer' });
    foreignKeys.push({ column: col, refTable: ref, refColumn: 'id', onDelete: nullable ? 'SET NULL' : 'CASCADE', relation: arrow === '=>' ? 'one-to-one' : 'one-to-many' });
  }
  for (const c of tpl.cols) columns.push(parseColumn(c));
  return { name: tpl.name, rows, columns, indexes: [], foreignKeys, junction: tpl.junction || undefined };
}

/** Spread `total` rows over tables according to weights, honouring junction / one-to-one caps. */
export function buildSchemaFromTemplates(tpls: TplTable[], total: number): Schema {
  const sum = tpls.reduce((s, x) => s + x.weight, 0);
  const tables = tpls.map((x) => buildTable(x, Math.max(1, Math.round((total * x.weight) / sum))));
  return capRelationshipRows({ tables });
}

export function capRelationshipRows(schema: Schema): Schema {
  const rows = new Map(schema.tables.map((x) => [x.name, x.rows]));
  for (const tb of schema.tables) {
    if (tb.junction && tb.foreignKeys.length >= 2) {
      const a = rows.get(tb.foreignKeys[0].refTable) ?? 1, b = rows.get(tb.foreignKeys[1].refTable) ?? 1;
      tb.rows = Math.min(tb.rows, a * b);
    }
    for (const fk of tb.foreignKeys) if (fk.relation === 'one-to-one' && fk.refTable !== tb.name) tb.rows = Math.min(tb.rows, rows.get(fk.refTable) ?? tb.rows);
    rows.set(tb.name, tb.rows);
  }
  return schema;
}

/** Rescale all table row counts so the total matches `total`, keeping proportions. */
export function scaleRows(schema: Schema, total: number): Schema {
  const cur = schema.tables.reduce((s, x) => s + x.rows, 0) || 1;
  const tables = schema.tables.map((x) => ({ ...x, rows: x.rows === 0 ? 0 : Math.max(1, Math.round((x.rows * total) / cur)) }));
  return capRelationshipRows({ tables });
}

// ---------------------------------------------------------------- automatic schema
const ENTITIES: { name: string; weight: number; cols: string[] }[] = [
  { name: 'users', weight: 1, cols: ['username:username!', 'email:email!', 'full_name:fullName', 'created_at:datetime'] },
  { name: 'categories', weight: 0.3, cols: ['name:category', 'description:sentence?'] },
  { name: 'locations', weight: 0.5, cols: ['name:company', 'city:city', 'country:country', 'latitude:latitude', 'longitude:longitude'] },
  { name: 'vendors', weight: 0.6, cols: ['name:company', 'contact_email:email', 'phone:phone?', 'rating:rating'] },
  { name: 'customers', weight: 2, cols: ['first_name:firstName', 'last_name:lastName', 'email:email!', 'phone:phone?', 'birth_date:birthdate?'] },
  { name: 'employees', weight: 1, cols: ['first_name:firstName', 'last_name:lastName', 'job_title:jobTitle', 'department:department', 'salary:price(30000..180000)', 'hired_at:date'] },
  { name: 'products', weight: 2, cols: ['name:productName', 'sku:sku!', 'price:price(5..900)', 'stock:integer(0..500)', 'description:paragraph?'] },
  { name: 'projects', weight: 1, cols: ['name:title', 'status:choice(planned|active|on_hold|done)', 'budget:price(5000..500000)', 'start_date:date'] },
  { name: 'orders', weight: 6, cols: ['status:choice(pending|paid|shipped|delivered|cancelled)', 'total:price(10..2000)', 'placed_at:datetime'] },
  { name: 'tasks', weight: 6, cols: ['title:title', 'priority:choice(low|medium|high)', 'due_date:date', 'done:boolean'] },
  { name: 'invoices', weight: 5, cols: ['number:sku!', 'amount:price(20..9000)', 'currency:currency', 'issued_at:datetime', 'paid:boolean'] },
  { name: 'payments', weight: 5, cols: ['method:choice(card|bank|paypal|cash)', 'amount:price(5..5000)', 'paid_at:datetime'] },
  { name: 'tickets', weight: 5, cols: ['subject:title', 'status:choice(open|pending|resolved|closed)', 'opened_at:datetime', 'body:paragraph'] },
  { name: 'comments', weight: 9, cols: ['body:sentence', 'created_at:datetime'] },
  { name: 'reviews', weight: 7, cols: ['rating:rating', 'comment:sentence', 'created_at:datetime'] },
  { name: 'events', weight: 12, cols: ['type:choice(view|click|purchase|login|logout)', 'ip_address:ipv4', 'occurred_at:datetime'] },
  { name: 'devices', weight: 2, cols: ['name:productName', 'serial:uuid!', 'registered_at:datetime'] },
  { name: 'subscriptions', weight: 3, cols: ['plan:choice(free|basic|pro|enterprise)', 'price:price(0..500)', 'started_at:date', 'active:boolean'] },
  { name: 'messages', weight: 10, cols: ['body:sentence', 'sent_at:datetime', 'read:boolean'] },
  { name: 'shipments', weight: 4, cols: ['tracking:sku!', 'carrier:company', 'shipped_at:datetime'] },
  { name: 'accounts', weight: 2, cols: ['account_number:accountNumber!', 'balance:price(0..250000)', 'opened_at:date'] },
  { name: 'transactions', weight: 14, cols: ['amount:price(1..5000)', 'type:choice(debit|credit)', 'created_at:datetime'] },
  { name: 'campaigns', weight: 0.8, cols: ['name:title', 'budget:price(1000..100000)', 'start_date:date', 'end_date:date'] },
  { name: 'contracts', weight: 1.5, cols: ['title:title', 'value:price(1000..500000)', 'signed_at:date'] },
  { name: 'documents', weight: 3, cols: ['name:title', 'mime_type:choice(application/pdf|image/png|text/plain)'] },
];

export interface AutoOptions {
  tables: number;
  totalRecords: number;
  seed?: number;
  includeJson?: boolean;
  includeBlob?: boolean;
  blobStorage?: 'database' | 'filesystem';
  blobSizeMin?: number;
  blobSizeMax?: number;
}

export function generateAutoSchema(opts: AutoOptions): Schema {
  const n = Math.max(1, Math.min(500, Math.floor(opts.tables)));
  const rng = new Rng((opts.seed ?? 1) ^ 0x5eed);
  const names = new Set<string>();
  const defs: TplTable[] = [];
  const parents: number[] = []; // indexes of non-junction tables
  const nRoots = Math.max(1, Math.min(Math.ceil(n / 5), 6));
  const weights = new Map<string, number>();
  for (let k = 0; k < n; k++) {
    const isJunction = k >= 3 && k % 5 === 4 && parents.length >= 2;
    if (isJunction) {
      const a = defs[rng.pick(parents)], bPool = parents.filter((i) => defs[i].name !== a.name);
      const b = defs[rng.pick(bPool)];
      let name = `${a.name}_${b.name}`.slice(0, 60), s = 2;
      while (names.has(name)) name = `${a.name}_${b.name}_${s++}`.slice(0, 64);
      names.add(name);
      const ca = `${a.name.replace(/s$/, '')}_id`, cb = `${b.name.replace(/s$/, '')}_id`;
      defs.push(t(name, Math.min(30, ((weights.get(a.name) ?? 1) + (weights.get(b.name) ?? 1)) / 2), ['created_at:datetime'], [`${ca}->${a.name}`, `${cb === ca ? cb + '_2' : cb}->${b.name}`], true));
      weights.set(name, defs[defs.length - 1].weight);
      continue;
    }
    const ent = ENTITIES[k % ENTITIES.length];
    const round = Math.floor(k / ENTITIES.length);
    const name = round === 0 ? ent.name : `${ent.name}_${round + 1}`;
    names.add(name);
    const cols = [...ent.cols];
    const fks: string[] = [];
    let weight = ent.weight;
    if (k >= nRoots && parents.length) {
      const pIdx = rng.pick(parents);
      const p = defs[pIdx];
      fks.push(`${p.name.replace(/s$/, '')}_id->${p.name}`);
      if (rng.bool(0.25) && parents.length > 1) {
        const q = defs[rng.pick(parents.filter((i) => i !== pIdx))];
        const col = `${q.name.replace(/s$/, '')}_id`;
        if (!fks.some((f) => f.startsWith(col + '->'))) fks.push(`${col}->${q.name}?`);
      }
      weight = Math.max(weight, (weights.get(p.name) ?? 1) * 1.5);
    } else weight = Math.min(weight, 2);
    if (opts.includeJson && k % 4 === 1) cols.push('metadata:json(200..800)?');
    if (opts.includeBlob && k % 6 === 2) {
      const lo = opts.blobSizeMin ?? 1024, hi = opts.blobSizeMax ?? 16384;
      cols.push(`attachment:blob(${lo}..${hi})?`);
    }
    weights.set(name, weight);
    defs.push(t(name, weight, cols, fks));
    parents.push(defs.length - 1);
  }
  const schema = buildSchemaFromTemplates(defs, Math.max(opts.totalRecords, n));
  if (opts.blobStorage === 'filesystem') for (const tb of schema.tables) for (const c of tb.columns) if (c.generator === 'blob') c.storage = 'filesystem';
  return schema;
}
