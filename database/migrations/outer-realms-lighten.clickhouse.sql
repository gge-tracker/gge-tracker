ALTER TABLE ggetracker_global.outer_realms_ranking DROP PROJECTION IF EXISTS proj_by_server_date_rank;
ALTER TABLE ggetracker_global.outer_realms_ranking DROP INDEX IF EXISTS idx_rank;
ALTER TABLE ggetracker_global.outer_realms_ranking DROP INDEX IF EXISTS idx_score;
ALTER TABLE ggetracker_global.outer_realms_ranking DROP INDEX IF EXISTS idx_player_name;
ALTER TABLE ggetracker_global.outer_realms_ranking DROP INDEX IF EXISTS idx_player_name_lower;
ALTER TABLE ggetracker_global.outer_realms_ranking DROP COLUMN IF EXISTS player_name_lower;

ALTER TABLE ggetracker_global.outer_realms_ranking_e4k DROP PROJECTION IF EXISTS proj_by_server_date_rank;
ALTER TABLE ggetracker_global.outer_realms_ranking_e4k DROP INDEX IF EXISTS idx_rank;
ALTER TABLE ggetracker_global.outer_realms_ranking_e4k DROP INDEX IF EXISTS idx_score;
ALTER TABLE ggetracker_global.outer_realms_ranking_e4k DROP INDEX IF EXISTS idx_player_name;
ALTER TABLE ggetracker_global.outer_realms_ranking_e4k DROP INDEX IF EXISTS idx_player_name_lower;
ALTER TABLE ggetracker_global.outer_realms_ranking_e4k DROP COLUMN IF EXISTS player_name_lower;
