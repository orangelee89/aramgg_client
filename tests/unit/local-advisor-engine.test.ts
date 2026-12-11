import { describe, expect, it } from 'vitest'
import { damageMultiplierAfterPen, effectiveHealth, statAtLevel } from '../../src/main/services/local-advisor/combat-math.ts'
import {
  computeLocalAdvice,
  survivalStance,
  targetWeights,
  type LocalAdvisorInput,
} from '../../src/main/services/local-advisor/engine.ts'
import type { ItemCombatStats, LocalAdvisorStaticData } from '../../src/main/services/local-advisor/static-data.ts'

const item = (partial: Partial<ItemCombatStats>): ItemCombatStats => ({
  armor: 0, magicResist: 0, health: 0, attackDamage: 0, abilityPower: 0,
  armorPenPercent: 0, magicPenPercent: 0, lethality: 0, magicPenFlat: 0, goldTotal: 3000, tags: [],
  ...partial,
})
const champion = (tags: string[], armor = 30) => ({
  hp: 650, hpPerLevel: 100, armor, armorPerLevel: 4.5, magicResist: 30, magicResistPerLevel: 2,
  attackDamage: 60, attackDamagePerLevel: 3, attackRating: 5, magicRating: 5, tags,
})

// 测试用的假英雄/假装备，ID 故意取大数，避免撞上真实英雄的伤害占比表。
const ME_AD = 9001
const ME_TANK = 9002
const TANK_A = 9011
const TANK_B = 9012
const SQUISHY = 9013
const AD_ENEMY = 9014
const AP_ENEMY = 9015
const PEN_ITEM = 8001
const PLAIN_AD_ITEM = 8002
const ARMOR_ITEM = 8003
const MR_ITEM = 8004
const BIG_ARMOR = 8005
const AD_DAMAGE_ITEM = 8006
const AP_DAMAGE_ITEM = 8007

const staticData: LocalAdvisorStaticData = {
  version: 'test',
  champions: {
    [ME_AD]: champion(['Marksman']),
    [ME_TANK]: champion(['Tank']),
    [TANK_A]: champion(['Tank'], 45),
    [TANK_B]: champion(['Tank'], 45),
    [SQUISHY]: champion(['Mage'], 22),
    [AD_ENEMY]: champion(['Marksman']),
    [AP_ENEMY]: champion(['Mage']),
  },
  items: {
    [PEN_ITEM]: item({ attackDamage: 35, armorPenPercent: 0.35 }),
    [PLAIN_AD_ITEM]: item({ attackDamage: 60 }),
    [ARMOR_ITEM]: item({ armor: 70, health: 300 }),
    [MR_ITEM]: item({ magicResist: 70, health: 300 }),
    [BIG_ARMOR]: item({ armor: 90, health: 400 }),
    [AD_DAMAGE_ITEM]: item({ attackDamage: 70 }),
    [AP_DAMAGE_ITEM]: item({ abilityPower: 100 }),
  },
}

const rolesByChampionId: Record<number, string[]> = {
  [ME_AD]: ['marksman'], [ME_TANK]: ['tank'], [TANK_A]: ['tank'], [TANK_B]: ['tank'],
  [SQUISHY]: ['mage'], [AD_ENEMY]: ['marksman'], [AP_ENEMY]: ['mage'],
}

function makeInput(options: {
  me: number
  enemies: Array<{ championId: number; itemIds?: number[]; kills?: number }>
  candidates: number[]
  deaths?: number
  allyAverageDeaths?: number
}): LocalAdvisorInput {
  return {
    snapshot: {
      source: 'live', capturedAt: 0, locale: 'zh-CN',
      request: { myChampion: options.me, enemyChampions: options.enemies.map((enemy) => enemy.championId), gold: 3200 },
      combat: {
        me: {
          level: 11, itemIds: [], armor: 70, magicResist: 45, maxHealth: 2000, attackDamage: 150, abilityPower: 0,
          deaths: options.deaths ?? 0,
        },
        allyAverageDeaths: options.allyAverageDeaths ?? 0,
        enemies: options.enemies.map((enemy) => ({
          championId: enemy.championId, level: 11, itemIds: enemy.itemIds ?? [], kills: enemy.kills ?? 0,
        })),
      },
      summary: {},
    } as unknown as LocalAdvisorInput['snapshot'],
    locale: 'zh-CN',
    champion: { id: options.me, name: 'me', alias: 'me', roles: rolesByChampionId[options.me], winRate: 0.5 },
    rolesByChampionId,
    augments: {},
    trios: [],
    // 所有候选装备的胜率、场次都一样，排名差异只能来自公式。
    itemStats: options.candidates.map((id) => ({ id, games: 2000, winRate: 0.52, pickRate: 0.3, core: false })),
    itemMeta: Object.fromEntries(options.candidates.map((id) => [id, {
      name: `item-${id}`, iconUrl: null, priceTotal: 3000, from: [], categories: [],
    }])),
    staticData,
    mode: 'items',
  }
}

