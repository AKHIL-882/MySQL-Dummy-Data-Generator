import fs from 'fs';
import path from 'path';
import { insertRows, identityOff, type InsertTarget } from '../engines/insert';
import type { DbPool, DbSession } from '../engines/types';
import { config } from '../config';
import { friendlyDbError, isTransient } from '../errors';
import { logger } from '../logger';
import { databaseSql, normalizeSchema, orderTables, q as qq, schemaStatements, isInt } from '../schema/ddl';
import { estimateTable } from '../schema/estimator';
import type { IO } from '../schema/generators';
import type { ConnectionService } from '../services/connections';
import { createPool } from '../services/connections';
import { databaseSize, mssqlDropTables } from '../services/databases';
import type { JobService } from '../services/jobs';
import type { JobRecord, Table } from '../types';
import { seedFor } from '../utils/prng';
import type { ControlStore } from './control';
import { compileTable, keyCapacity, makeKeySource, pkColumn, type MessyOpts, type TableRun } from './rowgen';

class CancelledError extends Error {}
interface Batch { start: number; count: number; rows: unknown[][]; io: FileIO }
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export interface RunnerDeps {
  jobs: JobService;
  connections: ConnectionService;
  control: ControlStore;
  filesDir?: string;
}

class FileIO implements IO {
  pending: [string, Buffer][] = [];
  constructor(private root: string) {}
  write(rel: string, data: Buffer) {
    this.pending.push([path.join(this.root, rel), data]);
  }
  async flush() {
    const items = this.pending;
    this.pending = [];
    const dirs = new Set(items.map(([p]) => path.dirname(p)));
    await Promise.all([...dirs].map((d) => fs.promises.mkdir(d, { recursive: true })));
    for (let i = 0; i < items.length; i += 64) await Promise.all(items.slice(i, i + 64).map(([p, b]) => fs.promises.writeFile(p, b)));
  }
}

