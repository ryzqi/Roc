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

/** Keeps ownership across a deadline and retries only a rejected cleanup. */
export class ShutdownTask {
  private pending: Promise<void> | null = null;
  private complete = false;

  isComplete(): boolean { return this.complete; }

  run(action: () => void | Promise<void>): Promise<void> {
    if (this.complete) return Promise.resolve();
    if (this.pending === null) {
      this.pending = Promise.resolve().then(action).then(() => {
        this.complete = true;
        this.pending = null;
      }, error => {
        // The action has settled, even when it reported a cleanup failure. Do
        // not invoke a plugin shutdown hook twice after its work may have run;
        // the caller still receives the error for aggregation.
        this.complete = true;
        this.pending = null;
        throw error;
      });
    }
    return this.pending;
  }
}
