import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
// @ts-expect-error 收集端是纯 JS（Cloudflare Worker），这里直接引它的校验函数做对照
import { sanitizeAugmentOffer } from '../../cloud/match-collector/src/index.js'
import {
  appendForkAugmentOffer, buildForkAugmentOffer, createForkOfferTracker, drainForkAugmentOffers, flushForkOfferTracker,
  FORK_AUGMENT_OFFERS_FILE, FORK_OFFER_MAX_SETS, resolveForkOfferPick, trackForkAugmentOffer,
} from '../../src/main/services/live-advisor/fork-augment-offers.ts'
import { forkGameHash } from '../../src/main/services/live-advisor/fork-pending-upload.ts'

const API_KEY = 'ak_SECRET_KEY_SHOULD_NEVER_LEAVE'

const requestBody = () => ({
  myChampion: 119,
  allyChampions: [1, 2, 3, 4],
  enemyChampions: [11, 12, 13, 14, 15],
  myAugments: [1336],
  candidateAugments: [9999, 9998, 9997],
  myItems: [3031, 3006],
  enemyKeyItems: [3075, 3143, 3065],
  gold: 1432.5,
  gameState: { gameTimeSeconds: 612, phase: 'mid' as const, advantage: 'ahead' as const, killsDiff: 6 },
  // 不在名单里的东西不能带出去
  apiKey: API_KEY,
  summonerName: 'SHOULD_BE_DROPPED',
})

const combat = () => ({
  me: { level: 11, itemIds: [3031, 3006], armor: 62, magicResist: 38, maxHealth: 1840, attackDamage: 212, abilityPower: 0, deaths: 3 },
  allyAverageDeaths: 4.2,
  enemies: [{ championId: 11, level: 12, itemIds: [3075], kills: 5, summonerName: 'SHOULD_BE_DROPPED' }],
})

const sets = () => [{ t: 612, ids: [2018, 3078, 1053] }, { t: 618, ids: [2018, 1007, 1053] }]

const build = (overrides: Record<string, unknown> = {}) => buildForkAugmentOffer({
  requestBody: requestBody() as never,
  combat: combat() as never,
  locale: 'zh-CN',
  capturedAt: 1_797_000_000_000,
  sets: sets(),
  gameId: 5550001,
  ...overrides,
})

describe('fork 海克斯选择记录：对局中跟踪一轮', () => {
  const feed = (tracker: ReturnType<typeof createForkOfferTracker<string>>, now: number, candidates: number[], owned: number[] = []) =>
    trackForkAugmentOffer(tracker, { now, gameTimeSeconds: now / 1000, candidates, owned, context: 'ctx' })

  it('候选出现到消失算一轮，重随换了卡多记一组，一轮结束后才交出来', () => {
    const tracker = createForkOfferTracker<string>()
    expect(feed(tracker, 100_000, [1, 2, 3])).toEqual([])
    expect(feed(tracker, 102_000, [1, 2, 3])).toEqual([])
    expect(feed(tracker, 104_000, [1, 9, 3])).toEqual([])
    expect(feed(tracker, 106_000, [])).toEqual([])
    // 消失后还在等待期内，不算结束
    expect(feed(tracker, 110_000, [])).toEqual([])
    const finished = feed(tracker, 116_000, [])
    expect(finished).toEqual([{
      startedAt: 100_000, picked: null, context: 'ctx',
      sets: [{ t: 100, ids: [1, 2, 3] }, { t: 104, ids: [1, 9, 3] }],
    }])
    expect(tracker.open).toBeNull()
  })

  it('切换动画里短暂读不到、读了一半的结果不拆成两轮也不记成一组', () => {
    const tracker = createForkOfferTracker<string>()
    feed(tracker, 100_000, [1, 2, 3])
    feed(tracker, 102_000, [])
    feed(tracker, 103_000, [1, 3])
    expect(feed(tracker, 104_000, [1, 7, 3])).toEqual([])
    expect(flushForkOfferTracker(tracker)[0].sets).toEqual([{ t: 100, ids: [1, 2, 3] }, { t: 104, ids: [1, 7, 3] }])
  })

  it('消失后很快又给了一组完全不同的卡，是新的一轮', () => {
    const tracker = createForkOfferTracker<string>()
    feed(tracker, 100_000, [1, 2, 3])
    feed(tracker, 102_000, [])
    const finished = feed(tracker, 104_000, [4, 5, 6])
    expect(finished.map((offer) => offer.sets)).toEqual([[{ t: 100, ids: [1, 2, 3] }]])
    expect(flushForkOfferTracker(tracker)[0].sets).toEqual([{ t: 104, ids: [4, 5, 6] }])
  })

  it('实时读到多了一张海克斯时，这一轮立刻结束并记下选的那张', () => {
    const tracker = createForkOfferTracker<string>()
    feed(tracker, 100_000, [1, 2, 3], [50])
    const finished = feed(tracker, 102_000, [], [50, 2])
    expect(finished).toHaveLength(1)
    expect(finished[0].picked).toBe(2)
  })

  it('只有一张卡时不开始记；重随太多次只留前面的；没有局面快照的不交出来', () => {
    const tracker = createForkOfferTracker<string>()
    expect(feed(tracker, 100_000, [1])).toEqual([])
    expect(tracker.open).toBeNull()
    for (let index = 0; index < 40; index += 1) feed(tracker, 100_000 + index, [1, 2, 100 + index])
    expect(flushForkOfferTracker(tracker)[0].sets).toHaveLength(FORK_OFFER_MAX_SETS)

    const blind = createForkOfferTracker<string>()
    trackForkAugmentOffer(blind, { now: 1, gameTimeSeconds: 1, candidates: [1, 2, 3], owned: [], context: null })
    expect(flushForkOfferTracker(blind)).toEqual([])
  })

  it('开始时没有局面快照，之后拿到了也能补上', () => {
    const tracker = createForkOfferTracker<string>()
    trackForkAugmentOffer(tracker, { now: 1, gameTimeSeconds: 1, candidates: [1, 2, 3], owned: [], context: null })
    trackForkAugmentOffer(tracker, { now: 2, gameTimeSeconds: 2, candidates: [1, 2, 3], owned: [], context: 'late' })
    expect(flushForkOfferTracker(tracker)[0].context).toBe('late')
  })
})

