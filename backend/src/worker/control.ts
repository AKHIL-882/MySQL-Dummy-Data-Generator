import type { Redis } from 'ioredis';

export type ControlSignal = 'pause' | 'cancel' | null;

export interface ControlStore {
  get(jobId: string): Promise<ControlSignal>;
  set(jobId: string, signal: ControlSignal): Promise<void>;
}

export class MemoryControl implements ControlStore {
  private m = new Map<string, ControlSignal>();
  async get(id: string) { return this.m.get(id) ?? null; }
  async set(id: string, s: ControlSignal) { if (s) this.m.set(id, s); else this.m.delete(id); }
}

/** Pause / cancel flags live in Redis so any worker process sees them. */
export class RedisControl implements ControlStore {
  constructor(private redis: Redis) {}
  private key(id: string) { return `forge:ctl:${id}`; }
  async get(id: string): Promise<ControlSignal> {
    const v = await this.redis.get(this.key(id));
    return v === 'pause' || v === 'cancel' ? v : null;
  }
  async set(id: string, s: ControlSignal) {
    if (s) await this.redis.set(this.key(id), s, 'EX', 7 * 86400);
    else await this.redis.del(this.key(id));
  }
}
