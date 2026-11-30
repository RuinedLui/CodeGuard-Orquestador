import { setTimeout as wait } from 'node:timers/promises';

// Process-local quota limiter. Provider quotas are shared per API project, not per process.
export class RequestGate {
  private queue: Promise<void> = Promise.resolve();
  private nextAvailableAt = 0;
  constructor(private readonly minIntervalMs: number) {}
  run<T>(operation: () => Promise<T>): Promise<T> {
    const work = this.queue.then(async () => {
      const remaining = this.nextAvailableAt - Date.now();
      if (remaining > 0) await wait(remaining);
      this.nextAvailableAt = Date.now() + this.minIntervalMs;
      return operation();
    });
    this.queue = work.then(() => undefined, () => undefined);
    return work;
  }
}
