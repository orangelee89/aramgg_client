/**
 * fork：给一局里每个玩家算「表现分」和「样本权重」，分析收集到的对局时用。
 *
 * 思路（用户定的）：表现好的人（高 KDA、MVP）怎么选海克斯、怎么出装最值得学；
 * 又菜又不针对出装的（KDA 低、伤害低、死得多、对面回复多却不出重伤）权重压到接近 0。
 *
 * 几个要点：
 * - 表现分不含胜负。否则赢的人权重普遍更高，所有加权胜率都会虚高。
 *   每队各评一个最佳：赢方最高分是 MVP，输方最高分是 SVP。
 * - 全部按「和同一局其他人比」来算（参团率、死亡占全队的比例、KDA 相对本局中位数），不用绝对数，
 *   因为海克斯大乱斗每局人头数差别很大（每分钟死亡数的中位数是 0.62，常规模式的标准用不上）。
 * - 阈值取自 658 局真实对局的 5% / 95% 分位。伤害、承伤、治疗这几项的阈值是暂定的：
 *   写这段代码时本机还没有带这些数值的对局，等有了要重新校准。
 * - 「对面回复多却不出重伤」的扣分是用户的经验判断，数据暂时没法证实：658 局里面对 2 个以上回复型英雄时，
 *   出了重伤的胜率 41.4%（285 人），没出的 43.1%（515 人），差距在误差范围内。所以只做中等扣分，不单独判死。
 * - 即使按表现加权，高分的人里赢家仍然偏多。算加权胜率前要先用 balanceWeightsByOutcome
 *   把赢、输两边的总权重拉平，否则基准不是 50%。
 *
 * 纯函数，不依赖 Electron，也不上传：权重是分析时从原始数据现算的，公式改了不用重新采集。
 */
import { ANTI_HEAL_ITEMS, HIGH_HEAL_CHAMPIONS } from './matchup-constants.ts'

export interface PerformancePlayer {
  team: number
  win: boolean
  championId: number
  kills: number
  deaths: number
  assists: number
  items: number[]
  /** 结算数值（伤害、承伤、治疗等）；老对局没有 */
  stats?: Record<string, number> | null
}

export type PerformanceFlag =
  /** 死亡占全队比例很高，KDA 又明显低于本局中位数 */
  | 'feeding'
  /** 伤害占比很低，也没有靠承伤或治疗护盾做贡献（需要结算数值） */
  | 'low_damage'
  /** 对面有 2 个以上回复型英雄，自己一件重伤装都没有 */
  | 'no_anti_heal'

export interface PlayerPerformance {
  /** 0 - 100，50 左右是本局普通水平 */
  score: number
  /** 样本权重：垃圾样本 0.02，普通 0.5 左右，表现好 1，输方最佳 1.3，赢方 MVP 1.5 */
  weight: number
  best: 'mvp' | 'svp' | null
  flags: PerformanceFlag[]
  breakdown: { combat: number; contribution: number | null }
}

export const PERFORMANCE_MIN_WEIGHT = 0.02
const MVP_WEIGHT_BONUS = 1.5
const SVP_WEIGHT_BONUS = 1.3
/**
 * 表现分到权重：20 分以下是最低权重，65 分以上满权重，中间按 1.5 次方上升（把普通和优秀拉开）。
 * 在 658 局真实对局上的效果：约 14% 的人落在最低档，中位数 0.48，每队最佳（占 20% 的人）拿走约 43% 的总权重，
 * 有效样本量约为原来的 61%。压得更狠（30 / 70 / 平方）会让三成的人接近 0、有效样本只剩 44%，噪音太大。
 */
const WEIGHT_ZERO_SCORE = 20
const WEIGHT_FULL_SCORE = 65
const WEIGHT_CURVE_POWER = 1.5

// 以下三组阈值是 658 局真实对局里的 5% / 95% 分位。
const PARTICIPATION_RANGE = [0.47, 0.86] as const
const DEATH_SHARE_RANGE = [0.12, 0.28] as const
const KDA_RATIO_RANGE = [0.5, 2.3] as const
// 以下是暂定值（平均一人占全队 20%），等有带数值的对局再校准。
const DAMAGE_SHARE_RANGE = [0.1, 0.3] as const
const TANK_SHARE_RANGE = [0.14, 0.32] as const
const SUPPORT_RATIO_RANGE = [0.04, 0.25] as const

const ANTI_HEAL_PENALTY_TWO = 10
const ANTI_HEAL_PENALTY_MANY = 15
const LOW_DAMAGE_PENALTY = 8

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value))
const range = (value: number, [zeroAt, fullAt]: readonly [number, number]) => clamp((value - zeroAt) / (fullAt - zeroAt), 0, 1)
const safeDivide = (numerator: number, denominator: number) => (denominator > 0 ? numerator / denominator : 0)
const count = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0)
const sum = (values: number[]) => values.reduce((total, value) => total + value, 0)
const kdaOf = (player: PerformancePlayer) => (count(player.kills) + count(player.assists)) / Math.max(count(player.deaths), 1)

function median(values: number[]): number {
  const sorted = [...values].sort((left, right) => left - right)
  const middle = Math.floor(sorted.length / 2)
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2
}

