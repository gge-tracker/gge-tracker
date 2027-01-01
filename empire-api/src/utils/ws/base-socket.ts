import WebSocket from 'ws';
import { AsyncEvent } from '../event.js';
import { HeadersUtilities } from '../nested-headers.js';
import { JsonFramePayload } from './json-frame-payload.js';
import { Log } from './log.js';
import { RecordedRequest, RequestHistory } from '../request-history.js';
import { dumpDirectory, RequestDump, writeRequestDump } from '../request-dump.js';
import { createSocketStats, GgeMetricsSocket, GgeSocketStats } from '../metrics.js';
import * as net from 'node:net';
import { randomInt } from 'node:crypto';

export enum GgeServerType {
  E4K = 'E4K',
  EP = 'EP',
  LIVE = 'LIVE',
}

function readEnvironmentInteger(name: string, fallback: number): number {
  const raw = process.env[name];
  const parsed = raw ? Number.parseInt(raw, 10) : Number.NaN;
  return Number.isNaN(parsed) ? fallback : parsed;
}

const RESPONSE_TIMEOUT_BASE_MS = readEnvironmentInteger('RESPONSE_TIMEOUT_BASE_MS', 800);
const RESPONSE_TIMEOUT_ROUND_TRIPS = readEnvironmentInteger('RESPONSE_TIMEOUT_ROUND_TRIPS', 16);
const RESPONSE_TIMEOUT_MIN_MS = readEnvironmentInteger('RESPONSE_TIMEOUT_MIN_MS', 1000);
const RESPONSE_TIMEOUT_MAX_MS = readEnvironmentInteger('RESPONSE_TIMEOUT_MAX_MS', 3000);
const RESPONSE_TIMEOUT_CEILING_ROUND_TRIPS = readEnvironmentInteger('RESPONSE_TIMEOUT_CEILING_ROUND_TRIPS', 24);
const RESPONSE_TIMEOUT_HARD_MAX_MS = readEnvironmentInteger('RESPONSE_TIMEOUT_HARD_MAX_MS', 8000);
const RESPONSE_TIMEOUT_FIXED_MS = readEnvironmentInteger('RESPONSE_TIMEOUT_MS', 0);
const RESPONSE_TIMEOUT_HEADROOM = readEnvironmentInteger('RESPONSE_TIMEOUT_HEADROOM', 3);
const ROUND_TRIP_SAMPLES = 5;
const ROUND_TRIP_CEILING_MS = 5000;
const ANSWER_SAMPLES = readEnvironmentInteger('RESPONSE_TIMEOUT_SAMPLES', 100);
const ANSWER_MIN_SAMPLES = 5;
const LOG_UNMATCHED_FRAMES = process.env.LOG_UNMATCHED_FRAMES === '1';
const TEXT_CHECKS_BEFORE_PARSE = 8;
const LATE_ANSWER_WINDOW_MS = readEnvironmentInteger('EMPIRE_LATE_ANSWER_WINDOW_MS', 30_000);
const WS_PER_MESSAGE_DEFLATE = process.env.WS_PER_MESSAGE_DEFLATE !== '0';
const RECENT_DOWN_REASON_MS = 5000;
const NEAR_MISS_REQUESTS = readEnvironmentInteger('REQUEST_DUMP_NEAR_MISS_REQUESTS', 20);
const NEAR_MISS_WINDOW_MS = 30_000;
const NEAR_MISS_DUMP_DELAY_MS = readEnvironmentInteger('REQUEST_DUMP_NEAR_MISS_DELAY_MS', 60_000);
const NEAR_MISS_COOLDOWN_MS = 10 * 60 * 1000;
const MAX_REFUSAL_BODY = 2000;

export type GgeFrame =
  | { type: 'json'; payload: JsonFramePayload }
  | { type: 'xml'; payload: { t: string; action: string; r: string; data: string } };

interface PendingResponse {
  type: 'json' | 'xml';
  conditions: { [key: string]: any };
  tokens: string[];
  errorCommands: readonly string[];
  settle: (frame: GgeFrame) => void;
  expiresAt: number | null;
}

