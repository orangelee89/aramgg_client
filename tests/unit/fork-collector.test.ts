import { mkdtemp, readFile, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  buildForkCollectorGame,
  collectForkParticipantStats,
  drainForkCollector,
  flattenForkPerks,
  FORK_COLLECTOR_STAT_KEYS,
  normalizeCollectorOrigin,
} from '../../src/main/services/match-history/fork-collector.ts'
import type { StoredMatchHistoryGame } from '../../src/main/services/match-history/types.ts'
// 收集端（Cloudflare Worker）的校验函数，和客户端一起测，保证两边格式对得上。
import { sanitizeGame, STAT_KEYS } from '../../cloud/match-collector/src/index.js'

const SECRET_NAME = 'SecretPlayerName'
const SECRET_PUUID = 'puuid-should-never-leave-this-pc'

function storedGame(gameId: number, overrides: Partial<StoredMatchHistoryGame> = {}): StoredMatchHistoryGame {
  return {
    gameKey: `NA1:${gameId}`,
    platformId: 'NA1',
    gameId,
    gameCreation: 1796955484484 + gameId,
    gameDuration: 1183,
    gameMode: 'KIWI',
    gameModeMutators: [],
    gameType: 'MATCHED_GAME',
    gameVersion: '16.24.846.9498',
    mapId: 12,
    queueId: 2400,
    endOfGameResult: 'GameComplete',
    collectedAt: 1796979459606,
    participants: Array.from({ length: 10 }, (_unused, index) => ({
      participantId: index + 1,
      puuid: `${SECRET_PUUID}-${index}`,
      gameName: `${SECRET_NAME}${index}`,
      tagLine: 'NA1',
      championId: 10 + index,
      teamId: index < 5 ? 100 : 200,
      playerSubteamId: 0,
      subteamPlacement: 0,
      win: index < 5,
      gameEndedInEarlySurrender: false,
      kills: 5,
      deaths: 7,
      assists: 20,
      items: [3031, 0, 3006, 0, 6676, 0, 0],
      augments: [1336, 3078, 2018, 1081],
    })),
    ...overrides,
  }
}

