import mysql, { Pool, PoolOptions } from 'mysql2/promise';
import { config } from '../config';
import { AppError, friendlyMysqlError } from '../errors';
import { logger } from '../logger';
import { JsonStore } from '../store/jsonStore';
import type { ConnectionInput, ConnectionRecord } from '../types';
import { decrypt, encrypt, newId } from '../utils/crypto';
import path from 'path';

export interface ConnParams {
  host: string;
  port: number;
  username: string;
  password: string;
  ssl: ConnectionRecord['ssl'];
  connectTimeoutMs: number;
}

export function assertHostAllowed(host: string) {
  if (config.allowedHosts.length && !config.allowedHosts.includes(host.toLowerCase())) {
    throw new AppError(403, `Host "${host}" is not in ALLOWED_DB_HOSTS`, 'HOST_NOT_ALLOWED');
  }
}

/** Inside Docker, "localhost" is the container itself; send it to the host machine instead. */
export function resolveHost(host: string): string {
  const h = host.trim().toLowerCase();
  return config.localhostAlias && ['localhost', '127.0.0.1', '::1', '0.0.0.0'].includes(h) ? config.localhostAlias : host;
}

export function poolOptions(p: ConnParams, database?: string, limit = 5): PoolOptions {
  let ssl: PoolOptions['ssl'];
  if (p.ssl.mode === 'required') ssl = { rejectUnauthorized: false };
  else if (p.ssl.mode === 'verify-ca') ssl = { ca: p.ssl.ca, rejectUnauthorized: true };
  return {
    host: resolveHost(p.host),
    port: p.port,
    user: p.username,
    password: p.password,
    database,
    ssl,
    connectTimeout: p.connectTimeoutMs,
    connectionLimit: limit,
    waitForConnections: true,
    queueLimit: 0,
    dateStrings: true,
    supportBigNumbers: true,
    bigNumberStrings: true,
    multipleStatements: false,
  };
}

export function createPool(p: ConnParams, database?: string, limit = 5): Pool {
  assertHostAllowed(p.host);
  return mysql.createPool(poolOptions(p, database, limit));
}

export interface TestResult {
  ok: boolean;
  version?: string;
  versionComment?: string;
  latencyMs?: number;
  error?: string;
}

export async function testParams(p: ConnParams): Promise<TestResult> {
  assertHostAllowed(p.host);
  const started = Date.now();
  let conn: mysql.Connection | null = null;
  try {
    conn = await mysql.createConnection({ ...poolOptions(p), connectionLimit: undefined } as mysql.ConnectionOptions);
    const [rows] = await conn.query('SELECT VERSION() AS v, @@version_comment AS c');
    const r = (rows as { v: string; c: string }[])[0];
    return { ok: true, version: r.v, versionComment: r.c, latencyMs: Date.now() - started };
  } catch (err) {
    return { ok: false, error: friendlyMysqlError(err), latencyMs: Date.now() - started };
  } finally {
    await conn?.end().catch(() => undefined);
  }
}

export interface PublicConnection {
  id: string;
  name: string;
  host: string;
  port: number;
  username: string;
  hasPassword: boolean;
  ssl: { mode: string; hasCa: boolean };
  connectTimeoutMs: number;
  createdAt: string;
  updatedAt: string;
  lastStatus?: ConnectionRecord['lastStatus'];
}

export class ConnectionService {
  private store: JsonStore<ConnectionRecord>;
  private pools = new Map<string, Pool>();

  constructor(dataDir = config.dataDir) {
    this.store = new JsonStore<ConnectionRecord>(path.join(dataDir, 'connections.json'));
  }

  toPublic(r: ConnectionRecord): PublicConnection {
    return {
      id: r.id, name: r.name, host: r.host, port: r.port, username: r.username, hasPassword: !!r.passwordEnc,
      ssl: { mode: r.ssl.mode, hasCa: !!r.ssl.ca }, connectTimeoutMs: r.connectTimeoutMs, createdAt: r.createdAt, updatedAt: r.updatedAt, lastStatus: r.lastStatus,
    };
  }