export enum SocketState {
  CONNECTING = 'CONNECTING',
  CONNECTED = 'CONNECTED',
  DISCONNECTED = 'DISCONNECTED',
  KILLED = 'KILLED',
}

class BaseSocket extends Log implements GgeMetricsSocket {
  private static readonly RECONNECT_BACKOFF_STEPS = [0, 3, 5, 20, 30];
  private static readonly XML_REGEX = /<msg t='(.*?)'><body action='(.*?)' r='(.*?)'>(.*?)<\/body><\/msg>/;
  public opened: AsyncEvent;
  public closed: AsyncEvent;
  public connected: AsyncEvent;
  public connectMethod: () => Promise<void>;
  public socketState: SocketState;
  public pingTimeout: NodeJS.Timeout;
  public checkConnectionTimeout: NodeJS.Timeout;
  public restartTimeout: NodeJS.Timeout;
  public sendGblTimeout: NodeJS.Timeout;
  public downReason: string | null = null;
  public nextAttemptAtMs: number | null = null;
  protected url: string;
  protected serverHeader: string;
  protected readonly instanceName: string;
  protected messages: PendingResponse[];
  protected socket: net.Socket;
  protected ws: WebSocket;
  protected username: string;
  protected password: string;
  protected reconnect: boolean;
  protected hasGbl: boolean;
  protected nbReconnects: number;
  protected serverType: GgeServerType;
  protected readonly stats: GgeSocketStats = createSocketStats();
  protected readonly watchedCommands = new Set<string>();
  protected onSend: (data: string) => void;
  protected onOpen: (ws: WebSocket) => void;
  protected onMessage: (message: string, parsedMessage: { type: string; payload: any }) => Promise<void> | void;
  protected onError: (error: unknown) => void;
  protected onClose: (code: number, reason: Buffer) => void;
  private restartScheduled = false;
  private downReasonAtMs = 0;
  private readonly roundTripSamples: number[] = [];
  private readonly answerSamples = new Map<string, number[]>();
  private readonly history = new RequestHistory();
  private lastNearMissAtMs = 0;

  constructor(
    url: string,
    serverHeader: string,
    serverType: GgeServerType,
    autoReconnect = true,
    instanceName = serverHeader,
  ) {
    super(instanceName, serverType);
    this.instanceName = instanceName;
    this.url = url;
    this.serverType = serverType;
    this.serverHeader = serverHeader;
    this.onSend = null;
    this.onOpen = null;
    this.onMessage = null;
    this.onError = null;
    this.onClose = null;
    this.opened = new AsyncEvent();
    this.connected = new AsyncEvent();
    this.closed = new AsyncEvent();
    this.messages = [];
    this.nbReconnects = 0;
    this.hasGbl = process.env.API_TYPE?.toLowerCase() === 'realtime';
    this.reconnect = autoReconnect;
  }

  public get gameZone(): string {
    return this.serverHeader;
  }

  public get metricsLabels(): { server: string; type: string } {
    return { server: this.instanceName, type: this.serverType };
  }

  public get metricsConnected(): boolean {
    return this.connected.isSet;
  }

  public get metricsCompressed(): boolean {
    return this.ws?.extensions?.includes('permessage-deflate') ?? false;
  }

  public get metricsState(): string {
    return this.socketState ?? SocketState.CONNECTING;
  }

  public get metricsStats(): GgeSocketStats {
    return this.stats;
  }

  public get metricsResponseTimeoutMs(): number {
    return this.responseTimeoutMs;
  }

  /**
   * How long this socket is given to answer one command
   */
  public get responseTimeoutMs(): number {
    if (RESPONSE_TIMEOUT_FIXED_MS > 0) return RESPONSE_TIMEOUT_FIXED_MS;
    if (this.stats.roundTripMs === null) return RESPONSE_TIMEOUT_MAX_MS;
    const budget = RESPONSE_TIMEOUT_BASE_MS + RESPONSE_TIMEOUT_ROUND_TRIPS * this.stats.roundTripMs;
    return Math.round(Math.min(Math.max(budget, RESPONSE_TIMEOUT_MIN_MS), this.responseCeilingMs));
  }

