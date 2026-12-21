import { Rng, hashString } from '../utils/prng';
import type { Column, ColumnType } from '../types';

export interface IO {
  /** Queue a file write (for BLOB columns using filesystem storage). */
  write(relPath: string, data: Buffer): void;
}
export type GenFn = (r: Rng, g: number, io: IO) => unknown;
export interface BuildCtx {
  table: string;
}

export interface GenDef {
  id: string;
  label: string;
  category: string;
  sqlType: ColumnType;
  length?: number;
  precision?: number;
  scale?: number;
  /** Average stored length in bytes (used by the storage estimator). */
  avgLen: number;
  build(col: Column, ctx: BuildCtx): GenFn;
}

const FIRST = ['James','Mary','Robert','Patricia','John','Jennifer','Michael','Linda','David','Elizabeth','William','Barbara','Richard','Susan','Joseph','Jessica','Thomas','Sarah','Charles','Karen','Priya','Arjun','Wei','Li','Mohammed','Fatima','Carlos','Sofia','Hiroshi','Yuki','Olga','Ivan','Aisha','Omar','Chloe','Liam','Noah','Emma','Olivia','Ava','Lucas','Mia','Ethan','Isabella','Anita','Ravi','Sanjay','Meera','Kenji','Hana'];
const LAST = ['Smith','Johnson','Williams','Brown','Jones','Garcia','Miller','Davis','Rodriguez','Martinez','Hernandez','Lopez','Gonzalez','Wilson','Anderson','Thomas','Taylor','Moore','Jackson','Martin','Lee','Patel','Sharma','Kumar','Singh','Wang','Chen','Kim','Nguyen','Tanaka','Sato','Ivanov','Petrov','Khan','Ali','Silva','Santos','Costa','Rossi','Muller','Schmidt','Dubois','Novak','Kowalski','Nielsen','Larsen','Murphy','Kelly','Walsh','Reddy'];
const CITIES = ['New York','Los Angeles','Chicago','Houston','Phoenix','London','Manchester','Paris','Berlin','Madrid','Rome','Toronto','Vancouver','Sydney','Melbourne','Mumbai','Delhi','Bengaluru','Hyderabad','Chennai','Tokyo','Osaka','Seoul','Singapore','Dubai','Cairo','Lagos','Nairobi','Sao Paulo','Buenos Aires','Mexico City','Amsterdam','Stockholm','Oslo','Dublin','Warsaw','Prague','Vienna','Zurich','Lisbon'];
const STATES = ['California','Texas','New York','Florida','Illinois','Ohio','Ontario','Quebec','Bavaria','Catalonia','Maharashtra','Karnataka','Telangana','Tamil Nadu','New South Wales','Victoria','Tokyo','Gyeonggi','England','Scotland'];
const COUNTRIES = ['United States','Canada','United Kingdom','Germany','France','Spain','Italy','India','Japan','South Korea','Australia','Brazil','Mexico','Argentina','Netherlands','Sweden','Norway','Ireland','Poland','Singapore','United Arab Emirates','Egypt','Nigeria','Kenya','South Africa'];
const STREETS = ['Main','Oak','Pine','Maple','Cedar','Elm','Washington','Lake','Hill','Park','Sunset','Highland','River','Church','Mill','Spring','Forest','Meadow','Ridge','Valley'];
const STREET_SUFFIX = ['St','Ave','Blvd','Rd','Ln','Dr','Way','Ct'];
const COMPANY_A = ['Acme','Globex','Initech','Umbrella','Hooli','Stark','Wayne','Wonka','Soylent','Vandelay','Aperture','Cyberdyne','Tyrell','Massive','Pied','Northwind','Contoso','Fabrikam','Bluth','Dunder'];
const COMPANY_B = ['Industries','Systems','Labs','Solutions','Partners','Holdings','Group','Technologies','Logistics','Dynamics','Works','Ventures'];
const JOBS = ['Software Engineer','Product Manager','Data Analyst','Account Executive','Sales Manager','HR Specialist','Accountant','Nurse','Physician','Pharmacist','Customer Support Agent','Marketing Lead','Designer','DevOps Engineer','QA Engineer','Operations Manager','Financial Analyst','Teller','Branch Manager','Technician','Receptionist','Consultant'];
const DEPARTMENTS = ['Engineering','Sales','Marketing','Finance','Human Resources','Operations','Support','Legal','Research','Procurement','Facilities','Security'];
const WORDS = ('lorem ipsum dolor sit amet consectetur adipiscing elit sed do eiusmod tempor incididunt ut labore et dolore magna aliqua enim ad minim veniam quis nostrud exercitation ullamco laboris nisi aliquip ex ea commodo consequat duis aute irure in reprehenderit voluptate velit esse cillum fugiat nulla pariatur excepteur sint occaecat cupidatat non proident sunt culpa qui officia deserunt mollit anim id est laborum data system service customer order product record account payment report review update process quality design network cloud secure fast simple modern global local').split(' ');
const PRODUCT_ADJ = ['Ergonomic','Rustic','Sleek','Practical','Durable','Refined','Compact','Premium','Eco','Classic','Smart','Portable','Handmade','Wireless','Organic'];
const PRODUCT_NOUN = ['Chair','Table','Lamp','Keyboard','Headphones','Backpack','Bottle','Watch','Jacket','Sneakers','Monitor','Notebook','Speaker','Camera','Blender','Mug','Wallet','Sofa','Router','Tablet'];
const CATEGORIES = ['Electronics','Home & Kitchen','Books','Clothing','Toys','Sports','Beauty','Garden','Automotive','Grocery','Office','Pet Supplies'];
const DOMAINS = ['example.com','example.org','example.net','mail.test','demo.io','sample.dev'];
const COLORS = ['red','green','blue','black','white','yellow','orange','purple','grey','pink','teal','brown'];
const CURRENCIES = ['USD','EUR','GBP','INR','JPY','CAD','AUD','CHF'];
const GENDERS = ['Male', 'Female', 'Other'];

