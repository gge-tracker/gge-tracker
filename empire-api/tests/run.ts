/**
 * Orchestrator for the empire-api socket test harness
 */
import { config } from './config.js';
import { Report } from './lib/report.js';
import { runHandshake } from './suites/handshake.js';
import { runRoundtrip } from './suites/roundtrip.js';
import { runMatching } from './suites/matching.js';
import { runReconnect } from './suites/reconnect.js';
import { runLifecycle } from './suites/lifecycle.js';
import { runLogin } from './suites/login.js';
import { runMemory } from './suites/memory.js';
import { runLive } from './suites/live.js';
import { runLatency } from './suites/latency.js';
import { runLiveCastle } from './suites/live-castle.js';
import { runFrameCost } from './suites/frame-cost.js';
import { runTcpFraming } from './suites/tcp-framing.js';
import { runE4kLogin } from './suites/e4k-login.js';
import { runStatusNotifier } from './suites/status-notifier.js';
import { runE4kLive } from './suites/e4k-live.js';
import { runRequestDump } from './suites/request-dump.js';
import { runInstances } from './suites/instances.js';

const SUITES: Record<string, (r: Report) => Promise<void>> = {
  handshake: runHandshake,
  roundtrip: runRoundtrip,
  matching: runMatching,
  latency: runLatency,
  lifecycle: runLifecycle,
  login: runLogin,
  reconnect: runReconnect,
  memory: runMemory,
  'frame-cost': runFrameCost,
  'tcp-framing': runTcpFraming,
  'e4k-login': runE4kLogin,
  'status-notifier': runStatusNotifier,
  'e4k-live': runE4kLive,
  'request-dump': runRequestDump,
  instances: runInstances,
  live: runLive,
  'live-castle': runLiveCastle,
};

const DEFAULT_SUITES = ['handshake', 'roundtrip', 'matching', 'latency', 'lifecycle', 'login', 'reconnect', 'memory', 'frame-cost', 'tcp-framing', 'e4k-login', 'e4k-live', 'request-dump', 'instances', 'status-notifier', 'live', 'live-castle'];

function parseSuites(argv: string[]): string[] {
  const names = argv.filter((a) => !a.startsWith('--'));
  if (names.length === 0) return DEFAULT_SUITES;
  if (names.includes('all')) return DEFAULT_SUITES;
  const invalid = names.filter((n) => !(n in SUITES));
  if (invalid.length > 0) {
    console.error(`Unknown suite(s): ${invalid.join(', ')}. Valid: ${Object.keys(SUITES).join(', ')}, all`);
    process.exit(2);
  }
  return names;
}

async function main(): Promise<void> {
  const requested = parseSuites(process.argv.slice(2));
  const report = new Report();

  console.log('\n  empire-api socket test harness');
  console.log(`  suites : ${requested.join(', ')}`);
  console.log(`  live   : ${config.live ? 'ON (real GGE servers)' : 'off (set EMPIRE_TEST_LIVE=1)'}`);
  console.log(
    `  timing : reconnect base=${process.env.EMPIRE_RECONNECT_BASE_DELAY_SEC}s ` +
      `jitter=${process.env.EMPIRE_RECONNECT_JITTER_SEC}s presleep=${process.env.EMPIRE_RECONNECT_PRESLEEP_MS}ms\n`,
  );

  for (const name of requested) {
    console.log(`▶ ${name}`);
    try {
      await SUITES[name](report);
    } catch (error) {
      report
        .section(name)
        .expect(`${name} suite crashed`, { ok: false, detail: error instanceof Error ? error.message : String(error) });
    }
  }

  process.exit(report.finish());
}

main().catch((error) => {
  console.error('Fatal harness error:', error);
  process.exit(2);
});