  public get responseCeilingMs(): number {
    const roundTrip = this.stats.roundTripMs ?? 0;
    const ceiling = Math.max(RESPONSE_TIMEOUT_MAX_MS, RESPONSE_TIMEOUT_CEILING_ROUND_TRIPS * roundTrip);
    return Math.round(Math.min(ceiling, RESPONSE_TIMEOUT_HARD_MAX_MS));
  }

  public get metricsCommandBudgets(): { command: string; budgetMs: number }[] {
    return [...this.answerSamples.keys()].map((command) => ({ command, budgetMs: this.answerBudgetMs(command) }));
  }

  private static describeClose(code: unknown, reason: unknown): string {
    if (typeof code !== 'number') return code ? 'connection lost after an error' : 'connection closed';
    const text = reason ? reason.toString().trim() : '';
    return text ? `closed by the game (${code}: ${text})` : `closed by the game (${code})`;
  }

  private static satisfies(expected: unknown, payload: JsonFramePayload): boolean {
    if (expected === false) return true;
    if (expected === true) return payload.body !== null;
    if (expected === null || typeof expected !== 'object') {
      return !payload.carriesObject && expected === payload.body;
    }
    return payload.carriesObject && HeadersUtilities.compareNestedHeaders(expected, payload.data);
  }

  private static takesErrorOf(message: PendingResponse, payload: JsonFramePayload): boolean {
    const bodylessError = payload.body === null && payload.status !== 0 && !Number.isNaN(payload.status);
    return bodylessError && message.errorCommands.includes(payload.command);
  }

  /**
   * How long this socket is given to answer one command
   */
  public answerBudgetMs(command: string): number {
    if (RESPONSE_TIMEOUT_FIXED_MS > 0) return RESPONSE_TIMEOUT_FIXED_MS;
    const samples = this.answerSamples.get(command);
    // A command the game never answers earns no headroom : a deliberate probe still fails fast
    if (!samples || samples.length < ANSWER_MIN_SAMPLES) return this.responseTimeoutMs;
    const slowest = Math.max(...samples);
    const budget = Math.max(slowest * RESPONSE_TIMEOUT_HEADROOM, this.responseTimeoutMs);
    return Math.round(Math.min(budget, this.responseCeilingMs));
  }

  public recordCommandAnswer(command: string, milliseconds: number): void {
    if (!Number.isFinite(milliseconds) || milliseconds < 0 || milliseconds > RESPONSE_TIMEOUT_HARD_MAX_MS) return;
    const samples = this.answerSamples.get(command) ?? [];
    samples.push(milliseconds);
    if (samples.length > ANSWER_SAMPLES) samples.shift();
    this.answerSamples.set(command, samples);
  }

  public recordRequest(command: string, headers: Record<string, unknown>): RecordedRequest | null {
    if (!dumpDirectory()) return null;
    const request = this.history.record(command, headers);
    this.watchNearMiss();
    return request;
  }

  public recordAnswer(request: RecordedRequest | null, payload: JsonFramePayload): void {
    if (request) this.history.answered(request, payload);
  }

  public recordTimeout(request: RecordedRequest | null): void {
    if (request) this.history.timedOut(request);
  }

  /**
   * Writes what the account sent before the cut, once the login that follows says it is banned
   */
  public dumpBan(refusal: { status: number; body?: string | null }): void {
    const cut = this.history.takeCut();
    if (!cut) return;
    const body = refusal.body?.slice(0, MAX_REFUSAL_BODY) ?? null;
    this.writeDump({
      kind: 'ban',
      account: this.instanceName,
      atMs: cut.cutAtMs,
      connectedSinceMs: cut.connectedSinceMs,
      reason: cut.reason,
      refusal: { status: refusal.status, atMs: Date.now(), body },
      requests: cut.requests,
    });
  }

