import { describe, expect, it, vi } from 'vitest'
import {
  buildCloudAdvisorInput, computeBanmaAdvice, requestCloudAdvice,
} from '../../src/main/services/local-advisor/cloud-advisor.ts'
import { computeLocalAdvice, type LocalAdvisorInput } from '../../src/main/services/local-advisor/engine.ts'

const API_KEY = 'ak_SECRET_KEY_SHOULD_NEVER_LEAVE'

const champion = (tags: string[], armor = 30) => ({
  hp: 650, hpPerLevel: 100, armor, armorPerLevel: 4.5, magicResist: 30, magicResistPerLevel: 2,
  attackDamage: 60, attackDamagePerLevel: 3, attackRating: 5, magicRating: 5, tags,
})
const item = (partial: Record<string, number>) => ({
  armor: 0, magicResist: 0, health: 0, attackDamage: 0, abilityPower: 0,
  armorPenPercent: 0, magicPenPercent: 0, lethality: 0, magicPenFlat: 0, critChance: 0, attackSpeed: 0, goldTotal: 3000, tags: [],
  ...partial,
})

// 假英雄/假装备，ID 取大数，避免撞上真实英雄的表。9099 不在这局里。
const fullInput = (): LocalAdvisorInput => ({
  snapshot: {
    source: 'live-client', capturedAt: 1, locale: 'zh-CN',
    request: {
      myChampion: 9001, allyChampions: [9002], enemyChampions: [9011, 9012, 9013], myAugments: [701],
      candidateAugments: [702, 703, 704], myItems: [], gold: 3200,
      gameState: { gameTimeSeconds: 600, phase: 'mid', advantage: 'even', killsDiff: 0 },
      // 不在名单里的东西不能发出去
      apiKey: API_KEY, summonerName: 'SHOULD_BE_DROPPED',
    },
    combat: {
      me: { level: 11, itemIds: [], armor: 70, magicResist: 45, maxHealth: 2000, attackDamage: 150, abilityPower: 0, deaths: 2 },
      allyAverageDeaths: 3,
      enemies: [
        { championId: 9011, level: 11, itemIds: [8003], kills: 4, riotId: 'SHOULD_BE_DROPPED#1' },
        { championId: 9012, level: 11, itemIds: [8003], kills: 1 },
        { championId: 9013, level: 10, itemIds: [], kills: 2 },
      ],
    },
    summary: { myChampionId: 9001, myChampionName: 'X', riotId: 'SHOULD_BE_DROPPED#2' },
  } as unknown as LocalAdvisorInput['snapshot'],
  locale: 'zh-CN',
  champion: { id: 9001, name: '测试射手', alias: 'TestAdc', roles: ['marksman'], winRate: 0.51 },
  rolesByChampionId: { 9001: ['marksman'], 9002: ['tank'], 9011: ['tank'], 9012: ['tank'], 9013: ['mage'], 9099: ['mage'] },
  augments: {
    701: { name: '已有', rarity: 'gold', iconUrl: 'https://icons/a701.png', winRate: 0.52, pickRate: 0.1, games: 900, tier: 2, rank: 30 },
    702: { name: '候选甲', rarity: 'gold', iconUrl: 'https://icons/a702.png', winRate: 0.56, pickRate: 0.1, games: 1200, tier: 1, rank: 5 },
    703: { name: '候选乙', rarity: 'silver', iconUrl: 'https://icons/a703.png', winRate: 0.49, pickRate: 0.1, games: 800, tier: 3, rank: 60 },
    704: { name: '候选丙', rarity: 'prismatic', iconUrl: null, winRate: 0.51, pickRate: 0.1, games: 300, tier: 2, rank: 40 },
  },
  trios: [{ augmentIds: [701, 702, 703], winRate: 0.6, games: 400 }],
  itemStats: [
    { id: 8001, games: 1000, winRate: 0.54, pickRate: 0.3, core: true },
    { id: 8002, games: 1000, winRate: 0.53, pickRate: 0.3, core: false },
    { id: 8003, games: 500, winRate: 0.5, pickRate: 0.1, core: false },
  ],
  itemMeta: {
    8001: { name: '穿甲装', iconUrl: 'https://icons/i8001.png', priceTotal: 3000, from: [], categories: ['Damage'] },
    8002: { name: '攻击装', iconUrl: 'https://icons/i8002.png', priceTotal: 3000, from: [], categories: ['Damage'] },
    8003: { name: '护甲装', iconUrl: 'https://icons/i8003.png', priceTotal: 2800, from: [], categories: ['Armor'] },
  },
  staticData: {
    version: 'test',
    champions: {
      9001: champion(['Marksman']), 9002: champion(['Tank']), 9011: champion(['Tank'], 45), 9012: champion(['Tank'], 45),
      9013: champion(['Mage'], 22), 9099: champion(['Mage']),
    },
    items: { 8001: item({ attackDamage: 35, armorPenPercent: 0.35 }), 8002: item({ attackDamage: 60 }), 8003: item({ armor: 70, health: 300 }) },
  },
  mode: 'both',
  maxNextItems: 3,
  gamePatch: '16.24',
  dataVersion: 'test',
})

