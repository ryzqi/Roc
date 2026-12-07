export const defaultShutdownTimeoutMs = 10_000;

/** A single budget for a cleanup pass; expiry does not prove that its work stopped. */
export class ShutdownDeadline {
  private readonly expiresAt: number;

  constructor(timeoutMs = defaultShutdownTimeoutMs) {
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) throw new Error('shutdown_timeout_invalid');
    this.expiresAt = performance.now() + timeoutMs;
  }

  async wait<T>(operation: Promise<T>, resource: string): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        reject(Object.assign(new Error(`shutdown_deadline_exceeded:${resource}`), {
          code: 'shutdown_deadline_exceeded', resource
        }));
      }, Math.max(0, this.expiresAt - performance.now()));
    });
    try {
      // Promise.race observes a late rejection even after the deadline wins.
      return await Promise.race([operation, timeout]);
    } finally {
      clearTimeout(timer);
    }
  }
}

/** A deadline does not abandon work. Retry only cleanup operations explicitly safe to repeat. */
export class ShutdownTask {
  private pending: Promise<void> | null = null;
  private complete = false;

  constructor(private readonly policy: {retryAfterFailure?: boolean} = {}) {}

  isComplete(): boolean { return this.complete; }

  run(action: () => void | Promise<void>): Promise<void> {
    if (this.complete) return Promise.resolve();
    if (this.pending === null) {
      this.pending = Promise.resolve().then(action).then(() => {
        this.complete = true;
        this.pending = null;
      }, error => {
        // Plugin hooks may not be replayable. Resource owners with idempotent
        // teardown keep ownership and retry after a rejected attempt.
        this.complete = !this.policy.retryAfterFailure;
        this.pending = null;
        throw error;
      });
    }
    return this.pending;
  }
}
