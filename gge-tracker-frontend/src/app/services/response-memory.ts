interface Remembered<T> {
  value: T;
  storedAt: number;
}

export class ResponseMemory<T> {
  private readonly entries = new Map<string, Remembered<T>>();

  constructor(
    private readonly lifetimeMs: number,
    private readonly maxEntries: number,
  ) {}

  public get(key: string): T | null {
    const entry = this.entries.get(key);
    return entry && Date.now() - entry.storedAt < this.lifetimeMs ? entry.value : null;
  }

  public set(key: string, value: T): void {
    this.entries.delete(key);
    this.entries.set(key, { value, storedAt: Date.now() });
    const oldest = this.entries.keys().next();
    if (this.entries.size > this.maxEntries && !oldest.done) this.entries.delete(oldest.value);
  }
}