export const DATA = { FIRST, LAST, CITIES, COUNTRIES, DEPARTMENTS, JOBS };

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
const pad = (n: number, w = 2) => String(n).padStart(w, '0');

function fit(s: string, max: number | undefined, suffix = ''): string {
  if (!max) return s + suffix;
  if (s.length + suffix.length <= max) return s + suffix;
  return s.slice(0, Math.max(0, max - suffix.length)) + suffix;
}

/** Wrap a string generator: truncates to the column length and keeps values unique when required. */
function strGen(col: Column, base: (r: Rng, g: number) => string): GenFn {
  const max = col.type === 'VARCHAR' || col.type === 'CHAR' ? col.length ?? 255 : undefined;
  if (col.unique) return (r, g) => fit(base(r, g), max, '_' + g.toString(36));
  return (r, g) => fit(base(r, g), max);
}

const DAY = 86400000;
function fmtDate(ms: number): string {
  const d = new Date(ms);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}
function fmtDateTime(ms: number): string {
  const d = new Date(ms);
  return `${fmtDate(ms)} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`;
}
/** Fixed "now" per process start day keeps generation reproducible within a run. */
const TODAY = Math.floor(Date.now() / DAY) * DAY;

function sentence(r: Rng, words = r.int(5, 12)): string {
  const w: string[] = [];
  for (let i = 0; i < words; i++) w.push(r.pick(WORDS));
  const s = w.join(' ');
  return s[0].toUpperCase() + s.slice(1) + '.';
}
function paragraph(r: Rng, sentences = r.int(3, 6)): string {
  const s: string[] = [];
  for (let i = 0; i < sentences; i++) s.push(sentence(r));
  return s.join(' ');
}

