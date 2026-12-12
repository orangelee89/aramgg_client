// fork：斑马小镇对局数据收集端。
// POST /v1/matches  客户端打完后上传对局（英雄、装备、海克斯、KDA、胜负、数值统计、玩家 PUUID），按对局哈希去重。
// GET  /v1/stats    返回已收集的对局数。
// 不接收、不保存玩家名 / Riot ID 和对局原始 ID。PUUID 是为了黑名单功能和把同一个人的多局归到一起。
// 请求体字段全部按白名单严格校验，多余字段直接丢弃。

const MAX_BODY_BYTES = 256 * 1024
// 每局写 2 条语句（对局 + 玩家索引），免费版每次请求最多 50 条查询，所以一次最多 20 局。
const MAX_GAMES_PER_REQUEST = 20
const MAX_REQUESTS_PER_DAY = 300
const MAYHEM_QUEUE_ID = 2400

// 和客户端 src/main/services/match-history/fork-collector.ts 的 FORK_COLLECTOR_STAT_KEYS 保持一致（有单测比对）。
export const STAT_KEYS = [
  'totalDamageDealtToChampions', 'physicalDamageDealtToChampions', 'magicDamageDealtToChampions',
  'trueDamageDealtToChampions', 'totalDamageTaken', 'physicalDamageTaken', 'magicDamageTaken', 'trueDamageTaken',
  'damageSelfMitigated', 'totalHeal', 'totalHealsOnTeammates', 'totalDamageShieldedOnTeammates', 'timeCCingOthers',
  'goldEarned', 'champLevel', 'totalMinionsKilled', 'damageDealtToTurrets', 'doubleKills', 'tripleKills',
  'quadraKills', 'pentaKills', 'largestKillingSpree', 'totalTimeSpentDead', 'spell1Id', 'spell2Id',
]
const MAX_STAT_VALUE = 100_000_000

const json = (body, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
})

const isInt = (value, min, max) => Number.isInteger(value) && value >= min && value <= max
const idList = (value, maxLength) => Array.isArray(value) && value.length <= maxLength && value.every((id) => isInt(id, 1, 999999))

/** 校验一局并只保留白名单字段；不合格返回 null。 */
export function sanitizeGame(game) {
  if (!game || typeof game !== 'object') return null
  if (typeof game.gameHash !== 'string' || !/^[0-9a-f]{64}$/.test(game.gameHash)) return null
  if (typeof game.patch !== 'string' || !/^\d{1,2}\.\d{1,2}$/.test(game.patch)) return null
  if (game.queueId !== MAYHEM_QUEUE_ID) return null
  if (!isInt(game.duration, 180, 7200)) return null
  if (typeof game.gameDay !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(game.gameDay)) return null
  if (typeof game.platform !== 'string' || !/^[A-Z0-9-]{2,24}$/.test(game.platform)) return null
  if (!Array.isArray(game.participants) || game.participants.length !== 10) return null
  const participants = []
  for (const player of game.participants) {
    if (!player || typeof player !== 'object') return null
    if (player.team !== 100 && player.team !== 200) return null
    if (typeof player.win !== 'boolean') return null
    if (!isInt(player.championId, 1, 99999)) return null
    if (!idList(player.items, 8) || !idList(player.augments, 8)) return null
    if (!isInt(player.kills, 0, 200) || !isInt(player.deaths, 0, 200) || !isInt(player.assists, 0, 300)) return null
    const clean = {
      team: player.team, win: player.win, championId: player.championId,
      items: player.items, augments: player.augments,
      kills: player.kills, deaths: player.deaths, assists: player.assists,
    }
    if (typeof player.puuid === 'string' && /^[a-zA-Z0-9-]{8,128}$/.test(player.puuid)) clean.puuid = player.puuid
    if (player.stats && typeof player.stats === 'object') {
      const stats = {}
      for (const key of STAT_KEYS) {
        if (isInt(player.stats[key], 0, MAX_STAT_VALUE)) stats[key] = player.stats[key]
      }
      if (Object.keys(stats).length) clean.stats = stats
    }
    participants.push(clean)
  }
  if (participants.filter((player) => player.team === 100).length !== 5) return null
  // 同一队的胜负必须一致，两队必须一胜一负。
  const winOf = (team) => new Set(participants.filter((player) => player.team === team).map((player) => player.win))
  const first = winOf(100)
  const second = winOf(200)
  if (first.size !== 1 || second.size !== 1 || [...first][0] === [...second][0]) return null
  const mutators = Array.isArray(game.mutators)
    ? game.mutators.filter((value) => typeof value === 'string' && /^[A-Za-z0-9_]{1,40}$/.test(value)).slice(0, 8)
    : []
  return {
    gameHash: game.gameHash, patch: game.patch, duration: game.duration, gameDay: game.gameDay,
    platform: game.platform, mutators, earlySurrender: game.earlySurrender === true,
    // 是否带数值统计由服务器自己判断，不信客户端报的值。
    detail: participants.some((player) => player.stats) ? 1 : 0,
    participants,
  }
}

