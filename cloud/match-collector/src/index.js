// fork：斑马小镇对局数据收集端。
// POST /v1/matches  客户端打完后上传对局（英雄、装备、海克斯、KDA、胜负、数值统计、玩家 PUUID），按对局哈希去重。
// POST /v1/advice   客户端上传实时决策的「输入局面 + 得到的建议」，用来对照校准本地推荐。
//                    每条带来源：upstream = 原作者的线上服务，banma = 斑马本机计算。
// GET  /v1/stats    返回已收集的对局数和建议样本数。
// 不接收、不保存玩家名 / Riot ID 和对局原始 ID。PUUID 是为了黑名单功能和把同一个人的多局归到一起。
// 请求体字段全部按白名单严格校验，多余字段直接丢弃。

// 一批 10 局、每人带满 50 项数值时约 190 KB，留一倍余量。
const MAX_BODY_BYTES = 512 * 1024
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
  'goldSpent', 'totalDamageDealt', 'largestCriticalStrike', 'totalTimeCCDealt', 'damageDealtToObjectives',
  'damageDealtToBuildings', 'turretTakedowns', 'inhibitorTakedowns', 'killingSprees', 'largestMultiKill',
  'longestTimeSpentLiving', 'timePlayed', 'champExperience', 'totalUnitsHealed', 'itemsPurchased',
  'consumablesPurchased', 'spell1Casts', 'spell2Casts', 'spell3Casts', 'spell4Casts', 'summoner1Casts',
  'summoner2Casts', 'perk0', 'perkPrimaryStyle', 'perkSubStyle',
]
const MAX_STAT_VALUE = 100_000_000

// 建议样本的规则和客户端 src/main/services/live-advisor/fork-advice-samples.ts 保持一致（有单测比对）。
const MAX_SAMPLES_PER_REQUEST = 10
const MAX_SAMPLE_BYTES = 48 * 1024
const MAX_JSON_DEPTH = 8
const MAX_JSON_ARRAY = 40
const MAX_JSON_KEYS = 60
const MAX_JSON_STRING = 600
const JSON_KEY_PATTERN = /^[A-Za-z0-9_]{1,40}$/
const DROPPED_JSON_KEYS = new Set(['iconUrl', 'sourceUrl'])
const ADVICE_SOURCES = ['upstream', 'banma']
// 海克斯选择记录：一轮里给了哪几张（含重随），和客户端 fork-augment-offers.ts 的限制一致。
const MAX_OFFERS_PER_REQUEST = 20
const MAX_OFFER_BYTES = 16 * 1024
const MAX_OFFER_SETS = 16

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

const finite = (value, min, max) =>
  (typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max ? value : undefined)
const label = (value) => (typeof value === 'string' && /^[a-z_-]{1,24}$/i.test(value) ? value : undefined)
const idsOrNull = (value, maxLength) => (value === undefined ? [] : idList(value, maxLength) ? value : null)
const compact = (value) => Object.fromEntries(Object.entries(value).filter(([, entry]) => entry !== undefined))

/** 通用 JSON 清洗：限制类型、深度、长度，去掉没用的地址字段。上游输出结构可能变，所以限制形状而不是逐字段列白名单。 */
export function sanitizeAdviceJson(value, depth = 0) {
  if (value === null || typeof value === 'boolean') return value
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined
  if (typeof value === 'string') return value.slice(0, MAX_JSON_STRING)
  if (depth >= MAX_JSON_DEPTH || typeof value !== 'object') return undefined
  if (Array.isArray(value)) {
    return value.slice(0, MAX_JSON_ARRAY)
      .map((entry) => sanitizeAdviceJson(entry, depth + 1))
      .filter((entry) => entry !== undefined)
  }
  const result = {}
  for (const [key, entry] of Object.entries(value).slice(0, MAX_JSON_KEYS)) {
    if (!JSON_KEY_PATTERN.test(key) || DROPPED_JSON_KEYS.has(key)) continue
    const clean = sanitizeAdviceJson(entry, depth + 1)
    if (clean !== undefined) result[key] = clean
  }
  return result
}

