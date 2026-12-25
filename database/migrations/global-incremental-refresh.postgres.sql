SELECT to_regclass('public.global_players') IS NOT NULL AS has_global_players,
  to_regclass('public.grand_tournament') IS NOT NULL AS has_grand_tournament \gset

\if :has_global_players
CREATE INDEX CONCURRENTLY IF NOT EXISTS global_players_might_idx ON global_players (might_current);
\endif

\if :has_grand_tournament
CREATE TABLE IF NOT EXISTS grand_tournament_hours (
  game varchar(3) NOT NULL,
  event_id integer NOT NULL,
  hour timestamp without time zone NOT NULL,
  PRIMARY KEY (game, event_id, hour)
);

INSERT INTO grand_tournament_hours (game, event_id, hour)
SELECT DISTINCT game, event_id, date_trunc('hour', created_at)
FROM grand_tournament
WHERE event_id IS NOT NULL AND created_at IS NOT NULL
ON CONFLICT DO NOTHING;
\endif

SELECT EXISTS (
    SELECT 1 FROM pg_class WHERE oid = to_regclass('public.global_ranking') AND relkind = 'm'
  ) AS has_old_ranking,
  EXISTS (
    SELECT 1 FROM pg_class WHERE oid = to_regclass('public.grand_tournament_hours_mv') AND relkind = 'm'
  ) AS has_old_hours \gset

\if :has_old_ranking
BEGIN;
SET LOCAL lock_timeout = '5s';
DROP MATERIALIZED VIEW global_ranking;
CREATE VIEW global_ranking AS
  SELECT region, id,
    (SELECT COUNT(*) + 1 FROM global_players other WHERE other.might_current > player.might_current) AS global_rank
  FROM global_players player;
COMMIT;
\endif

\if :has_old_hours
BEGIN;
SET LOCAL lock_timeout = '5s';
DROP MATERIALIZED VIEW grand_tournament_hours_mv;
CREATE VIEW grand_tournament_hours_mv AS SELECT game, event_id, hour FROM grand_tournament_hours;
COMMIT;
\endif
