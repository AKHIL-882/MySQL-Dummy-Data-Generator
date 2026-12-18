import fs from 'fs';
import os from 'os';
import path from 'path';
import mysql from 'mysql2/promise';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildTemplate } from '../src/schema/templates';
import { ConnectionService } from '../src/services/connections';
import { JobService } from '../src/services/jobs';
import { MemoryControl } from '../src/worker/control';
import { runJob } from '../src/worker/runner';

/**
 * Runs against a real MySQL. Enable with:
 *   TEST_MYSQL_URL=mysql://root:password@127.0.0.1:3306 npm test
 */
const url = process.env.TEST_MYSQL_URL;
const d = url ? describe : describe.skip;

d('generation against MySQL', () => {
  const u = new URL(url ?? 'mysql://x@localhost');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'forge-'));
  const connections = new ConnectionService(dir);
  const jobs = new JobService(connections, dir);
  const control = new MemoryControl();
  let connId = '';
  const dbName = `forge_test_${Date.now()}`;
  let admin: mysql.Connection;

  beforeAll(async () => {
    connId = connections.create({ name: 't', host: u.hostname, port: Number(u.port || 3306), username: decodeURIComponent(u.username), password: decodeURIComponent(u.password), ssl: { mode: 'disabled' }, connectTimeoutMs: 5000 }).id;
    admin = await mysql.createConnection({ host: u.hostname, port: Number(u.port || 3306), user: decodeURIComponent(u.username), password: decodeURIComponent(u.password) });
  });
  afterAll(async () => {
    await admin?.query(`DROP DATABASE IF EXISTS \`${dbName}\``);
    await admin?.end();
    await connections.closeAll();
  });

  const input = (schema: import('../src/types').Schema) => ({
    connectionId: connId, database: dbName, schema, charset: 'utf8mb4', collation: 'utf8mb4_unicode_ci', seed: 123, batchSize: 500,
    insertConcurrency: 2, maxRetries: 2, applySchema: true, dropExisting: true,
  });

  it('creates the schema, inserts all rows and keeps referential integrity', async () => {
    const schema = buildTemplate('ecommerce', 6000);
    const job = jobs.create(input(schema));
    await runJob(job.id, { jobs, connections, control });
    expect(job.status).toBe('completed');
    expect(job.totalInserted).toBe(job.totalPlanned);
    for (const t of schema.tables) {
      const [r] = await admin.query<mysql.RowDataPacket[]>(`SELECT COUNT(*) n FROM \`${dbName}\`.\`${t.name}\``);
      expect(Number(r[0].n), t.name).toBe(t.rows);
    }
    const [orphans] = await admin.query<mysql.RowDataPacket[]>(
      `SELECT COUNT(*) n FROM \`${dbName}\`.order_items oi LEFT JOIN \`${dbName}\`.orders o ON o.id = oi.order_id WHERE o.id IS NULL`);
    expect(Number(orphans[0].n)).toBe(0);
  });

  it('can be cancelled', async () => {
    const job = jobs.create({ ...input(buildTemplate('crm', 200000)), batchSize: 200 });
    const p = runJob(job.id, { jobs, connections, control });
    await new Promise((r) => setTimeout(r, 800));
    await control.set(job.id, 'cancel');
    await p;
    expect(job.status).toBe('cancelled');
    expect(job.totalInserted).toBeLessThan(job.totalPlanned);
  });

  it('can be paused and resumed', async () => {
    const job = jobs.create({ ...input(buildTemplate('crm', 60000)), batchSize: 200 });
    const p = runJob(job.id, { jobs, connections, control });
    await new Promise((r) => setTimeout(r, 500));
    await control.set(job.id, 'pause');
    await new Promise((r) => setTimeout(r, 1200));
    expect(job.status).toBe('paused');
    const frozen = job.totalInserted;
    await new Promise((r) => setTimeout(r, 800));
    expect(job.totalInserted).toBe(frozen);
    await control.set(job.id, null);
    await p;
    expect(job.status).toBe('completed');
    expect(job.totalInserted).toBe(job.totalPlanned);
  });
});
