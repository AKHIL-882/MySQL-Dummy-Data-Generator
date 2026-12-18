export function hashString(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/** Deterministically combine parts into a 32-bit seed. */
export function seedFor(...parts: (string | number)[]): number {
  return hashString(parts.join('|'));
}

export function mulberry32(seed: number): () => number {
  let a = seed | 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export type Distribution = 'uniform' | 'normal' | 'skewed';

export class Rng {
  private next: () => number;
  constructor(seed: number) {
    this.next = mulberry32(seed);
  }
  float(): number {
    return this.next();
  }
  int(min: number, max: number): number {
    if (max <= min) return min;
    return min + Math.floor(this.next() * (max - min + 1));
  }
  pick<T>(arr: readonly T[]): T {
    return arr[Math.floor(this.next() * arr.length)];
  }
  bool(p = 0.5): boolean {
    return this.next() < p;
  }
  normal(mean: number, sd: number): number {
    const u = 1 - this.next();
    const v = this.next();
    return mean + sd * Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
  }
  /** Integer in [min,max] following the requested distribution. */
  dist(kind: Distribution | undefined, min: number, max: number): number {
    if (max <= min) return min;
    switch (kind) {
      case 'normal': {
        const v = Math.round(this.normal((min + max) / 2, (max - min) / 6));
        return Math.min(max, Math.max(min, v));
      }
      case 'skewed':
        return min + Math.floor(Math.pow(this.next(), 3) * (max - min + 1));
      default:
        return this.int(min, max);
    }
  }
}
