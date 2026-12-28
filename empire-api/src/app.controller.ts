import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { HeadersUtilities } from './utils/nested-headers.js';
import { GgeEmpireSocket } from './utils/ws/empire-socket.js';
import { GgeEmpire4KingdomsSocket } from './utils/ws/empire4kingdoms-socket.js';
import { GgeLiveTemporaryServerSocket } from './utils/ws/live-temporary-server-socket.js';
import { GgeE4kLiveTemporaryServerTcp } from './utils/ws/e4k-live-temporary-server-tcp.js';
import { GgeEmpire4KingdomsTcp } from './utils/ws/empire4kingdoms-tcp.js';
import { JsonFramePayload } from './utils/ws/json-frame-payload.js';
import { SocketService } from './utils/ws/sockets.js';
import { answerBudgetKey } from './utils/answer-budget-key.js';
import {
  GgeCommandOutcome,
  recordCommand,
  recordCommandSerialized,
  renderMetrics,
  startEventLoopLagProbe,
} from './utils/metrics.js';

interface CommandInterface {
  [key: string]: {
    [key: string]: string;
  };
}

const __dirname = import.meta.dirname;
let commands: CommandInterface;
let instancesSyncRunning = false;

class QueueOverflowError extends Error {
  public name = 'QueueOverflowError';
}

const MAX_QUEUED_PER_MATCH = 16;
const UNKNOWN_SERVER_LABELS = { server: 'unknown', command: '-' };
const inFlight = new Map<string, { chain: Promise<unknown>; queued: number }>();

/**
 * Serializes requests the game answer could not be told apart from each other
 */
async function withExclusiveMatch<T>(key: string, run: () => Promise<T>): Promise<T> {
  const pending = inFlight.get(key);
  if (pending && pending.queued >= MAX_QUEUED_PER_MATCH) {
    throw new QueueOverflowError('Too many identical requests are already queued');
  }
  const entry = pending ?? { chain: Promise.resolve(), queued: 0 };
  entry.queued++;
  const result = entry.chain.then(run, run);
  entry.chain = result.then(
    () => {},
    () => {},
  );
  inFlight.set(key, entry);
  try {
    return await result;
  } finally {
    entry.queued--;
    if (entry.queued === 0 && inFlight.get(key) === entry) inFlight.delete(key);
  }
}

function loadCommands(): void {
  commands = JSON.parse(fs.readFileSync(path.join(__dirname, 'data', 'commands.json')).toString());
}

function isDryRunRequested(request: express.Request): boolean {
  const raw = request.query.dryRun ?? request.query['dry-run'] ?? (request.body as { dryRun?: unknown })?.dryRun;
  if (raw === undefined) return false;
  if (typeof raw === 'boolean') return raw;
  return ['', '1', 'true', 'yes'].includes(String(raw).toLowerCase());
}

loadCommands();
startEventLoopLagProbe();

/**
 * Maps the headers of a sent command onto the headers the answer is matched against
 * A command with no mapping is answered under the very headers it was sent with
 */
function buildResponseHeaders(command: string, messageHeaders: Record<string, unknown>): Record<string, unknown> {
  if (!Object.hasOwn(commands, command)) return messageHeaders;
  const responseHeaders = {};
  for (const [messageKey, responsePath] of Object.entries(commands[command])) {
    if (messageKey in messageHeaders) {
      HeadersUtilities.setNestedValue(responseHeaders, responsePath, messageHeaders[messageKey]);
    }
  }
  return responseHeaders;
}

const ANSWERED_AS: Record<string, string> = { jca: 'jaa' };
const BODYLESS_ERRORS: Record<string, readonly string[]> = { jca: ['jaa', 'jca'], gdi: ['gdi'] };

// Spliced by hand so a payload the game already serialized is never parsed into objects and stringified again
function answerBody(server: string, command: string, payload: JsonFramePayload): string {
  const envelope = `{"server":${JSON.stringify(server)},"command":${JSON.stringify(command)}`;
  return `${envelope},"return_code":${JSON.stringify(payload.status)},"content":${payload.toJson()}}`;
}

const COMMAND_NAME = /^\w{1,32}$/;

function isServiceCaller(request: express.Request): boolean {
  if (request.headers.origin !== undefined) return false;
  const fetchSite = request.headers['sec-fetch-site'];
  if (fetchSite !== undefined && fetchSite !== 'none') return false;
  const host = (request.headers.host ?? '').replace(/:\d+$/, '');
  return host === 'localhost' || /^[\d.]+$/.test(host) || /^\[[\d:a-f]+\]$/i.test(host) || /^[\w-]+$/.test(host);
}

