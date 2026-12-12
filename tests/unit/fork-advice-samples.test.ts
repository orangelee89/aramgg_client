import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
// @ts-expect-error 收集端是纯 JS（Cloudflare Worker），这里直接引它的校验函数做对照
import { sanitizeAdviceSample } from '../../cloud/match-collector/src/index.js'
import {
  appendForkAdviceSample, buildForkAdviceSample, drainForkAdviceSamples, forkGameHash, FORK_ADVICE_SAMPLES_FILE,
  sanitizeAdviceJson,
} from '../../src/main/services/live-advisor/fork-advice-samples.ts'

const API_KEY = 'ak_SECRET_KEY_SHOULD_NEVER_LEAVE'

const requestBody = () => ({
  myChampion: 119,
  allyChampions: [1, 2, 3, 4],
  enemyChampions: [11, 12, 13, 14, 15],
  myAugments: [1336],
  candidateAugments: [2018, 3078, 1053],
  myItems: [3031, 3006],
  enemyKeyItems: [3075, 3143, 3065],
  gold: 1432.5,
  gameState: { gameTimeSeconds: 612, phase: 'mid' as const, advantage: 'ahead' as const, killsDiff: 6 },
  options: { mode: 'both' as const, maxNextItems: 4 },
  // 不在名单里的东西不能带出去
  apiKey: API_KEY,
  summonerName: 'SHOULD_BE_DROPPED',
})

const combat = () => ({
  me: { level: 11, itemIds: [3031, 3006], armor: 62.4, magicResist: 39, maxHealth: 1890, attackDamage: 231, abilityPower: 0, deaths: 3, riotId: 'SHOULD_BE_DROPPED' },
  allyAverageDeaths: 2.5,
  enemies: [
    { championId: 11, level: 12, itemIds: [3075, 3143], kills: 4, riotId: 'SHOULD_BE_DROPPED' },
    { championId: null, level: 10, itemIds: [], kills: 1 },
  ],
})

const response = () => ({
  meta: { locale: 'zh-CN', gamePatch: '16.24', engineVersion: 'advisor-7', confidence: 'high', phase: 'mid', advantage: 'ahead', latencyMs: 41 },
  champion: { id: 119, name: '德莱文', alias: 'Draven', damageType: 'ad' },
  matchSummary: { enemyProfile: { adShare: 0.4, apShare: 0.6, tankCount: 2, threats: ['高回复'] } },
  augmentRecommendation: {
    bestId: 2018,
    candidates: [{
      id: 2018, found: true, name: '纯粹主义者', rarity: 'gold', iconUrl: 'https://example.invalid/a.png', totalScore: 71.5,
      verdict: 'best', breakdown: { baseline: 55, synergyWithOwned: 12, matchupAdjustment: 4.5 }, reasons: ['和已有海克斯联动'], warnings: [],
    }],
  },
  itemRecommendation: {
    nextItems: [{ id: 3036, name: '多米尼克领主的致意', iconUrl: 'https://example.invalid/i.png', priority: 'counter', score: 80, tags: ['armor_pen'], reasons: ['对面护甲高'] }],
    bootsRecommendation: null,
  },
  sourceUrl: 'https://example.invalid/advise',
})

const build = (overrides: Record<string, unknown> = {}) => buildForkAdviceSample({
  source: 'upstream',
  requestBody: requestBody() as never,
  combat: combat() as never,
  response: response(),
  locale: 'zh-CN',
  capturedAt: Date.UTC(2026, 11, 11, 12),
  gameId: 5696283127,
  ...overrides,
})!

