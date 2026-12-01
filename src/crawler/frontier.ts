import type { DiscoverySource } from './types.js';

export interface QueueItem {
  /** Normalized URL. */
  url: string;
  depth: number;
  source: DiscoverySource;
  foundOn?: string;
}

/**
 * Bounded FIFO queue with O(1) dequeue and set-based deduplication.
 *
 * - every URL is considered once (`seen`), whether it was queued or rejected;
 * - at most `capacity` URLs are ever queued (bounds memory and navigations);
 * - at most `maxQueryVariants` distinct query strings are queued per origin + path.
 */
export class Frontier {
  readonly #items: Array<QueueItem | undefined> = [];
  #head = 0;
  #queued = 0;
  readonly #seen = new Set<string>();
  readonly #queryVariants = new Map<string, number>();

  constructor(
    readonly capacity: number,
    readonly maxQueryVariants: number
  ) {}

  get size(): number {
    return this.#items.length - this.#head;
  }

  get queued(): number {
    return this.#queued;
  }

  get seenCount(): number {
    return this.#seen.size;
  }

  hasSeen(url: string): boolean {
    return this.#seen.has(url);
  }

  /** Marks a URL as considered so it is never queued (returns false if it already was). */
  markSeen(url: string): boolean {
    if (this.#seen.has(url)) return false;
    this.#seen.add(url);
    return true;
  }

  /** Queues an item already marked as seen. Returns the rejection reason, if any. */
  enqueue(item: QueueItem, parsed: URL): 'query-limit' | 'queue-limit' | undefined {
    if (parsed.search) {
      const key = parsed.origin + parsed.pathname;
      const count = this.#queryVariants.get(key) ?? 0;
      if (count >= this.maxQueryVariants) return 'query-limit';
      this.#queryVariants.set(key, count + 1);
    }
    if (this.#queued >= this.capacity) return 'queue-limit';
    this.#items.push(item);
    this.#queued++;
    return undefined;
  }

  next(): QueueItem | undefined {
    if (this.#head >= this.#items.length) return undefined;
    const item = this.#items[this.#head];
    this.#items[this.#head++] = undefined;
    return item;
  }
}