async function sha256Hex(text) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('')
}

async function overDailyLimit(request, env, day) {
  const ip = request.headers.get('cf-connecting-ip') ?? 'unknown'
  const source = (await sha256Hex(`${day}:${ip}`)).slice(0, 32)
  const row = await env.DB.prepare(
    'INSERT INTO rate_limits (day, source, requests) VALUES (?1, ?2, 1) '
    + 'ON CONFLICT (day, source) DO UPDATE SET requests = requests + 1 RETURNING requests',
  ).bind(day, source).first()
  return Number(row?.requests ?? 0) > MAX_REQUESTS_PER_DAY
}

async function handleUpload(request, env) {
  const declared = Number(request.headers.get('content-length') ?? 0)
  if (declared > MAX_BODY_BYTES) return json({ error: 'payload_too_large' }, 413)
  const raw = await request.text()
  if (raw.length > MAX_BODY_BYTES) return json({ error: 'payload_too_large' }, 413)
  let body
  try { body = JSON.parse(raw) } catch { return json({ error: 'invalid_json' }, 400) }
  if (!body || body.schema !== 1 || !Array.isArray(body.games) || body.games.length === 0
    || body.games.length > MAX_GAMES_PER_REQUEST) {
    return json({ error: 'invalid_payload' }, 400)
  }
  const day = new Date().toISOString().slice(0, 10)
  if (await overDailyLimit(request, env, day)) return json({ error: 'rate_limited' }, 429)

  const clientVersion = typeof body.clientVersion === 'string' && /^[0-9A-Za-z.\-+]{1,32}$/.test(body.clientVersion)
    ? body.clientVersion : 'unknown'
  const accepted = []
  const rejected = []
  const statements = []
  const now = Date.now()
  for (const game of body.games) {
    const clean = sanitizeGame(game)
    if (!clean) {
      if (typeof game?.gameHash === 'string' && /^[0-9a-f]{64}$/.test(game.gameHash)) rejected.push(game.gameHash)
      continue
    }
    accepted.push(clean.gameHash)
    // 同一局已有时，只有新来的这份更详细（带数值统计）才覆盖。
    statements.push(env.DB.prepare(
      'INSERT INTO games (game_hash, platform, patch, duration, game_day, mutators, early_surrender, detail, participants, client_version, received_at) '
      + 'VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11) '
      + 'ON CONFLICT (game_hash) DO UPDATE SET detail = excluded.detail, participants = excluded.participants, '
      + 'client_version = excluded.client_version, received_at = excluded.received_at '
      + 'WHERE excluded.detail > games.detail',
    ).bind(
      clean.gameHash, clean.platform, clean.patch, clean.duration, clean.gameDay, JSON.stringify(clean.mutators),
      clean.earlySurrender ? 1 : 0, clean.detail, JSON.stringify(clean.participants), clientVersion, now,
    ))
    // 玩家 → 对局索引：一条语句把这局里带 PUUID 的玩家都写进去。
    statements.push(env.DB.prepare(
      'INSERT OR IGNORE INTO player_games (puuid, game_hash, champion_id, win) '
      + "SELECT json_extract(value, '$.puuid'), ?1, json_extract(value, '$.championId'), json_extract(value, '$.win') "
      + "FROM json_each(?2) WHERE json_extract(value, '$.puuid') IS NOT NULL",
    ).bind(clean.gameHash, JSON.stringify(clean.participants)))
  }
  if (statements.length) await env.DB.batch(statements)
  // accepted = 已入库或之前就有；rejected = 格式不对，客户端不用再重试。
  return json({ accepted, rejected })
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url)
    try {
      if (request.method === 'POST' && url.pathname === '/v1/matches') return await handleUpload(request, env)
      if (request.method === 'GET' && url.pathname === '/v1/stats') {
        const row = await env.DB.prepare('SELECT COUNT(*) AS games FROM games').first()
        return json({ games: Number(row?.games ?? 0) })
      }
      return json({ error: 'not_found' }, 404)
    } catch (error) {
      console.error('collector error', error?.message)
      return json({ error: 'internal_error' }, 500)
    }
  },
}
