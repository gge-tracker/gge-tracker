import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Report, Section } from '../lib/report.js';
import { GgeEmpire4KingdomsTcp } from '../../src/utils/ws/empire4kingdoms-tcp.js';
import { GgeInstanceDescriptor, SocketService } from '../../src/utils/ws/sockets.js';

const ZONE = 'EmpirefourkingdomsExGG_28';
const SECONDARY = 'EmpirefourkingdomsExGG_28-storm';
const ACCOUNT = { USERNAME: 'user', PASSWORD: 'password', SERVER_ID: 'DE2' };

const descriptor: GgeInstanceDescriptor = {
  zone: ZONE,
  network: 'E4K',
  url: 'tcp://127.0.0.1:9',
  socketClass: GgeEmpire4KingdomsTcp,
};

function zoneResolution(section: Section): void {
  const credentials = {
    [ZONE]: ACCOUNT,
    [SECONDARY]: { ...ACCOUNT, ZONE },
    'bad name': { ...ACCOUNT, ZONE },
  };
  section.expect('an entry without ZONE logs into the zone it is named after', {
    ok: SocketService.zoneOfInstance(ZONE, credentials) === ZONE,
  });
  section.expect('a secondary entry logs into the zone its ZONE names', {
    ok: SocketService.zoneOfInstance(SECONDARY, credentials) === ZONE,
  });
  section.expect('a secondary name that cannot be a URL segment is refused', {
    ok: SocketService.zoneOfInstance('bad name', credentials) === null,
  });
}

function secondarySocketIdentity(section: Section): void {
  SocketService.applyConfig({
    instances: [ZONE, SECONDARY],
    credentials: { [ZONE]: ACCOUNT, [SECONDARY]: { ...ACCOUNT, USERNAME: 'second', ZONE } },
    files: { instances: '-', credentials: '-' },
  });
  const primary = SocketService.createSocket(ZONE, descriptor, false);
  const secondary = SocketService.createSocket(SECONDARY, descriptor, false);
  section.expect('both accounts log into the same game zone', {
    ok: primary?.gameZone === ZONE && secondary?.gameZone === ZONE,
    detail: `${primary?.gameZone} / ${secondary?.gameZone}`,
  });
  section.expect('the secondary account reports metrics under its own name', {
    ok: primary?.metricsLabels.server === ZONE && secondary?.metricsLabels.server === SECONDARY,
    detail: `${primary?.metricsLabels.server} / ${secondary?.metricsLabels.server}`,
  });
  section.expect('the secondary account logs in with its own credentials', {
    ok: (secondary as unknown as { username: string })?.username === 'second',
  });
}

function credentialChanges(section: Section): void {
  const before = { [ZONE]: ACCOUNT, [SECONDARY]: { ...ACCOUNT, ZONE } };
  const changed = (after: object, name = ZONE): boolean => SocketService.credentialsChanged(before, after, name);
  section.expect('the same account needs no new socket', {
    ok: !changed({ [ZONE]: { ...ACCOUNT } }),
  });
  section.expect('a new password needs a new socket', {
    ok: changed({ [ZONE]: { ...ACCOUNT, PASSWORD: 'new' } }),
  });
  section.expect('a new username needs a new socket', {
    ok: changed({ [ZONE]: { ...ACCOUNT, USERNAME: 'new' } }),
  });
  section.expect('a secondary account moved to another zone needs a new socket', {
    ok: changed({ [SECONDARY]: { ...ACCOUNT, ZONE: 'EmpirefourkingdomsExGG_30' } }, SECONDARY),
  });
  section.expect('a ZONE naming the account itself is the same login', {
    ok: !changed({ [ZONE]: { ...ACCOUNT, ZONE } }),
  });
}

function bookkeepingFieldsIgnored(section: Section): void {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'credentials-'));
  const file = path.join(directory, 'credentials_gbl.json');
  const lent = { ...ACCOUNT, ISSUER_ID: '42', ISSUER_NAME: 'lender' };
  fs.writeFileSync(file, JSON.stringify({ [ZONE]: lent, [SECONDARY]: { ...lent, ZONE } }));
  try {
    const loaded = SocketService.readCredentialsFile(file);
    section.expect('the bridge keeps only the login fields of a credentials entry', {
      ok: JSON.stringify(loaded[ZONE]) === JSON.stringify(ACCOUNT) && loaded[SECONDARY]?.ZONE === ZONE,
      detail: Object.keys(loaded[ZONE] ?? {}).join(','),
    });
    section.expect('adding issuer fields needs no new socket', {
      ok: !SocketService.credentialsChanged({ [ZONE]: ACCOUNT }, loaded, ZONE),
    });
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

export async function runInstances(report: Report): Promise<void> {
  const section = report.section('instances');
  zoneResolution(section);
  secondarySocketIdentity(section);
  credentialChanges(section);
  bookkeepingFieldsIgnored(section);
}