describe('fork 海克斯选择记录：整理', () => {
  it('只留白名单里的局面和每一组候选，名字、Key 这些带不出去', () => {
    const offer = build({ picked: 1007 })!
    expect(offer.offerId).toMatch(/^[0-9a-f]{32}$/)
    expect(offer.sets).toEqual(sets())
    expect(offer.picked).toBe(1007)
    // 局面里的候选换成这一轮的第一组
    expect(offer.request.candidateAugments).toEqual([2018, 3078, 1053])
    expect(offer.request.myChampion).toBe(119)
    expect(offer.combat?.enemies[0]).toEqual({ championId: 11, level: 12, itemIds: [3075], kills: 5 })
    const text = JSON.stringify(offer)
    expect(text).not.toContain(API_KEY)
    expect(text).not.toContain('SHOULD_BE_DROPPED')
  })

  it('没有完整的候选、局面不合法时不记；不确定选了哪张时不带 picked', () => {
    expect(build({ sets: [] })).toBeNull()
    expect(build({ sets: [{ t: 10, ids: [5] }] })).toBeNull()
    expect(build({ requestBody: { ...requestBody(), myChampion: 0 } })).toBeNull()
    expect(build({ picked: null })).not.toHaveProperty('picked')
    expect(build({ gameId: null })).not.toHaveProperty('gameId')
  })

  it('客户端整理出的记录，收集端原样接受；格式不对的收集端拒绝', () => {
    const { gameId, ...offer } = build({ picked: 1007 })!
    expect(gameId).toBe(5550001)
    const upload = { ...offer, gameHash: forkGameHash('NA1', 5550001) }
    expect(sanitizeAugmentOffer(upload)).toEqual(upload)
    expect(sanitizeAugmentOffer({ ...upload, summonerName: 'X' })).toEqual(upload)
    expect(sanitizeAugmentOffer({ ...upload, offerId: 'nope' })).toBeNull()
    expect(sanitizeAugmentOffer({ ...upload, sets: [] })).toBeNull()
    expect(sanitizeAugmentOffer({ ...upload, sets: [{ t: 1, ids: [1] }] })).toBeNull()
    expect(sanitizeAugmentOffer({ ...upload, picked: 'x' })).toBeNull()
    expect(sanitizeAugmentOffer({ ...upload, gameHash: '123' })).toBeNull()
    expect(sanitizeAugmentOffer({ ...upload, request: { myChampion: 0 } })).toBeNull()
  })

  it('用这局自己最终的海克斯对出选了哪张；对不上或不止一张时不填', () => {
    const offer = build()!
    const game = (augments: number[]) => ({
      gameId: 5550001, platformId: 'NA1',
      participants: [{ championId: 119, augments }, { championId: 11, augments: [2018] }],
    })
    // 最后一组是 [2018, 1007, 1053]
    expect(resolveForkOfferPick(offer, game([1336, 1007])).picked).toBe(1007)
    // 3078 是被重随掉的那张，不在最后一组里，不算
    expect(resolveForkOfferPick(offer, game([1336, 3078]))).not.toHaveProperty('picked')
    expect(resolveForkOfferPick(offer, game([2018, 1007]))).not.toHaveProperty('picked')
    expect(resolveForkOfferPick(offer, { gameId: 5550001, platformId: 'NA1' })).not.toHaveProperty('picked')
    // 实时已经知道的不改
    expect(resolveForkOfferPick({ ...offer, picked: 1053 }, game([1336, 1007])).picked).toBe(1053)
  })
})

