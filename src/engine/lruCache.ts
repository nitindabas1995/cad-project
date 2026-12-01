/**
 * Lightweight bounded Least-Recently-Used (LRU) cache backed by JavaScript Map insertion order.
 * Used server-side to cache deterministic OpenCASCADE 8.0 B-Rep builds & STEP payloads across
 * rapid envelope switches (NOMINAL <-> MMC <-> LMC) and stage transitions.
 */
export interface LruCacheStats {
  hits: number;
  misses: number;
  evictions: number;
  size: number;
  maxEntries: number;
}

export class LruCache<T> {
  private readonly maxEntries: number;
  private readonly store = new Map<string, T>();
  private hits = 0;
  private misses = 0;
  private evictions = 0;

  constructor(maxEntries = 16) {
    this.maxEntries = Math.max(1, Math.floor(maxEntries));
  }

  get(key: string): T | undefined {
    if (!this.store.has(key)) {
      this.misses++;
      return undefined;
    }
    const value = this.store.get(key) as T;
    // Promote to most-recently-used position
    this.store.delete(key);
    this.store.set(key, value);
    this.hits++;
    return value;
  }

  has(key: string): boolean {
    return this.store.has(key);
  }

  set(key: string, value: T): void {
    if (this.store.has(key)) {
      this.store.delete(key);
    } else if (this.store.size >= this.maxEntries) {
      const oldestKey = this.store.keys().next().value;
      if (oldestKey !== undefined) {
        this.store.delete(oldestKey);
        this.evictions++;
      }
    }
    this.store.set(key, value);
  }

  delete(key: string): boolean {
    return this.store.delete(key);
  }

  clear(): void {
    this.store.clear();
  }

  get size(): number {
    return this.store.size;
  }

  getStats(): LruCacheStats {
    return {
      hits: this.hits,
      misses: this.misses,
      evictions: this.evictions,
      size: this.store.size,
      maxEntries: this.maxEntries,
    };
  }
}
