//                                   __                        __
//    ____   ____   ____           _/  |_____________    ____ |  | __ ___________
//   / ___\ / ___\_/ __ \   ______ \   __\_  __ \__  \ _/ ___\|  |/ // __ \_  __ \
//  / /_/  > /_/  >  ___/  /_____/  |  |  |  | \// __ \\  \___|    <\  ___/|  | \/
//  \___  /\___  / \___  >          |__|  |__|  (____  /\___  >__|_ \\___  >__|
// /_____//_____/      \/                            \/     \/     \/    \/
//
//  Copyrights (c) 2026 - gge-tracker.com & gge-tracker contributors
//
import { FILL_MAX_RUN_MINUTES, PLAYERS_WRITE_LOCK_KEY, PLAYERS_WRITE_LOCK_PARAMETER } from './players-write-lock';

export interface QueryDb {
  query(sql: string, params?: unknown[]): Promise<{ rows: any[] }>;
}

// stale: a fill died and left its flag : loot can be read but players cannot be written
export type FillState = 'idle' | 'running' | 'stale';

// Ends a read without counting it as a failure
export class ReadStopped extends Error {}

export class FillStarted extends ReadStopped {}

interface FillFlag {
  state: FillState;
  fillDied: boolean;
}

async function readFlag(db: QueryDb, lockRows: boolean): Promise<FillFlag> {
  const { rows } = await db.query(
    `SELECT identifier, value, updated_at < NOW() - INTERVAL '${FILL_MAX_RUN_MINUTES} minutes' AS expired
      FROM parameters WHERE identifier = ANY($1::text[])${lockRows ? ' FOR UPDATE' : ''}`,
    [['is_currently_updating', PLAYERS_WRITE_LOCK_PARAMETER]],
  );
  const flag = rows.find((row) => row.identifier === 'is_currently_updating');
  if (!flag) return { state: 'stale', fillDied: false };
  if (flag.value !== null && Number(flag.value) === 0) return { state: 'idle', fillDied: false };
  // A fill that takes the lock is not running here : a flag left set is a dead fill once no fill can still run
  const lockAware = rows.some((row) => row.identifier === PLAYERS_WRITE_LOCK_PARAMETER && Number(row.value) === 1);
  if (!lockAware) return { state: 'running', fillDied: false };
  return { state: flag.expired === true ? 'idle' : 'stale', fillDied: true };
}

// The fill sets the flag to NULL, reads players, sets 1, and writes 0 only once every write is done
export async function readIdleFill(db: QueryDb): Promise<{ fillDied: boolean } | null> {
  const { state, fillDied } = await readFlag(db, true);
  return state === 'idle' ? { fillDied } : null;
}

export async function readFillState(db: QueryDb): Promise<FillState> {
  // Only looks at the lock
  const { rows } = await db.query(
    `SELECT EXISTS (
      SELECT 1 FROM pg_locks
      WHERE locktype = 'advisory' AND classid = 0 AND objid = $1::bigint::oid AND objsubid = 1
        AND database = (SELECT oid FROM pg_database WHERE datname = current_database())
    ) AS held`,
    [PLAYERS_WRITE_LOCK_KEY],
  );
  return rows[0]?.held === true ? 'running' : (await readFlag(db, false)).state;
}

export class FillWatch {
  private checkedAt = Number.NEGATIVE_INFINITY;

  constructor(
    private readonly readState: () => Promise<FillState>,
    private readonly everyMs = 3000,
    private readonly now: () => number = Date.now,
  ) {}

  public async stopIfFillRuns(): Promise<void> {
    if (this.now() - this.checkedAt < this.everyMs) return;
    if ((await this.readState()) === 'running') throw new FillStarted('the hourly fill started');
    this.checkedAt = this.now();
  }
}
