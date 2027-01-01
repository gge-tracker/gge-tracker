import { XMLParser } from 'fast-xml-parser';
import fs from 'node:fs';
import path from 'node:path';
import { GgeEmpireSocket } from './empire-socket.js';
import { GgeEmpire4KingdomsTcp } from './empire4kingdoms-tcp.js';

enum GgeXmlServerDescriptionUrls {
  E4K = 'https://gge-tracker.github.io/gge-cdn-mirror-files/e4k.xml',
  EP = 'https://gge-tracker.github.io/gge-cdn-mirror-files/1.xml',
  SP = 'https://gge-tracker.github.io/gge-cdn-mirror-files/39.xml',
  SP_2 = 'https://gge-tracker.github.io/gge-cdn-mirror-files/34.xml',
  NK = 'https://gge-tracker.github.io/gge-cdn-mirror-files/11.xml',
  KA = 'https://gge-tracker.github.io/gge-cdn-mirror-files/68.xml',
  SA_2 = 'https://gge-tracker.github.io/gge-cdn-mirror-files/65.xml',
  VZ = 'https://gge-tracker.github.io/gge-cdn-mirror-files/5.xml',
  SA = 'https://gge-tracker.github.io/gge-cdn-mirror-files/64.xml',
}

// The directory files come from a mirror, and the bridge sends each zone's stored password to the host they name.
const GAME_HOST = /^[\da-z-]+\.goodgamestudios\.com(:\d+)?$/i;

const CONFIG_DIRECTORY = process.env.EMPIRE_CONFIG_DIRECTORY ?? '/app/config';
const CONNECT_STAGGER_MS = 100;
const SECONDARY_INSTANCE_NAME = /^[\w-]{1,64}$/;

export type GgeConfigSocket = GgeEmpireSocket | GgeEmpire4KingdomsTcp;

export interface GgeCredentials {
  USERNAME: string;
  PASSWORD: string;
  SERVER_ID: string;
  ZONE?: string;
}

const LOGIN_FIELDS: readonly (keyof GgeCredentials)[] = ['USERNAME', 'PASSWORD', 'SERVER_ID', 'ZONE'];

export interface GgeConfig {
  instances: string[];
  credentials: any;
  files: { instances: string; credentials: string };
}

export interface GgeInstanceDescriptor {
  zone: string;
  network: keyof typeof GgeXmlServerDescriptionUrls;
  url: string;
  socketClass: typeof GgeEmpireSocket | typeof GgeEmpire4KingdomsTcp;
}

export interface GgeManagedSocket {
  kill: () => void;
  connectMethod: () => Promise<void>;
}

export type GgeInstanceSyncActionType = 'added' | 'updated' | 'removed' | 'unchanged' | 'skipped' | 'unmanaged';

export interface GgeInstanceSyncAction {
  server: string;
  action: GgeInstanceSyncActionType;
  applied: boolean;
  reason?: string;
  network?: string;
  url?: string;
}

export interface GgeInstanceSyncResult {
  dryRun: boolean;
  files: { instances: string; credentials: string };
  summary: {
    allowed: number;
    active: number;
    added: number;
    updated: number;
    removed: number;
    unchanged: number;
    skipped: number;
    unmanaged: number;
  };
  added: string[];
  updated: string[];
  removed: string[];
  unchanged: string[];
  skipped: { server: string; reason: string }[];
  unmanaged: string[];
  actions: GgeInstanceSyncAction[];
}

interface PlannedSocket {
  name: string;
  descriptor: GgeInstanceDescriptor;
  replaces: boolean;
}

interface GgeNetworkDefinition {
  network: keyof typeof GgeXmlServerDescriptionUrls;
  url: string;
  protocol: string;
  socketClass: typeof GgeEmpireSocket | typeof GgeEmpire4KingdomsTcp;
}

const GGE_NETWORKS: GgeNetworkDefinition[] = [
  { network: 'EP', url: GgeXmlServerDescriptionUrls.EP, protocol: 'wss', socketClass: GgeEmpireSocket },
  { network: 'SP', url: GgeXmlServerDescriptionUrls.SP, protocol: 'wss', socketClass: GgeEmpireSocket },
  { network: 'SP_2', url: GgeXmlServerDescriptionUrls.SP_2, protocol: 'wss', socketClass: GgeEmpireSocket },
  { network: 'NK', url: GgeXmlServerDescriptionUrls.NK, protocol: 'wss', socketClass: GgeEmpireSocket },
  { network: 'KA', url: GgeXmlServerDescriptionUrls.KA, protocol: 'wss', socketClass: GgeEmpireSocket },
  { network: 'SA_2', url: GgeXmlServerDescriptionUrls.SA_2, protocol: 'wss', socketClass: GgeEmpireSocket },
  { network: 'VZ', url: GgeXmlServerDescriptionUrls.VZ, protocol: 'wss', socketClass: GgeEmpireSocket },
  { network: 'SA', url: GgeXmlServerDescriptionUrls.SA, protocol: 'wss', socketClass: GgeEmpireSocket },
  { network: 'E4K', url: GgeXmlServerDescriptionUrls.E4K, protocol: 'tcp', socketClass: GgeEmpire4KingdomsTcp },
];