  list(): PublicConnection[] {
    return this.store.all().sort((a, b) => a.createdAt.localeCompare(b.createdAt)).map((r) => this.toPublic(r));
  }

  record(id: string): ConnectionRecord {
    const r = this.store.get(id);
    if (!r) throw new AppError(404, 'Connection not found', 'NOT_FOUND');
    return r;
  }

  params(id: string): ConnParams {
    const r = this.record(id);
    return {
      host: r.host, port: r.port, username: r.username,
      password: r.passwordEnc ? decrypt(r.passwordEnc, config.appSecret) : '',
      ssl: r.ssl, connectTimeoutMs: r.connectTimeoutMs,
    };
  }

  /** Params from user input; falls back to the stored password when editing without re-typing it. */
  paramsFromInput(input: ConnectionInput, existingId?: string): ConnParams {
    let password = input.password ?? '';
    if (input.password === undefined && existingId) password = this.params(existingId).password;
    return { host: input.host, port: input.port, username: input.username, password, ssl: input.ssl, connectTimeoutMs: input.connectTimeoutMs };
  }

  create(input: ConnectionInput): PublicConnection {
    assertHostAllowed(input.host);
    const now = new Date().toISOString();
    const rec: ConnectionRecord = {
      id: newId('c_'), name: input.name, host: input.host, port: input.port, username: input.username,
      passwordEnc: input.password ? encrypt(input.password, config.appSecret) : '', ssl: input.ssl,
      connectTimeoutMs: input.connectTimeoutMs, createdAt: now, updatedAt: now,
    };
    this.store.upsert(rec);
    return this.toPublic(rec);
  }

  async update(id: string, input: ConnectionInput): Promise<PublicConnection> {
    assertHostAllowed(input.host);
    const cur = this.record(id);
    const rec: ConnectionRecord = {
      ...cur, name: input.name, host: input.host, port: input.port, username: input.username, ssl: input.ssl,
      connectTimeoutMs: input.connectTimeoutMs, updatedAt: new Date().toISOString(),
      passwordEnc: input.password === undefined ? cur.passwordEnc : input.password ? encrypt(input.password, config.appSecret) : '',
    };
    this.store.upsert(rec);
    await this.evict(id);
    return this.toPublic(rec);
  }

  async remove(id: string): Promise<void> {
    this.record(id);
    this.store.remove(id);
    await this.evict(id);
  }

  async check(id: string): Promise<TestResult> {
    const res = await testParams(this.params(id));
    const rec = this.record(id);
    this.store.upsert({ ...rec, lastStatus: { ok: res.ok, version: res.version, error: res.error, checkedAt: new Date().toISOString() } });
    return res;
  }

  /** Cached pool (small) for interactive operations. */
  pool(id: string, database?: string): Pool {
    const key = `${id}:${database ?? ''}`;
    let p = this.pools.get(key);
    if (!p) {
      const rec = this.record(id);
      p = createPool(this.params(id), database, 4);
      p.on('connection', () => logger.debug({ conn: rec.name, database }, 'mysql connection opened'));
      this.pools.set(key, p);
    }
    return p;
  }

  async evict(id: string) {
    for (const [k, p] of this.pools) {
      if (k.startsWith(id + ':')) {
        this.pools.delete(k);
        await p.end().catch(() => undefined);
      }
    }
  }

  async closeAll() {
    await Promise.all([...this.pools.values()].map((p) => p.end().catch(() => undefined)));
    this.pools.clear();
    await this.store.flush();
  }

  /** Create the bundled connection from env on first boot. */
  bootstrap() {
    const b = config.bootstrapConnection;
    if (!b || this.store.all().some((r) => r.name === b.name && r.host === b.host)) return;
    this.create({ ...b, ssl: { mode: 'disabled' }, connectTimeoutMs: 10000 });
    logger.info({ name: b.name }, 'bootstrapped default connection');
  }
}