  public countLoginFailure(reason: string): void {
    this.stats.loginFailures++;
    this.noteDownReason(reason);
  }

  public noteDownReason(reason: string, overwriteRecent = true): void {
    if (!overwriteRecent && this.downReason && Date.now() - this.downReasonAtMs < RECENT_DOWN_REASON_MS) return;
    this.downReason = reason;
    this.downReasonAtMs = Date.now();
    this.history.explainCut(reason);
  }

  public noteNextAttempt(delayMilliseconds: number): void {
    this.nextAttemptAtMs = Date.now() + delayMilliseconds;
  }

  public async pingAndCheck(): Promise<void> {
    if (this.socketState === SocketState.KILLED) {
      this.warn('[pingAndCheck] Socket is killed. No ping or connection check will be performed.');
      return;
    }
    this.success('[pingAndCheck] Login successful, checking connection...');
    this.stats.connectedSinceMs = Date.now();
    this.history.takeCut();
    this.downReason = null;
    this.nextAttemptAtMs = null;
    this.connected.set();
    this.setSocketState(SocketState.CONNECTED);
    setTimeout(() => this.ping(), 5000);

    if (this.hasGbl) {
      clearTimeout(this.sendGblTimeout);
      this.sendGblTimeout = setTimeout(() => {
        this.sendJsonCommand('gbl', {});
        this.log('[pingAndCheck] Sent gbl command to socket');
      }, 1000);
    }
    this.nbReconnects = 0;
    if (this.reconnect) {
      await this.checkConnection();
    }
  }

  public async restart(instant = false): Promise<void> {
    if (!instant && this.restartScheduled) {
      this.muted('[restart] A restart is already scheduled. No action will be taken.');
      return;
    }
    clearTimeout(this.restartTimeout);
    if (this.socketState === SocketState.KILLED) {
      this.warn('[restart] Socket is killed. Restart will not be performed.');
      return;
    }
    this.log('[restart] Disconnecting and restarting socket connection.');
    this.stats.restarts++;
    this.disconnect();
    this.restartScheduled = true;
    const { baseDelaySeconds, jitterSeconds, preSleepMilliseconds, backoffStepMilliseconds } = this.reconnectTiming();
    const nbReconnects = this.nbReconnects++;
    const randomDelay = jitterSeconds > 0 ? randomInt(jitterSeconds) : 0;
    let delayMilliseconds = (baseDelaySeconds + randomDelay) * 1000;
    if (!instant && nbReconnects > 0) {
      const backoffSteps = BaseSocket.RECONNECT_BACKOFF_STEPS[Math.min(nbReconnects, 4)];
      this.log(`[restart] Incremental delay: ${(backoffSteps * backoffStepMilliseconds) / 60_000} minutes`);
      delayMilliseconds += backoffSteps * backoffStepMilliseconds;
    }
    const finalDelay = instant ? 0 : delayMilliseconds / 1000;
    await this.sleep(preSleepMilliseconds);
    if (!this.restartScheduled) {
      this.muted('[restart] Restart was cancelled while waiting. No action will be taken.');
      return;
    }
    clearTimeout(this.restartTimeout);
    this.log(`[restart] Attempting to restart socket connection in ${finalDelay} seconds...`);
    this.noteNextAttempt(finalDelay * 1000);
    this.restartTimeout = setTimeout(async () => {
      this.restartScheduled = false;
      await this.connectMethod();
    }, finalDelay * 1000);
  }

  public async sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  public disconnect(): void {
    try {
      if (this.socketState === SocketState.DISCONNECTED) {
        this.muted('[disconnect] Socket is already disconnected. No action will be taken.');
        return;
      } else if (this.socketState !== SocketState.KILLED) {
        this.setSocketState(SocketState.DISCONNECTED);
      }
      this.log(this.url, '[disconnect] Disconnecting from socket (state:', this.socketState, ')...');
      if (this.stats.connectedSinceMs !== null) this.history.cut(this.stats.connectedSinceMs, this.downReason);
      this.stats.connectedSinceMs = null;
      this.connected.clear();
      this.closed.clear();
      this.opened.clear();
      this.clearTimeouts();
      if (this.ws) this.ws.close();
      if (this.socket) this.socket.destroy();
      if (this.socketState === SocketState.KILLED) {
        this.muted('[disconnect] Socket is killed. No further action will be taken after disconnecting.');
      }
    } catch (error) {
      this.error(
        this.url,
        '[disconnect] Error while disconnecting socket:',
        error instanceof Error ? error.message : error,
      );
    }
  }