describe('fork 建议样本：整理', () => {
  it('保留输入局面和上游输出的评分与理由，去掉名单外字段、图标地址和来源链接', () => {
    const sample = build()
    const serialized = JSON.stringify(sample)
    expect(serialized).not.toContain(API_KEY)
    expect(serialized).not.toContain('SHOULD_BE_DROPPED')
    expect(serialized).not.toContain('iconUrl')
    expect(serialized).not.toContain('sourceUrl')
    expect(sample.sampleId).toMatch(/^[0-9a-f]{32}$/)
    expect(sample.source).toBe('upstream')
    expect(Object.keys(sample.request).sort()).toEqual([
      'allyChampions', 'candidateAugments', 'enemyChampions', 'enemyKeyItems', 'gameState', 'gold', 'myAugments', 'myChampion', 'myItems', 'options',
    ])
    expect(sample.request.gameState).toEqual({ gameTimeSeconds: 612, phase: 'mid', advantage: 'ahead', killsDiff: 6 })
    expect(sample.combat?.enemies[0]).toEqual({ championId: 11, level: 12, itemIds: [3075, 3143], kills: 4 })
    expect(sample.combat?.me).toEqual({ level: 11, itemIds: [3031, 3006], armor: 62.4, magicResist: 39, maxHealth: 1890, attackDamage: 231, abilityPower: 0, deaths: 3 })
    const body = sample.response as ReturnType<typeof response>
    expect(body.augmentRecommendation.candidates[0]).toMatchObject({ id: 2018, totalScore: 71.5, breakdown: { synergyWithOwned: 12 }, reasons: ['和已有海克斯联动'] })
    expect(body.itemRecommendation.nextItems[0]).toMatchObject({ id: 3036, priority: 'counter', reasons: ['对面护甲高'] })
    expect(body.meta.engineVersion).toBe('advisor-7')
  })

  it('每条都标明来源：原作者线上服务或斑马本机计算，本机顶上时带原因', () => {
    expect(build({ source: 'upstream', fallback: 'quota_exceeded' })).not.toHaveProperty('fallback')
    const local = build({ source: 'banma', fallback: 'quota_exceeded' })
    expect(local).toMatchObject({ source: 'banma', fallback: 'quota_exceeded' })
    expect(build({ source: 'banma' })).not.toHaveProperty('fallback')
    expect(build({ source: 'banma', fallback: 'Not A Code!' })).not.toHaveProperty('fallback')
    expect(buildForkAdviceSample({ source: 'someone-else' as never, requestBody: requestBody() as never, response: response(), locale: 'zh-CN', capturedAt: 1 })).toBeNull()
    // 收集端同样只认这两种来源
    const { gameId: _gameId, ...upload } = local
    expect(sanitizeAdviceSample(upload)).toEqual(upload)
    expect(sanitizeAdviceSample({ ...upload, source: 'someone-else' })).toBeNull()
    expect(sanitizeAdviceSample({ ...upload, source: undefined })).toBeNull()
    expect(sanitizeAdviceSample({ ...upload, source: 'upstream' })).not.toHaveProperty('fallback')
  })

  it('没有建议内容、输入不合法或太大的不记', () => {
    expect(buildForkAdviceSample({ source: 'upstream', requestBody: requestBody() as never, response: { meta: {} }, locale: 'zh-CN', capturedAt: 1 })).toBeNull()
    expect(buildForkAdviceSample({ source: 'upstream', requestBody: { myChampion: 0 } as never, response: response(), locale: 'zh-CN', capturedAt: 1 })).toBeNull()
    expect(buildForkAdviceSample({ source: 'upstream', requestBody: requestBody() as never, response: 'oops', locale: 'zh-CN', capturedAt: 1 })).toBeNull()
    const huge = { ...response(), itemRecommendation: { nextItems: Array.from({ length: 40 }, () => ({ reasons: Array.from({ length: 40 }, () => 'x'.repeat(600)) })) } }
    expect(buildForkAdviceSample({ source: 'upstream', requestBody: requestBody() as never, response: huge, locale: 'zh-CN', capturedAt: 1 })).toBeNull()
  })

  it('通用清洗限制深度、长度和类型', () => {
    const deep: Record<string, unknown> = {}
    let cursor = deep
    for (let level = 0; level < 12; level += 1) { cursor.next = {}; cursor = cursor.next as Record<string, unknown> }
    expect(JSON.stringify(sanitizeAdviceJson(deep)).length).toBeLessThan(80)
    expect(sanitizeAdviceJson({ ok: 1, 'bad key': 2, fn: () => 1, nan: Number.NaN, text: 'x'.repeat(900), list: Array.from({ length: 60 }, (_, i) => i) }))
      .toEqual({ ok: 1, text: 'x'.repeat(600), list: Array.from({ length: 40 }, (_, i) => i) })
  })

  it('客户端整理出的样本，收集端原样接受', () => {
    const { gameId: _gameId, ...sample } = build()
    const upload = { ...sample, gameHash: forkGameHash('NA1', 5696283127) }
    expect(sanitizeAdviceSample(upload)).toEqual(upload)
    expect(sanitizeAdviceSample(sample)).toEqual(sample)
    expect(sanitizeAdviceSample({ ...sample, extra: 'x', gameId: 5696283127 })).toEqual(sample)
    expect(sanitizeAdviceSample({ ...sample, sampleId: 'nope' })).toBeNull()
    expect(sanitizeAdviceSample({ ...sample, gameHash: 'not-a-hash' })).toBeNull()
    expect(sanitizeAdviceSample({ ...sample, request: { ...sample.request, myItems: ['x'] } })).toBeNull()
    expect(sanitizeAdviceSample({ ...sample, response: { meta: {} } })).toBeNull()
  })
})

