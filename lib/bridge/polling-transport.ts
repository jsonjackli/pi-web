import type { BridgeWorkerTransport } from "./worker-registry";

interface PollWaiter {
  resolve: (messages: string[]) => void;
  timer: ReturnType<typeof setTimeout>;
}

export class BridgePollingTransport implements BridgeWorkerTransport {
  private readonly queue: string[] = [];
  private readonly waiters: PollWaiter[] = [];
  private closed = false;

  send(message: string): void {
    if (this.closed) throw new Error("Polling transport is closed");

    const waiter = this.waiters.shift();
    if (waiter) {
      clearTimeout(waiter.timer);
      waiter.resolve([message]);
      return;
    }

    this.queue.push(message);
  }

  poll(timeoutMs = 25_000): Promise<string[]> {
    if (this.queue.length > 0) {
      return Promise.resolve(this.queue.splice(0, this.queue.length));
    }
    if (this.closed || timeoutMs <= 0) {
      return Promise.resolve([]);
    }

    return new Promise((resolve) => {
      const waiter: PollWaiter = {
        resolve,
        timer: setTimeout(() => {
          const index = this.waiters.indexOf(waiter);
          if (index >= 0) this.waiters.splice(index, 1);
          resolve([]);
        }, timeoutMs),
      };
      this.waiters.push(waiter);
    });
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    for (const waiter of this.waiters.splice(0)) {
      clearTimeout(waiter.timer);
      waiter.resolve([]);
    }
    this.queue.length = 0;
  }
}