  public async checkConnection(): Promise<void> {
    if (this.socketState === SocketState.KILLED) {
      this.warn('[checkConnection] Socket is killed. No connection check will be performed.');
      this.connected.clear();
      this.closed.set();
      this.clearTimeouts();
      return;
    } else if (!this.reconnect) {
      this.warn('[checkConnection] Reconnect is disabled. No connection check will be performed.');
      return;
    }
    if (!this.connected.isSet || this.socketState !== SocketState.CONNECTED) {
      this.warn(
        '[checkConnection] Socket is not connected (connected:',
        this.connected.isSet,
        'socketState:',
        this.socketState,
        '). Attempting to restart the connection.',
      );
      this.connected.clear();
      this.closed.set();
      this.clearTimeouts();
      this.noteNextAttempt(10 * 60 * 1000);
      this.restartTimeout = setTimeout(
        () => {
          if (this.reconnect && this.socketState !== SocketState.KILLED) {
            void this.restart(true);
          } else {
            this.warn('[checkConnection] Reconnect is disabled or socket is killed. No restart will be performed.');
          }
        },
        10 * 60 * 1000,
      );
      return;
    }
    try {
      const startedAt = Date.now();
      this.sendJsonCommand('gpi', {});
      await this.waitForJsonResponse('gpi');
      this.recordRoundTrip(Date.now() - startedAt);
      clearTimeout(this.checkConnectionTimeout);
      this.checkConnectionTimeout = setTimeout(() => this.checkConnection(), 15 * 60 * 1000);
      // this.muted('[checkConnection] Connection check successful. Next check in 15 minutes.');
    } catch (error) {
      this.error(`[checkConnection] Connection check failed, restarting socket in 10 seconds...`);
      this.error('Error details:', error instanceof Error ? error.message : error);
      this.noteDownReason('heartbeat unanswered');
      this.log('Disconnecting and attempting to restart socket connection due to failed connection check.');
      this.disconnect();
      this.restartTimeout = setTimeout(() => {
        if (this.reconnect && this.socketState !== SocketState.KILLED) {
          this.warn('[checkConnection] Connection check failed. Restarting socket now.');
          void this.restart();
        } else {
          this.warn('[checkConnection] Reconnect is disabled or socket is killed. No restart will be performed.');
        }
      }, 10 * 1000);
    }
  }

  public sendRawCommand(command: string, data: string[]): void {
    this._sendCommandMessage(['xt', this.serverHeader, command, '1', ...data]);
  }

  public sendJsonCommand(command: string, data: any): void {
    this._sendCommandMessage(['xt', this.serverHeader, command, '1', JSON.stringify(data)]);
  }

  public sendXmlMessage(t: string, action: string, r: string, data: string): void {
    this.send(`<msg t='${t}'><body action='${action}' r='${r}'>${data}</body></msg>`);
  }

  public handleErrorState(error: unknown): void {
    this.error('[onError] Error occurred in socket', error instanceof Error ? error.message : error);
    this.noteDownReason(`socket error: ${error instanceof Error ? error.message : String(error)}`);
    if (this.socketState === SocketState.KILLED) {
      this.warn('[onError] Error occurred but socket is killed. No action will be taken.');
      return;
    }
    this.warn('[onError] Unknown socket state. Attempting to restart the connection as a precaution.');
    void this.restart();
  }