describe('fork 对局收集：转换', () => {
  it('带出英雄、装备、海克斯、KDA、胜负和 PUUID，不带玩家名和原始对局 ID', () => {
    const game = buildForkCollectorGame(storedGame(5696283127))!
    const serialized = JSON.stringify(game)
    expect(serialized).not.toContain(SECRET_NAME)
    expect(serialized).not.toContain('tagLine')
    expect(serialized).not.toContain('5696283127')
    expect(Object.keys(game).sort()).toEqual([
      'detail', 'duration', 'earlySurrender', 'gameDay', 'gameHash', 'mutators', 'participants', 'patch', 'platform', 'queueId',
    ])
    expect(Object.keys(game.participants[0]).sort()).toEqual([
      'assists', 'augments', 'championId', 'deaths', 'items', 'kills', 'puuid', 'team', 'win',
    ])
    // 用户明确要求带 PUUID（黑名单功能靠它认人），大区一起带
    expect(game.participants[0].puuid).toBe(`${SECRET_PUUID}-0`)
    expect(game.platform).toBe('NA1')
    expect(game.detail).toBe(0)
    // 本机记录里 PUUID 缺失或格式不对时不带这个字段
    const noPuuid = storedGame(8)
    noPuuid.participants[0].puuid = null
    noPuuid.participants[1].puuid = 'bad puuid with spaces'
    const built = buildForkCollectorGame(noPuuid)!
    expect(built.participants[0]).not.toHaveProperty('puuid')
    expect(built.participants[1]).not.toHaveProperty('puuid')
    expect(game.gameHash).toMatch(/^[0-9a-f]{64}$/)
    expect(game.patch).toBe('16.24')
    expect(game.gameDay).toMatch(/^\d{4}-\d{2}-\d{2}$/)
    // 空装备格（0）被去掉
    expect(game.participants[0].items).toEqual([3031, 3006, 6676])
  })

  it('同一局不管谁上传，哈希都一样（用来去重）；不同局不一样', () => {
    const first = buildForkCollectorGame(storedGame(111))!
    const again = buildForkCollectorGame(storedGame(111, { collectedAt: 1 }))!
    expect(first.gameHash).toBe(again.gameHash)
    expect(buildForkCollectorGame(storedGame(112))!.gameHash).not.toBe(first.gameHash)
  })

  it('不是海克斯大乱斗、重开局、人数不对的对局不上传', () => {
    expect(buildForkCollectorGame(storedGame(1, { queueId: 450 }))).toBeNull()
    expect(buildForkCollectorGame(storedGame(2, { gameDuration: 100 }))).toBeNull()
    const short = storedGame(3)
    short.participants = short.participants.slice(0, 9)
    expect(buildForkCollectorGame(short)).toBeNull()
    const allWin = storedGame(4)
    allWin.participants.forEach((player) => { player.win = true })
    expect(buildForkCollectorGame(allWin)).toBeNull()
  })

  it('数值统计只带白名单里的键，客户端和收集端的名单一致', () => {
    expect([...FORK_COLLECTOR_STAT_KEYS]).toEqual(STAT_KEYS)
    const stats = collectForkParticipantStats({
      physicalDamageDealtToChampions: 12345.6, magicDamageDealtToChampions: 0, goldEarned: 15000,
      summoner1Id: 4, riotIdGameName: SECRET_NAME, puuid: SECRET_PUUID, totalHeal: -5, champLevel: 'x',
    })
    expect(stats).toEqual({ physicalDamageDealtToChampions: 12346, magicDamageDealtToChampions: 0, goldEarned: 15000, spell1Id: 4 })
    expect(collectForkParticipantStats({ riotIdGameName: SECRET_NAME })).toBeNull()

    const stored = storedGame(77)
    stored.participants.forEach((player) => {
      player.stats = { totalDamageDealtToChampions: 20000, physicalDamageDealtToChampions: 15000, secretKey: 1 } as Record<string, number>
    })
    const game = buildForkCollectorGame(stored)!
    expect(game.detail).toBe(1)
    expect(game.participants[0].stats).toEqual({ totalDamageDealtToChampions: 20000, physicalDamageDealtToChampions: 15000 })
    const clean = sanitizeGame(JSON.parse(JSON.stringify(game)))!
    expect(clean.detail).toBe(1)
    expect(clean.participants[0].stats).toEqual(game.participants[0].stats)
    expect(clean.participants[0].puuid).toBe(game.participants[0].puuid)
    expect(clean.platform).toBe('NA1')
  })

  it('收集端接受客户端生成的格式，并丢掉多余字段', () => {
    const game = buildForkCollectorGame(storedGame(42))!
    const tampered = JSON.parse(JSON.stringify(game))
    tampered.participants[0].gameName = SECRET_NAME
    tampered.extra = 'x'
    const clean = sanitizeGame(tampered)
    expect(clean).not.toBeNull()
    expect(JSON.stringify(clean)).not.toContain(SECRET_NAME)
    expect(clean).not.toHaveProperty('extra')
    expect(sanitizeGame({ ...game, queueId: 450 })).toBeNull()
    expect(sanitizeGame({ ...game, gameHash: 'not-a-hash' })).toBeNull()
    expect(sanitizeGame({ ...game, platform: 'na1; drop' })).toBeNull()
    const badPuuid = JSON.parse(JSON.stringify(game))
    badPuuid.participants[0].puuid = 'x y z'
    expect(sanitizeGame(badPuuid)!.participants[0]).not.toHaveProperty('puuid')
  })

  it('收集地址只认 HTTPS，开发时允许本机 HTTP', () => {
    expect(normalizeCollectorOrigin('https://example.workers.dev/path')).toBe('https://example.workers.dev')
    expect(normalizeCollectorOrigin('http://localhost:8787')).toBe('http://localhost:8787')
    expect(normalizeCollectorOrigin('http://example.com')).toBe('')
    expect(normalizeCollectorOrigin('')).toBe('')
  })
})