const stable = (data: ReturnType<typeof computeLocalAdvice>) => ({ ...data, meta: { ...data.meta, latencyMs: 0 } })

/** 服务端收到后做的事：把发送时省掉的默认值补回来（真服务的规则在私有仓库里，这里照同样的默认值写一份）。 */
function hydrate(sent: Record<string, any>): LocalAdvisorInput {
  const rows = (table: Record<string, any> | undefined, defaults: Record<string, unknown>) =>
    Object.fromEntries(Object.entries(table ?? {}).map(([id, row]) => [id, { ...defaults, ...row }]))
  return {
    ...sent,
    snapshot: { source: 'live-client', capturedAt: 0, locale: sent.locale, ...sent.snapshot },
    augments: rows(sent.augments, { rarity: null, iconUrl: null, winRate: null, pickRate: null, games: null, tier: null, rank: null }),
    itemMeta: rows(sent.itemMeta, { iconUrl: null, priceTotal: null, from: [], categories: [] }),
    itemStats: sent.itemStats.map((stat: object) => ({ games: null, winRate: null, pickRate: null, core: false, ...stat })),
    staticData: sent.staticData && {
      ...sent.staticData,
      items: rows(sent.staticData.items, {
        armor: 0, magicResist: 0, health: 0, attackDamage: 0, abilityPower: 0, armorPenPercent: 0, magicPenPercent: 0,
        lethality: 0, magicPenFlat: 0, critChance: 0, attackSpeed: 0, goldTotal: 0, tags: [],
      }),
    },
  } as unknown as LocalAdvisorInput
}

/** 假的云端：照收到的输入跑同一套公式，但像真服务一样不回图标，并打上云端的版本号。 */
const fakeCloud = () => vi.fn(async (_url: string, init: RequestInit) => {
  const body = JSON.parse(String(init.body)) as { input: Record<string, any> }
  const data = computeLocalAdvice(hydrate(body.input))
  return new Response(JSON.stringify({ data: { ...data, meta: { ...data.meta, engineVersion: 'banma-cloud-test' } } }), { status: 200 })
})