  public handleCloseState(code: number | boolean, reason?: Buffer): void {
    if (this.socketState === SocketState.KILLED) {
      this.warn('[onClose] Socket is killed. No action will be taken on close event.');
      return;
    }
    this.disconnect();
    this.noteDownReason(BaseSocket.describeClose(code, reason), false);
    this.log(
      '⚡ [onClose] Socket closed with code:',
      code,
      'and reason:',
      reason ? reason.toString() : 'No reason provided',
    );
    void this.restart();
  }

  public init(): void {
    this.opened.clear();
    this.closed.clear();
    this.connected.clear();
    this.setSocketState(SocketState.CONNECTING);
    this.ws = new WebSocket(this.url, { perMessageDeflate: WS_PER_MESSAGE_DEFLATE });
    this.ws.on('open', () => this._onOpen());
    this.ws.on('message', (message) => this._onMessage(message));
    this.ws.on('error', (error) => this._onError(error));
    this.ws.on('close', (code, reason) => this._onClose(code, reason));
  }

  public setSocketState(state: SocketState): void {
    if (this.socketState === SocketState.KILLED) {
      this.warn('[setSocketState] Socket is killed. Socket state will not be changed from KILLED to', state);
      return;
    }
    this.socketState = state;
  }

  public kill(): void {
    this.log('💀 [kill] Killing socket connection. This action is irreversible.');
    this.reconnect = false;
    this.setSocketState(SocketState.KILLED);
    this.disconnect();
  }

  public handleErrorResponse(message: string, timeout: number = 5 * 60 * 1000): void {
    this.error('[connect]', message);
    this.noteDownReason(message.split(' 🔄')[0]);
    if (this.restartScheduled) return;
    clearTimeout(this.restartTimeout);
    this.noteNextAttempt(timeout);
    this.restartTimeout = setTimeout(() => {
      void this.restart();
    }, timeout);
  }

  public waitForJsonResponse(
    command: string,
    data: any = false,
    timeout = 5000,
    errorCommands: readonly string[] = [],
  ): Promise<any> {
    return this._waitForResponse('json', { command, data }, timeout, errorCommands);
  }

  public waitForXmlResponse(t: string, action: string, r: string, timeout = 5000): Promise<any> {
    return this._waitForResponse('xml', { t, action, r }, timeout, []);
  }

  public raiseForStatus(response: { type: string; payload: { status: number } }, expectedStatus = 0): void {
    if (response.type === 'json' && response.payload.status !== expectedStatus) {
      throw new Error(`Unexpected status: ${response.payload.status}`);
    }
  }

  public _onMessage(message: any, needToStringOption = true): void {
    if (needToStringOption) {
      message = message.toString();
    }
    this.stats.messagesReceived++;
    this.stats.lastMessageAtMs = Date.now();
    const frame = this.parseFrame(message);
    const forwarded = frame.type === 'xml' || this.watchedCommands.has(frame.payload.command);
    const waiter = frame.type === 'xml' ? this.xmlWaiterFor(frame) : this.jsonWaiterFor(frame.payload);
    const delivered = waiter !== undefined;
    if (delivered) {
      this.removeWaiter(waiter);
      waiter.settle(frame);
    }
    if (!delivered && !forwarded) {
      this.recordUnmatchedFrame(frame, message.length);
      return;
    }
    if (this.onMessage) void this.onMessage(message, frame);
  }

  protected recordRoundTrip(milliseconds: number): void {
    if (!Number.isFinite(milliseconds) || milliseconds < 0 || milliseconds > ROUND_TRIP_CEILING_MS) return;
    this.roundTripSamples.push(milliseconds);
    if (this.roundTripSamples.length > ROUND_TRIP_SAMPLES) this.roundTripSamples.shift();
    const sorted = [...this.roundTripSamples].sort((left, right) => left - right);
    this.stats.roundTripMs = sorted[Math.floor(sorted.length / 2)];
  }

  protected send(data: string): void {
    if (this.onSend) this.onSend(data);
    this.stats.messagesSent++;
    this.transmit(data);
  }

  protected transmit(data: string): void {
    this.ws.send(data);
  }

