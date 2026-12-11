/**
 * fork：本地智能推荐用到的战斗公式（纯函数）。
 * 护甲/魔抗减伤：受到伤害比例 = 100 / (100 + 抗性)（抗性为负时 = 2 - 100 / (100 - 抗性)）。
 * 穿透结算顺序：百分比穿透 → 固定穿透（穿甲值/法穿），固定穿透不会把抗性打到 0 以下。
 */
export interface Penetration {
  /** 百分比穿透，0~1（0.4 = 40%） */
  percent: number
  /** 固定穿透（穿甲值 / 法术穿透） */
  flat: number
}

export const NO_PENETRATION: Penetration = { percent: 0, flat: 0 }

/** 多件百分比穿透装备按乘法叠加：1 - (1-a)(1-b)。 */
export function stackPercentPenetration(values: number[]): number {
  return 1 - values.reduce((remaining, value) => remaining * (1 - Math.min(Math.max(value, 0), 1)), 1)
}

export function effectiveResist(resist: number, pen: Penetration = NO_PENETRATION): number {
  if (resist <= 0) return resist
  const afterPercent = resist * (1 - Math.min(Math.max(pen.percent, 0), 1))
  return Math.max(0, afterPercent - Math.max(pen.flat, 0))
}

/** 打在这个抗性上的伤害比例（1 = 全额）。 */
export function damageMultiplier(resist: number): number {
  return resist >= 0 ? 100 / (100 + resist) : 2 - 100 / (100 - resist)
}

export function damageMultiplierAfterPen(resist: number, pen: Penetration = NO_PENETRATION): number {
  return damageMultiplier(effectiveResist(resist, pen))
}

/** 对一组目标的平均伤害比例。没有目标时按 1。 */
export function averageDamageMultiplier(resists: number[], pen: Penetration = NO_PENETRATION): number {
  if (!resists.length) return 1
  return resists.reduce((sum, resist) => sum + damageMultiplierAfterPen(resist, pen), 0) / resists.length
}

/** 有效生命：面对物理/魔法占比为 physShare/magicShare 的伤害时，要打多少原始伤害才能打死。 */
export function effectiveHealth(health: number, armor: number, magicResist: number, physShare: number): number {
  const share = Math.min(Math.max(physShare, 0), 1)
  const taken = share * damageMultiplier(armor) + (1 - share) * damageMultiplier(magicResist)
  return taken > 0 ? health / taken : health
}

/** 英雄成长属性公式：基础 + 成长 × (等级-1) × (0.7025 + 0.0175 × (等级-1))。 */
export function statAtLevel(base: number, perLevel: number, level: number): number {
  const steps = Math.min(Math.max(Math.floor(level), 1), 18) - 1
  return base + perLevel * steps * (0.7025 + 0.0175 * steps)
}
