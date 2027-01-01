import { mkdir, readdir, rename, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { gzip } from 'node:zlib';
import { RecordedRequest } from './request-history.js';

export type DumpKind = 'ban' | 'near-miss';

export interface RequestDump {
  kind: DumpKind;
  account: string;
  // When the game cut the connection
  atMs: number;
  connectedSinceMs: number | null;
  reason: string | null;
  refusal?: { status: number; atMs: number; body: string | null };
  requests: RecordedRequest[];
}

const MAX_NEAR_MISS_FILES = 200;
const compress = promisify(gzip);

export function dumpDirectory(): string | null {
  return process.env.REQUEST_DUMP_DIR?.trim() || null;
}

function fileName({ kind, account, atMs }: RequestDump): string {
  const at = new Date(atMs).toISOString().slice(0, 19).replaceAll(':', '-');
  return `${at}_${account.replaceAll(/[^\w-]/g, '_')}_${kind}.json.gz`;
}

function pathInside(directory: string, name: string): string {
  const root = path.resolve(directory);
  const file = path.resolve(root, name);
  if (!file.startsWith(root + path.sep)) throw new Error('Refusing a request dump outside its directory');
  return file;
}

async function pruneNearMisses(directory: string): Promise<void> {
  const files = await readdir(directory);
  const nearMisses = files.filter((file) => file.endsWith('_near-miss.json.gz')).toSorted();
  for (const file of nearMisses.slice(0, -MAX_NEAR_MISS_FILES)) await unlink(path.join(directory, file));
}

export async function writeRequestDump(dump: RequestDump): Promise<string | null> {
  const directory = dumpDirectory();
  if (!directory) return null;
  await mkdir(directory, { recursive: true });
  const file = pathInside(directory, fileName(dump));
  await writeFile(`${file}.tmp`, await compress(JSON.stringify(dump)));
  await rename(`${file}.tmp`, file);
  if (dump.kind === 'near-miss') await pruneNearMisses(directory);
  return file;
}