describe('fork 海克斯选择记录：暂存和上传', () => {
  let dir = ''
  let filePath = ''
  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'fork-offers-'))
    filePath = path.join(dir, FORK_AUGMENT_OFFERS_FILE)
  })
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true })
  })

  const acceptAll = () => vi.fn(async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body)) as { offers: { offerId: string }[] }
    return new Response(JSON.stringify({ accepted: body.offers.map((offer) => offer.offerId), rejected: [] }), { status: 200 })
  })
  const options = (fetchImpl: ReturnType<typeof acceptAll>, extra: Record<string, unknown> = {}) => ({
    enabled: true, origin: 'https://collector.example', filePath, clientVersion: '0.0.9',
    games: [{ gameId: 5550001, platformId: 'NA1', participants: [{ championId: 119, augments: [1336, 1007] }] }],
    fetchImpl: fetchImpl as unknown as typeof fetch,
    ...extra,
  })

  it('上传到 /v1/offers：带对局哈希和对出来的选择，不带对局 ID 原文，成功后从本机删掉', async () => {
    await appendForkAugmentOffer(filePath, build()!)
    const fetchImpl = acceptAll()
    const result = await drainForkAugmentOffers(options(fetchImpl))
    expect(result).toEqual({ status: 'uploaded', uploaded: 1, remaining: 0 })
    const [url, init] = fetchImpl.mock.calls[0]
    expect(url).toBe('https://collector.example/v1/offers')
    const body = JSON.parse(String(init.body))
    expect(body.schema).toBe(1)
    expect(body.offers[0].gameHash).toBe(forkGameHash('NA1', 5550001))
    expect(body.offers[0].picked).toBe(1007)
    expect(String(init.body)).not.toContain('5550001')
    expect(String(init.body)).not.toContain('gameId')
    expect(sanitizeAugmentOffer(body.offers[0])).toEqual(body.offers[0])
    expect(JSON.parse(await readFile(filePath, 'utf8')).offers).toEqual([])
  })

  it('这局战绩还没同步到本机时先留着，超过一天不带哈希上传', async () => {
    await appendForkAugmentOffer(filePath, build()!)
    const fetchImpl = acceptAll()
    expect(await drainForkAugmentOffers(options(fetchImpl, { games: [], now: 1_797_000_000_000 + 60_000 })))
      .toEqual({ status: 'idle', uploaded: 0, remaining: 1 })
    expect(fetchImpl).not.toHaveBeenCalled()
    const late = await drainForkAugmentOffers(options(fetchImpl, { games: [], now: 1_797_000_000_000 + 25 * 3_600_000 }))
    expect(late.uploaded).toBe(1)
    const body = JSON.parse(String(fetchImpl.mock.calls[0][1].body))
    expect(body.offers[0]).not.toHaveProperty('gameHash')
    expect(body.offers[0]).not.toHaveProperty('gameId')
  })

  it('开关关闭或没有收集端地址时不上传；上传失败时记录留在本机', async () => {
    await appendForkAugmentOffer(filePath, build()!)
    const fetchImpl = acceptAll()
    expect((await drainForkAugmentOffers(options(fetchImpl, { enabled: false }))).status).toBe('disabled')
    expect((await drainForkAugmentOffers(options(fetchImpl, { origin: '' }))).status).toBe('disabled')
    expect(fetchImpl).not.toHaveBeenCalled()
    const failing = vi.fn(async () => new Response('nope', { status: 500 }))
    const failed = await drainForkAugmentOffers(options(failing as never))
    expect(failed).toMatchObject({ status: 'failed', uploaded: 0, remaining: 1 })
    expect(JSON.parse(await readFile(filePath, 'utf8')).offers).toHaveLength(1)
  })
})
