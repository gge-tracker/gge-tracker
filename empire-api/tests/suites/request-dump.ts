import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { gunzipSync } from 'node:zlib';
import createApp from '../../src/app.controller.js';
import type { RequestDump } from '../../src/utils/request-dump.js';
import { RequestHistory } from '../../src/utils/request-history.js';
import { SocketState } from '../../src/utils/ws/base-socket.js';
import { GgeEmpire4KingdomsTcp } from '../../src/utils/ws/empire4kingdoms-tcp.js';
import { createEmpireSocket, disposeSocket, isConnected, sleep, waitFor } from '../lib/harness.js';
import { MockGgeServer, MockServerOptions } from '../lib/mock-server.js';
import { Report, Section } from '../lib/report.js';

interface DumpFile {
  file: string;
  dump: RequestDump;
}

interface E4kStub {
  transmit: () => void;
  waitForJsonResponse: () => Promise<unknown>;
  login: () => Promise<void>;
}

const EP_BANNED = 27;
const E4K_BANNED = 10_012;
const ITEMS = [[1, 2, 3], [4, 5, 6], [7, 8, 9]];

async function dumpsIn(directory: string): Promise<DumpFile[]> {
  const files = await readdir(directory);
  const dumps = files.filter((file) => file.endsWith('.json.gz')).toSorted();
  return Promise.all(
    dumps.map(async (file) => {
      const content = await readFile(path.join(directory, file));
      return { file, dump: JSON.parse(gunzipSync(content).toString()) as RequestDump };
    }),
  );
}

async function waitForDump(directory: string): Promise<DumpFile[]> {
  const deadline = Date.now() + 2000;
  let dumps = await dumpsIn(directory);
  while (dumps.length === 0 && Date.now() < deadline) {
    await sleep(20);
    dumps = await dumpsIn(directory);
  }
  return dumps;
}

async function withDirectory(run: (directory: string) => Promise<void>): Promise<void> {
  const directory = await mkdtemp(path.join(tmpdir(), 'request-dump-'));
  process.env.REQUEST_DUMP_DIR = directory;
  try {
    await run(directory);
  } finally {
    delete process.env.REQUEST_DUMP_DIR;
    await rm(directory, { recursive: true, force: true });
  }
}

// Three requests through the HTTP bridge, a cut, then a login answered with the given status
async function cutThenLogin(directory: string, lliStatus: number): Promise<DumpFile[]> {
  const server = new MockGgeServer({
    respond: (command, data) => {
      if (command !== 'gaa') return undefined;
      return data.KID === 3 ? null : { data: { KID: data.KID, AI: ITEMS } };
    },
  });
  const socket = createEmpireSocket(await server.start(), 'DumpSrv');
  void socket.connect();
  await waitFor(() => isConnected(socket));
  const http: Server = await new Promise((resolve) => {
    const listening = createApp({ DumpSrv: socket }).listen(0, () => resolve(listening));
  });
  const base = `http://127.0.0.1:${(http.address() as AddressInfo).port}/DumpSrv`;
  for (const kingdom of [4, 3]) {
    await fetch(encodeURI(`${base}/gaa/"KID":${kingdom},"AX1":0,"AY1":101,"AX2":100,"AY2":201`));
  }
  await fetch(`${base}/abc/null`);
  Object.assign((server as unknown as { options: MockServerOptions }).options, { lliStatus, lliData: { RS: 43_200 } });
  const connections = server.connectionCount;
  server.dropActive();
  await waitFor(() => server.connectionCount > connections && (lliStatus !== 0 || isConnected(socket)));
  if (lliStatus === 0) await sleep(200);
  const dumps = lliStatus === 0 ? await dumpsIn(directory) : await waitForDump(directory);
  await new Promise<void>((resolve) => http.close(() => resolve()));
  disposeSocket(socket);
  await server.stop();
  return dumps;
}

async function banIsDumped(section: Section): Promise<void> {
  await withDirectory(async (directory) => {
    const [found] = await cutThenLogin(directory, EP_BANNED);
    const detail = JSON.stringify(found) ?? 'no dump';
    const dump = found?.dump;
    const [answered, unanswered, other] = dump?.requests ?? [];
    section.expect('a cut followed by a ban refusal writes one file named after the cut', {
      ok: /^\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d_DumpSrv_ban\.json\.gz$/.test(found?.file ?? ''),
      detail,
    });
    section.expect('a map request carries its kingdom, box, item count, size and answer time', {
      ok:
        answered?.kingdom === 4 &&
        answered.box?.join(',') === '0,101,100,201' &&
        answered.items === ITEMS.length &&
        answered.bytes === JSON.stringify({ KID: 4, AI: ITEMS }).length &&
        answered.status === 0 &&
        answered.answeredAfterMs !== undefined,
      detail,
    });
    section.expect('an unanswered request is a timeout, and other commands are listed too', {
      ok: unanswered?.outcome === 'timeout' && unanswered.items === undefined && other?.command === 'abc',
      detail,
    });
    section.expect('the dump keeps the cut, the previous login and the refusal with its body', {
      ok:
        dump?.connectedSinceMs !== null &&
        dump?.connectedSinceMs <= dump?.atMs &&
        dump?.refusal?.status === EP_BANNED &&
        (dump.refusal.body ?? '').includes('43200') &&
        (dump.reason ?? '').includes('closed by the game'),
      detail,
    });
    section.expect('no password reaches the file', { ok: !detail.includes('mock-password'), detail });
  });
}

