import { describe, expect, it } from 'vitest'
import {
  balanceWeightsByOutcome, PERFORMANCE_MIN_WEIGHT, scoreGamePerformance, weightFromScore, type PerformancePlayer,
} from '../../src/main/services/local-advisor/performance-weight.ts'

const player = (team: number, win: boolean, kills: number, deaths: number, assists: number, extra: Partial<PerformancePlayer> = {}): PerformancePlayer =>
  ({ team, win, championId: 1000 + kills * 7 + deaths, kills, deaths, assists, items: [3031, 3006], ...extra })

/** 一局普通对局：蓝队赢。0 号是蓝队大腿，4 号是蓝队送人头的，5 号是红队最好的。 */
const game = (): PerformancePlayer[] => [
  player(100, true, 18, 4, 22),
  player(100, true, 9, 8, 20),
  player(100, true, 7, 9, 24),
  player(100, true, 6, 9, 21),
  player(100, true, 2, 16, 6),
  player(200, false, 14, 6, 16),
  player(200, false, 9, 9, 15),
  player(200, false, 8, 9, 17),
  player(200, false, 8, 10, 14),
  player(200, false, 7, 8, 16),
]

describe('对局表现权重', () => {
  it('大腿权重最高，送人头的压到最低；每队各评一个最佳', () => {
    const result = scoreGamePerformance(game())
    expect(result[0].best).toBe('mvp')
    expect(result[5].best).toBe('svp')
    expect(result.filter((entry) => entry.best).length).toBe(2)
    expect(result[0].weight).toBeCloseTo(1.5, 5)
    expect(result[5].weight).toBeGreaterThan(result[6].weight)
    expect(result[4].flags).toContain('feeding')
    expect(result[4].weight).toBeCloseTo(PERFORMANCE_MIN_WEIGHT, 5)
    // 大腿和送人头的权重相差几十倍
    expect(result[0].weight / result[4].weight).toBeGreaterThan(50)
    // 普通队友在中间
    expect(result[1].weight).toBeGreaterThan(0.1)
    expect(result[1].weight).toBeLessThan(1)
  })

  it('表现分不看胜负：同样的数据，把输赢对调，分数不变', () => {
    const flipped = game().map((entry) => ({ ...entry, win: !entry.win }))
    const original = scoreGamePerformance(game())
    const swapped = scoreGamePerformance(flipped)
    original.forEach((entry, index) => expect(swapped[index].score).toBeCloseTo(entry.score, 8))
    // 只有最佳的称号跟着胜负变
    expect(swapped[0].best).toBe('svp')
    expect(swapped[5].best).toBe('mvp')
  })

  it('对面有 2 个以上回复型英雄却不出重伤的扣分，出了就不扣', () => {
    const withHealers = (items: number[]) => {
      const players = game()
      players[5].championId = 16 // 索拉卡
      players[6].championId = 8 // 弗拉基米尔
      players[1].items = items
      return scoreGamePerformance(players)[1]
    }
    const none = withHealers([3031, 3006])
    const built = withHealers([3031, 3033])
    expect(none.flags).toContain('no_anti_heal')
    expect(built.flags).not.toContain('no_anti_heal')
    expect(built.score - none.score).toBeCloseTo(10, 5)
    // 对面只有 1 个回复型英雄时不要求
    const players = game()
    players[5].championId = 16
    expect(scoreGamePerformance(players)[1].flags).not.toContain('no_anti_heal')
  })

  it('有结算数值时看贡献：坦克伤害低不算差，伤害低又不扛不奶的才扣分', () => {
    const stats = (damage: number, taken: number, support = 0) =>
      ({ totalDamageDealtToChampions: damage, totalDamageTaken: taken, totalHealsOnTeammates: support, totalDamageShieldedOnTeammates: 0 })
    const players = game()
    const blue = [stats(42000, 18000), stats(30000, 20000), stats(6000, 52000), stats(5000, 9000, 26000), stats(4000, 12000)]
    const red = [stats(30000, 25000), stats(25000, 25000), stats(22000, 25000), stats(20000, 25000), stats(18000, 25000)]
    players.forEach((entry, index) => { entry.stats = index < 5 ? blue[index] : red[index - 5] })
    const result = scoreGamePerformance(players)
    expect(result[0].breakdown.contribution).toBe(100)
    // 2 号：伤害只有 7%，但承伤占全队 47% → 贡献满分，不标伤害低
    expect(result[2].flags).not.toContain('low_damage')
    expect(result[2].breakdown.contribution).toBe(100)
    // 3 号：伤害低，但奶量大 → 不标
    expect(result[3].flags).not.toContain('low_damage')
    // 4 号：伤害 5%，不扛不奶，还送人头 → 标伤害低，权重最低
    expect(result[4].flags).toEqual(expect.arrayContaining(['low_damage', 'feeding']))
    expect(result[4].weight).toBeCloseTo(PERFORMANCE_MIN_WEIGHT, 5)
    // 没有数值的老对局只看 KDA 类指标
    expect(scoreGamePerformance(game())[0].breakdown.contribution).toBeNull()
  })

  it('权重曲线：20 分以下最低，65 分以上满，中间递增', () => {
    expect(weightFromScore(0)).toBeCloseTo(PERFORMANCE_MIN_WEIGHT, 8)
    expect(weightFromScore(20)).toBeCloseTo(PERFORMANCE_MIN_WEIGHT, 8)
    expect(weightFromScore(65)).toBeCloseTo(1, 8)
    expect(weightFromScore(100)).toBeCloseTo(1, 8)
    expect(weightFromScore(45)).toBeGreaterThan(weightFromScore(35))
    expect(weightFromScore(45)).toBeLessThan(0.5)
  })

  it('人数或队伍不正常的对局，所有人最低权重', () => {
    expect(scoreGamePerformance([])).toEqual([])
    const oneTeam = scoreGamePerformance([player(100, true, 5, 5, 5), player(100, true, 9, 1, 9)])
    expect(oneTeam.every((entry) => entry.weight === PERFORMANCE_MIN_WEIGHT && entry.best === null)).toBe(true)
  })

  it('算加权胜率前把赢、输两边的总权重拉平', () => {
    const rows = [
      { win: true, weight: 1.5 }, { win: true, weight: 1 }, { win: true, weight: 0.5 },
      { win: false, weight: 0.6 }, { win: false, weight: 0.4 },
    ]
    const balanced = balanceWeightsByOutcome(rows)
    const total = (win: boolean) => rows.reduce((sum, row, index) => sum + (row.win === win ? balanced[index] : 0), 0)
    expect(total(true)).toBeCloseTo(total(false), 8)
    expect(total(true) + total(false)).toBeCloseTo(4, 8)
    // 同一边内部的相对大小不变
    expect(balanced[0] / balanced[1]).toBeCloseTo(1.5, 8)
    // 只有一边有数据时原样返回
    expect(balanceWeightsByOutcome([{ win: true, weight: 1 }])).toEqual([1])
  })
})