/** Shared random pool so BLOB generation is cheap (slices instead of fresh crypto bytes per row). */
let POOL: Buffer | null = null;
function pool(): Buffer {
  if (!POOL) {
    POOL = Buffer.allocUnsafe(1 << 20);
    const r = new Rng(0xb10b);
    for (let i = 0; i < POOL.length; i += 4) POOL.writeUInt32LE((r.float() * 4294967296) >>> 0, i);
  }
  return POOL;
}
export function randomBytes(r: Rng, size: number): Buffer {
  const p = pool();
  if (size <= p.length) {
    const off = r.int(0, p.length - size);
    return Buffer.from(p.subarray(off, off + size));
  }
  const out = Buffer.allocUnsafe(size);
  for (let i = 0; i < size; i += p.length) p.copy(out, i, 0, Math.min(p.length, size - i));
  return out;
}

function numRange(col: Column, dmin: number, dmax: number): [number, number] {
  return [col.min ?? dmin, col.max ?? dmax];
}

const def = (d: Omit<GenDef, 'category'> & { category: string }): GenDef => d;

const DEFS: GenDef[] = [
  // ---- Numbers
  def({ id: 'integer', label: 'Integer (range)', category: 'Numbers', sqlType: 'INT', avgLen: 4,
    build: (c) => { const [a, b] = numRange(c, 0, 1_000_000); return (r, g) => (c.unique ? a + g : r.dist(c.distribution, a, b)); } }),
  def({ id: 'smallint', label: 'Small integer', category: 'Numbers', sqlType: 'SMALLINT', avgLen: 2,
    build: (c) => { const [a, b] = numRange(c, 0, 1000); return (r) => r.dist(c.distribution, a, b); } }),
  def({ id: 'decimal', label: 'Decimal (range)', category: 'Numbers', sqlType: 'DECIMAL', precision: 12, scale: 2, avgLen: 6,
    build: (c) => { const [a, b] = numRange(c, 0, 10000); return (r) => Number((a + (b - a) * (c.distribution === 'skewed' ? Math.pow(r.float(), 3) : r.float())).toFixed(c.scale ?? 2)); } }),
  def({ id: 'price', label: 'Price', category: 'Numbers', sqlType: 'DECIMAL', precision: 10, scale: 2, avgLen: 5,
    build: (c) => { const [a, b] = numRange(c, 1, 1000); return (r) => Number((a + (b - a) * Math.pow(r.float(), 2)).toFixed(2)); } }),
  def({ id: 'float', label: 'Float', category: 'Numbers', sqlType: 'DOUBLE', avgLen: 8,
    build: (c) => { const [a, b] = numRange(c, 0, 1); return (r) => a + (b - a) * r.float(); } }),
  def({ id: 'boolean', label: 'Boolean', category: 'Numbers', sqlType: 'BOOLEAN', avgLen: 1,
    build: (c) => { const p = c.min !== undefined && c.min >= 0 && c.min <= 1 ? c.min : 0.5; return (r) => (r.bool(p) ? 1 : 0); } }),
  def({ id: 'rating', label: 'Rating (1-5)', category: 'Numbers', sqlType: 'TINYINT', avgLen: 1,
    build: (c) => { const [a, b] = numRange(c, 1, 5); return (r) => r.dist(c.distribution ?? 'skewed', a, b); } }),
  // ---- People
  def({ id: 'firstName', label: 'First name', category: 'People', sqlType: 'VARCHAR', length: 50, avgLen: 7,
    build: (c) => strGen(c, (r) => r.pick(FIRST)) }),
  def({ id: 'lastName', label: 'Last name', category: 'People', sqlType: 'VARCHAR', length: 50, avgLen: 7,
    build: (c) => strGen(c, (r) => r.pick(LAST)) }),
  def({ id: 'fullName', label: 'Full name', category: 'People', sqlType: 'VARCHAR', length: 100, avgLen: 14,
    build: (c) => strGen(c, (r) => `${r.pick(FIRST)} ${r.pick(LAST)}`) }),
  def({ id: 'email', label: 'Email', category: 'People', sqlType: 'VARCHAR', length: 255, avgLen: 26,
    build: (c) => {
      const max = c.length ?? 255;
      return (r, g) => {
        const local = `${slug(r.pick(FIRST))}.${slug(r.pick(LAST))}${c.unique ? g : r.int(1, 999)}`;
        return fit(local, max - 12) + '@' + r.pick(DOMAINS);
      };
    } }),
  def({ id: 'username', label: 'Username', category: 'People', sqlType: 'VARCHAR', length: 60, avgLen: 12,
    build: (c) => strGen(c, (r, g) => `${slug(r.pick(FIRST))}${r.int(1, 99)}${c.unique ? '' : ''}`) }),
  def({ id: 'phone', label: 'Phone', category: 'People', sqlType: 'VARCHAR', length: 30, avgLen: 15,
    build: (c) => {
      const max = c.length ?? 255; // short columns (e.g. an extension, VARCHAR(10)) must not overflow
      // shortcut: unique values on columns shorter than the number can collide, give those a longer column
      return (r, g) => fit(c.unique ? `+1-555-${pad(g % 10000000, 7)}` : `+1-${r.int(200, 989)}-${r.int(200, 999)}-${pad(r.int(0, 9999), 4)}`, max);
    } }),
  def({ id: 'gender', label: 'Gender', category: 'People', sqlType: 'VARCHAR', length: 20, avgLen: 6, build: (c) => strGen(c, (r) => r.pick(GENDERS)) }),
  def({ id: 'birthdate', label: 'Birth date', category: 'People', sqlType: 'DATE', avgLen: 3,
    build: (c) => { const [a, b] = numRange(c, -29000, -6500); return (r) => fmtDate(TODAY + r.int(a, b) * DAY); } }),
  def({ id: 'passwordHash', label: 'Password hash', category: 'People', sqlType: 'CHAR', length: 60, avgLen: 60,
    build: () => (r) => '$2b$10$' + Array.from({ length: 53 }, () => 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789./'[r.int(0, 63)]).join('') }),
  // ---- Location
  def({ id: 'street', label: 'Street address', category: 'Location', sqlType: 'VARCHAR', length: 120, avgLen: 18,
    build: (c) => strGen(c, (r) => `${r.int(1, 9999)} ${r.pick(STREETS)} ${r.pick(STREET_SUFFIX)}`) }),
  def({ id: 'city', label: 'City', category: 'Location', sqlType: 'VARCHAR', length: 80, avgLen: 9, build: (c) => strGen(c, (r) => r.pick(CITIES)) }),
  def({ id: 'state', label: 'State / region', category: 'Location', sqlType: 'VARCHAR', length: 80, avgLen: 10, build: (c) => strGen(c, (r) => r.pick(STATES)) }),
  def({ id: 'country', label: 'Country', category: 'Location', sqlType: 'VARCHAR', length: 80, avgLen: 12, build: (c) => strGen(c, (r) => r.pick(COUNTRIES)) }),
  def({ id: 'zip', label: 'Postal code', category: 'Location', sqlType: 'VARCHAR', length: 12, avgLen: 5, build: (c) => strGen(c, (r) => pad(r.int(1000, 99999), 5)) }),
  def({ id: 'latitude', label: 'Latitude', category: 'Location', sqlType: 'DECIMAL', precision: 9, scale: 6, avgLen: 5, build: () => (r) => Number((r.float() * 180 - 90).toFixed(6)) }),
  def({ id: 'longitude', label: 'Longitude', category: 'Location', sqlType: 'DECIMAL', precision: 9, scale: 6, avgLen: 5, build: () => (r) => Number((r.float() * 360 - 180).toFixed(6)) }),
  // ---- Text
  def({ id: 'word', label: 'Word', category: 'Text', sqlType: 'VARCHAR', length: 50, avgLen: 7, build: (c) => strGen(c, (r) => r.pick(WORDS)) }),
  def({ id: 'title', label: 'Title', category: 'Text', sqlType: 'VARCHAR', length: 150, avgLen: 28,
    build: (c) => strGen(c, (r) => sentence(r, r.int(3, 6)).slice(0, -1)) }),
  def({ id: 'sentence', label: 'Sentence', category: 'Text', sqlType: 'VARCHAR', length: 255, avgLen: 60, build: (c) => strGen(c, (r) => sentence(r)) }),
  def({ id: 'paragraph', label: 'Paragraph', category: 'Text', sqlType: 'TEXT', avgLen: 300, build: (c) => strGen(c, (r) => paragraph(r)) }),
  def({ id: 'longText', label: 'Long text (sized)', category: 'Text', sqlType: 'LONGTEXT', avgLen: 4000,
    build: (c) => {
      const lo = c.sizeMin ?? 1000, hi = c.sizeMax ?? 8000;
      return (r) => { let s = ''; const target = r.int(lo, hi); while (s.length < target) s += paragraph(r) + '\n'; return s.slice(0, target); };
    } }),
  // ---- Commerce
  def({ id: 'company', label: 'Company', category: 'Commerce', sqlType: 'VARCHAR', length: 120, avgLen: 18, build: (c) => strGen(c, (r) => `${r.pick(COMPANY_A)} ${r.pick(COMPANY_B)}`) }),
  def({ id: 'jobTitle', label: 'Job title', category: 'Commerce', sqlType: 'VARCHAR', length: 80, avgLen: 16, build: (c) => strGen(c, (r) => r.pick(JOBS)) }),
  def({ id: 'department', label: 'Department', category: 'Commerce', sqlType: 'VARCHAR', length: 60, avgLen: 11, build: (c) => strGen(c, (r) => r.pick(DEPARTMENTS)) }),
  def({ id: 'productName', label: 'Product name', category: 'Commerce', sqlType: 'VARCHAR', length: 120, avgLen: 18, build: (c) => strGen(c, (r) => `${r.pick(PRODUCT_ADJ)} ${r.pick(PRODUCT_NOUN)}`) }),
  def({ id: 'category', label: 'Category', category: 'Commerce', sqlType: 'VARCHAR', length: 60, avgLen: 11, build: (c) => strGen(c, (r) => r.pick(CATEGORIES)) }),
  def({ id: 'sku', label: 'SKU', category: 'Commerce', sqlType: 'VARCHAR', length: 24, avgLen: 12,
    build: (c) => (r, g) => c.unique ? `SKU-${g.toString(36).toUpperCase().padStart(7, '0')}` : `SKU-${r.int(0, 36 ** 6).toString(36).toUpperCase().padStart(6, '0')}` }),
  def({ id: 'currency', label: 'Currency code', category: 'Commerce', sqlType: 'CHAR', length: 3, avgLen: 3, build: () => (r) => r.pick(CURRENCIES) }),
  def({ id: 'color', label: 'Color', category: 'Commerce', sqlType: 'VARCHAR', length: 20, avgLen: 6, build: (c) => strGen(c, (r) => r.pick(COLORS)) }),
  def({ id: 'accountNumber', label: 'Account number', category: 'Commerce', sqlType: 'VARCHAR', length: 24, avgLen: 16,
    build: (c) => (r, g) => c.unique ? `AC${pad(g % 1e14, 14)}` : `AC${pad(r.int(0, 99999999), 8)}${pad(r.int(0, 999999), 6)}` }),
  def({ id: 'choice', label: 'Choice (from list)', category: 'Commerce', sqlType: 'VARCHAR', length: 40, avgLen: 8,
    build: (c) => {
      const vals = c.enumValues?.length ? c.enumValues : ['active', 'inactive', 'pending'];
      return (r) => vals[r.dist(c.distribution, 0, vals.length - 1)];
    } }),
  // ---- Dates
  def({ id: 'date', label: 'Date', category: 'Dates', sqlType: 'DATE', avgLen: 3,
    build: (c) => { const [a, b] = numRange(c, -1825, 0); return (r) => fmtDate(TODAY + r.dist(c.distribution, a, b) * DAY); } }),
  def({ id: 'datetime', label: 'Date & time', category: 'Dates', sqlType: 'DATETIME', avgLen: 5,
    build: (c) => { const [a, b] = numRange(c, -1825, 0); return (r) => fmtDateTime(TODAY + r.dist(c.distribution, a, b) * DAY + r.int(0, 86399) * 1000); } }),
  def({ id: 'timestamp', label: 'Timestamp (recent)', category: 'Dates', sqlType: 'TIMESTAMP', avgLen: 4,
    build: (c) => { const [a, b] = numRange(c, -365, 0); return (r) => fmtDateTime(TODAY + r.dist(c.distribution, a, b) * DAY + r.int(0, 86399) * 1000); } }),
  // ---- Internet
  def({ id: 'url', label: 'URL', category: 'Internet', sqlType: 'VARCHAR', length: 255, avgLen: 32,
    build: (c) => strGen(c, (r) => `https://www.${slug(r.pick(COMPANY_A))}.${r.pick(['com', 'io', 'net'])}/${r.pick(WORDS)}/${r.pick(WORDS)}`) }),
  def({ id: 'ipv4', label: 'IPv4 address', category: 'Internet', sqlType: 'VARCHAR', length: 15, avgLen: 12, build: () => (r) => `${r.int(1, 223)}.${r.int(0, 255)}.${r.int(0, 255)}.${r.int(1, 254)}` }),
  def({ id: 'uuid', label: 'UUID', category: 'Internet', sqlType: 'CHAR', length: 36, avgLen: 36,
    build: () => (r) => { const h = () => (r.float() * 0x100000000 >>> 0).toString(16).padStart(8, '0'); const a = h(), b = h(), c = h(), d = h(); return `${a}-${b.slice(0, 4)}-4${b.slice(5, 8)}-a${c.slice(1, 4)}-${c.slice(4)}${d}`; } }),
  // ---- Special
  def({ id: 'json', label: 'JSON document', category: 'Special', sqlType: 'JSON', avgLen: 400,
    build: (c) => {
      const lo = c.sizeMin ?? 200, hi = c.sizeMax ?? 600;
      return (r, g) => {
        const target = r.int(lo, hi);
        const doc: Record<string, unknown> = {
          id: g + 1,
          tags: [r.pick(WORDS), r.pick(WORDS), r.pick(CATEGORIES)],
          attributes: { color: r.pick(COLORS), score: Number((r.float() * 100).toFixed(2)), active: r.bool(0.8) },
          createdBy: `${r.pick(FIRST)} ${r.pick(LAST)}`,
        };
        let s = JSON.stringify(doc);
        if (s.length < target) { doc.notes = ''; const base = JSON.stringify(doc).length; let n = ''; while (n.length < target - base) n += sentence(r) + ' '; doc.notes = n.slice(0, Math.max(0, target - base)); s = JSON.stringify(doc); }
        return s;
      };
    } }),
  def({ id: 'blob', label: 'Binary file (BLOB)', category: 'Special', sqlType: 'BLOB', avgLen: 4096,
    build: (c, ctx) => {
      const lo = c.sizeMin ?? 1024, hi = c.sizeMax ?? 8192;
      if (c.storage === 'filesystem') {
        return (r, g, io) => {
          const rel = `${ctx.table}/${c.name}/${g + 1}.bin`;
          io.write(rel, randomBytes(r, r.int(lo, hi)));
          return rel;
        };
      }
      return (r) => randomBytes(r, r.int(lo, hi));
    } }),
];

export const GENERATORS = new Map(DEFS.map((d) => [d.id, d]));

export function generatorMeta() {
  return DEFS.map(({ build: _b, ...m }) => m);
}

const NAME_HINTS: [RegExp, string][] = [
  [/e_?mail/i, 'email'], [/first_?name|fname|given/i, 'firstName'], [/last_?name|lname|surname|family/i, 'lastName'],
  [/(^|_)(full_?)?name$|^name$/i, 'fullName'], [/user_?name|login|handle/i, 'username'], [/phone|mobile|tel/i, 'phone'],
  [/password|passwd|hash/i, 'passwordHash'], [/birth|dob/i, 'birthdate'], [/gender|sex/i, 'gender'],
  [/street|address/i, 'street'], [/city|town/i, 'city'], [/state|province|region/i, 'state'], [/country/i, 'country'],
  [/zip|postal/i, 'zip'], [/lat(itude)?$/i, 'latitude'], [/lon(gitude)?$|lng$/i, 'longitude'],
  [/company|employer|organi[sz]ation|vendor|supplier/i, 'company'], [/job|position|designation/i, 'jobTitle'], [/department|dept/i, 'department'],
  [/sku/i, 'sku'], [/currency/i, 'currency'], [/colou?r/i, 'color'], [/category/i, 'category'], [/product/i, 'productName'],
  [/price|amount|total|cost|balance|salary|fee|charge/i, 'price'], [/rating|score|stars/i, 'rating'],
  [/url|link|website/i, 'url'], [/ip_?addr/i, 'ipv4'], [/uuid|guid/i, 'uuid'], [/account_?(no|number|num)/i, 'accountNumber'],
  [/title|subject|headline/i, 'title'], [/desc|comment|note|body|content|summary|bio|message/i, 'sentence'],
];

/** Pick a sensible generator for a column that has none configured. */
export function inferGenerator(col: Pick<Column, 'name' | 'type' | 'length' | 'enumValues'>): string {
  switch (col.type) {
    case 'JSON': return 'json';
    case 'BLOB': case 'MEDIUMBLOB': case 'LONGBLOB': return 'blob';
    case 'ENUM': return 'choice';
    case 'BOOLEAN': return 'boolean';
    case 'DATE': return /birth|dob/i.test(col.name) ? 'birthdate' : 'date';
    case 'DATETIME': return 'datetime';
    case 'TIMESTAMP': return 'timestamp';
    case 'TIME': case 'YEAR': return 'integer';
    case 'TEXT': return /desc|comment|note|body|content|bio|message|summary/i.test(col.name) ? 'paragraph' : 'paragraph';
    case 'LONGTEXT': return 'longText';
    default: break;
  }
  const isNum = ['TINYINT', 'SMALLINT', 'INT', 'BIGINT', 'DECIMAL', 'FLOAT', 'DOUBLE'].includes(col.type);
  const tiny = ['VARCHAR', 'CHAR'].includes(col.type) && (col.length ?? 255) <= 3; // flags/codes: a name hint like "Email" would give nonsense
  for (const [re, gen] of NAME_HINTS) {
    if (tiny || !re.test(col.name)) continue;
    const g = GENERATORS.get(gen)!;
    const textual = ['VARCHAR', 'CHAR'].includes(col.type);
    const numericGen = ['DECIMAL', 'DOUBLE', 'TINYINT', 'SMALLINT', 'INT'].includes(g.sqlType);
    if (isNum === numericGen && (isNum || textual)) return gen;
  }
  if (isNum) {
    if (col.type === 'DECIMAL') return 'decimal';
    if (col.type === 'FLOAT' || col.type === 'DOUBLE') return 'float';
    if (col.type === 'TINYINT') return 'rating';
    if (col.type === 'SMALLINT') return 'smallint';
    return 'integer';
  }
  const len = col.length ?? 255;
  if (len <= 3) return 'currency';
  if (len <= 20) return 'word';
  if (len <= 60) return 'word';
  return 'sentence';
}

export function resolveGenerator(col: Column): GenDef {
  const id = col.generator && col.generator !== 'auto' ? col.generator : inferGenerator(col);
  return GENERATORS.get(id) ?? GENERATORS.get(inferGenerator(col))!;
}

/** Deterministic UUID-ish key for string primary keys. */
export function keyString(seed: number, table: string, j: number): string {
  const a = hashString(`${seed}:${table}:${j}:a`).toString(16).padStart(8, '0');
  const b = hashString(`${seed}:${table}:${j}:b`).toString(16).padStart(8, '0');
  const c = hashString(`${seed}:${table}:${j}:c`).toString(16).padStart(8, '0');
  const d = hashString(`${seed}:${table}:${j}:d`).toString(16).padStart(8, '0');
  return `${a}-${b.slice(0, 4)}-4${b.slice(5, 8)}-a${c.slice(1, 4)}-${c.slice(4)}${d}`;
}