export async function runJob(jobId: string, deps: RunnerDeps): Promise<void> {
  const { jobs, connections, control } = deps;
  const job = jobs.get(jobId);
  if (['completed', 'failed', 'cancelled'].includes(job.status)) return;
  const log = logger.child({ job: job.id, db: job.database });
  const filesRoot = path.join(deps.filesDir ?? config.filesDir, job.database);

  let lastPublish = 0;
  const samples: [number, number][] = [];
  let lastHistory = 0;
  const publish = (force = false) => {
    const now = Date.now();
    if (!force && now - lastPublish < 400) return;
    lastPublish = now;
    job.totalInserted = job.tables.reduce((s, t) => s + t.inserted, 0);
    job.percent = job.totalPlanned ? Math.min(100, (job.totalInserted / job.totalPlanned) * 100) : 100;
    if (job.status === 'running') {
      samples.push([now, job.totalInserted]);
      while (samples.length > 1 && now - samples[0][0] > 6000) samples.shift();
      if (samples.length > 1) {
        const [t0, n0] = samples[0];
        job.rps = Math.round(((job.totalInserted - n0) / Math.max(1, now - t0)) * 1000);
      }
      const remaining = job.totalPlanned - job.totalInserted;
      job.etaSeconds = job.rps > 0 ? Math.ceil(remaining / job.rps) : null;
      if (now - lastHistory >= 1000) {
        lastHistory = now;
        job.history.push([now, job.rps]);
        if (job.history.length > 300) job.history.splice(0, job.history.length - 300);
      }
    } else {
      job.rps = 0;
      job.etaSeconds = null;
    }
    jobs.publish(job);
  };
  const addError = (table: string, message: string, attempt: number, fatal: boolean) => {
    job.errors.push({ time: new Date().toISOString(), table, message: message.slice(0, 500), attempt, fatal });
    if (job.errors.length > 200) job.errors.shift();
  };

  const gate = async () => {
    for (;;) {
      const sig = await control.get(job.id);
      if (sig === 'cancel') throw new CancelledError();
      if (sig === 'pause') {
        if (job.status !== 'paused') { job.status = 'paused'; samples.length = 0; publish(true); }
        await sleep(400);
        continue;
      }
      if (job.status === 'paused') { job.status = 'running'; samples.length = 0; publish(true); }
      return;
    }
  };

  const conn = connections.params(job.connectionId);
  const engine = conn.engine;
  const isMs = engine === 'mssql';
  const q = (id: string) => qq(id, engine);
  /** Table reference as used in DML (SQL Server tables live in the dbo schema). */
  const tref = (name: string) => (isMs ? `[dbo].${q(name)}` : q(name));
  let admin: DbPool | null = null;
  let pool: DbPool | null = null;
  let sizeTimer: NodeJS.Timeout | null = null;
  let sizeBusy = false;
  let maxPacket = 4194304;

  try {
    job.status = 'running';
    job.startedAt ??= new Date().toISOString();
    publish(true);
    admin = await createPool(conn, undefined, 2); // inside try: a failed connect marks the job failed instead of leaving it queued
    const unstructured = job.dataType === 'unstructured';
    const messy = unstructured ? job.messy : undefined;
    let schema = normalizeSchema(job.schema);
    // Messy data needs room for NULLs: relax NOT NULL on new tables (existing tables keep their own rules).
    if (unstructured && job.applySchema) schema = { tables: schema.tables.map((t) => ({ ...t, columns: t.columns.map((c) => (c.primaryKey || c.unique || c.autoIncrement || c.computed ? c : { ...c, nullable: true })) })) };
    const skipFks = !!messy && messy.orphanRate > 0;
    if (skipFks && !job.warnings.length) job.warnings.push('Unstructured data with orphan records: tables were created WITHOUT foreign key constraints.');

    if (job.applySchema) await admin.query(databaseSql(job.database, job.charset, job.collation, engine));
    // Referential integrity is guaranteed by construction (keys are computed, not looked up). MySQL skips the
    // per-row FK / unique checks during bulk loading (bulk: true); SQL Server keeps constraints on, which is
    // safe because parents are always loaded before children.
    pool = await createPool(conn, job.database, job.insertConcurrency + 2, { bulk: true });

    if (job.applySchema && job.status === 'running' && job.tables.every((t) => t.inserted === 0)) {
      const c = await pool.session();
      try {
        if (!isMs) await c.query('SET FOREIGN_KEY_CHECKS = 0');
        if (job.dropExisting) {
          if (isMs) await mssqlDropTables(c, job.database, schema.tables.map((t) => t.name));
          else for (const t of schema.tables) await c.query(`DROP TABLE IF EXISTS ${q(t.name)}`);
        }
        for (const stmt of schemaStatements(schema, job.charset, job.collation, { ifNotExists: true, noForeignKeys: skipFks, engine })) await c.query(stmt);
      } finally {
        c.release();
      }
    }

    maxPacket = isMs ? 4194304 : Number((await pool.query('SELECT @@max_allowed_packet AS m'))[0]?.m ?? 4194304);

    // ---- plan: offsets & key sources for every table
    const runs = new Map<string, TableRun>();
    const existing = new Map<string, Set<string>>();
    const colRows = isMs
      ? await pool.query("SELECT TABLE_NAME t, COLUMN_NAME c FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = 'dbo'")
      : await pool.query('SELECT TABLE_NAME t, COLUMN_NAME c FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = ?', [job.database]);
    for (const r of colRows) (existing.get(r.t) ?? existing.set(r.t, new Set()).get(r.t)!).add(r.c);
    const referenced = new Set(schema.tables.flatMap((t) => t.foreignKeys.filter((f) => f.refTable !== t.name).map((f) => f.refTable)));
    for (const t of schema.tables) {
      const have = existing.get(t.name) ?? existing.get(t.name.toLowerCase());
      if (!have) throw new Error(`Table "${t.name}" does not exist in ${job.database}. Enable "apply schema" or create it first.`);
      const missing = t.columns.filter((c) => !have.has(c.name)).map((c) => c.name);
      if (missing.length) throw new Error(`Table "${t.name}" is missing columns: ${missing.join(', ')}`);
      const pkc = pkColumn(t);
      let offset = 0;
      if (pkc && isInt(pkc.type)) {
        const r = await pool.query(`SELECT COALESCE(MAX(${q(pkc.name)}), 0) AS m FROM ${tref(t.name)}`);
        offset = Number(r[0].m);
      } else {
        const r = await pool.query(`SELECT COUNT(*) AS n FROM ${tref(t.name)}`);
        offset = Number(r[0].n);
      }
      let rows = t.rows;
      const room = Math.max(0, keyCapacity(t) - offset);
      if (rows > room) {
        rows = room;
        job.tables.find((x) => x.name === t.name)!.planned = rows;
        job.warnings.push(`Table ${t.name}: its key column is too short for more than ${room} new rows, so only ${rows} will be generated`);
      }
      if (t.rows === 0 && referenced.has(t.name) && pkc) {
        // Existing rows act as parents: sample their keys (bounded memory).
        const r = await pool.query(isMs ? `SELECT TOP 50000 ${q(pkc.name)} AS k FROM ${tref(t.name)}` : `SELECT ${q(pkc.name)} AS k FROM ${q(t.name)} LIMIT 50000`);
        const keys = r.map((x) => x.k);
        runs.set(t.name, { table: t, offset, rows: 0, keys: { count: keys.length, at: (j) => keys[j] } });
        if (!keys.length) job.warnings.push(`Table ${t.name} has no rows; foreign keys to it will be NULL`);
        continue;
      }
      runs.set(t.name, { table: t, offset, rows, keys: makeKeySource(t, job.seed, offset, rows) });
    }
    publish(true);

    sizeTimer = setInterval(() => {
      if (sizeBusy || !pool) return;
      sizeBusy = true;
      databaseSize(admin!, job.database).then((s) => { job.dbSizeBytes = s; }).catch(() => undefined).finally(() => { sizeBusy = false; });
    }, 8000);
    sizeTimer.unref?.();

    // ---- generate table by table
    for (const table of orderTables(schema)) {
      const tp = job.tables.find((t) => t.name === table.name)!;
      const run = runs.get(table.name)!;
      if (tp.status === 'done') continue;
      if (table.rows === 0) { tp.status = 'skipped'; publish(); continue; }
      await gate();
      tp.status = 'running';
      tp.startedAt ??= new Date().toISOString();
      publish(true);
      await generateTable(table, tp, run, runs, messy);
      tp.status = 'done';
      tp.finishedAt = new Date().toISOString();
      publish(true);
    }

    for (const t of schema.tables) await pool.query(isMs ? `UPDATE STATISTICS ${tref(t.name)}` : `ANALYZE TABLE ${q(t.name)}`).catch(() => undefined);
    job.dbSizeBytes = await databaseSize(admin!, job.database).catch(() => job.dbSizeBytes);
    job.status = 'completed';
    job.finishedAt = new Date().toISOString();
    job.percent = 100;
    log.info({ rows: job.totalInserted }, 'job completed');
  } catch (err) {
    if (err instanceof CancelledError) {
      job.status = 'cancelled';
      for (const t of job.tables) if (t.status === 'running' || t.status === 'pending') t.status = 'skipped';
      log.info('job cancelled');
    } else {
      job.status = 'failed';
      const msg = friendlyDbError(err, engine);
      addError(job.tables.find((t) => t.status === 'running')?.name ?? '-', msg, 0, true);
      for (const t of job.tables) if (t.status === 'running') t.status = 'failed';
      log.error({ err: msg }, 'job failed');
    }
    job.finishedAt = new Date().toISOString();
  } finally {
    if (sizeTimer) clearInterval(sizeTimer);
    job.rps = 0;
    job.etaSeconds = null;
    publish(true);
    await control.set(job.id, null).catch(() => undefined);
    await pool?.end().catch(() => undefined);
    await admin?.end().catch(() => undefined);
  }

  async function generateTable(table: Table, tp: JobRecord['tables'][number], run: TableRun, runs: Map<string, TableRun>, messy?: MessyOpts) {
    const compiled = compileTable(isMs ? { ...table, columns: table.columns.filter((c) => !c.computed) } : table, runs, job.seed, messy);
    const est = estimateTable({ ...table, rows: 1 });
    // keep each INSERT well below max_allowed_packet (SQL text is larger than raw bytes)
    const rowCap = Math.max(10, Math.floor((maxPacket * 0.4) / Math.max(64, est.rowBytes * 2)));
    const batchSize = Math.min(job.batchSize, rowCap);
    const target: InsertTarget = {
      name: table.name,
      columns: compiled.columns,
      identity: isMs && table.columns.some((c) => c.autoIncrement && compiled.columns.includes(c.name)),
      pk: table.columns.filter((c) => c.primaryKey).map((c) => c.name),
    };
    let resumed = tp.inserted > 0;
    const hasFiles = table.columns.some((c) => c.type.includes('BLOB') && c.storage === 'filesystem');

    while (tp.inserted < run.rows) {
      await gate();
      const group: Batch[] = [];
      for (let k = 0; k < job.insertConcurrency; k++) {
        const start = tp.inserted + k * batchSize;
        if (start >= run.rows) break;
        const count = Math.min(batchSize, run.rows - start);
        const io = new FileIO(filesRoot);
        const rows = compiled.make(start, count, seedFor(job.seed, table.name, Math.floor(start / batchSize)), io);
        group.push({ start, count, rows, io });
      }
      await Promise.all(group.map((b) => insertWithRetry(b, resumed)));
      resumed = false;
      tp.inserted += group.reduce((s, b) => s + b.count, 0);
      publish();
    }

    async function insertWithRetry(b: Batch, ignore: boolean) {
      for (let attempt = 0; ; attempt++) {
        let c: DbSession | null = null;
        try {
          if (hasFiles) await b.io.flush();
          c = await pool!.session();
          await c.begin();
          await insertRows(c, engine, target, b.rows, ignore);
          await c.commit();
          return;
        } catch (err) {
          if (c) {
            if (target.identity) await c.query(identityOff(target)).catch(() => undefined); // SET options are not rolled back
            await c.rollback().catch(() => undefined);
          }
          const msg = friendlyDbError(err, engine);
          tp.errors++;
          const retry = isTransient(err) && attempt < job.maxRetries;
          addError(table.name, msg, attempt + 1, !retry);
          if (!retry) throw err;
          tp.retries++;
          job.retries++;
          publish(true);
          await sleep(Math.min(8000, 400 * 2 ** attempt));
          await gate();
        } finally {
          c?.release();
        }
      }
    }
  }
}