function sanitizeAdviceRequest(request) {
  if (!request || typeof request !== 'object' || !isInt(request.myChampion, 1, 99999)) return null
  const lists = {
    allyChampions: idsOrNull(request.allyChampions, 5),
    enemyChampions: idsOrNull(request.enemyChampions, 5),
    myAugments: idsOrNull(request.myAugments, 8),
    candidateAugments: idsOrNull(request.candidateAugments, 4),
    myItems: idsOrNull(request.myItems, 8),
    enemyKeyItems: idsOrNull(request.enemyKeyItems, 40),
  }
  if (Object.values(lists).some((list) => list === null)) return null
  const state = request.gameState && typeof request.gameState === 'object' ? request.gameState : null
  const options = request.options && typeof request.options === 'object' ? request.options : null
  return compact({
    myChampion: request.myChampion,
    ...lists,
    gold: finite(request.gold, 0, 1_000_000),
    gameState: state ? compact({
      gameTimeSeconds: finite(state.gameTimeSeconds, 0, 7200),
      phase: label(state.phase),
      advantage: label(state.advantage),
      killsDiff: finite(state.killsDiff, -500, 500),
    }) : undefined,
    options: options ? compact({ mode: label(options.mode), maxNextItems: finite(options.maxNextItems, 0, 10) }) : undefined,
  })
}

function sanitizeAdviceCombat(combat) {
  if (!combat || typeof combat !== 'object' || !combat.me || typeof combat.me !== 'object') return undefined
  if (!Array.isArray(combat.enemies) || combat.enemies.length > 5) return undefined
  const enemies = []
  for (const enemy of combat.enemies) {
    if (!enemy || typeof enemy !== 'object' || !idList(enemy.itemIds, 8)) return undefined
    if (enemy.championId !== null && !isInt(enemy.championId, 1, 99999)) return undefined
    enemies.push({
      championId: enemy.championId, level: finite(enemy.level, 0, 30) ?? 0,
      itemIds: enemy.itemIds, kills: finite(enemy.kills, 0, 200) ?? 0,
    })
  }
  return compact({
    me: compact({
      level: finite(combat.me.level, 0, 30),
      itemIds: idList(combat.me.itemIds, 8) ? combat.me.itemIds : [],
      armor: finite(combat.me.armor, -1000, 10_000),
      magicResist: finite(combat.me.magicResist, -1000, 10_000),
      maxHealth: finite(combat.me.maxHealth, 0, 1_000_000),
      attackDamage: finite(combat.me.attackDamage, 0, 100_000),
      abilityPower: finite(combat.me.abilityPower, 0, 100_000),
      deaths: finite(combat.me.deaths, 0, 200),
    }),
    allyAverageDeaths: finite(combat.allyAverageDeaths, 0, 200),
    enemies,
  })
}

/** 校验一条建议样本并只保留允许的内容；不合格返回 null。 */
export function sanitizeAdviceSample(sample) {
  if (!sample || typeof sample !== 'object') return null
  if (typeof sample.sampleId !== 'string' || !/^[0-9a-f]{32}$/.test(sample.sampleId)) return null
  if (!ADVICE_SOURCES.includes(sample.source)) return null
  const fallback = sample.source === 'banma' && typeof sample.fallback === 'string' && /^[a-z_]{1,40}$/.test(sample.fallback)
    ? sample.fallback : undefined
  if (!isInt(sample.capturedAt, 1_600_000_000_000, 4_102_444_800_000)) return null
  if (typeof sample.locale !== 'string' || !/^[A-Za-z-]{2,12}$/.test(sample.locale)) return null
  if (sample.gameHash !== undefined && (typeof sample.gameHash !== 'string' || !/^[0-9a-f]{64}$/.test(sample.gameHash))) return null
  const request = sanitizeAdviceRequest(sample.request)
  const response = sanitizeAdviceJson(sample.response)
  if (!request || !response || typeof response !== 'object' || Array.isArray(response)) return null
  if (!response.augmentRecommendation && !response.itemRecommendation) return null
  const combat = sanitizeAdviceCombat(sample.combat)
  const clean = compact({
    sampleId: sample.sampleId, source: sample.source, fallback, capturedAt: sample.capturedAt, locale: sample.locale,
    request, combat, response, gameHash: sample.gameHash,
  })
  return new TextEncoder().encode(JSON.stringify(clean)).length <= MAX_SAMPLE_BYTES ? clean : null
}

