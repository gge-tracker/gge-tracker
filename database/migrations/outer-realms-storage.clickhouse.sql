CREATE TABLE IF NOT EXISTS ggetracker_global.outer_realms_live
(
    game              LowCardinality(String),
    fetch_date        DateTime CODEC(Delta, ZSTD(1)),
    rank              UInt16 CODEC(Delta, ZSTD(1)),
    player_id         UInt32 CODEC(ZSTD(1)),
    player_name       String CODEC(ZSTD(1)),
    server            LowCardinality(String),
    score             UInt32 CODEC(ZSTD(1)),
    level             UInt8 CODEC(ZSTD(1)),
    legendary_level   UInt16 CODEC(ZSTD(1)),
    might             UInt32 CODEC(ZSTD(1)),
    castle_position_x Nullable(Int16) CODEC(ZSTD(1)),
    castle_position_y Nullable(Int16) CODEC(ZSTD(1))
)
ENGINE = MergeTree
PARTITION BY toYYYYMMDD(fetch_date)
ORDER BY (game, fetch_date, rank)
TTL fetch_date + INTERVAL 14 DAY
SETTINGS index_granularity = 8192, ttl_only_drop_parts = 1;

CREATE TABLE IF NOT EXISTS ggetracker_global.outer_realms_history
(
    game              LowCardinality(String),
    player_id         UInt32 CODEC(ZSTD(3)),
    fetch_date        DateTime CODEC(Delta, ZSTD(3)),
    player_name       String CODEC(ZSTD(3)),
    server            LowCardinality(String),
    score             UInt32 CODEC(ZSTD(3)),
    rank              UInt16 CODEC(Delta, ZSTD(3)),
    level             UInt8 CODEC(ZSTD(3)),
    legendary_level   UInt16 CODEC(ZSTD(3)),
    might             UInt32 CODEC(ZSTD(3)),
    castle_position_x Nullable(Int16) CODEC(ZSTD(3)),
    castle_position_y Nullable(Int16) CODEC(ZSTD(3))
)
ENGINE = ReplacingMergeTree
PARTITION BY toYYYYMM(fetch_date)
ORDER BY (game, player_id, fetch_date)
SETTINGS index_granularity = 8192;

CREATE MATERIALIZED VIEW IF NOT EXISTS ggetracker_global.outer_realms_live_to_history
TO ggetracker_global.outer_realms_history
AS SELECT
    game,
    player_id,
    fetch_date,
    player_name,
    server,
    score,
    rank,
    level,
    legendary_level,
    might,
    castle_position_x,
    castle_position_y
FROM ggetracker_global.outer_realms_live;

CREATE TABLE IF NOT EXISTS ggetracker_global.outer_realms_snapshots
(
    game       LowCardinality(String),
    fetch_date DateTime CODEC(Delta, ZSTD(1)),
    players    UInt32
)
ENGINE = ReplacingMergeTree
ORDER BY (game, fetch_date)
SETTINGS index_granularity = 8192;
