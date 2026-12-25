import { Report, Section } from '../lib/report.js';
import { GgeEmpire4KingdomsTcp } from '../../src/utils/ws/empire4kingdoms-tcp.js';
import { SocketState } from '../../src/utils/ws/base-socket.js';

const MINUTE = 60 * 1000;

interface LoginOutcome {
  state: SocketState;
  downReason: string | null;
  retryInMs: number | null;
  retryScheduled: boolean;
}

async function loginAnswered(status: number): Promise<LoginOutcome> {
  const socket = new GgeEmpire4KingdomsTcp('tcp://127.0.0.1:9', 'E4kLogin', 'user', 'password', true);
  const stub = socket as unknown as {
    transmit: () => void;
    waitForJsonResponse: () => Promise<unknown>;
    login: () => Promise<void>;
  };
  stub.transmit = (): void => {};
  stub.waitForJsonResponse = async (): Promise<unknown> => ({ type: 'json', payload: { status } });
  socket.socketState = SocketState.CONNECTING;
  const startedAt = Date.now();
  await stub.login();
  const retryScheduled = socket.restartTimeout !== undefined;
  clearTimeout(socket.restartTimeout);
  const outcome = {
    state: socket.socketState,
    downReason: socket.downReason,
    retryInMs: socket.nextAttemptAtMs === null ? null : socket.nextAttemptAtMs - startedAt,
    retryScheduled,
  };
  socket.kill();
  return outcome;
}

function near(actual: number | null, expected: number): boolean {
  return actual !== null && Math.abs(actual - expected) < 5000;
}

async function wrongPasswordStopsReconnecting(section: Section): Promise<void> {
  const outcome = await loginAnswered(10_011);
  section.expect('wrong password (10011) -> KILLED, no retry, reason names the password', {
    ok:
      outcome.state === SocketState.KILLED &&
      !outcome.retryScheduled &&
      outcome.retryInMs === null &&
      outcome.downReason === 'login refused: wrong password',
    detail: JSON.stringify(outcome),
  });
}

async function banRetriesHourly(section: Section): Promise<void> {
  const outcome = await loginAnswered(10_012);
  section.expect('banned (10012) -> retried in 60 minutes, reason names the ban', {
    ok:
      outcome.state !== SocketState.KILLED &&
      outcome.retryScheduled &&
      near(outcome.retryInMs, 60 * MINUTE) &&
      (outcome.downReason ?? '').includes('banned'),
    detail: JSON.stringify(outcome),
  });
}

async function unknownStatusRetriesSoon(section: Section): Promise<void> {
  const outcome = await loginAnswered(99);
  section.expect('unknown status (99) -> retried in 5 minutes', {
    ok: outcome.state !== SocketState.KILLED && outcome.retryScheduled && near(outcome.retryInMs, 5 * MINUTE),
    detail: JSON.stringify(outcome),
  });
}

export async function runE4kLogin(report: Report): Promise<void> {
  const section = report.section('e4k-login');
  await wrongPasswordStopsReconnecting(section);
  await banRetriesHourly(section);
  await unknownStatusRetriesSoon(section);
}
