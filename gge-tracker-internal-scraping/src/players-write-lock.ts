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

// Held by the hourly fill for its whole run and by each live promotion for its transaction
export const PLAYERS_WRITE_LOCK_KEY = 7_265_004;

// A promotion knows it can trust the lock over the flag
export const PLAYERS_WRITE_LOCK_PARAMETER = 'players_write_lock';

// Cron kills a fill after an hour, so a flag older than this was left by a fill that died
export const FILL_MAX_RUN_MINUTES = 70;
