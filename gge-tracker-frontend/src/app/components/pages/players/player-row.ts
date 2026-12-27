import { ApiPlayerSearchResponse, Player } from '@ggetracker-interfaces/empire-ranking';

export function toPlayerRow(player: ApiPlayerSearchResponse, rank: number, isFavorite: boolean): Player {
  return {
    rank,
    playerId: player.player_id,
    playerName: player.player_name,
    allianceName: player.alliance_name,
    allianceId: player.alliance_id,
    allianceRank: player.alliance_rank,
    mightCurrent: player.might_current,
    mightAllTime: player.might_all_time,
    lootCurrent: player.loot_current ?? 0,
    lootAllTime: player.loot_all_time ?? 0,
    isFavorite,
    honor: player.honor,
    maxHonor: player.max_honor,
    peaceDisabledAt: player.peace_disabled_at,
    updatedAt: player.updated_at,
    level: player.level,
    legendaryLevel: player.legendary_level,
    currentFame: player.current_fame,
    highestFame: player.highest_fame,
    distance: player.calculated_distance,
    remainingRelocationTime: player.remaining_relocation_time,
    allianceHistory: player.alliance_history,
  };
}
