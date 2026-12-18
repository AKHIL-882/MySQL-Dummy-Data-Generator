import { NextFunction, Request, RequestHandler, Response, Router } from 'express';
import { z } from 'zod';
import { AppError } from '../errors';
import { capRelationshipRows, generateAutoSchema, scaleRows } from '../schema/builder';
import { databaseSql, fullScript, normalizeSchema, validateSchema } from '../schema/ddl';
import { estimateSchema } from '../schema/estimator';
import { generatorMeta } from '../schema/generators';
import { importSql } from '../schema/sqlImport';
import { buildTemplate, listTemplates } from '../schema/templates';
import { testParams, type ConnectionService } from '../services/connections';
import * as dbs from '../services/databases';
import { lite, type JobService } from '../services/jobs';
import { COLUMN_TYPES, ENGINES, connectionInputSchema, jobInputSchema, schemaSchema } from '../types';
import type { JobQueue } from '../worker/queue';

const wrap = (fn: (req: Request, res: Response) => Promise<unknown> | unknown): RequestHandler => (req, res, next: NextFunction) => {
  Promise.resolve(fn(req, res)).catch(next);
};

const charsetZ = z.string().regex(/^[A-Za-z0-9_]*$/).default('utf8mb4');
const collationZ = z.string().regex(/^[A-Za-z0-9_]+$/).default('utf8mb4_unicode_ci');
const engineZ = z.enum(ENGINES).default('mysql');
const dbNameZ = z.string().regex(/^[A-Za-z0-9_$]{1,64}$/, 'Invalid database name');

export interface Deps {
  connections: ConnectionService;
  jobs: JobService;
  queue: JobQueue;
}

