//                                   __                        __
//    ____   ____   ____           _/  |_____________    ____ |  | __ ___________
//   / ___\ / ___\_/ __ \   ______ \   __\_  __ \__  \ _/ ___\|  |/ // __ \_  __ \
//  / /_/  > /_/  >  ___/  /_____/  |  |  |  | \// __ \\  \___|    <\  ___/|  | \/
//  \___  /\___  / \___  >          |__|  |__|  (____  /\___  >__|_ \\___  >__|
// /_____//_____/      \/                            \/     \/     \/    \/
//
//  Copyrights (c) 2026 - gge-tracker.com & gge-tracker contributors
//

import { Castle } from './interfaces';

const REMEMBER_MS = 60 * 60_000;

export function castleKey(castle: Castle): string {
  return `${castle[0]},${castle[1]},${castle[2]}`;
}

export interface MissingCastle {
  playerId: number;
  key: string;
}

export class CastleMemory {
  private missing = new Map<string, number>();

  private static idOf(castle: MissingCastle): string {
    return `${castle.playerId}:${castle.key}`;
  }

  public replace(castles: MissingCastle[], at: number): void {
    this.missing = new Map(castles.map((castle) => [CastleMemory.idOf(castle), at]));
  }

  public wasMissing(castle: MissingCastle, at: number): boolean {
    const seenAt = this.missing.get(CastleMemory.idOf(castle));
    return seenAt !== undefined && at > seenAt && at - seenAt <= REMEMBER_MS;
  }
}
