// In-memory sliding-window counters for the sign-in, submission and upload limits.
// Old entries are pruned every 10 minutes, so the maps never grow without bound.

export class SlidingWindow {
  private readonly hits = new Map<string, number[]>();

  constructor(private readonly windowMs: number) {
    setInterval(() => this.prune(), 600_000).unref();
  }

  private recent(key: string, now = Date.now()): number[] {
    const list = (this.hits.get(key) ?? []).filter((t) => now - t < this.windowMs);
    if (list.length) this.hits.set(key, list);
    else this.hits.delete(key);
    return list;
  }

  /** How many times this key was counted within the window. */
  count(key: string): number {
    return this.recent(key).length;
  }

  /** Count one more for this key. Returns the new count within the window. */
  hit(key: string): number {
    const now = Date.now();
    const list = this.recent(key, now);
    list.push(now);
    this.hits.set(key, list);
    return list.length;
  }

  /** Count one more only if the key is still under the limit. False (nothing counted) once the limit is reached. */
  take(key: string, limit: number): boolean {
    if (this.count(key) >= limit) return false;
    this.hit(key);
    return true;
  }

  reset(key: string): void {
    this.hits.delete(key);
  }

  prune(): void {
    const now = Date.now();
    for (const [k, list] of this.hits) if (!list.some((t) => now - t < this.windowMs)) this.hits.delete(k);
  }
}
