'use strict';
/**
 * Per-session resource guards: token-bucket rate limiting + a bounded work
 * queue. One noisy number must not starve the others or grow memory without
 * bound: when the queue is full, new work is dropped and counted (never
 * queued forever), and the drop counter is visible in session status.
 */
class TokenBucket {
    constructor({ perMinute = 30, burst = 10, now = () => Date.now() } = {}) {
        this.capacity = burst;
        this.refillPerMs = perMinute / 60000;
        this.tokens = burst;
        this.now = now;
        this.lastRefill = now();
    }
    _refill() {
        const t = this.now();
        const elapsed = Math.max(0, t - this.lastRefill);
        this.lastRefill = t;
        this.tokens = Math.min(this.capacity, this.tokens + elapsed * this.refillPerMs);
    }
    tryAcquire(cost = 1) {
        this._refill();
        if (this.tokens >= cost) { this.tokens -= cost; return true; }
        return false;
    }
    /** Milliseconds until `cost` tokens are available (0 if already). */
    waitMs(cost = 1) {
        this._refill();
        if (this.tokens >= cost) return 0;
        return Math.ceil((cost - this.tokens) / this.refillPerMs);
    }
}

class BoundedQueue {
    constructor({ maxQueue = 100, concurrency = 4 } = {}) {
        this.maxQueue = maxQueue;
        this.concurrency = concurrency;
        this.pending = [];
        this.running = 0;
        this.processed = 0;
        this.dropped = 0;
        this.failed = 0;
        this._drainWaiters = [];
    }
    get depth() { return this.pending.length; }
    /** Enqueue fn; resolves with fn's result, or {dropped:true} when full. */
    enqueue(fn) {
        if (this.pending.length >= this.maxQueue) {
            this.dropped += 1;
            return Promise.resolve({ dropped: true });
        }
        return new Promise((resolve) => {
            this.pending.push({ fn, resolve });
            this._pump();
        });
    }
    _pump() {
        while (this.running < this.concurrency && this.pending.length > 0) {
            const { fn, resolve } = this.pending.shift();
            this.running += 1;
            Promise.resolve()
                .then(fn)
                .then((v) => { this.processed += 1; resolve(v); })
                .catch((err) => { this.failed += 1; resolve({ error: err }); })
                .finally(() => {
                    this.running -= 1;
                    this._pump();
                    if (this.running === 0 && this.pending.length === 0) {
                        for (const wake of this._drainWaiters.splice(0)) wake();
                    }
                });
        }
    }
    /** Wait for queued+running work to finish (bounded by timeoutMs). */
    async drain(timeoutMs = 5000) {
        if (this.running === 0 && this.pending.length === 0) return true;
        return Promise.race([
            new Promise((res) => this._drainWaiters.push(() => res(true))),
            new Promise((res) => { const t = setTimeout(() => res(false), timeoutMs); t.unref?.(); })
        ]);
    }
    stats() {
        return {
            depth: this.depth, running: this.running,
            processed: this.processed, dropped: this.dropped, failed: this.failed,
            maxQueue: this.maxQueue, concurrency: this.concurrency
        };
    }
}

module.exports = { TokenBucket, BoundedQueue };
