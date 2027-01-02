// fork：局内「推荐出装」按你已经买了什么来挑路线（斑马小镇自己的实现）。
// 以前固定显示最热门那条路线的第一组核心装，哪怕你已经朝另一条路线买了两件。
// 现在在所有路线的组合里挑和背包最对得上的一组：
//   1. 先看已经做出来的成装有几件在这组里；
//   2. 一样多时，看背包里的散件能给这组里还没做的装备省多少钱；
//   3. 含有和已有装备互斥的装备的组合往后排；
//   4. 都一样就保持原来的热门顺序。
// 这里不依赖 Vue / Electron，方便单测。

type ItemId = number | string

export interface BuildItemInfo {
  id: number | string
  priceTotal?: number | null
  from?: (number | string)[] | null
  categories?: string[] | null
}

export interface BuildRouteLike {
  coreItems?: { items: ItemId[] }[]
  fullItems?: { items: ItemId[] }[]
  itemExtensions?: { itemId: ItemId }[]
  situationalItems?: { itemId: ItemId }[]
}

export interface BuildPick<T> {
  route: T | null
  routeIndex: number
  /** 这组核心装，最多三件。 */
  core: number[]
  /** 核心装之后可以补的装备，已去掉已有的和互斥的。 */
  later: number[]
  /** 核心装里已经做出来的件数。 */
  ownedCount: number
  /** 核心装里还没做、但背包散件投入最多的那件（下一件做它最省钱）；没有散件对得上就是 null。 */
  next: number | null
}

/**
 * 互斥装备组：同一组里只能出一件（英雄联盟通用的装备规则，按游戏内常识整理）。
 * 只收确定的几组；海克斯大乱斗独有的装备没有收录，宁可漏掉也不误伤。
 */
const EXCLUSIVE_GROUPS: number[][] = [
  [3033, 3036, 6694], // 凡性的提醒 / 多米尼克领主的致意 / 赛瑞尔达的怨恨
  [3053, 3156, 6673], // 斯特拉克的挑战护手 / 玛莫提乌斯之噬 / 不朽盾弓
  [3074, 3748, 6698], // 贪欲九头蛇 / 巨型九头蛇 / 亵渎九头蛇
  [3068, 6664], // 日炎圣盾 / 虚空辉光
  [3078, 3100, 6662, 3508], // 三相之力 / 巫妖之祸 / 冰脉护手 / 夺萃之镰
  [3003, 3004, 3119], // 大天使之杖 / 魔宗 / 凛冬之临
  [3135, 3137], // 虚空之杖 / 穿云弓
  [3102, 3814], // 女妖面纱 / 夜之锋刃
]
const GROUP_BY_ITEM = new Map<number, number>()
EXCLUSIVE_GROUPS.forEach((group, index) => group.forEach((id) => GROUP_BY_ITEM.set(id, index)))

/** 想买的这件和已有的某件是不是互斥（自己和自己不算）。 */
export function conflictsWithOwned(itemId: number, ownedIds: number[]): boolean {
  const group = GROUP_BY_ITEM.get(itemId)
  return group != null && ownedIds.some((owned) => owned !== itemId && GROUP_BY_ITEM.get(owned) === group)
}

export function indexBuildItems(items: unknown): Map<number, BuildItemInfo> {
  const rows = Array.isArray(items) ? items : Object.values((items as Record<string, unknown>) ?? {})
  const catalog = new Map<number, BuildItemInfo>()
  for (const row of rows as BuildItemInfo[]) {
    const id = Number((row as { id?: unknown; itemId?: unknown })?.id ?? (row as { itemId?: unknown })?.itemId)
    if (Number.isFinite(id) && id > 0) catalog.set(id, row)
  }
  return catalog
}

/**
 * 背包里的散件能给这件装备省多少钱：顺着合成路线往下找，找到一件背包里有的就算上它的总价。
 * 每件背包里的东西只能用一次（同一个散件不会同时算给两处）。
 */
