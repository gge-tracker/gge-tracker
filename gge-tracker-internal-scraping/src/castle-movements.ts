//                                   __                        __
//    ____   ____   ____           _/  |_____________    ____ |  | __ ___________
//   / ___\ / ___\_/ __ \   ______ \   __\_  __ \__  \ _/ ___\|  |/ // __ \_  __ \
//  / /_/  > /_/  >  ___/  /_____/  |  |  |  | \// __ \\  \___|    <\  ___/|  | \/
//  \___  /\___  / \___  >          |__|  |__|  (____  /\___  >__|_ \\___  >__|
// /_____//_____/      \/                            \/     \/     \/    \/
//
//  Copyrights (c) 2026 - gge-tracker.com & gge-tracker contributors
//

export const PLAYER_STATE_RETENTION_DAYS = 35;

import { Castle, CastleMovement } from './interfaces';

export type PreviousOwnerLookup = (castleType: number, castleKey: string) => number | null;

const MAIN_CASTLE = 1;

function castleKey(castle: Castle): string {
  return `${castle[0]},${castle[1]},${castle[2]}`;
}

export function mainCastleMove(playerId: number, current: Castle[], next: Castle[]): CastleMovement | null {
  const currentMainCastle = current.find((c) => c[2] === MAIN_CASTLE);
  const newMainCastle = next.find((c) => c[2] === MAIN_CASTLE);
  if (!currentMainCastle || !newMainCastle) return null;
  const [xOld, yOld] = currentMainCastle;
  const [xNew, yNew] = newMainCastle;
  if (xOld === xNew && yOld === yNew) return null;
  return {
    player_id: playerId,
    castle_type: MAIN_CASTLE,
    movement_type: 'move',
    position_x_old: xOld,
    position_y_old: yOld,
    position_x_new: xNew,
    position_y_new: yNew,
  };
}

export function castleMovements(
  playerId: number,
  currentCastles: Castle[] | null,
  newCastles: Castle[] | null,
  previousOwnerOf: PreviousOwnerLookup,
): CastleMovement[] {
  const current = currentCastles && currentCastles.length > 0 ? currentCastles : [];
  const next = newCastles && newCastles.length > 0 ? newCastles : [];
  const currentCastlesMap = new Map(current.map((c) => [castleKey(c), c]));
  const newCastlesMap = new Map(next.map((c) => [castleKey(c), c]));
  const move = mainCastleMove(playerId, current, next);
  const mainCastleMoved = move !== null;

  const removals: CastleMovement[] = [];
  for (const [key, castle] of currentCastlesMap) {
    const [xOld, yOld, type] = castle;
    if (type === MAIN_CASTLE && mainCastleMoved) continue;
    if (newCastlesMap.has(key) || next.some((c) => c[2] === type)) continue;
    removals.push({
      player_id: playerId,
      castle_type: type,
      movement_type: 'remove',
      position_x_old: xOld,
      position_y_old: yOld,
    });
  }

  const additions: CastleMovement[] = [];
  for (const [key, castle] of newCastlesMap) {
    const [xNew, yNew, type] = castle;
    if (type === MAIN_CASTLE && mainCastleMoved) continue;
    if (currentCastlesMap.has(key)) continue;
    additions.push({
      player_id: playerId,
      castle_type: type,
      movement_type: 'add',
      position_x_new: xNew,
      position_y_new: yNew,
      previous_owner_id: previousOwnerOf(type, key),
    });
  }

  return [...(move ? [move] : []), ...removals, ...additions];
}
