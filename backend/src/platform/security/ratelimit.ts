/** Allows at most `max` things per key in any `windowMs`. In memory: it resets with a restart, which is fine for slowing abuse. */
export class RateLimiter {
  private readonly hits = new Map<string, number[]>();

  constructor(private readonly max: number, private readonly windowMs: number) {}

  /** True if this one is within the limit (and counts it); false if the key has had too many. */
  allow(key: string, now = Date.now()): boolean {
    const recent = (this.hits.get(key) ?? []).filter((at) => now - at < this.windowMs);
    if (recent.length >= this.max) {
      this.hits.set(key, recent);
      return false;
    }
    recent.push(now);
    this.hits.set(key, recent);
    if (this.hits.size > 5000) for (const [name, times] of this.hits) if (times.every((at) => now - at >= this.windowMs)) this.hits.delete(name);
    return true;
  }
}
