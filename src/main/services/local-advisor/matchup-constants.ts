/**
 * fork：「对面回复多 → 该出重伤」这类针对判断用到的名单。
 * 本地推荐（engine.ts）和对局表现评分（performance-weight.ts）共用，避免两边各记一份。
 */

/** 回复/吸血明显的英雄（英雄 ID）。 */
export const HIGH_HEAL_CHAMPIONS: ReadonlySet<number> = new Set([
  2, 8, 9, 16, 19, 36, 37, 48, 50, 75, 106, 122, 147, 154, 233, 235, 266, 267, 350, 420, 517, 887, 902,
])

/** 带重伤效果的装备（本地装备数据没有重伤分类，按 ID 列出）。 */
export const ANTI_HEAL_ITEMS: ReadonlySet<number> = new Set([3011, 3033, 3075, 3076, 3123, 3165, 3916, 6609])