/** 校验一条海克斯选择记录并只保留允许的内容；不合格返回 null。 */
export function sanitizeAugmentOffer(offer) {
  if (!offer || typeof offer !== 'object') return null
  if (typeof offer.offerId !== 'string' || !/^[0-9a-f]{32}$/.test(offer.offerId)) return null
  if (!isInt(offer.capturedAt, 1_600_000_000_000, 4_102_444_800_000)) return null
  if (typeof offer.locale !== 'string' || !/^[A-Za-z-]{2,12}$/.test(offer.locale)) return null
  if (offer.gameHash !== undefined && (typeof offer.gameHash !== 'string' || !/^[0-9a-f]{64}$/.test(offer.gameHash))) return null
  if (offer.picked !== undefined && !isInt(offer.picked, 1, 999999)) return null
  if (!Array.isArray(offer.sets) || offer.sets.length === 0 || offer.sets.length > MAX_OFFER_SETS) return null
  const sets = []
  for (const set of offer.sets) {
    if (!set || typeof set !== 'object' || !idList(set.ids, 4) || set.ids.length < 2) return null
    if (finite(set.t, 0, 7200) === undefined) return null
    sets.push({ t: set.t, ids: set.ids })
  }
  const request = sanitizeAdviceRequest(offer.request)
  if (!request) return null
  const combat = sanitizeAdviceCombat(offer.combat)
  const clean = compact({
    offerId: offer.offerId, capturedAt: offer.capturedAt, locale: offer.locale,
    request, combat, sets, picked: offer.picked, gameHash: offer.gameHash,
  })
  return new TextEncoder().encode(JSON.stringify(clean)).length <= MAX_OFFER_BYTES ? clean : null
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

/** 读请求体、检查大小和条数、限流。成功返回 { items, clientVersion }，失败返回 { error: Response }。 */
async function readBatch(request, env, field, maxItems) {
  const declared = Number(request.headers.get('content-length') ?? 0)
  if (declared > MAX_BODY_BYTES) return { error: json({ error: 'payload_too_large' }, 413) }
  const raw = await request.text()
  if (raw.length > MAX_BODY_BYTES) return { error: json({ error: 'payload_too_large' }, 413) }
  let body
  try { body = JSON.parse(raw) } catch { return { error: json({ error: 'invalid_json' }, 400) } }
  const items = body?.[field]
  if (!body || body.schema !== 1 || !Array.isArray(items) || items.length === 0 || items.length > maxItems) {
    return { error: json({ error: 'invalid_payload' }, 400) }
  }
  const day = new Date().toISOString().slice(0, 10)
  if (await overDailyLimit(request, env, day)) return { error: json({ error: 'rate_limited' }, 429) }
  const clientVersion = typeof body.clientVersion === 'string' && /^[0-9A-Za-z.\-+]{1,32}$/.test(body.clientVersion)
    ? body.clientVersion : 'unknown'
  return { items, clientVersion }
}

async function handleAdvice(request, env) {
  const batch = await readBatch(request, env, 'samples', MAX_SAMPLES_PER_REQUEST)
  if (batch.error) return batch.error
  const accepted = []
  const rejected = []
  const statements = []
  const now = Date.now()
  for (const sample of batch.items) {
    const clean = sanitizeAdviceSample(sample)
    if (!clean) {
      if (typeof sample?.sampleId === 'string' && /^[0-9a-f]{32}$/.test(sample.sampleId)) rejected.push(sample.sampleId)
      continue
    }
    accepted.push(clean.sampleId)
    const meta = clean.response.meta && typeof clean.response.meta === 'object' ? clean.response.meta : {}
    const text = (value) => (typeof value === 'string' ? value.slice(0, 40) : null)
    statements.push(env.DB.prepare(
      'INSERT OR IGNORE INTO advice_samples (sample_id, source, fallback, game_hash, champion_id, engine_version, patch, game_time, locale, '
      + 'captured_day, request, combat, response, client_version, received_at) '
      + 'VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15)',
    ).bind(
      clean.sampleId, clean.source, clean.fallback ?? null, clean.gameHash ?? null, clean.request.myChampion, text(meta.engineVersion), text(meta.gamePatch),
      clean.request.gameState?.gameTimeSeconds ?? null, clean.locale, new Date(clean.capturedAt).toISOString().slice(0, 10),
      JSON.stringify(clean.request), clean.combat ? JSON.stringify(clean.combat) : null, JSON.stringify(clean.response),
      batch.clientVersion, now,
    ))
  }
  if (statements.length) await env.DB.batch(statements)
  return json({ accepted, rejected })
}

async function handleOffers(request, env) {
  const batch = await readBatch(request, env, 'offers', MAX_OFFERS_PER_REQUEST)
  if (batch.error) return batch.error
  const accepted = []
  const rejected = []
  const statements = []
  const now = Date.now()
  for (const offer of batch.items) {
    const clean = sanitizeAugmentOffer(offer)
    if (!clean) {
      if (typeof offer?.offerId === 'string' && /^[0-9a-f]{32}$/.test(offer.offerId)) rejected.push(offer.offerId)
      continue
    }
    accepted.push(clean.offerId)
    statements.push(env.DB.prepare(
      'INSERT OR IGNORE INTO augment_offers (offer_id, game_hash, champion_id, game_time, picked, set_count, locale, captured_day, '
      + 'sets, request, combat, client_version, received_at) '
      + 'VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)',
    ).bind(
      clean.offerId, clean.gameHash ?? null, clean.request.myChampion, clean.sets[0].t, clean.picked ?? null, clean.sets.length,
      clean.locale, new Date(clean.capturedAt).toISOString().slice(0, 10),
      JSON.stringify(clean.sets), JSON.stringify(clean.request), clean.combat ? JSON.stringify(clean.combat) : null,
      batch.clientVersion, now,
    ))
  }
  if (statements.length) await env.DB.batch(statements)
  return json({ accepted, rejected })
}

async function handleUpload(request, env) {
  const batch = await readBatch(request, env, 'games', MAX_GAMES_PER_REQUEST)
  if (batch.error) return batch.error
  const body = { games: batch.items }
  const clientVersion = batch.clientVersion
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
      if (request.method === 'POST' && url.pathname === '/v1/advice') return await handleAdvice(request, env)
      if (request.method === 'POST' && url.pathname === '/v1/offers') return await handleOffers(request, env)
      if (request.method === 'GET' && url.pathname === '/v1/stats') {
        const row = await env.DB.prepare(
          "SELECT (SELECT COUNT(*) FROM games) AS games, "
          + "(SELECT COUNT(*) FROM advice_samples WHERE source = 'upstream') AS upstream, "
          + "(SELECT COUNT(*) FROM advice_samples WHERE source = 'banma') AS banma, "
          + '(SELECT COUNT(*) FROM augment_offers) AS offers',
        ).first()
        return json({
          games: Number(row?.games ?? 0),
          adviceSamples: { upstream: Number(row?.upstream ?? 0), banma: Number(row?.banma ?? 0) },
          augmentOffers: Number(row?.offers ?? 0),
        })
      }
      return json({ error: 'not_found' }, 404)
    } catch (error) {
      console.error('collector error', error?.message)
      return json({ error: 'internal_error' }, 500)
    }
  },
}
