//                                   __                        __
//    ____   ____   ____           _/  |_____________    ____ |  | __ ___________
//   / ___\ / ___\_/ __ \   ______ \   __\_  __ \__  \ _/ ___\|  |/ // __ \_  __ \
//  / /_/  > /_/  >  ___/  /_____/  |  |  |  | \// __ \\  \___|    <\  ___/|  | \/
//  \___  /\___  / \___  >          |__|  |__|  (____  /\___  >__|_ \\___  >__|
// /_____//_____/      \/                            \/     \/     \/    \/
//
//  Copyrights (c) 2026 - gge-tracker.com & gge-tracker contributors
//
export const DISCOVERY_RETRY_DELAY_MS = 60 * 60 * 1000;

export interface DungeonSquare {
  kid: number;
  x: number;
  y: number;
}

interface PostponedDiscovery {
  week: number;
  squares: DungeonSquare[];
  retryAt: number;
}

export class DungeonDiscoveryBacklog {
  private readonly postponed = new Map<string, PostponedDiscovery>();

  public isWaiting(server: string, now = Date.now()): boolean {
    const discovery = this.postponed.get(server);
    return discovery !== undefined && now < discovery.retryAt;
  }

  public squaresLeft(server: string, week: number): DungeonSquare[] {
    const discovery = this.postponed.get(server);
    return discovery?.week === week ? discovery.squares : [];
  }

  public postpone(server: string, week: number, squares: DungeonSquare[], now = Date.now()): void {
    this.postponed.set(server, { week, squares, retryAt: now + DISCOVERY_RETRY_DELAY_MS });
  }

  public clear(server: string): void {
    this.postponed.delete(server);
  }
}
