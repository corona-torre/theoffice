/**
 * Serializes async operations per key.
 * Ensures that for a given key, only one operation runs at a time.
 * Subsequent operations queue up and execute after the current one finishes.
 *
 * Inspired by OpenClaw's SessionActorQueue pattern.
 *
 * Usage:
 *   const queue = new KeyedAsyncQueue();
 *   await queue.run('agent-backend', () => agent.run(task));
 */
export class KeyedAsyncQueue {
    // Maps key → the Promise<void> that resolves when that key's current op finishes
    private tails = new Map<string, Promise<void>>();
    // Maps key → pending op count (for observability)
    private pendingCounts = new Map<string, number>();

    /**
     * Enqueue op under key. Waits for any currently-running op under the same
     * key before starting. Returns the op's result (or re-throws its error).
     */
    async run<T>(key: string, op: () => Promise<T>): Promise<T> {
        const prev = this.tails.get(key) ?? Promise.resolve();

        // Gate: resolved when THIS op finishes — becomes the new tail for key
        let resolveGate!: () => void;
        const gate = new Promise<void>(r => { resolveGate = r; });
        this.tails.set(key, gate);
        this.pendingCounts.set(key, (this.pendingCounts.get(key) ?? 0) + 1);

        try {
            await prev;     // wait for the previous op to finish
            return await op();
        } finally {
            resolveGate();  // unblock any ops queued after us
            const remaining = (this.pendingCounts.get(key) ?? 1) - 1;
            if (remaining <= 0) {
                this.pendingCounts.delete(key);
                // Only clean up the tail ref if we're still the tail
                if (this.tails.get(key) === gate) {
                    this.tails.delete(key);
                }
            } else {
                this.pendingCounts.set(key, remaining);
            }
        }
    }

    /** True if there is at least one pending or running op for this key. */
    isActive(key: string): boolean {
        return this.tails.has(key);
    }

    /** Number of keys currently active (running or queued). */
    get activeKeys(): number {
        return this.tails.size;
    }

    /** Returns pending counts per key (for monitoring). */
    getStats(): Record<string, number> {
        return Object.fromEntries(this.pendingCounts);
    }
}