export abstract class SocketService {
  public static readonly managedInstances: Set<string> = new Set<string>();
  private static instances: string[];
  private static credentials: any;

  public static getAllowedInstances(): string[] {
    return SocketService.instances;
  }

  public static getCredentials(header: string): GgeCredentials | null {
    const now = new Date();
    console.log(`[${now.toLocaleString()}] [${header}] Fetching credentials...`);
    if (!SocketService.instances.includes(header)) {
      console.warn(`[${header}] Not in allowed instances.`);
      return null;
    }
    const creds = SocketService.credentials[header];
    if (!creds?.USERNAME || !creds.PASSWORD || !creds.SERVER_ID) {
      console.warn(`[${header}] Missing or incomplete credentials.`);
      return null;
    }
    return creds;
  }

  public static resolveConfigFile(kind: 'instances' | 'credentials'): string {
    const standardPath = path.join(CONFIG_DIRECTORY, `${kind}.json`);
    if (process.env.API_TYPE?.toLowerCase() !== 'realtime') return standardPath;
    const gblPath = path.join(CONFIG_DIRECTORY, `${kind}_gbl.json`);
    if (fs.existsSync(gblPath)) return gblPath;
    console.warn(`[config] API_TYPE=realtime but ${gblPath} is missing: falling back to ${standardPath}.`);
    return standardPath;
  }

  public static readConfig(): GgeConfig {
    const instancesFile = SocketService.resolveConfigFile('instances');
    const credentialsFile = SocketService.resolveConfigFile('credentials');
    const instances = SocketService.readJsonFile(instancesFile);
    const credentials = SocketService.readCredentialsFile(credentialsFile);

    if (!Array.isArray(instances?.allowed)) {
      throw new TypeError(`${instancesFile}: expected an "allowed" array`);
    }

    return {
      instances: instances.allowed,
      credentials,
      files: { instances: instancesFile, credentials: credentialsFile },
    };
  }

  public static readCredentialsFile(file: string): Record<string, GgeCredentials> {
    const credentials = SocketService.readJsonFile(file);
    if (!credentials || typeof credentials !== 'object') {
      throw new TypeError(`${file}: expected an object of credentials`);
    }
    return Object.fromEntries(
      Object.entries(credentials).map(([name, entry]) => [name, SocketService.loginFields(entry)]),
    );
  }

  public static applyConfig(config: GgeConfig): void {
    SocketService.instances = config.instances;
    SocketService.credentials = config.credentials;
  }

  public static async fetchInstanceDescriptors(): Promise<Map<string, GgeInstanceDescriptor>> {
    const networks = await Promise.all(
      GGE_NETWORKS.map((definition) => SocketService.fetchNetworkDescriptors(definition)),
    );
    const descriptors = new Map<string, GgeInstanceDescriptor>();
    for (const network of networks) {
      for (const descriptor of network) {
        if (descriptors.has(descriptor.zone)) {
          console.warn(`[SocketService] zone ${descriptor.zone} is declared by two networks, keeping the first`);
          continue;
        }
        descriptors.set(descriptor.zone, descriptor);
      }
    }
    return descriptors;
  }

  /**
   * The game zone an instance logs into: its credentials' ZONE for a secondary account, else its own name
   */
  public static zoneOfInstance(name: string, credentials: any = SocketService.credentials): string | null {
    const zone = credentials?.[name]?.ZONE;
    if (zone === undefined || zone === null || zone === '' || zone === name) return name;
    if (typeof zone !== 'string' || !SECONDARY_INSTANCE_NAME.test(name)) return null;
    return zone;
  }

  public static credentialsChanged(previous: any, next: any, name: string): boolean {
    const login = (entry: any): string =>
      JSON.stringify([entry?.USERNAME, entry?.PASSWORD, SocketService.zoneOfInstance(name, { [name]: entry })]);
    return login(previous?.[name]) !== login(next?.[name]);
  }

  public static createSocket(
    name: string,
    descriptor: GgeInstanceDescriptor,
    autoReconnect = true,
  ): GgeConfigSocket | null {
    const credentials = SocketService.getCredentials(name);
    if (!credentials) {
      console.log(`[${new Date().toLocaleString()}] [${name}] Error: no user found`);
      return null;
    }
    return new descriptor.socketClass(
      descriptor.url,
      descriptor.zone,
      credentials.USERNAME,
      credentials.PASSWORD,
      autoReconnect,
      name,
    );
  }