const scoreOf = (input: LocalAdvisorInput, id: number) => {
  const found = computeLocalAdvice({ ...input, maxNextItems: 8 }).itemRecommendation?.nextItems.find((entry) => entry.id === id)
  if (!found) throw new Error(`item ${id} missing`)
  return found
}

describe('本地推荐：战斗公式', () => {
  it('护甲减伤和穿透顺序（先百分比后固定）', () => {
    expect(damageMultiplierAfterPen(100)).toBeCloseTo(0.5)
    // 200 护甲，35% 穿甲后 130，再减 18 穿甲值 = 112
    expect(damageMultiplierAfterPen(200, { percent: 0.35, flat: 18 })).toBeCloseTo(100 / 212)
    expect(damageMultiplierAfterPen(10, { percent: 0, flat: 50 })).toBeCloseTo(1)
  })

  it('有效生命按物理/魔法占比混合', () => {
    expect(effectiveHealth(2000, 100, 0, 1)).toBeCloseTo(4000)
    expect(effectiveHealth(2000, 100, 0, 0)).toBeCloseTo(2000)
  })

  it('英雄成长属性', () => {
    expect(statAtLevel(30, 4.5, 1)).toBeCloseTo(30)
    expect(statAtLevel(30, 4.5, 18)).toBeCloseTo(30 + 4.5 * 17)
  })
})

describe('本地推荐：目标权重和输出/生存比例', () => {
  it('一半平均、一半压在最肉的两个人身上', () => {
    const weights = targetWeights([
      { health: 4000, armor: 200, magicResist: 60 },
      { health: 3500, armor: 180, magicResist: 60 },
      { health: 1800, armor: 50, magicResist: 40 },
      { health: 1700, armor: 45, magicResist: 40 },
      { health: 1600, armor: 40, magicResist: 40 },
    ], 1)
    expect(weights[0]).toBeCloseTo(0.35)
    expect(weights[1]).toBeCloseTo(0.35)
    expect(weights[2]).toBeCloseTo(0.1)
    expect(weights.reduce((sum, value) => sum + value, 0)).toBeCloseTo(1)
  })

  it('脆皮偏输出、坦克偏生存，死得比队友多就往生存挪', () => {
    expect(survivalStance('ad', ['marksman'], 3, 3).share).toBeCloseTo(0.3)
    expect(survivalStance('tank', ['tank'], 3, 3).share).toBeCloseTo(0.7)
    const shifted = survivalStance('ad', ['marksman'], 9, 4)
    expect(shifted.shifted).toBe(true)
    expect(shifted.share).toBeGreaterThan(0.3)
    expect(survivalStance('ad', ['marksman'], 5, 4).shifted).toBe(false)
  })
})

