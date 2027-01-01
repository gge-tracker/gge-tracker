import { ServerEntry, ServerKind } from '@ggetracker-services/server.service';

export type ServerSectionId = 'recent' | ServerKind;

export interface ServerSection {
  id: ServerSectionId;
  servers: ServerEntry[];
}

const KIND_ORDER: ServerKind[] = ['ep', 'e4k', 'partner'];

const KIND_ALIASES: Record<ServerKind, string> = {
  ep: 'goodgame empire gge ep',
  e4k: 'empire four kingdoms e4k 4k',
  partner: 'partner',
};

export class ServerDirectory {
  private readonly byKind: Map<ServerKind, ServerEntry[]>;
  private readonly haystacks = new Map<ServerEntry, string>();

  constructor(servers: ServerEntry[], locale: string, sectionTitles: Record<ServerKind, string>) {
    const collator = new Intl.Collator(locale, { numeric: true, sensitivity: 'base' });
    const regionNames = [locale, navigator.language, 'en'].map((l) => ServerDirectory.regionNames(l));
    this.byKind = new Map(
      KIND_ORDER.map((kind) => [
        kind,
        servers.filter((s) => s.kind === kind).sort((a, b) => collator.compare(a.label, b.label)),
      ]),
    );
    for (const server of servers) {
      const words = [
        server.name,
        server.code,
        server.shortCode,
        server.ggeServerName,
        ...regionNames.map((names) => ServerDirectory.countryName(names, server.country)),
        KIND_ALIASES[server.kind],
        sectionTitles[server.kind],
      ];
      this.haystacks.set(server, ServerDirectory.normalize(words.join(' ')));
    }
  }

  public static normalize(value: string): string {
    return value
      .normalize('NFD')
      .replaceAll(/\p{Diacritic}/gu, '')
      .toLowerCase()
      .trim();
  }

  private static regionNames(locale: string): Intl.DisplayNames | undefined {
    try {
      return new Intl.DisplayNames([locale], { type: 'region' });
    } catch {
      return undefined;
    }
  }

  private static countryName(names: Intl.DisplayNames | undefined, country: string): string {
    if (!names || !/^[A-Z]{2}$/.test(country)) return '';
    try {
      return names.of(country) ?? '';
    } catch {
      return '';
    }
  }

  public sections(query: string, recent: ServerEntry[]): ServerSection[] {
    const tokens = ServerDirectory.normalize(query).split(/\s+/).filter(Boolean);
    const matches = (server: ServerEntry): boolean =>
      tokens.every((token) => this.haystacks.get(server)?.includes(token));
    const sections: ServerSection[] = [];
    if (tokens.length === 0 && recent.length > 1) {
      sections.push({ id: 'recent', servers: recent });
    }
    for (const [kind, servers] of this.byKind) {
      const visible = tokens.length === 0 ? servers : servers.filter((s) => matches(s));
      if (visible.length > 0) sections.push({ id: kind, servers: visible });
    }
    return sections;
  }
}
