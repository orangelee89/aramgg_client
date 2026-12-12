-- 一局一行，按对局哈希去重（同一局被多个用户上传只留一份）。不含玩家名和 PUUID 原文。
CREATE TABLE IF NOT EXISTS games (
  game_hash TEXT PRIMARY KEY,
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

-- 简单限流：每个来源每天的请求次数。来源是「IP + 日期」的哈希，不存原始 IP。
CREATE TABLE IF NOT EXISTS rate_limits (
  day TEXT NOT NULL,
  source TEXT NOT NULL,
  requests INTEGER NOT NULL,
  PRIMARY KEY (day, source)
);
