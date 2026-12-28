import { WIDE_AREA_SPAN } from './answer-budget-key.js';

export type RequestOutcome = 'pending' | 'answered' | 'timeout';

export interface RecordedRequest {
  sentAtMs: number;
  command: string;
  kingdom?: number;
  box?: [number, number, number, number];
  outcome: RequestOutcome;
  answeredAfterMs?: number;
  status?: number;
  items?: number;
  bytes?: number;
}

export interface ConnectionCut {
  connectedSinceMs: number;
  cutAtMs: number;
  reason: string | null;
  requests: RecordedRequest[];
}

interface Answer {
  status: number;
  body: string | null;
  data: any;
}

const HISTORY_WINDOW_MS = 10 * 60 * 1000;
const MAX_REQUESTS = 10_000;

/**
 * The commands one account sent over the last 10 minutes, kept through a disconnection until its cause is known
 */
export class RequestHistory {
  private requests: RecordedRequest[] = [];
  private lastCut: ConnectionCut | null = null;

  private static isWide({ box }: RecordedRequest): boolean {
    return box !== undefined && box[2] - box[0] >= WIDE_AREA_SPAN;
  }

  public record(command: string, headers: Record<string, unknown>): RecordedRequest {
    const request: RecordedRequest = { sentAtMs: Date.now(), command, outcome: 'pending' };
    if (command === 'gaa') {
      request.kingdom = Number(headers.KID);
      request.box = [Number(headers.AX1), Number(headers.AY1), Number(headers.AX2), Number(headers.AY2)];
    }
    this.requests.push(request);
    this.prune();
    return request;
  }

  public answered(request: RecordedRequest, answer: Answer): void {
    request.outcome = 'answered';
    request.answeredAfterMs = Date.now() - request.sentAtMs;
    request.status = answer.status;
    request.bytes = answer.body === null ? 0 : Buffer.byteLength(answer.body);
    if (request.command === 'gaa') request.items = answer.data?.AI?.length ?? 0;
  }

  public timedOut(request: RecordedRequest): void {
    request.outcome = 'timeout';
  }

  public snapshot(): RecordedRequest[] {
    this.prune();
    return this.requests.map((request) => ({ ...request }));
  }

  public wideRequestsSince(sinceMs: number): number {
    let count = 0;
    for (let index = this.requests.length - 1; index >= 0 && this.requests[index].sentAtMs >= sinceMs; index--) {
      if (RequestHistory.isWide(this.requests[index])) count++;
    }
    return count;
  }

  public cut(connectedSinceMs: number, reason: string | null): void {
    this.lastCut = { connectedSinceMs, cutAtMs: Date.now(), reason, requests: this.snapshot() };
    this.requests = [];
  }

  public explainCut(reason: string): void {
    if (this.lastCut) this.lastCut.reason ??= reason;
  }

  public takeCut(): ConnectionCut | null {
    const cut = this.lastCut;
    this.lastCut = null;
    return cut;
  }

  private prune(): void {
    const oldest = Date.now() - HISTORY_WINDOW_MS;
    let expired = Math.max(0, this.requests.length - MAX_REQUESTS);
    while (expired < this.requests.length && this.requests[expired].sentAtMs < oldest) expired++;
    if (expired > 0) this.requests.splice(0, expired);
  }
}
