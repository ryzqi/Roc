export class AbortableSemaphore {
  private active = 0;
  private readonly waiters: Array<{
    reject: (error: Error) => void;
    resolve: (release: () => void) => void;
    signal: AbortSignal;
    onAbort: () => void;
  }> = [];

  constructor(private readonly limit: number, private readonly abortCode: string) {}

  acquire(signal: AbortSignal): Promise<() => void> {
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
      const waiter = this.waiters.shift();
      if (waiter === undefined) return;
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
