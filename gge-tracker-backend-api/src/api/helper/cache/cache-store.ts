// strict is off, so node-redis types a missing reply as {} instead of null: the API reads Redis through these replies.
export interface CacheStore {
  get(key: string): Promise<string | null>;
  getBuffer(key: string): Promise<Buffer | null>;
  mGet(keys: string[]): Promise<(string | null)[]>;
  set(key: string, value: string | Buffer, options?: { NX?: boolean; EX?: number }): Promise<string | null>;
  setEx(key: string, seconds: number, value: string | Buffer): Promise<string>;
  del(keys: string | string[]): Promise<number>;
  expire(key: string, seconds: number): Promise<number>;
  incr(key: string): Promise<number>;
  hSet(key: string, fields: Record<string, string | number>): Promise<number>;
  hmGet(key: string, fields: string[]): Promise<(string | null)[]>;
  hGetAll(key: string): Promise<Record<string, string>>;
  sAdd(key: string, members: string | string[]): Promise<number>;
  sMembers(key: string): Promise<string[]>;
}