describe('fork 对局收集：上传', () => {
  let dir = ''
  let statePath = ''
  beforeEach(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'fork-collector-'))
    statePath = path.join(dir, 'state.json')
  })
  afterEach(async () => { await rm(dir, { recursive: true, force: true }) })

  const okFetch = () => vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body))
    return new Response(JSON.stringify({ accepted: body.games.map((game: { gameHash: string }) => game.gameHash), rejected: [] }))
  })

  it('开关关闭或没配地址时完全不发请求', async () => {
    const fetchImpl = okFetch()
    const base = { games: [storedGame(1)], statePath, clientVersion: '0.0.8', fetchImpl: fetchImpl as unknown as typeof fetch }
    expect((await drainForkCollector({ ...base, enabled: false, origin: 'https://c.example' })).status).toBe('disabled')
    expect((await drainForkCollector({ ...base, enabled: true, origin: '' })).status).toBe('disabled')
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('分批上传，传过的记下来，下次不重复', async () => {
    const fetchImpl = okFetch()
    const games = Array.from({ length: 45 }, (_unused, index) => storedGame(1000 + index))
    const options = { enabled: true, origin: 'https://c.example', games, statePath, clientVersion: '0.0.8', fetchImpl: fetchImpl as unknown as typeof fetch }
    const first = await drainForkCollector(options)
    expect(first).toMatchObject({ status: 'uploaded', uploaded: 45, remaining: 0 })
    expect(fetchImpl).toHaveBeenCalledTimes(5)
    expect(String(fetchImpl.mock.calls[0][0])).toBe('https://c.example/v1/matches')
    // 请求体里不能有玩家名
    const sentBody = String(fetchImpl.mock.calls[0][1]?.body)
    expect(sentBody).not.toContain(SECRET_NAME)
    expect(JSON.parse(await readFile(statePath, 'utf8')).done).toHaveLength(45)

    const second = await drainForkCollector(options)
    expect(second.status).toBe('idle')
    expect(fetchImpl).toHaveBeenCalledTimes(5)
  })

  it('服务器报错时停下，已成功的批次保留，剩下的下次再传', async () => {
    let calls = 0
    const fetchImpl = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      calls += 1
      if (calls === 2) return new Response('{}', { status: 429 })
      const body = JSON.parse(String(init?.body))
      return new Response(JSON.stringify({ accepted: body.games.map((game: { gameHash: string }) => game.gameHash) }))
    })
    const games = Array.from({ length: 45 }, (_unused, index) => storedGame(2000 + index))
    const result = await drainForkCollector({
      enabled: true, origin: 'https://c.example', games, statePath, clientVersion: '0.0.8', fetchImpl: fetchImpl as unknown as typeof fetch,
    })
    expect(result).toMatchObject({ status: 'uploaded', uploaded: 10, remaining: 35, error: 'HTTP 429' })
    expect(fetchImpl).toHaveBeenCalledTimes(2)
  })

  it('同一局后来补到了数值统计，会再传一次更详细的版本', async () => {
    const fetchImpl = okFetch()
    const options = { enabled: true, origin: 'https://c.example', statePath, clientVersion: '0.0.8', fetchImpl: fetchImpl as unknown as typeof fetch }
    await drainForkCollector({ ...options, games: [storedGame(5000)] })
    const detailed = storedGame(5000)
    detailed.participants.forEach((player) => { player.stats = { goldEarned: 12000 } })
    expect((await drainForkCollector({ ...options, games: [detailed] })).uploaded).toBe(1)
    expect((await drainForkCollector({ ...options, games: [detailed] })).status).toBe('idle')
    expect((await drainForkCollector({ ...options, games: [storedGame(5000)] })).status).toBe('idle')
    expect(fetchImpl).toHaveBeenCalledTimes(2)
  })

  it('符文统一摊平成基石、主系、副系；结构对不上时不带', () => {
    const nested = { perks: { statPerks: { offense: 5008 }, styles: [
      { description: 'subStyle', style: 8100, selections: [{ perk: 8139 }] },
      { description: 'primaryStyle', style: 8000, selections: [{ perk: 8008 }, { perk: 9111 }] },
    ] } }
    expect(flattenForkPerks(nested)).toEqual({ perk0: 8008, perkPrimaryStyle: 8000, perkSubStyle: 8100 })
    expect(flattenForkPerks({ perk0: 8010, perkPrimaryStyle: 8000, perkSubStyle: 8400, perks: nested.perks }))
      .toEqual({ perk0: 8010, perkPrimaryStyle: 8000, perkSubStyle: 8400 })
    expect(flattenForkPerks({ perks: { styles: 'oops' } })).toEqual({})
    expect(flattenForkPerks(null)).toEqual({})
    // 摊平后的三个数和技能次数、金币去向等第二批字段一样进白名单
    expect(collectForkParticipantStats({ ...flattenForkPerks(nested), goldSpent: 13200, spell1Casts: 88, largestCriticalStrike: 1432, challenges: 1 }))
      .toEqual({ goldSpent: 13200, spell1Casts: 88, largestCriticalStrike: 1432, perk0: 8008, perkPrimaryStyle: 8000, perkSubStyle: 8100 })
    expect(FORK_COLLECTOR_STAT_KEYS).toHaveLength(50)
    expect(new Set(FORK_COLLECTOR_STAT_KEYS).size).toBe(50)
  })

  it('带满数值统计的一批也不超过收集端的体积上限', async () => {
    const fetchImpl = okFetch()
    const games = Array.from({ length: 10 }, (_unused, index) => {
      const game = storedGame(6000 + index)
      game.participants.forEach((player) => {
        player.stats = Object.fromEntries(FORK_COLLECTOR_STAT_KEYS.map((key) => [key, 99_999_999]))
      })
      return game
    })
    await drainForkCollector({
      enabled: true, origin: 'https://c.example', games, statePath, clientVersion: '0.0.8', fetchImpl: fetchImpl as unknown as typeof fetch,
    })
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    expect(String(fetchImpl.mock.calls[0][1]?.body).length).toBeLessThan(512 * 1024 / 2)
  })

  it('每次最多传限定的批数，避免第一次把几百局一口气全发出去', async () => {
    const fetchImpl = okFetch()
    const games = Array.from({ length: 100 }, (_unused, index) => storedGame(3000 + index))
    const result = await drainForkCollector({
      enabled: true, origin: 'https://c.example', games, statePath, clientVersion: '0.0.8',
      fetchImpl: fetchImpl as unknown as typeof fetch, maxBatches: 2,
    })
    expect(result).toMatchObject({ uploaded: 20, remaining: 80 })
  })
})