describe('斑马云端推荐：发出去的内容', () => {
  it('只发白名单里的局面和统计表，名字、Key、图标地址带不出去', () => {
    const text = JSON.stringify(buildCloudAdvisorInput(fullInput()))
    expect(text).not.toContain(API_KEY)
    expect(text).not.toContain('SHOULD_BE_DROPPED')
    expect(text).not.toContain('https://icons/')
    expect(text).not.toContain('riotId')
    expect(text).not.toContain('summary')
  })

  it('英雄定位和基础属性只带这局出场的；装备数值整张表都带，但省掉取默认值的字段', () => {
    const sent = buildCloudAdvisorInput(fullInput()) as {
      rolesByChampionId: Record<string, unknown>
      staticData: { champions: Record<string, unknown>; items: Record<string, unknown> }
      itemStats: Record<string, unknown>[]
      itemMeta: Record<string, unknown>
    }
    expect(Object.keys(sent.staticData.champions).sort()).toEqual(['9001', '9002', '9011', '9012', '9013'])
    expect(Object.keys(sent.rolesByChampionId).sort()).toEqual(['9001', '9002', '9011', '9012', '9013'])
    expect(sent.staticData.items).toEqual({
      8001: { attackDamage: 35, armorPenPercent: 0.35, goldTotal: 3000 },
      8002: { attackDamage: 60, goldTotal: 3000 },
      8003: { armor: 70, health: 300, goldTotal: 3000 },
    })
    expect(sent.itemStats[1]).toEqual({ id: 8002, games: 1000, winRate: 0.53, pickRate: 0.3 })
    expect(sent.itemMeta[8001]).toEqual({ name: '穿甲装', priceTotal: 3000, categories: ['Damage'] })
  })

  it('整理后的输入算出来的结果和整理前一样（只差图标地址）', () => {
    const full = fullInput()
    const direct = stable(computeLocalAdvice(full))
    const viaCloudInput = stable(computeLocalAdvice(hydrate(buildCloudAdvisorInput(full) as Record<string, any>)))
    const withoutIcons = JSON.parse(JSON.stringify(direct).replace(/"iconUrl":"[^"]*"/g, '"iconUrl":null'))
    expect(viaCloudInput).toEqual(withoutIcons)
    expect(direct.augmentRecommendation?.candidates.length).toBe(3)
    expect(direct.itemRecommendation?.nextItems.length).toBeGreaterThan(0)
  })

  it('没有英雄的局面不发', () => {
    const broken = fullInput()
    ;(broken.snapshot.request as { myChampion: number }).myChampion = 0
    expect(buildCloudAdvisorInput(broken)).toBeNull()
  })
})

describe('斑马云端推荐：请求和兜底', () => {
  it('请求 /v1/advise，收回结果后按编号补上图标', async () => {
    const fetchImpl = fakeCloud()
    const data = await requestCloudAdvice({
      origin: 'https://advisor.example/', input: fullInput(), clientVersion: '0.1.0', fetchImpl: fetchImpl as unknown as typeof fetch,
    })
    const [url, init] = fetchImpl.mock.calls[0]
    expect(url).toBe('https://advisor.example/v1/advise')
    const body = JSON.parse(String(init.body))
    expect(body).toMatchObject({ schema: 1, clientVersion: '0.1.0' })
    expect(data.meta.engineVersion).toBe('banma-cloud-test')
    const best = data.augmentRecommendation?.candidates.find((candidate) => candidate.id === 702)
    expect(best?.iconUrl).toBe('https://icons/a702.png')
    expect(data.augmentRecommendation?.candidates.find((candidate) => candidate.id === 704)?.iconUrl).toBeNull()
    for (const next of data.itemRecommendation?.nextItems ?? []) expect(next.iconUrl).toBe(`https://icons/i${next.id}.png`)
    // 除了版本号，和本机直接算的一致
    const local = stable(computeLocalAdvice(fullInput()))
    expect(stable(data)).toEqual({ ...local, meta: { ...local.meta, engineVersion: 'banma-cloud-test' } })
  })

  it('服务报错、回包不对或地址不合法时抛错', async () => {
    const call = (fetchImpl: unknown, origin = 'https://advisor.example') => requestCloudAdvice({
      origin, input: fullInput(), clientVersion: '0.1.0', fetchImpl: fetchImpl as typeof fetch,
    })
    await expect(call(vi.fn(async () => new Response('{"error":"rate_limited"}', { status: 429 })))).rejects.toThrow('HTTP 429')
    await expect(call(vi.fn(async () => new Response('{"data":{"meta":{}}}', { status: 200 })))).rejects.toThrow('malformed')
    await expect(call(vi.fn(async () => new Response('not json', { status: 200 })))).rejects.toThrow()
    const never = vi.fn()
    await expect(call(never, 'http://evil.example')).rejects.toThrow('invalid cloud advisor origin')
    expect(never).not.toHaveBeenCalled()
  })

  it('云端能用时用云端的结果；云端失败时用本机公式兜底并说明原因；没配地址时不发请求', async () => {
    const ok = fakeCloud()
    const viaCloud = await computeBanmaAdvice({
      origin: 'https://advisor.example', input: fullInput(), clientVersion: '0.1.0', fetchImpl: ok as unknown as typeof fetch,
    })
    expect(viaCloud.computedBy).toBe('cloud')
    expect(viaCloud.data.meta.engineVersion).toBe('banma-cloud-test')
    expect(viaCloud.cloudError).toBeUndefined()

    const down = vi.fn(async () => { throw new Error('fetch failed') })
    const fallback = await computeBanmaAdvice({
      origin: 'https://advisor.example', input: fullInput(), clientVersion: '0.1.0', fetchImpl: down as unknown as typeof fetch,
    })
    expect(fallback).toMatchObject({ computedBy: 'local', cloudError: 'fetch failed' })
    expect(stable(fallback.data)).toEqual(stable(computeLocalAdvice(fullInput())))

    const unused = vi.fn()
    const offline = await computeBanmaAdvice({
      origin: '', input: fullInput(), clientVersion: '0.1.0', fetchImpl: unused as unknown as typeof fetch,
    })
    expect(offline.computedBy).toBe('local')
    expect(unused).not.toHaveBeenCalled()
  })
})