  public static async getSockets(): Promise<{ [key: string]: GgeConfigSocket }> {
    const descriptors = await SocketService.fetchInstanceDescriptors();
    const sockets: { [key: string]: GgeConfigSocket } = {};
    for (const name of SocketService.getAllowedInstances()) {
      const described = SocketService.describeInstance(name, descriptors, SocketService.credentials);
      if ('reason' in described) {
        console.warn(`[${name}] Skipped: ${described.reason}.`);
        continue;
      }
      const socket = SocketService.createSocket(name, described.descriptor);
      if (!socket) continue;
      console.log(`[${new Date().toLocaleString()}] [${name}] Matching server found: creating socket...`);
      sockets[name] = socket;
      SocketService.managedInstances.add(name);
    }
    return sockets;
  }

  public static async connectSockets(sockets: { [key: string]: GgeConfigSocket }): Promise<void> {
    for (const socket of Object.values(sockets)) {
      void socket.connect();
      await SocketService.sleep(CONNECT_STAGGER_MS);
    }
  }

  public static restartSockets(sockets: { [key: string]: GgeConfigSocket }): void {
    for (const socket of Object.values(sockets)) {
      void socket.restart();
    }
  }

  public static async syncInstances(
    sockets: { [key: string]: GgeManagedSocket },
    dryRun: boolean,
  ): Promise<GgeInstanceSyncResult> {
    const config = SocketService.readConfig();
    const files = config.files;
    const descriptors = await SocketService.fetchInstanceDescriptors();
    const allowed = config.instances;
    const activeBeforeSync = Object.keys(sockets);
    const actions: GgeInstanceSyncAction[] = [];
    const toAdd: PlannedSocket[] = [];
    const toRemove: string[] = [];

    SocketService.planAdditions(allowed, activeBeforeSync, descriptors, config, actions, toAdd);
    SocketService.planRemovals(allowed, activeBeforeSync, actions, toRemove);

    if (!dryRun) SocketService.applyConfig(config);

    for (const zone of toRemove) {
      if (!dryRun) SocketService.killManagedSocket(sockets, zone);
      actions.push({ server: zone, action: 'removed', applied: !dryRun });
    }

    for (const { name, descriptor, replaces } of toAdd) {
      const action: GgeInstanceSyncAction = {
        server: name,
        action: replaces ? 'updated' : 'added',
        applied: false,
        network: descriptor.network,
        url: descriptor.url,
      };
      if (dryRun) {
        actions.push(action);
        continue;
      }
      if (replaces) SocketService.killManagedSocket(sockets, name);
      const socket = SocketService.createSocket(name, descriptor);
      if (!socket) {
        actions.push({ ...action, action: 'skipped', reason: 'missing or incomplete credentials' });
        continue;
      }
      sockets[name] = socket;
      SocketService.managedInstances.add(name);
      void socket.connectMethod();
      action.applied = true;
      actions.push(action);
      await SocketService.sleep(CONNECT_STAGGER_MS);
    }

    return SocketService.buildSyncResult(dryRun, files, activeBeforeSync.length, allowed.length, actions);
  }

  public static initialize(): void {
    SocketService.instances = [];
    SocketService.credentials = {};
    const instancesFile = SocketService.resolveConfigFile('instances');
    try {
      SocketService.instances = SocketService.readJsonFile(instancesFile).allowed;
      console.log(`Loaded ${instancesFile} successfully.`);
    } catch (error) {
      console.error(`Error: Failed to load ${instancesFile}:`, error.message);
      setTimeout(
        () => {
          console.log('Exiting after 10 minutes of waiting for instances.json to be fixed.');
          throw new Error('File instances.json not found or invalid');
        },
        10 * 60 * 1000,
      );
    }

    const credentialsFile = SocketService.resolveConfigFile('credentials');
    try {
      SocketService.credentials = SocketService.readCredentialsFile(credentialsFile);
    } catch (error) {
      console.error(`Error: No ${credentialsFile} found or failed to parse:`, error.message);
      setTimeout(
        () => {
          console.log('Exiting after 10 minutes of waiting for credentials.json to be fixed.');
          throw new Error('File credentials.json not found or invalid');
        },
        10 * 60 * 1000,
      );
    }
  }

