//                                   __                        __
//    ____   ____   ____           _/  |_____________    ____ |  | __ ___________
//   / ___\ / ___\_/ __ \   ______ \   __\_  __ \__  \ _/ ___\|  |/ // __ \_  __ \
//  / /_/  > /_/  >  ___/  /_____/  |  |  |  | \// __ \\  \___|    <\  ___/|  | \/
//  \___  /\___  / \___  >          |__|  |__|  (____  /\___  >__|_ \\___  >__|
// /_____//_____/      \/                            \/     \/     \/    \/
//
//  Copyrights (c) 2026 - gge-tracker.com & gge-tracker contributors
//

import { isNightlyRestart } from './game-schedule';

const MINUTE_MS = 60_000;

export const READ_SHARE = 5;
export const MAX_CYCLE_MS = 20 * MINUTE_MS;
export const MIN_REST_MS = MINUTE_MS;
export const RETRY_MS = 30_000;

export type RunOutcome = 'done' | 'failed' | 'deferred' | 'busy';

export interface ScheduledServer {
  server: string;
  fastRefreshMinMinutes: number;
}

interface ServerState {
  running: boolean;
  startedAt: number;
  dueAt: number;
  lastReadMs: number;
}

export interface SchedulerSteps<T extends ScheduledServer> {
  // Answers null when the list cannot be read, which keeps every timer
  servers(): T[] | null;
  isDisconnected(servers: T[]): Promise<(server: T) => boolean>;
  run(server: T): Promise<RunOutcome>;
  now(): number;
}

export function cycleMs(shortestMinutes: number, lastReadMs: number): number {
  const shortest = shortestMinutes * MINUTE_MS;
  return Math.max(shortest, Math.min(MAX_CYCLE_MS, lastReadMs * READ_SHARE));
}

export class LiveScheduler<T extends ScheduledServer> {
  private readonly states = new Map<string, ServerState>();
  private readonly runs = new Set<Promise<void>>();

  constructor(
    private readonly steps: SchedulerSteps<T>,
    private readonly maxRuns: number,
  ) {}

  public async tick(): Promise<void> {
    if (isNightlyRestart(this.steps.now())) return;
    const servers = this.steps.servers();
    if (servers === null) return;
    this.forgetRemoved(servers);
    const due = this.dueServers(servers);
    if (due.length === 0) return;
    const isDown = await this.steps.isDisconnected(due);
    for (const server of due) {
      if (isDown(server)) this.stateOf(server).dueAt = this.steps.now() + MIN_REST_MS;
      else if (this.runs.size < this.maxRuns) this.start(server);
    }
  }

  public async settled(): Promise<void> {
    await Promise.all(this.runs);
  }

  public get trackedServers(): number {
    return this.states.size;
  }

  private dueServers(servers: T[]): T[] {
    const now = this.steps.now();
    return servers
      .filter((server) => {
        const state = this.stateOf(server);
        return !state.running && state.dueAt <= now;
      })
      .sort((a, b) => this.stateOf(a).dueAt - this.stateOf(b).dueAt);
  }

  private start(server: T): void {
    const state = this.stateOf(server);
    if (state.running) return;
    state.running = true;
    state.startedAt = this.steps.now();
    const run = this.steps
      .run(server)
      .catch((): RunOutcome => 'failed')
      .then((outcome) => this.finish(server, state, outcome))
      .finally(() => this.runs.delete(run));
    this.runs.add(run);
  }

  private finish(server: T, state: ServerState, outcome: RunOutcome): void {
    const now = this.steps.now();
    state.running = false;
    if (outcome === 'deferred' || outcome === 'busy') {
      state.dueAt = now + RETRY_MS;
      return;
    }
    if (outcome === 'done') state.lastReadMs = now - state.startedAt;
    const cycle = cycleMs(server.fastRefreshMinMinutes, state.lastReadMs);
    state.dueAt = Math.max(state.startedAt + cycle, now + MIN_REST_MS);
  }

  private forgetRemoved(servers: T[]): void {
    const names = new Set(servers.map((server) => server.server));
    for (const [name, state] of this.states) if (!names.has(name) && !state.running) this.states.delete(name);
  }

  private stateOf(server: T): ServerState {
    let state = this.states.get(server.server);
    if (!state) {
      state = { running: false, startedAt: 0, dueAt: Number.NEGATIVE_INFINITY, lastReadMs: 0 };
      this.states.set(server.server, state);
    }
    return state;
  }
}
