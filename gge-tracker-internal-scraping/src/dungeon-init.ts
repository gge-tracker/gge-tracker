//                                   __                        __
//    ____   ____   ____           _/  |_____________    ____ |  | __ ___________
//   / ___\ / ___\_/ __ \   ______ \   __\_  __ \__  \ _/ ___\|  |/ // __ \_  __ \
//  / /_/  > /_/  >  ___/  /_____/  |  |  |  | \// __ \\  \___|    <\  ___/|  | \/
//  \___  /\___  / \___  >          |__|  |__|  (____  /\___  >__|_ \\___  >__|
// /_____//_____/      \/                            \/     \/     \/    \/
//
//  Copyrights (c) 2025 - gge-tracker.com & gge-tracker contributors
//
import { exit } from 'node:process';
import { parseDungeonInitOptions } from './dungeon-scan-plan';
import { GenericFetchAndSaveBackend } from './main';

const ID_SERVER = process.env.ID_SERVER;
const PG_DB = process.env.PG_DB;
const logSuffix = process.env.LOG_SUFFIX;
const CONNECTION_LIMIT = process.env.CONNECTION_LIMIT;

if (!ID_SERVER || !PG_DB || !logSuffix || !CONNECTION_LIMIT) {
  console.error('Missing required environment variables');
  process.exit(1);
}
const BASE_API_URL: string = `http://empire-api-realtime:3000/${ID_SERVER}/`;
const postgresConfig = {
  host: 'postgres',
  user: process.env.SQL_USER,
  password: process.env.SQL_PASSWORD,
  database: PG_DB,
  port: 5432,
  max: 5,
};

async function executeFillInOrder(): Promise<void> {
  const options = parseDungeonInitOptions(process.argv.slice(2));
  console.log('Starting the dungeon fetcher for ' + logSuffix + '...');
  const generic = new GenericFetchAndSaveBackend(BASE_API_URL, {}, postgresConfig, logSuffix);
  await generic.initDungeons(options);
  console.log('Finished fetching dungeons for ' + logSuffix + '.');
}

function abort(reason: string): never {
  console.error(`\nDungeon init of ${logSuffix} stopped, nothing was stored: ${reason}`);
  exit(1);
}

process.on('SIGINT', () => abort('interrupted'));
process.on('SIGTERM', () => abort('interrupted'));

executeFillInOrder()
  .then(() => exit(0))
  .catch((error: unknown) => abort(error instanceof Error ? error.message : String(error)));