describe('fork 建议样本：暂存和上传', () => {
  let directory = ''
  let filePath = ''
  const now = Date.UTC(2026, 11, 11, 13)
  const games = [{ gameId: 5696283127, platformId: 'NA1' }]

  beforeEach(async () => {
    directory = await mkdtemp(path.join(tmpdir(), 'fork-advice-'))
    filePath = path.join(directory, FORK_ADVICE_SAMPLES_FILE)
  })
  afterEach(async () => { await rm(directory, { recursive: true, force: true }) })

  const okFetch = () => vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as { samples: { sampleId: string }[] }
    return new Response(JSON.stringify({ accepted: body.samples.map((sample) => sample.sampleId), rejected: [] }), { status: 200 })
  })
  const pendingCount = async () => (JSON.parse(await readFile(filePath, 'utf8')) as { samples: unknown[] }).samples.length

  it('上传时带对局哈希、不带对局 ID 原文，成功后从本机删掉', async () => {
    await appendForkAdviceSample(filePath, build())
    await appendForkAdviceSample(filePath, build())
    const fetchImpl = okFetch()
    const result = await drainForkAdviceSamples({ enabled: true, origin: 'https://collector.example', filePath, games, clientVersion: '0.0.8', fetchImpl: fetchImpl as never, now })
    expect(result).toEqual({ status: 'uploaded', uploaded: 2, remaining: 0 })
    expect(String(fetchImpl.mock.calls[0][0])).toBe('https://collector.example/v1/advice')
    const sent = String(fetchImpl.mock.calls[0][1]?.body)
    expect(sent).not.toContain('5696283127')
    expect(sent).not.toContain('gameId')
    expect(JSON.parse(sent).samples[0].gameHash).toBe(forkGameHash('NA1', 5696283127))
    expect(await pendingCount()).toBe(0)
    // 没有待传的就不再发请求
    expect((await drainForkAdviceSamples({ enabled: true, origin: 'https://collector.example', filePath, games, clientVersion: '0.0.8', fetchImpl: fetchImpl as never, now })).status).toBe('idle')
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })

  it('本机攒满时先丢最旧的本机计算样本，原作者的样本留着', async () => {
    const small = (source: 'upstream' | 'banma') => buildForkAdviceSample({
      source, requestBody: { myChampion: 119 } as never, response: { itemRecommendation: { nextItems: [] } }, locale: 'zh-CN', capturedAt: 1,
    })!
    const first = small('upstream')
    await appendForkAdviceSample(filePath, first)
    for (let index = 0; index < 300; index += 1) await appendForkAdviceSample(filePath, small('banma'))
    const stored = (JSON.parse(await readFile(filePath, 'utf8')) as { samples: { sampleId: string; source: string }[] }).samples
    expect(stored).toHaveLength(300)
    expect(stored[0].sampleId).toBe(first.sampleId)
    expect(stored.filter((sample) => sample.source === 'banma')).toHaveLength(299)
    // 这条要连着重写文件三百多次；机器忙的时候（比如正开着游戏）默认的 5 秒不够，放宽到 30 秒。
  }, 30_000)

  it('这局战绩还没同步到本机时先留着，超过一天不带哈希上传', async () => {
    await appendForkAdviceSample(filePath, build())
    const fetchImpl = okFetch()
    const waiting = await drainForkAdviceSamples({ enabled: true, origin: 'https://collector.example', filePath, games: [], clientVersion: '0.0.8', fetchImpl: fetchImpl as never, now })
    expect(waiting).toEqual({ status: 'idle', uploaded: 0, remaining: 1 })
    expect(fetchImpl).not.toHaveBeenCalled()
    const later = await drainForkAdviceSamples({ enabled: true, origin: 'https://collector.example', filePath, games: [], clientVersion: '0.0.8', fetchImpl: fetchImpl as never, now: now + 25 * 3600 * 1000 })
    expect(later.uploaded).toBe(1)
    expect(JSON.parse(String(fetchImpl.mock.calls[0][1]?.body)).samples[0]).not.toHaveProperty('gameHash')
  })

  it('开关关闭或没有收集端地址时不上传；上传失败时样本留在本机', async () => {
    await appendForkAdviceSample(filePath, build())
    const fetchImpl = okFetch()
    expect((await drainForkAdviceSamples({ enabled: false, origin: 'https://collector.example', filePath, games, clientVersion: '0.0.8', fetchImpl: fetchImpl as never, now })).status).toBe('disabled')
    expect((await drainForkAdviceSamples({ enabled: true, origin: '', filePath, games, clientVersion: '0.0.8', fetchImpl: fetchImpl as never, now })).status).toBe('disabled')
    expect(fetchImpl).not.toHaveBeenCalled()
    const failing = vi.fn(async () => new Response('nope', { status: 500 }))
    const failed = await drainForkAdviceSamples({ enabled: true, origin: 'https://collector.example', filePath, games, clientVersion: '0.0.8', fetchImpl: failing as never, now })
    expect(failed).toMatchObject({ status: 'failed', uploaded: 0, remaining: 1, error: 'HTTP 500' })
    expect(await pendingCount()).toBe(1)
  })
})
