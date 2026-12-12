-- 一局一行，按对局哈希去重（同一局被多个用户上传只留一份）。participants 里有玩家 PUUID，没有玩家名。
CREATE TABLE IF NOT EXISTS games (
  game_hash TEXT PRIMARY KEY,
  platform TEXT NOT NULL,
  patch TEXT NOT NULL,
  duration INTEGER NOT NULL,
  game_day TEXT NOT NULL,
  mutators TEXT NOT NULL DEFAULT '[]',
  early_surrender INTEGER NOT NULL DEFAULT 0,
  -- 0 = 只有基础字段，1 = 带数值统计；同一局只保留更详细的那份
  detail INTEGER NOT NULL DEFAULT 0,
  participants TEXT NOT NULL,
  client_version TEXT NOT NULL,
  received_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_games_patch ON games (patch);

-- 玩家 → 对局的索引，按 PUUID 查某个人打过哪些局（黑名单、按人统计）不用扫全表。
CREATE TABLE IF NOT EXISTS player_games (
  puuid TEXT NOT NULL,
  game_hash TEXT NOT NULL,
  champion_id INTEGER NOT NULL,
  win INTEGER NOT NULL,
  PRIMARY KEY (puuid, game_hash)
);

-- 简单限流：每个来源每天的请求次数。来源是「IP + 日期」的哈希，不存原始 IP。
CREATE TABLE IF NOT EXISTS rate_limits (
  day TEXT NOT NULL,
  source TEXT NOT NULL,
  requests INTEGER NOT NULL,
  PRIMARY KEY (day, source)
);

-- 实时决策的「输入局面 + 得到的建议」，一次分析一行，用来对照校准本地推荐。
-- source：upstream = 原作者的线上服务，banma = 斑马本机计算；fallback 只在 banma 上有，写线上因为什么改用了本机。
-- game_hash 和 games 表相同，可以把建议和这局的结果对上；没有玩家名和 PUUID。
CREATE TABLE IF NOT EXISTS advice_samples (
  sample_id TEXT PRIMARY KEY,
  source TEXT NOT NULL,
  fallback TEXT,
  game_hash TEXT,
  champion_id INTEGER NOT NULL,
  engine_version TEXT,
  patch TEXT,
  game_time INTEGER,
  locale TEXT NOT NULL,
  captured_day TEXT NOT NULL,
  request TEXT NOT NULL,
  combat TEXT,
  response TEXT NOT NULL,
  client_version TEXT NOT NULL,
  received_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_advice_game ON advice_samples (game_hash);
CREATE INDEX IF NOT EXISTS idx_advice_champion ON advice_samples (champion_id);
CREATE INDEX IF NOT EXISTS idx_advice_source ON advice_samples (source);

-- 每一轮选海克斯时给了哪几张（不管有没有点分析）。对局结算里只有最后选了什么，没选的那几张只有本人这边看得到。
-- sets = 依次看到的每一组候选（重随会多出几组）；picked = 最后选的那张，不确定时为空；
-- request / combat = 这一轮开始时的局面，和 advice_samples 的输入是同一份白名单。没有玩家名和 PUUID。
CREATE TABLE IF NOT EXISTS augment_offers (
  offer_id TEXT PRIMARY KEY,
  game_hash TEXT,
  champion_id INTEGER NOT NULL,
  game_time INTEGER,
  picked INTEGER,
  set_count INTEGER NOT NULL,
  locale TEXT NOT NULL,
  captured_day TEXT NOT NULL,
  sets TEXT NOT NULL,
  request TEXT NOT NULL,
  combat TEXT,
  client_version TEXT NOT NULL,
  received_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_offers_game ON augment_offers (game_hash);
CREATE INDEX IF NOT EXISTS idx_offers_champion ON augment_offers (champion_id);

-- 合并视图：一局一行，把对局本身和这局里各个斑马用户各自上传的部分拼在一起。
-- · 对局（10 个人的英雄、装备、最终海克斯、KDA、结算数值）不管被几个人上传，games 里只有一行；
-- · 每个人只能提供自己的那部分（每一轮给了哪几张海克斯、实时决策时的局面和得到的建议），
--   靠相同的 game_hash 挂到同一局上，champion_id 说明是这局里的哪个人。
-- 视图是读的时候现拼的，不另存一份，所以不会有两边数据不一致的问题。视图不存数据，改定义时先删再建。
DROP VIEW IF EXISTS merged_games;
CREATE VIEW merged_games AS
SELECT
  g.game_hash,
  g.platform,
  g.patch,
  g.duration,
  g.game_day,
  g.detail,
  g.participants,
  (SELECT COUNT(*) FROM augment_offers o WHERE o.game_hash = g.game_hash) AS offer_count,
  (SELECT json_group_array(json(offer)) FROM (
     SELECT json_object(
       'championId', o.champion_id, 'gameTime', o.game_time, 'picked', o.picked,
       'sets', json(o.sets), 'request', json(o.request)
     ) AS offer
     FROM augment_offers o WHERE o.game_hash = g.game_hash ORDER BY o.game_time, o.received_at
   )) AS offers,
  (SELECT COUNT(*) FROM advice_samples a WHERE a.game_hash = g.game_hash) AS advice_count,
  (SELECT COUNT(DISTINCT a.champion_id) FROM advice_samples a WHERE a.game_hash = g.game_hash) AS advice_players,
  (SELECT json_group_array(json(sample)) FROM (
     SELECT json_object(
       'championId', a.champion_id, 'source', a.source, 'fallback', a.fallback, 'gameTime', a.game_time,
       'request', json(a.request), 'response', json(a.response)
     ) AS sample
     FROM advice_samples a WHERE a.game_hash = g.game_hash ORDER BY a.game_time, a.received_at
   )) AS advice
FROM games g;
