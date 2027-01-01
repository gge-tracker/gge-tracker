CREATE TABLE IF NOT EXISTS ggetracker_global.player_live_loot
(
    `server` LowCardinality(String),
    `player_id` UInt32,
    `read_at` DateTime CODEC(DoubleDelta, ZSTD(1)),
    `rank` UInt32,
    `loot` UInt64 CODEC(Delta, ZSTD(1)),
    `might` UInt64 CODEC(Delta, ZSTD(1)),
    `alliance_id` Int32,
    `honor` Int32,
    `peace_until` Nullable(DateTime),
    `castles` Array(Tuple(x UInt16, y UInt16, type UInt8)) CODEC(ZSTD(3))
)
ENGINE = MergeTree
PARTITION BY toDate(read_at)
ORDER BY (server, player_id, read_at)
TTL read_at + toIntervalDay(7)
SETTINGS ttl_only_drop_parts = 1, index_granularity = 8192;

CREATE TABLE IF NOT EXISTS ggetracker_global.live_loot_reads
(
    `server` LowCardinality(String),
    `read_at` DateTime,
    `ranked` UInt32,
    `stored` UInt32,
    `complete` Bool
)
ENGINE = MergeTree
PARTITION BY toDate(read_at)
ORDER BY (server, read_at)
TTL read_at + toIntervalDay(7)
SETTINGS ttl_only_drop_parts = 1;