export function createApiRouter({ connections, jobs, queue }: Deps): Router {
  const r = Router();

  // ---------------------------------------------------------------- meta
  r.get('/meta', (_req, res) => {
    res.json({ generators: generatorMeta(), columnTypes: COLUMN_TYPES, templates: listTemplates(), engines: ENGINES });
  });

  // ---------------------------------------------------------------- connections
  r.get('/connections', (_req, res) => res.json(connections.list()));

  r.post('/connections/test', wrap(async (req, res) => {
    const body = connectionInputSchema.extend({ id: z.string().optional() }).parse(req.body);
    res.json(await testParams(connections.paramsFromInput(body, body.id)));
  }));

  r.post('/connections', wrap(async (req, res) => {
    const input = connectionInputSchema.parse(req.body);
    const created = connections.create(input);
    await connections.check(created.id).catch(() => undefined);
    res.status(201).json(connections.list().find((c) => c.id === created.id));
  }));

  r.put('/connections/:id', wrap(async (req, res) => {
    const input = connectionInputSchema.parse(req.body);
    await connections.update(req.params.id, input);
    await connections.check(req.params.id).catch(() => undefined);
    res.json(connections.list().find((c) => c.id === req.params.id));
  }));

  r.delete('/connections/:id', wrap(async (req, res) => {
    await connections.remove(req.params.id);
    res.status(204).end();
  }));

  r.post('/connections/:id/test', wrap(async (req, res) => {
    res.json(await connections.check(req.params.id));
  }));

  // ---------------------------------------------------------------- databases
  const pool = (req: Request, db?: string) => connections.pool(req.params.id, db);
  const engineOf = (req: Request) => connections.record(req.params.id).engine ?? 'mysql';

  r.get('/connections/:id/databases', wrap(async (req, res) => res.json(await dbs.listDatabases(await pool(req)))));
  r.get('/connections/:id/collations', wrap(async (req, res) => res.json(await dbs.listCollations(await pool(req)))));

  r.get('/connections/:id/databases/check', wrap(async (req, res) => {
    const name = dbNameZ.parse(req.query.name);
    const exists = await dbs.databaseExists(await pool(req), name);
    res.json({ name, exists, system: dbs.isSystemDb(engineOf(req), name) });
  }));

  r.post('/connections/:id/databases', wrap(async (req, res) => {
    const b = z.object({ name: dbNameZ, charset: charsetZ, collation: collationZ }).parse(req.body);
    await dbs.createDatabase(await pool(req), b.name, b.charset, b.collation);
    res.status(201).json({ name: b.name, created: true });
  }));

  r.delete('/connections/:id/databases/:db', wrap(async (req, res) => {
    await dbs.dropDatabase(await pool(req), req.params.db);
    res.status(204).end();
  }));

  r.get('/connections/:id/databases/:db/tables', wrap(async (req, res) => {
    dbs.assertIdent(req.params.db);
    res.json(await dbs.listTables(await pool(req), req.params.db));
  }));

  r.get('/connections/:id/databases/:db/size', wrap(async (req, res) => {
    dbs.assertIdent(req.params.db);
    res.json({ bytes: await dbs.databaseSize(await pool(req), req.params.db) });
  }));

  r.get('/connections/:id/databases/:db/tables/:table/preview', wrap(async (req, res) => {
    const q = z.object({ limit: z.coerce.number().default(50), offset: z.coerce.number().default(0) }).parse(req.query);
    res.json(await dbs.previewTable(await pool(req), req.params.db, req.params.table, q.limit, q.offset));
  }));

  r.post('/connections/:id/databases/:db/cleanup', wrap(async (req, res) => {
    const b = z.object({ mode: z.enum(['truncate', 'drop']), tables: z.array(z.string()).optional() }).parse(req.body);
    res.json({ affected: await dbs.cleanupTables(await pool(req), req.params.db, b.mode, b.tables) });
  }));

  r.get('/connections/:id/databases/:db/schema', wrap(async (req, res) => {
    res.json(await dbs.introspectSchema(await pool(req), req.params.db));
  }));

  r.get('/connections/:id/databases/:db/export', wrap(async (req, res) => {
    dbs.assertIdent(req.params.db);
    const q = z.object({ data: z.enum(['0', '1']).default('1'), maxRows: z.coerce.number().int().min(0).optional() }).parse(req.query);
    res.setHeader('Content-Type', 'application/sql; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${req.params.db}.sql"`);
    try {
      await dbs.exportDump(await pool(req), req.params.db, res, { data: q.data === '1', maxRowsPerTable: q.maxRows || undefined });
      res.end();
    } catch (err) {
      if (!res.headersSent) throw err;
      res.destroy(err as Error);
    }
  }));

  // ---------------------------------------------------------------- schema tooling
  r.get('/templates', (_req, res) => res.json(listTemplates()));
  r.get('/templates/:id', wrap(async (req, res) => {
    const records = req.query.records ? z.coerce.number().int().min(1).max(5_000_000_000).parse(req.query.records) : undefined;
    try { res.json(buildTemplate(req.params.id, records)); } catch (e) { throw new AppError(404, (e as Error).message); }
  }));

  r.post('/schema/auto', wrap(async (req, res) => {
    const b = z.object({
      tables: z.number().int().min(1).max(500), totalRecords: z.number().int().min(1).max(5_000_000_000),
      seed: z.number().int().optional(), includeJson: z.boolean().default(false), includeBlob: z.boolean().default(false),
      blobStorage: z.enum(['database', 'filesystem']).default('database'), blobSizeMin: z.number().int().min(1).optional(), blobSizeMax: z.number().int().min(1).optional(),
    }).parse(req.body);
    res.json(generateAutoSchema(b));
  }));

  r.post('/schema/import-sql', wrap(async (req, res) => {
    const b = z.object({ sql: z.string().min(10).max(5_000_000), defaultRows: z.number().int().min(0).default(1000) }).parse(req.body);
    try { res.json(importSql(b.sql, b.defaultRows)); } catch (e) { throw new AppError(400, (e as Error).message, 'IMPORT_FAILED'); }
  }));

  r.post('/schema/scale', wrap(async (req, res) => {
    const b = z.object({ schema: schemaSchema, totalRecords: z.number().int().min(1).max(5_000_000_000) }).parse(req.body);
    res.json(scaleRows(b.schema, b.totalRecords));
  }));

  r.post('/schema/cap', wrap(async (req, res) => res.json(capRelationshipRows(schemaSchema.parse(req.body.schema)))));

  r.post('/schema/validate', wrap(async (req, res) => {
    const schema = schemaSchema.parse(req.body.schema);
    res.json({ errors: validateSchema(schema, engineZ.parse(req.body.engine)) });
  }));

  r.post('/schema/sql', wrap(async (req, res) => {
    const b = z.object({ schema: schemaSchema, database: dbNameZ.default('my_database'), charset: charsetZ, collation: collationZ, engine: engineZ }).parse(req.body);
    res.json({ sql: fullScript(b.database, b.schema, b.charset, b.collation, b.engine), errors: validateSchema(b.schema, b.engine) });
  }));

  r.post('/sql/database', wrap(async (req, res) => {
    const b = z.object({ name: dbNameZ, charset: charsetZ, collation: collationZ, engine: engineZ }).parse(req.body);
    res.json({ sql: databaseSql(b.name, b.charset, b.collation, b.engine) });
  }));

  r.post('/schema/estimate', wrap(async (req, res) => {
    res.json(estimateSchema(normalizeSchema(schemaSchema.parse(req.body.schema))));
  }));

  // ---------------------------------------------------------------- jobs
  r.get('/jobs', (_req, res) => res.json(jobs.list().map(lite)));
  r.get('/jobs/:id', wrap(async (req, res) => res.json(jobs.get(req.params.id))));

  r.post('/jobs', wrap(async (req, res) => {
    const input = jobInputSchema.parse(req.body);
    const job = jobs.create(input);
    await queue.enqueue(job.id);
    res.status(201).json(lite(job));
  }));

  r.post('/jobs/:id/rerun', wrap(async (req, res) => {
    const old = jobs.get(req.params.id);
    const job = jobs.create({
      connectionId: old.connectionId, database: old.database, schema: old.schema, charset: old.charset, collation: old.collation,
      seed: old.seed, dataType: old.dataType ?? 'structured', messy: old.messy ?? { nullRate: 0.15, orphanRate: 0.05, dirtyRate: 0.05 }, batchSize: old.batchSize, insertConcurrency: old.insertConcurrency, maxRetries: old.maxRetries, applySchema: false, dropExisting: false,
    });
    await queue.enqueue(job.id);
    res.status(201).json(lite(job));
  }));

  r.post('/jobs/:id/pause', wrap(async (req, res) => {
    const j = jobs.get(req.params.id);
    if (!['running', 'queued'].includes(j.status)) throw new AppError(409, `Cannot pause a ${j.status} job`);
    await queue.control.set(j.id, 'pause');
    if (j.status === 'running') { j.status = 'paused'; j.rps = 0; jobs.publish(j); }
    res.json(lite(j));
  }));

  r.post('/jobs/:id/resume', wrap(async (req, res) => {
    const j = jobs.get(req.params.id);
    if (!['paused', 'queued'].includes(j.status)) throw new AppError(409, `Cannot resume a ${j.status} job`);
    await queue.control.set(j.id, null);
    res.json(lite(j));
  }));

  r.post('/jobs/:id/cancel', wrap(async (req, res) => {
    const j = jobs.get(req.params.id);
    if (!['running', 'paused', 'queued'].includes(j.status)) throw new AppError(409, `Cannot cancel a ${j.status} job`);
    if (j.status === 'queued' && !j.startedAt) {
      await queue.dequeue(j.id);
      j.status = 'cancelled';
      j.finishedAt = new Date().toISOString();
      for (const t of j.tables) t.status = 'skipped';
      jobs.publish(j);
    } else await queue.control.set(j.id, 'cancel');
    res.json(lite(j));
  }));

  r.delete('/jobs/:id', wrap(async (req, res) => {
    jobs.remove(req.params.id);
    res.status(204).end();
  }));

  r.get('/stats', (_req, res) => {
    const all = jobs.list();
    res.json({
      connections: connections.list().length,
      jobs: all.length,
      active: all.filter((j) => ['running', 'paused', 'queued'].includes(j.status)).length,
      completed: all.filter((j) => j.status === 'completed').length,
      failed: all.filter((j) => j.status === 'failed').length,
      totalRowsInserted: all.reduce((s, j) => s + j.totalInserted, 0),
    });
  });

  return r;
}