  private static planAdditions(
    allowed: string[],
    activeBeforeSync: string[],
    descriptors: Map<string, GgeInstanceDescriptor>,
    config: { credentials: any },
    actions: GgeInstanceSyncAction[],
    toAdd: PlannedSocket[],
  ): void {
    for (const name of allowed) {
      const active = activeBeforeSync.includes(name);
      const replaces =
        active &&
        SocketService.managedInstances.has(name) &&
        SocketService.credentialsChanged(SocketService.credentials, config.credentials, name);
      if (active && !replaces) {
        actions.push({ server: name, action: 'unchanged', applied: false });
        continue;
      }
      const described = SocketService.describeInstance(name, descriptors, config.credentials);
      if ('reason' in described) {
        actions.push({ server: name, action: 'skipped', applied: false, reason: described.reason });
        continue;
      }
      if (!SocketService.credentialsAreUsable(config.credentials, name)) {
        actions.push({
          server: name,
          action: 'skipped',
          applied: false,
          reason: 'missing or incomplete credentials',
          network: described.descriptor.network,
        });
        continue;
      }
      toAdd.push({ name, descriptor: described.descriptor, replaces });
    }
  }

  private static planRemovals(
    allowed: string[],
    activeBeforeSync: string[],
    actions: GgeInstanceSyncAction[],
    toRemove: string[],
  ): void {
    for (const zone of activeBeforeSync) {
      if (allowed.includes(zone)) continue;
      if (SocketService.managedInstances.has(zone)) {
        toRemove.push(zone);
        continue;
      }
      actions.push({
        server: zone,
        action: 'unmanaged',
        applied: false,
        reason: 'socket was not created from the configuration files',
      });
    }
  }

  private static killManagedSocket(sockets: { [key: string]: GgeManagedSocket }, zone: string): void {
    try {
      sockets[zone].kill();
    } catch (error) {
      console.warn(`[${zone}] Error while killing socket:`, error instanceof Error ? error.message : error);
    } finally {
      delete sockets[zone];
      SocketService.managedInstances.delete(zone);
    }
  }

  private static readJsonFile(file: string): any {
    return JSON.parse(fs.readFileSync(file).toString());
  }

  private static loginFields(entry: any): GgeCredentials {
    const login: any = {};
    for (const field of LOGIN_FIELDS) {
      if (entry?.[field] !== undefined) login[field] = entry[field];
    }
    return login;
  }

  private static describeInstance(
    name: string,
    descriptors: Map<string, GgeInstanceDescriptor>,
    credentials: any,
  ): { descriptor: GgeInstanceDescriptor } | { reason: string } {
    const zone = SocketService.zoneOfInstance(name, credentials);
    if (zone === null) return { reason: 'a secondary account name must be letters, digits, "_" or "-"' };
    const descriptor = descriptors.get(zone);
    if (!descriptor) return { reason: `no matching instance for zone ${zone} in the GGE network description files` };
    return { descriptor };
  }

  private static credentialsAreUsable(credentials: any, zone: string): boolean {
    const entry = credentials?.[zone];
    return Boolean(entry?.USERNAME && entry?.PASSWORD && entry?.SERVER_ID);
  }

  private static async fetchNetworkDescriptors(definition: GgeNetworkDefinition): Promise<GgeInstanceDescriptor[]> {
    const response = await fetch(definition.url, { signal: AbortSignal.timeout(60 * 1000) });
    const data = new XMLParser().parse(await response.text());
    if (!Array.isArray(data.network.instances.instance)) {
      data.network.instances.instance = [data.network.instances.instance];
    }
    return data.network.instances.instance
      .filter((server: { zone: string; server: string }) => {
        if (GAME_HOST.test(String(server.server))) return true;
        console.warn(`[SocketService] ${definition.network}: zone ${server.zone} names an unexpected host, skipped`);
        return false;
      })
      .map((server: { zone: string; server: string }) => ({
        zone: server.zone,
        network: definition.network,
        url: `${definition.protocol}://${server.server}`,
        socketClass: definition.socketClass,
      }));
  }

  private static buildSyncResult(
    dryRun: boolean,
    files: Record<string, string>,
    activeCount: number,
    allowedCount: number,
    actions: GgeInstanceSyncAction[],
  ): GgeInstanceSyncResult {
    const byAction = (action: GgeInstanceSyncActionType): GgeInstanceSyncAction[] =>
      actions.filter((entry) => entry.action === action);
    const added = byAction('added').map((entry) => entry.server);
    const updated = byAction('updated').map((entry) => entry.server);
    const removed = byAction('removed').map((entry) => entry.server);
    const unchanged = byAction('unchanged').map((entry) => entry.server);
    const skipped = byAction('skipped').map((entry) => ({ server: entry.server, reason: entry.reason }));
    const unmanaged = byAction('unmanaged').map((entry) => entry.server);
    return {
      dryRun,
      files: { instances: files.instances, credentials: files.credentials },
      summary: {
        allowed: allowedCount,
        active: activeCount,
        added: added.length,
        updated: updated.length,
        removed: removed.length,
        unchanged: unchanged.length,
        skipped: skipped.length,
        unmanaged: unmanaged.length,
      },
      added,
      updated,
      removed,
      unchanged,
      skipped,
      unmanaged,
      actions,
    };
  }

  private static sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }
}
