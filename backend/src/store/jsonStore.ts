import fs from 'fs';
import path from 'path';

/**
 * Tiny durable collection persisted as one JSON file.
 * Writes are debounced and atomic (tmp file + rename).
 */
export class JsonStore<T extends { id: string }> {
  private items = new Map<string, T>();
  private timer: NodeJS.Timeout | null = null;
  private writing: Promise<void> = Promise.resolve();

  constructor(private file: string) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    if (fs.existsSync(file)) {
      try {
        const arr = JSON.parse(fs.readFileSync(file, 'utf8')) as T[];
        for (const it of arr) this.items.set(it.id, it);
      } catch {
        fs.copyFileSync(file, `${file}.corrupt-${Date.now()}`);
      }
    }
  }

  all(): T[] {
    return [...this.items.values()];
  }
  get(id: string): T | undefined {
    return this.items.get(id);
  }
  upsert(item: T): T {
    this.items.set(item.id, item);
    this.schedule();
    return item;
  }
  remove(id: string): boolean {
    const ok = this.items.delete(id);
    if (ok) this.schedule();
    return ok;
  }

  private schedule() {
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.flush();
    }, 250);
    this.timer.unref?.();
  }

  flush(): Promise<void> {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    const json = JSON.stringify(this.all());
    this.writing = this.writing.then(async () => {
      const tmp = `${this.file}.tmp`;
      await fs.promises.writeFile(tmp, json, 'utf8');
      await fs.promises.rename(tmp, this.file);
    });
    return this.writing;
  }
}
