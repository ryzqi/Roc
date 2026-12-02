export class AbortableSemaphore {
  private active = 0;
  private readonly waiters: Array<{
    reject: (error: Error) => void;
    resolve: (release: () => void) => void;
    signal: AbortSignal;
    onAbort: () => void;
    priority: 'user' | 'background';
    yielded: boolean;
  }> = [];

  constructor(private limit: number, private readonly abortCode: string) {}

  get queued(): number {return this.waiters.length;}

  setLimit(limit: number): void {
    if (!Number.isSafeInteger(limit) || limit < 1) throw new Error('semaphore_limit_invalid');
    this.limit = limit;
    this.drain();
  }

  acquire(signal: AbortSignal, priority: 'user' | 'background' = 'user'): Promise<() => void> {
    signal.throwIfAborted();
    if (this.active < this.limit) {
      this.active += 1;
      return Promise.resolve(this.createRelease());
    }
    return new Promise((resolve, reject) => {
      const waiter = {
        reject,
        resolve,
        signal,
        priority,
        yielded: false,
        onAbort: () => {
          const index = this.waiters.indexOf(waiter);
          if (index >= 0) this.waiters.splice(index, 1);
          reject(new Error(this.abortCode, { cause: signal.reason }));
        }
      };
      this.waiters.push(waiter);
      signal.addEventListener('abort', waiter.onAbort, { once: true });
    });
  }

  private createRelease(): () => void {
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.active -= 1;
      this.drain();
    };
  }

  private drain(): void {
    while (this.active < this.limit && this.waiters.length > 0) {
      const oldest = this.waiters[0];
      // A waiting background request can yield to one foreground request.
      const foreground = oldest.priority === 'background' && !oldest.yielded
        ? this.waiters.findIndex(waiter => waiter.priority === 'user') : -1;
      if (foreground >= 0) oldest.yielded = true;
      const [waiter] = this.waiters.splice(Math.max(0, foreground), 1);
      waiter.signal.removeEventListener('abort', waiter.onAbort);
      if (waiter.signal.aborted) {
        waiter.reject(new Error(this.abortCode, { cause: waiter.signal.reason }));
        continue;
      }
      this.active += 1;
      waiter.resolve(this.createRelease());
    }
  }
}
