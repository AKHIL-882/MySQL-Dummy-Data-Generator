import { EventEmitter } from 'events';
import path from 'path';
import { config } from '../config';
import { AppError } from '../errors';
import { estimateSchema } from '../schema/estimator';
import { DEFAULT_COLLATION, DEFAULT_CHARSET } from '../engines/dialect';
import { normalizeSchema, validateSchema } from '../schema/ddl';
import { JsonStore } from '../store/jsonStore';
import type { JobInput, JobRecord } from '../types';
import { newId } from '../utils/crypto';
import type { ConnectionService } from './connections';

export type JobLite = Omit<JobRecord, 'schema'>;

export function lite(j: JobRecord): JobLite {
  const { schema: _s, ...rest } = j;
  return rest;
}

export class JobService extends EventEmitter {
  private store: JsonStore<JobRecord>;

  constructor(private connections: ConnectionService, dataDir = config.dataDir) {
    super();
    this.store = new JsonStore<JobRecord>(path.join(dataDir, 'jobs.json'));
    // Jobs that were running when the process died are re-queued by BullMQ's stalled-job recovery;
    // anything not finished is shown as queued until a worker picks it up again.
    for (const j of this.store.all()) if (j.status === 'running' || j.status === 'paused') j.status = 'queued';
  }

  list(): JobRecord[] {
    return this.store.all().sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }
  get(id: string): JobRecord {
    const j = this.store.get(id);
    if (!j) throw new AppError(404, 'Job not found', 'NOT_FOUND');
    return j;
  }
  /** Persist (debounced) and broadcast. */
  publish(job: JobRecord) {
    this.store.upsert(job);
    this.emit('update', job);
  }
  remove(id: string) {
    const j = this.get(id);
    if (['queued', 'running', 'paused'].includes(j.status)) throw new AppError(409, 'Cancel the job before deleting it', 'JOB_ACTIVE');
    this.store.remove(id);
    this.emit('removed', id);
  }
  flush() {
    return this.store.flush();
  }

  create(input: JobInput): JobRecord {
    const conn = this.connections.record(input.connectionId);
    const schema = normalizeSchema(input.schema);
    const engine = conn.engine ?? 'mysql';
    const errs = validateSchema(schema, engine);
    if (errs.length) throw new AppError(400, 'Schema is invalid', 'INVALID_SCHEMA', errs);
    const est = estimateSchema(schema);
    const seed = input.seed ?? Math.floor(Math.random() * 4294967295);
    const job: JobRecord = {
      id: newId('j_'),
      engine,
      connectionId: conn.id,
      connectionName: conn.name,
      database: input.database,
      status: 'queued',
      createdAt: new Date().toISOString(),
      seed,
      batchSize: input.batchSize,
      insertConcurrency: input.insertConcurrency,
      maxRetries: input.maxRetries,
      applySchema: input.applySchema,
      dropExisting: input.dropExisting,
      // MySQL charset/collation values mean nothing to SQL Server (and vice versa): fall back to the engine's default
      charset: engine === 'mssql' ? '' : input.charset || DEFAULT_CHARSET.mysql,
      collation: engine === 'mssql' ? (/^utf8|^latin1_|^ascii_/i.test(input.collation) ? DEFAULT_COLLATION.mssql : input.collation) : input.collation,
      dataType: input.dataType,
      messy: input.messy,
      schema,
      tables: schema.tables.map((t) => ({ name: t.name, planned: t.rows, inserted: 0, status: 'pending', retries: 0, errors: 0 })),
      totalPlanned: est.totalRows,
      totalInserted: 0,
      percent: 0,
      rps: 0,
      etaSeconds: null,
      dbSizeBytes: null,
      estimatedBytes: est.totalBytes,
      retries: 0,
      errors: [],
      warnings: [],
      history: [],
    };
    this.publish(job);
    return job;
  }
}