export default function createApp(sockets: {
  [x: string]: GgeEmpire4KingdomsSocket | GgeEmpireSocket | GgeLiveTemporaryServerSocket | GgeEmpire4KingdomsTcp;
}): express.Express {
  const app = express();
  app.use(express.json());

  app.use((request, response, next) => {
    if (!isServiceCaller(request)) {
      response.status(403).json({ error: 'Forbidden' });
      return;
    }
    next();
  });

  app.delete('/server/:server', async (request, response) => {
    try {
      const { server } = request.params;
      if (!server) {
        response.status(400).json({ error: 'Missing parameters' });
        return;
      }
      if (Object.hasOwn(sockets, server)) {
        try {
          sockets[server].kill();
        } catch {
          // Silently ignore errors during kill
        } finally {
          delete sockets[server];
        }
        response.status(200).json({ message: 'Server deleted' });
      } else {
        response.status(404).json({ error: 'Server not found' });
      }
    } catch (error) {
      response.status(500).json({ error: error.message });
    }
  });

  app.post('/server/:server/reconnect', async (request, response) => {
    try {
      const { server } = request.params;
      if (!server) {
        response.status(400).json({ error: 'Missing parameters' });
        return;
      }
      if (Object.hasOwn(sockets, server)) {
        await sockets[server].restart(true);
        response.status(200).json({ message: 'Server reconnecting' });
      } else {
        response.status(404).json({ error: 'Server not found' });
      }
    } catch (error) {
      response.status(500).json({ error: error.message });
    }
  });

  app.post('/refresh-commands', (request, response) => {
    try {
      loadCommands();
      response.json({
        success: true,
        commands: Object.keys(commands),
      });
    } catch (error: unknown) {
      console.error(error);
      response.status(500).json({
        success: false,
        error: (error as Error).message,
      });
    }
  });

  /**
   * Reconciles the live sockets with the mounted configuration volume
   * connects the instances that were added to instances.json, kills the ones that were removed,
   * and reconnects the ones whose credentials changed
   * Pass '?dryRun=1' to get the delta without applying it
   */
  app.post('/instances/sync', async (request, response) => {
    const dryRun = isDryRunRequested(request);
    if (instancesSyncRunning) {
      response.status(409).json({ error: 'An instances sync is already running' });
      return;
    }
    instancesSyncRunning = true;
    try {
      const result = await SocketService.syncInstances(sockets, dryRun);
      console.log(
        `[instances/sync]${dryRun ? ' [dry-run]' : ''} added: ${result.summary.added}, ` +
          `updated: ${result.summary.updated}, ` +
          `removed: ${result.summary.removed}, unchanged: ${result.summary.unchanged}, ` +
          `skipped: ${result.summary.skipped}, unmanaged: ${result.summary.unmanaged}`,
      );
      response.status(200).json({ success: true, ...result });
    } catch (error: unknown) {
      console.error('[instances/sync] Failed:', error);
      response.status(500).json({ success: false, dryRun, error: (error as Error).message });
    } finally {
      instancesSyncRunning = false;
    }
  });

  app.post('/server', async (request, response) => {
    try {
      const {
        server,
        socket_url,
        password,
        username,
        serverType,
        autoReconnect = false,
      } = request.body as {
        server: string;
        socket_url: string;
        password: string;
        username: string;
        serverType: string;
        autoReconnect: boolean;
      };
      if (!(server && socket_url && password && username)) {
        response.status(400).json({ error: 'Missing parameters' });
        return;
      }
      const regex = /^[\dA-Za-z-]+\.goodgamestudios\.com$/;
      if (!regex.test(socket_url)) {
        response.status(400).json({ error: 'Invalid socket URL' });
        return;
      }
      if (Object.hasOwn(sockets, server)) {
        try {
          sockets[server].kill();
        } catch {
          // Silently ignore errors during kill
        } finally {
          delete sockets[server];
        }
      }
      let socketServer:
        | GgeEmpire4KingdomsSocket
        | GgeEmpireSocket
        | GgeLiveTemporaryServerSocket
        | GgeEmpire4KingdomsTcp
        | GgeE4kLiveTemporaryServerTcp;
      switch (serverType) {
        case 'ep': {
          socketServer = new GgeEmpireSocket('wss://' + socket_url, server, username, password, autoReconnect);
          break;
        }
        case 'e4k': {
          socketServer = new GgeEmpire4KingdomsTcp('tcp://' + socket_url, server, username, password, autoReconnect);
          break;
        }
        case 'e4k-live': {
          socketServer = new GgeE4kLiveTemporaryServerTcp('tcp://' + socket_url, server, username, password);
          break;
        }
        default: {
          socketServer = new GgeLiveTemporaryServerSocket('wss://' + socket_url, server, username, password);
          break;
        }
      }
      sockets[server] = socketServer;
      void socketServer.connectMethod();
      response.status(200).json({ message: 'Server added' });
    } catch (error) {
      response.status(500).json({ error: error.message });
    }
  });

  app.get('/:server/:command/:headers', async (request, response) => {
    const startedAt = process.hrtime.bigint();
    const requestedServer = request.params.server;
    const requestedCommand = request.params.command;
    const requestLabels = { server: requestedServer, command: requestedCommand };
    const settle = (outcome: GgeCommandOutcome, labels = requestLabels): void => {
      recordCommand(labels.server, labels.command, outcome, Number(process.hrtime.bigint() - startedAt) / 1e9);
    };

    if (!COMMAND_NAME.test(requestedCommand)) {
      settle('not_found', UNKNOWN_SERVER_LABELS);
      response.status(400).json({ error: 'Invalid command' });
      return;
    }
    if (!Object.hasOwn(sockets, requestedServer)) {
      settle('not_found', UNKNOWN_SERVER_LABELS);
      response.status(404).json({ error: 'Server not found' });
      return;
    }
    if (!sockets[requestedServer]?.connected.isSet) {
      settle('not_connected');
      response.status(500).json({ error: 'Server not connected' });
      return;
    }

    let responseHeaders = {};
    try {
      if (request.params.headers === 'null') {
        request.params.headers = '';
      }
      const messageHeaders = JSON.parse(`{${request.params.headers}}`);
      responseHeaders = buildResponseHeaders(request.params.command, messageHeaders);

      const answeringCommand = ANSWERED_AS[requestedCommand] ?? requestedCommand;
      const budgetKey = answerBudgetKey(requestedCommand, messageHeaders);
      const matchKey = `${requestedServer}|${answeringCommand}|${JSON.stringify(responseHeaders)}`;
      if (inFlight.has(matchKey)) recordCommandSerialized(requestedServer, requestedCommand);

      const jsonResponse = await withExclusiveMatch(matchKey, async () => {
        const socket = sockets[requestedServer];
        const recorded = socket.recordRequest(requestedCommand, messageHeaders);
        socket.sendJsonCommand(requestedCommand, messageHeaders);
        try {
          const answer = await socket.waitForJsonResponse(
            answeringCommand,
            responseHeaders,
            socket.answerBudgetMs(budgetKey),
            BODYLESS_ERRORS[requestedCommand],
          );
          socket.recordAnswer(recorded, answer.payload);
          return answer;
        } catch (error) {
          socket.recordTimeout(recorded);
          throw error;
        }
      });
      sockets[requestedServer].recordCommandAnswer(budgetKey, Number(process.hrtime.bigint() - startedAt) / 1e6);
      settle(jsonResponse.payload.status === 0 ? 'ok' : 'game_error');
      response
        .status(200)
        .type('application/json')
        .send(answerBody(requestedServer, jsonResponse.payload.command, jsonResponse.payload));
    } catch (error: unknown) {
      const rejected = error instanceof QueueOverflowError;
      settle(rejected ? 'rejected' : 'timeout');
      response.status(rejected ? 503 : 200).json({
        error: rejected ? error.message : 'Timeout',
        server: requestedServer,
        command: ANSWERED_AS[requestedCommand] ?? requestedCommand,
        response_headers: responseHeaders,
        return_code: -1,
      });
    }
  });

  app.get('/status', async (request, response) => {
    const status = {};
    for (const [server, socket] of Object.entries(sockets)) {
      status[server] = socket.connected.isSet;
    }
    response.status(200).json(status);
  });

  app.get('/metrics', (request, response) => {
    response.status(200).type('text/plain; version=0.0.4').send(renderMetrics(sockets));
  });

  app.get('/', (request, response) => response.status(200).send('API running'));

  return app;
}
