import { Queue, Worker } from 'bullmq';
import IORedis from 'ioredis';
import { config } from '../config';
import { logger } from '../logger';
import type { ConnectionService } from '../services/connections';
import type { JobService } from '../services/jobs';
import { RedisControl, type ControlStore } from './control';
import { runJob } from './runner';

export const QUEUE_NAME = 'dbforge-generation';

export class JobQueue {
  readonly redis: IORedis;
  readonly queue: Queue;
  readonly control: ControlStore;
  private worker: Worker | null = null;

  constructor(private jobs: JobService, private connections: ConnectionService) {
    this.redis = new IORedis(config.redisUrl, { maxRetriesPerRequest: null, lazyConnect: false });
    this.redis.on('error', (e) => logger.warn({ err: e.message }, 'redis error'));
    this.queue = new Queue(QUEUE_NAME, { connection: this.redis });
    this.control = new RedisControl(this.redis);
  }

  startWorker() {
    this.worker = new Worker(
      QUEUE_NAME,
      async (job) => {
        await runJob(job.data.jobId as string, { jobs: this.jobs, connections: this.connections, control: this.control });
      },
      { connection: this.redis.duplicate(), concurrency: config.workerConcurrency, lockDuration: 900000, stalledInterval: 300000, maxStalledCount: 0 },
    );
    this.worker.on('failed', (job, err) => logger.error({ jobId: job?.id, err: err.message }, 'worker job failed'));
    this.worker.on('error', (err) => logger.warn({ err: err.message }, 'worker error'));
    logger.info({ concurrency: config.workerConcurrency }, 'generation worker started');
  }

  async enqueue(jobId: string) {
    await this.queue.add('generate', { jobId }, { jobId, attempts: 1, removeOnComplete: true, removeOnFail: true });
  }

  async dequeue(jobId: string) {
    const j = await this.queue.getJob(jobId);
    if (j) await j.remove().catch(() => undefined);
  }

  /** Re-enqueue jobs left unfinished by a restart (BullMQ dedupes by jobId). */
  async recover() {
    for (const j of this.jobs.list()) if (j.status === 'queued') await this.enqueue(j.id).catch(() => undefined);
  }

  async ping(): Promise<boolean> {
    try {
      const r = await Promise.race([this.redis.ping(), new Promise<string>((res) => setTimeout(() => res('TIMEOUT'), 1500))]);
      return r === 'PONG';
    } catch { return false; }
  }

  async close() {
    await this.worker?.close().catch(() => undefined);
    await this.queue.close().catch(() => undefined);
    this.redis.disconnect();
  }
}
