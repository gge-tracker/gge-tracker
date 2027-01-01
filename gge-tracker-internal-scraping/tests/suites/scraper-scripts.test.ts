//                                   __                        __
//    ____   ____   ____           _/  |_____________    ____ |  | __ ___________
//   / ___\ / ___\_/ __ \   ______ \   __\_  __ \__  \ _/ ___\|  |/ // __ \_  __ \
//  / /_/  > /_/  >  ___/  /_____/  |  |  |  | \// __ \\  \___|    <\  ___/|  | \/
//  \___  /\___  / \___  >          |__|  |__|  (____  /\___  >__|_ \\___  >__|
// /_____//_____/      \/                            \/     \/     \/    \/
//
//  Copyrights (c) 2027 - gge-tracker.com & gge-tracker contributors
//
import { strict as assert } from 'node:assert';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { after, before, describe, it } from 'node:test';

const ROOT = resolve(__dirname, '../..');
const SCRIPTS_DIR = join(ROOT, 'scripts');
const SCRIPTS = readdirSync(SCRIPTS_DIR).filter((file) => /^run-docker-.*\.sh$/.test(file));
const PASSWORD = `p@ss "quoted" $HOME 'x' \\ #end=1`;

// Given by the scripts themselves, or only read by the compose workers
const SET_ELSEWHERE = new Set([
  ...['ID_SERVER', 'PG_DB', 'MYSQL_DB', 'CLICKHOUSE_DB', 'LOG_SUFFIX', 'CONNECTION_LIMIT', 'LOOT_RESET_CHECK_DAYS'],
  ...['TARGET_PG_DB', 'TARGET_MYSQL_DB', 'TARGET_CLICKHOUSE_DB', 'TARGET_LOG_SUFFIX', 'TARGET_CONNECTION_LIMIT'],
  ...['INTERVAL_MS', 'WORKER_LANES', 'LIVE_LOOT_TICK_MS', 'LIVE_LOOT_MAX_RUNS', 'LIVE_LOOT_BRIDGE_URL'],
  ...['SERVERS_FILE', 'LOOT_BACKFILL_DIR'],
]);

const FAKE_DOCKER = `#!/bin/sh
case "$*" in
  *servers-config.js*) echo 'ID_SERVER=EmpireEx_3; PG_DB=pg; MYSQL_DB=my; CLICKHOUSE_DB=ch; CONNECTION_LIMIT=5'; exit 0 ;;
  run*) ;;
  *) exit 0 ;;
esac
{
  printf 'ARG %s\\n' "$@"
  while [ $# -gt 0 ]; do
    if [ "$1" = -e ]; then
      case "$2" in
        *=*) printf 'ENV %s\\n' "$2" ;;
        *) printf 'ENV %s=%s\\n' "$2" "$(printenv "$2")" ;;
      esac
    fi
    shift
  done
} > "$DOCKER_CALL"
`;

function allowedNames(): Set<string> {
  const source = readFileSync(join(SCRIPTS_DIR, 'lib/scraper-env.sh'), 'utf8');
  const list = /SCRAPER_ENV_NAMES="([^"]+)"/.exec(source)?.[1] ?? '';
  return new Set(list.split(/[\s\\]+/).filter(Boolean));
}

function namesReadByTheCode(): Set<string> {
  const names = new Set<string>();
  for (const file of readdirSync(join(ROOT, 'src')).filter((name) => name.endsWith('.ts'))) {
    const source = readFileSync(join(ROOT, 'src', file), 'utf8');
    for (const match of source.matchAll(/process\.env\.([A-Z\d_]+)|'(DISCORD_[A-Z\d_]+)'/g)) {
      names.add(match[1] ?? match[2]);
    }
  }
  return names;
}

describe('scraper scripts', () => {
  let folder = '';

  before(() => {
    folder = mkdtempSync(join(tmpdir(), 'scraper-scripts-'));
    mkdirSync(join(folder, 'bin'));
    writeFileSync(join(folder, 'bin/docker'), FAKE_DOCKER);
    chmodSync(join(folder, 'bin/docker'), 0o755);
    writeFileSync(join(folder, 'servers.xml'), '<servers/>');
    writeFileSync(
      join(folder, '.env'),
      `# comment\nSQL_USER=user\nSQL_PASSWORD=${PASSWORD}\nADMIN_API_TOKEN=leaked\nCF_API_TOKEN=leaked\n` +
        `CLICKHOUSE_S3_SECRET_KEY=leaked\nXSQL_USER=leaked\n\nLOG_LEVEL=\nENVIRONMENT=production`,
    );
  });

  after(() => rmSync(folder, { recursive: true, force: true }));

  function runScript(script: string, env: Record<string, string> = {}): { status: number | null; call: string[] } {
    const call = join(folder, `${script}.call`);
    const path = join(SCRIPTS_DIR, script);
    // Their '#/bin/sh' first line is no shebang: cron falls back to sh, and only '#!/bin/bash' is honoured
    const shell = readFileSync(path, 'utf8').startsWith('#!/bin/bash') ? 'bash' : 'sh';
    const result = spawnSync(shell, [path, 'FR1'], {
      env: {
        PATH: `${join(folder, 'bin')}:${process.env.PATH}`,
        DOCKER_CALL: call,
        GGE_ENV_FILE: join(folder, '.env'),
        SERVERS_CONFIG_DIR: folder,
        FILL_PAUSE_FILE: join(folder, 'no-pause'),
        CHRONICLE_LOCK: join(folder, 'chronicle.lock'),
        LOOT_BACKFILL_LOCK: join(folder, 'backfill.lock'),
        LOOT_BACKFILL_DIR: join(folder, 'backups'),
        ...env,
      },
      encoding: 'utf8',
      timeout: 20_000,
    });
    let lines: string[] = [];
    try {
      lines = readFileSync(call, 'utf8').split('\n');
    } catch {}
    return { status: result.status, call: lines };
  }

  it('passes every variable the code reads', () => {
    const allowed = allowedNames();
    const missing = [...namesReadByTheCode()].filter((name) => !allowed.has(name) && !SET_ELSEWHERE.has(name));
    assert.deepEqual(missing, [], 'add them to SCRAPER_ENV_NAMES of scripts/lib/scraper-env.sh');
  });

  for (const script of SCRIPTS) {
    it(`${script} gives the container its own variables only`, () => {
      const { status, call } = runScript(script);
      assert.equal(status, 0);
      assert.ok(call.includes('ENV SQL_USER=user'));
      assert.ok(call.includes(`ENV SQL_PASSWORD=${PASSWORD}`), 'the value arrives untouched');
      assert.ok(call.includes('ENV ENVIRONMENT=production'), 'a last line without a newline is read');
      assert.ok(call.includes('ENV LOG_LEVEL='), 'an empty value stays empty');
      assert.ok(!call.some((line) => line.includes('leaked')));
      assert.ok(!call.some((line) => line.startsWith('ARG') && line.includes(PASSWORD)), 'no secret in the arguments');
      assert.ok(!call.some((line) => line.includes('--env-file')));
    });
  }

  it('stops before the container when the .env cannot be read', () => {
    rmSync(join(folder, 'run-docker-fetch.sh.call'), { force: true });
    const { status, call } = runScript('run-docker-fetch.sh', { GGE_ENV_FILE: join(folder, 'absent') });
    assert.equal(status, 1);
    assert.deepEqual(call, []);
  });
});