  private recordUnmatchedFrame(frame: GgeFrame, length: number): void {
    this.stats.framesUnmatched++;
    if (LOG_UNMATCHED_FRAMES && frame.type === 'json') {
      this.muted(`[unmatched] ${frame.payload.command} status=${frame.payload.status} ${length} chars`);
    }
  }

  private watchNearMiss(): void {
    const now = Date.now();
    if (this.serverType !== GgeServerType.E4K || now - this.lastNearMissAtMs < NEAR_MISS_COOLDOWN_MS) return;
    if (this.history.wideRequestsSince(now - NEAR_MISS_WINDOW_MS) < NEAR_MISS_REQUESTS) return;
    this.lastNearMissAtMs = now;
    setTimeout(() => this.dumpNearMiss(now), NEAR_MISS_DUMP_DELAY_MS).unref();
  }

  private dumpNearMiss(atMs: number): void {
    if (this.stats.connectedSinceMs === null || this.stats.connectedSinceMs > atMs) return;
    this.writeDump({
      kind: 'near-miss',
      account: this.instanceName,
      atMs,
      connectedSinceMs: this.stats.connectedSinceMs,
      reason: null,
      requests: this.history.snapshot(),
    });
  }

  private writeDump(dump: RequestDump): void {
    writeRequestDump(dump)
      .then((file) => file && this.warn(`[dump] ${dump.requests.length} requests written to ${file}`))
      .catch((error: unknown) => this.error('[dump] Not written:', error instanceof Error ? error.message : error));
  }

  private reconnectTiming(): {
    baseDelaySeconds: number;
    jitterSeconds: number;
    preSleepMilliseconds: number;
    backoffStepMilliseconds: number;
  } {
    return {
      baseDelaySeconds: readEnvironmentInteger('EMPIRE_RECONNECT_BASE_DELAY_SEC', 120),
      jitterSeconds: readEnvironmentInteger('EMPIRE_RECONNECT_JITTER_SEC', 30),
      preSleepMilliseconds: readEnvironmentInteger('EMPIRE_RECONNECT_PRESLEEP_MS', 3000),
      backoffStepMilliseconds: readEnvironmentInteger('EMPIRE_RECONNECT_BACKOFF_STEP_MS', 60_000),
    };
  }

  private ping(): void {
    if (this.socketState === SocketState.KILLED) {
      this.warn('[ping] Socket is killed. No ping will be sent.');
      return;
    }
    if (
      !this.connected.isSet ||
      this.socketState !== SocketState.CONNECTED ||
      (!this.socket && this.ws?.readyState !== WebSocket.OPEN) ||
      this.socket?.destroyed
    ) {
      this.warn(
        '[ping] Cannot send ping, socket is not connected :',
        'connected:',
        this.connected.isSet,
        'socketState:',
        this.socketState,
        'wsReadyState:',
        this.ws ? this.ws.readyState : 'ws not initialized',
      );
      return;
    }
    this.sendRawCommand('pin', ['<RoundHouseKick>']);
    clearTimeout(this.pingTimeout);
    const timeout = this.serverType === GgeServerType.E4K ? 30 : 60;
    this.pingTimeout = setTimeout(() => this.ping(), timeout * 1000);
  }

  private _onOpen(): void {
    this.opened.set();
    if (this.onOpen) this.onOpen(this.ws);
  }

  private clearTimeouts(): void {
    clearTimeout(this.pingTimeout);
    clearTimeout(this.restartTimeout);
    this.restartScheduled = false;
    clearTimeout(this.sendGblTimeout);
    clearTimeout(this.checkConnectionTimeout);
  }

  private _onError(error: unknown): void {
    this.stats.socketErrors++;
    this.disconnect();
    if (this.onError) this.onError(error);
  }

  private _onClose(code: number, reason: Buffer<ArrayBufferLike>): void {
    this.stats.socketCloses++;
    this.disconnect();
    if (this.onClose) this.onClose(code, reason);
  }

  private _sendCommandMessage(data: string[]): void {
    this.send(`%${data.join('%')}%`);
  }

