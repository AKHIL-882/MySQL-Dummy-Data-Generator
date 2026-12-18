import { config } from '../config';
import { AppError, friendlyDbError } from '../errors';
import { logger } from '../logger';
import { createMssqlPool, testMssql } from '../engines/mssqlDriver';
import { createMysqlPool, resolveHost, testMysql } from '../engines/mysqlDriver';
import type { ConnParams, DbPool, PoolOpts } from '../engines/types';
import { JsonStore } from '../store/jsonStore';
import { defaultPort, type ConnectionInput, type ConnectionRecord, type Engine } from '../types';
import { decrypt, encrypt, newId } from '../utils/crypto';
import path from 'path';

export type { ConnParams };
export { resolveHost };

export function assertHostAllowed(host: string) {
  if (config.allowedHosts.length && !config.allowedHosts.includes(host.toLowerCase())) {
    throw new AppError(403, `Host "${host}" is not in ALLOWED_DB_HOSTS`, 'HOST_NOT_ALLOWED');
  }
}

export async function createPool(p: ConnParams, database?: string, limit = 5, extra: Omit<PoolOpts, 'database' | 'limit'> = {}): Promise<DbPool> {
  assertHostAllowed(p.host);
  const o: PoolOpts = { database, limit, ...extra };
  return p.engine === 'mssql' ? createMssqlPool(p, o) : createMysqlPool(p, o);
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
  try {
    const r = p.engine === 'mssql' ? await testMssql(p) : await testMysql(p);
    return { ok: true, version: r.version, versionComment: r.comment, latencyMs: Date.now() - started };
  } catch (err) {
    return { ok: false, error: friendlyDbError(err, p.engine), latencyMs: Date.now() - started };
  }
}

export interface PublicConnection {
  id: string;
  engine: Engine;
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
  private pools = new Map<string, Promise<DbPool>>();

  constructor(dataDir = config.dataDir) {
    this.store = new JsonStore<ConnectionRecord>(path.join(dataDir, 'connections.json'));
  }

  toPublic(r: ConnectionRecord): PublicConnection {
    return {
      id: r.id, engine: r.engine ?? 'mysql', name: r.name, host: r.host, port: r.port, username: r.username, hasPassword: !!r.passwordEnc,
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
      engine: r.engine ?? 'mysql', host: r.host, port: r.port, username: r.username,
      password: r.passwordEnc ? decrypt(r.passwordEnc, config.appSecret) : '',
      ssl: r.ssl, connectTimeoutMs: r.connectTimeoutMs,
    };
  }

  /** Params from user input; falls back to the stored password when editing without re-typing it. */
  paramsFromInput(input: ConnectionInput, existingId?: string): ConnParams {
    let password = input.password ?? '';
    if (input.password === undefined && existingId) password = this.params(existingId).password;
    return { engine: input.engine, host: input.host, port: input.port ?? defaultPort(input.engine), username: input.username, password, ssl: input.ssl, connectTimeoutMs: input.connectTimeoutMs };
  }

  create(input: ConnectionInput): PublicConnection {
    assertHostAllowed(input.host);
    const now = new Date().toISOString();
    const rec: ConnectionRecord = {
      id: newId('c_'), engine: input.engine, name: input.name, host: input.host, port: input.port ?? defaultPort(input.engine), username: input.username,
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
      ...cur, engine: input.engine, name: input.name, host: input.host, port: input.port ?? defaultPort(input.engine), username: input.username, ssl: input.ssl,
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
  pool(id: string, database?: string): Promise<DbPool> {
    const key = `${id}:${database ?? ''}`;
    let p = this.pools.get(key);
    if (!p) {
      const rec = this.record(id);
      p = createPool(this.params(id), database, 4, { onOpen: () => logger.debug({ conn: rec.name, database }, 'db connection opened') });
      p.catch(() => this.pools.delete(key)); // do not cache failed connects
      this.pools.set(key, p);
    }
    return p;
  }

  async evict(id: string) {
    for (const [k, p] of this.pools) {
      if (k.startsWith(id + ':')) {
        this.pools.delete(k);
        await p.then((x) => x.end()).catch(() => undefined);
      }
    }
  }

  async closeAll() {
    await Promise.all([...this.pools.values()].map((p) => p.then((x) => x.end()).catch(() => undefined)));
    this.pools.clear();
    await this.store.flush();
  }

  /** Create the bundled connections from env on first boot. */
  bootstrap() {
    for (const b of config.bootstrapConnections) {
      if (this.store.all().some((r) => r.name === b.name && r.host === b.host)) continue;
      this.create({ ...b, ssl: { mode: 'disabled' }, connectTimeoutMs: 10000 });
      logger.info({ name: b.name, engine: b.engine }, 'bootstrapped default connection');
    }
  }
}