export function componentCredit(catalog: Map<number, BuildItemInfo>, targetId: number, ownedIds: number[]): number {
  const bag = [...ownedIds]
  const walk = (id: number, depth: number): number => {
    const parts = (catalog.get(id)?.from ?? []).map(Number).filter((part) => Number.isFinite(part))
    let credit = 0
    for (const part of parts) {
      const at = bag.indexOf(part)
      if (at >= 0) {
        bag.splice(at, 1)
        credit += Number(catalog.get(part)?.priceTotal) || 0
      } else if (depth < 4) {
        credit += walk(part, depth + 1)
      }
    }
    return credit
  }
  return walk(targetId, 0)
}

const isBoots = (catalog: Map<number, BuildItemInfo>, id: number) =>
  id !== 1001 && (catalog.get(id)?.categories ?? []).includes('Boots')

export function pickBuildForOwned<T extends BuildRouteLike>(
  routes: T[] | null | undefined, ownedItems: ItemId[] | null | undefined, items: unknown,
): BuildPick<T> {
  const list = Array.isArray(routes) ? routes : []
  const catalog = items instanceof Map ? items as Map<number, BuildItemInfo> : indexBuildItems(items)
  const owned = (ownedItems ?? []).map(Number).filter((id) => Number.isFinite(id) && id > 0)
  const ownedSet = new Set(owned)
  const hasBoots = owned.some((id) => isBoots(catalog, id))

  let best: { routeIndex: number; core: number[]; ownedCount: number; credit: number; conflicts: number; next: number | null } | null = null
  list.forEach((route, routeIndex) => {
    const coreRecords = route?.coreItems ?? []
    // 现在的数据里「核心装」常常是三条单件记录（最常出的三件），不是一整组；这时把它们并成一组。
    const singles = coreRecords.length > 1 && coreRecords.every((record) => (record?.items ?? []).length === 1)
    const records = singles
      ? [{ items: coreRecords.flatMap((record) => record.items) }]
      : coreRecords.length ? coreRecords : (route?.fullItems ?? [])
    for (const record of records) {
      const core = [...new Set((record?.items ?? []).map(Number).filter((id) => Number.isFinite(id) && id > 0))].slice(0, 3)
      if (!core.length) continue
      // 鞋子谁都会买，不能说明你走的是哪条路线。
      const ownedCount = core.filter((id) => ownedSet.has(id) && !isBoots(catalog, id)).length
      const missing = core.filter((id) => !ownedSet.has(id) && !(hasBoots && isBoots(catalog, id)))
      const conflicts = missing.filter((id) => conflictsWithOwned(id, owned)).length
      // 只看投入最多的那一件：把几件的钱加起来会把同一个散件重复算。
      const credits = missing.map((id) => ({ id, credit: componentCredit(catalog, id, owned) }))
      const top = credits.reduce<{ id: number; credit: number } | null>((lead, entry) => (entry.credit > (lead?.credit ?? 0) ? entry : lead), null)
      const credit = top?.credit ?? 0
      const better = !best
        || ownedCount > best.ownedCount
        || (ownedCount === best.ownedCount && conflicts < best.conflicts)
        || (ownedCount === best.ownedCount && conflicts === best.conflicts && credit > best.credit)
      if (better) best = { routeIndex, core, ownedCount, credit, conflicts, next: top?.id ?? null }
    }
  })

  const chosen = best as { routeIndex: number; core: number[]; ownedCount: number; next: number | null } | null
  if (!chosen) return { route: list[0] ?? null, routeIndex: 0, core: [], later: [], ownedCount: 0, next: null }
  const route = list[chosen.routeIndex]
  const planned = [...owned, ...chosen.core]
  const later: number[] = []
  // 没有「后续装备」时用「可选装备」（按出场率排好的单件）。
  const extensions = route?.itemExtensions?.length ? route.itemExtensions : (route?.situationalItems ?? [])
  for (const extension of extensions) {
    const id = Number(extension?.itemId)
    if (!Number.isFinite(id) || id <= 0 || chosen.core.includes(id) || later.includes(id)) continue
    if (ownedSet.has(id) || conflictsWithOwned(id, [...planned, ...later])) continue
    if (isBoots(catalog, id) && [...planned, ...later].some((other) => isBoots(catalog, other))) continue
    later.push(id)
    if (later.length >= 3) break
  }
  return { route, routeIndex: chosen.routeIndex, core: chosen.core, later, ownedCount: chosen.ownedCount, next: chosen.next }
}