/** 表现分换成权重（不含 MVP / SVP 加成）。 */
export function weightFromScore(score: number): number {
  const level = range(score, [WEIGHT_ZERO_SCORE, WEIGHT_FULL_SCORE])
  return PERFORMANCE_MIN_WEIGHT + (1 - PERFORMANCE_MIN_WEIGHT) * level ** WEIGHT_CURVE_POWER
}

/**
 * 给一局的所有玩家评分。返回顺序和输入一致。
 * 人数不对、分不出两队之类的异常对局，所有人都给最低权重。
 */
export function scoreGamePerformance(players: PerformancePlayer[]): PlayerPerformance[] {
  const teams = [...new Set(players.map((player) => player.team))]
  if (players.length < 2 || teams.length !== 2) {
    return players.map(() => ({
      score: 0, weight: PERFORMANCE_MIN_WEIGHT, best: null, flags: [], breakdown: { combat: 0, contribution: null },
    }))
  }

  const medianKda = Math.max(median(players.map(kdaOf)), 0.1)
  const results = players.map((player): PlayerPerformance => {
    const team = players.filter((entry) => entry.team === player.team)
    const enemies = players.filter((entry) => entry.team !== player.team)
    const flags: PerformanceFlag[] = []

    const kdaRatio = kdaOf(player) / medianKda
    const participation = safeDivide(count(player.kills) + count(player.assists), sum(team.map((entry) => count(entry.kills))))
    const deathShare = safeDivide(count(player.deaths), sum(team.map((entry) => count(entry.deaths))))
    const combat = 100 * (
      range(Math.log(Math.max(kdaRatio, 0.01)), [Math.log(KDA_RATIO_RANGE[0]), Math.log(KDA_RATIO_RANGE[1])]) * 0.4
      + range(participation, PARTICIPATION_RANGE) * 0.35
      + (1 - range(deathShare, DEATH_SHARE_RANGE)) * 0.25
    )
    if (deathShare >= DEATH_SHARE_RANGE[1] && kdaRatio < 0.6) flags.push('feeding')

    // 有结算数值时再看贡献：打伤害、扛伤害、奶和盾，哪一项做得好都算数（不要求坦克打出伤害）。
    let contribution: number | null = null
    const teamDamage = sum(team.map((entry) => count(entry.stats?.totalDamageDealtToChampions)))
    if (teamDamage > 0) {
      const teamTaken = sum(team.map((entry) => count(entry.stats?.totalDamageTaken)))
      const damageShare = safeDivide(count(player.stats?.totalDamageDealtToChampions), teamDamage)
      const tankShare = safeDivide(count(player.stats?.totalDamageTaken), teamTaken)
      const supportRatio = safeDivide(
        count(player.stats?.totalHealsOnTeammates) + count(player.stats?.totalDamageShieldedOnTeammates),
        teamTaken,
      )
      const damage = range(damageShare, DAMAGE_SHARE_RANGE)
      const tank = range(tankShare, TANK_SHARE_RANGE)
      const support = range(supportRatio, SUPPORT_RATIO_RANGE)
      contribution = 100 * Math.max(damage, tank, support)
      if (damage === 0 && tank < 0.5 && support < 0.5) flags.push('low_damage')
    }

    const healers = enemies.filter((entry) => HIGH_HEAL_CHAMPIONS.has(entry.championId)).length
    if (healers >= 2 && !player.items.some((id) => ANTI_HEAL_ITEMS.has(id))) flags.push('no_anti_heal')

    let score = contribution == null ? combat : combat * 0.55 + contribution * 0.45
    if (flags.includes('no_anti_heal')) score -= healers >= 3 ? ANTI_HEAL_PENALTY_MANY : ANTI_HEAL_PENALTY_TWO
    if (flags.includes('low_damage')) score -= LOW_DAMAGE_PENALTY
    score = clamp(score, 0, 100)
    return { score, weight: weightFromScore(score), best: null, flags, breakdown: { combat, contribution } }
  })

  // 每队评一个最佳：赢方 MVP，输方 SVP。
  for (const team of teams) {
    let bestIndex = -1
    players.forEach((player, index) => {
      if (player.team === team && (bestIndex < 0 || results[index].score > results[bestIndex].score)) bestIndex = index
    })
    if (bestIndex < 0) continue
    const mvp = players[bestIndex].win
    results[bestIndex].best = mvp ? 'mvp' : 'svp'
    results[bestIndex].weight *= mvp ? MVP_WEIGHT_BONUS : SVP_WEIGHT_BONUS
  }
  return results
}

/**
 * 把赢、输两边的总权重拉平，返回调整后的权重（顺序和输入一致）。
 * 表现好的人里赢家偏多，不拉平的话加权胜率的基准会高于 50%，没法直接比较。
 */
export function balanceWeightsByOutcome(rows: { win: boolean; weight: number }[]): number[] {
  const winTotal = sum(rows.filter((row) => row.win).map((row) => row.weight))
  const lossTotal = sum(rows.filter((row) => !row.win).map((row) => row.weight))
  if (winTotal <= 0 || lossTotal <= 0) return rows.map((row) => row.weight)
  const target = (winTotal + lossTotal) / 2
  return rows.map((row) => row.weight * (row.win ? target / winTotal : target / lossTotal))
}