async function plainDisconnectionIsNotDumped(section: Section): Promise<void> {
  await withDirectory(async (directory) => {
    const dumps = await cutThenLogin(directory, 0);
    section.expect('a cut followed by a normal login writes nothing', {
      ok: dumps.length === 0,
      detail: JSON.stringify(dumps),
    });
  });
}

function e4kSocket(name: string): { socket: GgeEmpire4KingdomsTcp; stub: E4kStub } {
  const socket = new GgeEmpire4KingdomsTcp('tcp://127.0.0.1:9', name, 'user', 'password', true);
  const stub = socket as unknown as E4kStub;
  stub.transmit = (): void => {};
  socket.socketState = SocketState.CONNECTED;
  socket.metricsStats.connectedSinceMs = Date.now() - 1000;
  return { socket, stub };
}

function sendMapRequests(socket: GgeEmpire4KingdomsTcp, count: number, span: number): void {
  for (let index = 0; index < count; index++) {
    socket.recordRequest('gaa', { KID: 4, AX1: index, AY1: 0, AX2: index + span, AY2: span });
  }
}

async function e4kBanIsDumpedOnce(section: Section): Promise<void> {
  await withDirectory(async (directory) => {
    const { socket, stub } = e4kSocket('E4kBan');
    sendMapRequests(socket, 3, 100);
    socket.disconnect();
    stub.waitForJsonResponse = async (): Promise<unknown> => ({ payload: { status: E4K_BANNED, body: null } });
    await stub.login();
    await stub.login();
    await sleep(150);
    const dumps = await dumpsIn(directory);
    socket.kill();
    section.expect('an E4K ban (10012) is dumped once, however many logins it refuses', {
      ok:
        dumps.length === 1 &&
        dumps[0].dump.requests.length === 3 &&
        dumps[0].dump.requests.every(({ outcome }) => outcome === 'pending') &&
        dumps[0].dump.refusal?.status === E4K_BANNED,
      detail: JSON.stringify(dumps),
    });
  });
}

async function nearMissIsDumped(section: Section): Promise<void> {
  await withDirectory(async (directory) => {
    const quiet = e4kSocket('E4kQuiet').socket;
    sendMapRequests(quiet, 19, 100);
    sendMapRequests(quiet, 200, 0);
    const busy = e4kSocket('E4kBusy').socket;
    sendMapRequests(busy, 45, 100);
    await waitForDump(directory);
    await sleep(100);
    const dumps = await dumpsIn(directory);
    quiet.kill();
    busy.kill();
    section.expect('20 wide map requests in 30s are dumped once as a near miss, 19 and one-tile ones are not', {
      ok: dumps.length === 1 && dumps[0].file.endsWith('_E4kBusy_near-miss.json.gz'),
      detail: dumps.map(({ file }) => file).join(', '),
    });
  });
}

async function oldNearMissesArePruned(section: Section): Promise<void> {
  await withDirectory(async (directory) => {
    const names = Array.from({ length: 205 }, (_, index) => `2020-01-01_${String(index).padStart(3, '0')}_near-miss`);
    names.push('2019-01-01_A_ban');
    await Promise.all(names.map((name) => writeFile(path.join(directory, `${name}.json.gz`), '')));
    const { socket } = e4kSocket('E4kPrune');
    sendMapRequests(socket, 20, 100);
    await sleep(400);
    const files = await readdir(directory);
    socket.kill();
    section.expect('only the 200 latest near misses are kept, and every ban', {
      ok: files.length === 201 && files.some((file) => file.endsWith('_ban.json.gz')),
      detail: `${files.length} files`,
    });
  });
}

function historyIsBounded(section: Section): void {
  const history = new RequestHistory();
  const realNow = Date.now;
  let now = realNow();
  Date.now = (): number => now;
  try {
    history.record('old', {});
    now += 10 * 60 * 1000 + 1;
    history.record('recent', {});
    const inWindow = history.snapshot();
    for (let index = 0; index < 10_500; index++) history.record('gaa', { KID: 1, AX1: 0, AY1: 0, AX2: 0, AY2: 0 });
    const kept = history.snapshot().length;
    section.expect('the history holds 10 minutes and at most 10,000 requests', {
      ok: inWindow.length === 1 && inWindow[0].command === 'recent' && kept === 10_000,
      detail: `${inWindow.length} in the window, ${kept} at most`,
    });
  } finally {
    Date.now = realNow;
  }
}

function disabledWithoutDirectory(section: Section): void {
  const { socket } = e4kSocket('E4kOff');
  const recorded = socket.recordRequest('gaa', { KID: 4 });
  socket.kill();
  section.expect('nothing is recorded without REQUEST_DUMP_DIR', { ok: recorded === null, detail: 'recorded' });
}

export async function runRequestDump(report: Report): Promise<void> {
  const section = report.section('request-dump');
  await banIsDumped(section);
  await plainDisconnectionIsNotDumped(section);
  await e4kBanIsDumpedOnce(section);
  await nearMissIsDumped(section);
  await oldNearMissesArePruned(section);
  historyIsBounded(section);
  disabledWithoutDirectory(section);
}