describe('本地推荐：按对面阵容出装', () => {
  it('对面前排堆了护甲时，穿甲装排在同胜率的纯攻击装前面', () => {
    const tanky = makeInput({
      me: ME_AD,
      enemies: [
        { championId: TANK_A, itemIds: [BIG_ARMOR, ARMOR_ITEM] },
        { championId: TANK_B, itemIds: [BIG_ARMOR] },
        { championId: SQUISHY }, { championId: AD_ENEMY }, { championId: AP_ENEMY },
      ],
      candidates: [PEN_ITEM, PLAIN_AD_ITEM],
    })
    const pen = scoreOf(tanky, PEN_ITEM)
    expect(pen.score).toBeGreaterThan(scoreOf(tanky, PLAIN_AD_ITEM).score + 5)
    expect(pen.tags).toContain('armor_pen')
    expect(pen.reasons.join('')).toContain('穿甲')
  })

  it('对面全是脆皮时，穿甲装的加分明显变小', () => {
    const enemies = [SQUISHY, SQUISHY, SQUISHY, AP_ENEMY, AP_ENEMY].map((championId) => ({ championId }))
    const squishy = makeInput({ me: ME_AD, enemies, candidates: [PEN_ITEM, PLAIN_AD_ITEM] })
    const tanky = makeInput({
      me: ME_AD,
      enemies: [
        { championId: TANK_A, itemIds: [BIG_ARMOR, ARMOR_ITEM] }, { championId: TANK_B, itemIds: [BIG_ARMOR] },
        { championId: SQUISHY }, { championId: AD_ENEMY }, { championId: AP_ENEMY },
      ],
      candidates: [PEN_ITEM, PLAIN_AD_ITEM],
    })
    expect(scoreOf(tanky, PEN_ITEM).score).toBeGreaterThan(scoreOf(squishy, PEN_ITEM).score + 4)
  })

  it('坦克：对面偏魔法出魔抗，偏物理出护甲', () => {
    const apEnemies = [AP_ENEMY, AP_ENEMY, AP_ENEMY, AP_ENEMY, AD_ENEMY].map((championId) => ({
      championId, itemIds: [championId === AD_ENEMY ? AD_DAMAGE_ITEM : AP_DAMAGE_ITEM],
    }))
    const versusAp = makeInput({ me: ME_TANK, enemies: apEnemies, candidates: [ARMOR_ITEM, MR_ITEM] })
    expect(scoreOf(versusAp, MR_ITEM).score).toBeGreaterThan(scoreOf(versusAp, ARMOR_ITEM).score + 5)

    const adEnemies = [AD_ENEMY, AD_ENEMY, AD_ENEMY, AD_ENEMY, AP_ENEMY].map((championId) => ({
      championId, itemIds: [championId === AP_ENEMY ? AP_DAMAGE_ITEM : AD_DAMAGE_ITEM],
    }))
    const versusAd = makeInput({ me: ME_TANK, enemies: adEnemies, candidates: [ARMOR_ITEM, MR_ITEM] })
    expect(scoreOf(versusAd, ARMOR_ITEM).score).toBeGreaterThan(scoreOf(versusAd, MR_ITEM).score + 5)
  })

  it('对面最肥的那个人决定该出什么抗性（按威胁加权）', () => {
    // 三个法师没装备没人头，一个物理英雄 12 个人头两件输出装
    const enemies = [
      { championId: AD_ENEMY, itemIds: [AD_DAMAGE_ITEM, PLAIN_AD_ITEM], kills: 12 },
      { championId: AP_ENEMY }, { championId: AP_ENEMY }, { championId: TANK_A }, { championId: TANK_B },
    ]
    const fed = makeInput({ me: ME_TANK, enemies, candidates: [ARMOR_ITEM, MR_ITEM] })
    const calm = makeInput({
      me: ME_TANK, enemies: enemies.map((enemy) => ({ championId: enemy.championId })), candidates: [ARMOR_ITEM, MR_ITEM],
    })
    const gap = (input: LocalAdvisorInput) => scoreOf(input, ARMOR_ITEM).score - scoreOf(input, MR_ITEM).score
    expect(gap(fed)).toBeGreaterThan(gap(calm))
  })

  it('脆皮死得比队友多很多时，防御装分数上升并说明原因', () => {
    const enemies = [AD_ENEMY, AD_ENEMY, AD_ENEMY, AD_ENEMY, AP_ENEMY].map((championId) => ({
      championId, itemIds: [championId === AP_ENEMY ? AP_DAMAGE_ITEM : AD_DAMAGE_ITEM],
    }))
    const normal = makeInput({ me: ME_AD, enemies, candidates: [ARMOR_ITEM, PLAIN_AD_ITEM], deaths: 3, allyAverageDeaths: 3 })
    const dying = makeInput({ me: ME_AD, enemies, candidates: [ARMOR_ITEM, PLAIN_AD_ITEM], deaths: 10, allyAverageDeaths: 4 })
    expect(scoreOf(dying, ARMOR_ITEM).score).toBeGreaterThan(scoreOf(normal, ARMOR_ITEM).score)
    expect(scoreOf(dying, ARMOR_ITEM).reasons.join('')).toContain('阵亡')
  })

  it('默认只给 3 个选项，每个都带理由', () => {
    const enemies = [TANK_A, TANK_B, SQUISHY, AD_ENEMY, AP_ENEMY].map((championId) => ({ championId }))
    const input = makeInput({
      me: ME_AD, enemies, candidates: [PEN_ITEM, PLAIN_AD_ITEM, ARMOR_ITEM, MR_ITEM, BIG_ARMOR],
    })
    const items = computeLocalAdvice(input).itemRecommendation?.nextItems ?? []
    expect(items).toHaveLength(3)
    for (const entry of items) expect(entry.reasons.length).toBeGreaterThan(0)
  })
})
