export class KeyedQueue {
  private readonly tails = new Map<string, Promise<void>>();

  async run<T>(key: string | null, work: () => Promise<T>): Promise<T> {
    if (key === null) return work();

    const prev = this.tails.get(key) ?? Promise.resolve();
    const result = prev.then(work);
    const tail = result.then(() => {}, () => {});
    this.tails.set(key, tail);

    try {
      return await result;
    } finally {
      if (this.tails.get(key) === tail) this.tails.delete(key);
    }
  }
}