  private _waitForResponse(
    type: 'json' | 'xml',
    conditions: { [key: string]: any },
    timeout: number,
    errorCommands: readonly string[],
  ): Promise<GgeFrame> {
    const hasHeaders = type === 'json' && conditions.data !== null && typeof conditions.data === 'object';
    const tokens = hasHeaders ? HeadersUtilities.literalTokens(conditions.data) : [];
    return new Promise((resolve, reject) => {
      const message: PendingResponse = { type, conditions, tokens, errorCommands, settle: resolve, expiresAt: null };
      if (timeout >= 0) {
        const timer = setTimeout(() => {
          this.giveUp(message);
          reject(new Error('Timeout waiting for response'));
        }, timeout);
        message.settle = (frame): void => {
          clearTimeout(timer);
          resolve(frame);
        };
      }
      this.messages.push(message);
    });
  }

  private giveUp(message: PendingResponse): void {
    this.pruneExpired();
    if (message.errorCommands.length === 0) {
      this.removeWaiter(message);
      return;
    }
    message.expiresAt = Date.now() + LATE_ANSWER_WINDOW_MS;
    message.settle = (): void => {
      this.stats.lateAnswers++;
    };
  }

  private pruneExpired(): void {
    const now = Date.now();
    this.messages = this.messages.filter((message) => message.expiresAt === null || message.expiresAt >= now);
  }

  private removeWaiter(message: PendingResponse): void {
    const index = this.messages.indexOf(message);
    if (index !== -1) this.messages.splice(index, 1);
  }

  /**
   * Reads the frame envelope without touching its payload
   * A game frame is '%xt%<command>%<id>%<status>%<body>%'
   */
  private parseFrame(response: string): GgeFrame {
    if (response.startsWith('<')) {
      const parsed = BaseSocket.XML_REGEX.exec(response);
      return { type: 'xml', payload: { t: parsed[1], action: parsed[2], r: parsed[3], data: parsed[4] } };
    }
    const fields: string[] = [];
    let cursor = response.startsWith('%') ? 1 : 0;
    let truncated = false;
    for (let index = 0; index < 4 && !truncated; index++) {
      const separator = response.indexOf('%', cursor);
      truncated = separator === -1;
      if (!truncated) {
        fields.push(response.slice(cursor, separator));
        cursor = separator + 1;
      }
    }
    if (truncated) {
      return { type: 'json', payload: new JsonFramePayload('', '', Number.NaN, null) };
    }
    const end = response.endsWith('%') ? response.length - 1 : response.length;
    const body = cursor < end ? response.slice(cursor, end) : null;
    return { type: 'json', payload: new JsonFramePayload(fields[1], fields[2], +fields[3], body) };
  }

  /**
   * Whether anything in this process would read the frame's payload
   */
  private xmlWaiterFor(frame: Extract<GgeFrame, { type: 'xml' }>): PendingResponse | undefined {
    return this.messages.find(
      (message) =>
        message.type === 'xml' &&
        message.conditions.t === frame.payload.t &&
        message.conditions.action === frame.payload.action &&
        message.conditions.r === frame.payload.r,
    );
  }

  private jsonWaiterFor(payload: JsonFramePayload): PendingResponse | undefined {
    let textChecks = 0;
    let now = 0;
    for (const message of this.messages) {
      if (message.type !== 'json') continue;
      if (message.expiresAt !== null && message.expiresAt < (now ||= Date.now())) continue;
      if (BaseSocket.takesErrorOf(message, payload)) return message;
      if (message.conditions.command !== payload.command) continue;
      const textCheckApplies = message.tokens.length > 0 && !payload.isParsed && textChecks < TEXT_CHECKS_BEFORE_PARSE;
      if (textCheckApplies) {
        textChecks++;
        if (!HeadersUtilities.containsAllTokens(payload.body ?? '', message.tokens)) continue;
      }
      if (BaseSocket.satisfies(message.conditions.data, payload)) return message;
    }
    return undefined;
  }
}

export { BaseSocket };