describe('fork 对局收集：上传节奏', () => {
  it('启动后第一次马上传，之后一小时内不再传；上次失败时十分钟后可以再试', async () => {
    const { isForkCollectorDue, FORK_COLLECTOR_INTERVAL_MS, FORK_COLLECTOR_RETRY_MS } = await import('../../src/main/services/match-history/fork-collector.ts')
    const start = 1_797_000_000_000
    expect(isForkCollectorDue({ lastRunAt: null, lastFailed: false }, start)).toBe(true)
    expect(isForkCollectorDue({ lastRunAt: start, lastFailed: false }, start + 20 * 60_000)).toBe(false)
    expect(isForkCollectorDue({ lastRunAt: start, lastFailed: false }, start + FORK_COLLECTOR_INTERVAL_MS - 1)).toBe(false)
    expect(isForkCollectorDue({ lastRunAt: start, lastFailed: false }, start + FORK_COLLECTOR_INTERVAL_MS)).toBe(true)
    expect(isForkCollectorDue({ lastRunAt: start, lastFailed: true }, start + FORK_COLLECTOR_RETRY_MS - 1)).toBe(false)
    expect(isForkCollectorDue({ lastRunAt: start, lastFailed: true }, start + FORK_COLLECTOR_RETRY_MS)).toBe(true)
  })
})
