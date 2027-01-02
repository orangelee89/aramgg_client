import { describe, expect, it } from 'vitest'
import { componentCredit, conflictsWithOwned, indexBuildItems, pickBuildForOwned } from '../../src/renderer/service/banma-build-pick.ts'

// 假的装备表：A 路线 = 暴击三件，B 路线 = 穿甲三件。
const items = [
  { id: 1, priceTotal: 300 }, { id: 2, priceTotal: 400 }, { id: 3, priceTotal: 1300 },
  { id: 10, priceTotal: 1100, from: [1, 2] },
  { id: 101, priceTotal: 3000, from: [10, 3] }, { id: 102, priceTotal: 3000, from: [3] }, { id: 103, priceTotal: 3000 },
  { id: 201, priceTotal: 3000, from: [2, 2] }, { id: 202, priceTotal: 3000 }, { id: 203, priceTotal: 3000 },
  { id: 3006, priceTotal: 1100, categories: ['Boots'] }, { id: 3047, priceTotal: 1100, categories: ['Boots'] },
  { id: 3033, priceTotal: 3000 }, { id: 3036, priceTotal: 3000 }, { id: 301, priceTotal: 3000 }, { id: 302, priceTotal: 3000 },
]
const routeA = { title: 'A', coreItems: [{ items: [101, 102, 103] }], itemExtensions: [{ itemId: 301 }, { itemId: 102 }, { itemId: 3036 }, { itemId: 3047 }, { itemId: 302 }] }
const routeB = { title: 'B', coreItems: [{ items: [201, 202, 203] }], itemExtensions: [{ itemId: 301 }] }

describe('fork 推荐出装：按背包挑路线', () => {
  it('什么都没买时用最热门的第一条', () => {
    const pick = pickBuildForOwned([routeA, routeB], [], items)
    expect(pick.routeIndex).toBe(0)
    expect(pick.core).toEqual([101, 102, 103])
  })

  it('已经做出第二条路线的成装，就切到第二条', () => {
    const pick = pickBuildForOwned([routeA, routeB], [202], items)
    expect(pick.route).toBe(routeB)
    expect(pick.ownedCount).toBe(1)
  })

  it('成装一样多时，看散件能给哪条路线省钱', () => {
    // 两个 2 号散件正好合 201，给 A 路线只能用上一个（经 10 合 101）。
    expect(pickBuildForOwned([routeA, routeB], [2, 2], items).route).toBe(routeB)
    // 3 号散件只对 A 路线有用。
    expect(pickBuildForOwned([routeB, routeA], [3], items).route).toBe(routeA)
  })

  it('散件顺着合成路线往下找，同一个散件只算一次', () => {
    const catalog = indexBuildItems(items)
    expect(componentCredit(catalog, 101, [1, 2, 3])).toBe(300 + 400 + 1300)
    expect(componentCredit(catalog, 101, [10])).toBe(1100)
    expect(componentCredit(catalog, 201, [2])).toBe(400)
    expect(componentCredit(catalog, 103, [1, 2, 3])).toBe(0)
  })

  it('鞋子不算路线的依据', () => {
    const withBoots = { coreItems: [{ items: [3006, 202, 203] }] }
    expect(pickBuildForOwned([routeA, withBoots], [3006], items).routeIndex).toBe(0)
  })

  it('含有和已有装备互斥的装备的组合往后排', () => {
    const conflicted = { coreItems: [{ items: [3036, 102, 103] }] }
    expect(pickBuildForOwned([conflicted, routeB], [3033], items).route).toBe(routeB)
    expect(conflictsWithOwned(3036, [3033])).toBe(true)
    expect(conflictsWithOwned(3033, [3033])).toBe(false)
    expect(conflictsWithOwned(101, [3033])).toBe(false)
  })

  it('后续装备去掉已有的、核心里的、互斥的和多余的鞋子', () => {
    const pick = pickBuildForOwned([routeA], [3033, 3006, 301], items)
    expect(pick.later).toEqual([302])
  })

  it('没有路线或路线是空的也不报错', () => {
    expect(pickBuildForOwned(null, [1], items)).toEqual({ route: null, routeIndex: 0, core: [], later: [], ownedCount: 0, next: null })
    expect(pickBuildForOwned([{}], [1], {}).core).toEqual([])
  })

  it('核心装是三条单件记录时并成一组；后续装备用可选装备补，并指出下一件做哪个最省钱', () => {
    const route = {
      coreItems: [{ items: [103] }, { items: [101] }, { items: [102] }],
      situationalItems: [{ itemId: 101 }, { itemId: 301 }, { itemId: 3036 }, { itemId: 302 }, { itemId: 201 }],
    }
    const pick = pickBuildForOwned([route], [10, 3033], items)
    expect(pick.core).toEqual([103, 101, 102])
    expect(pick.next).toBe(101)
    expect(pick.later).toEqual([301, 302, 201])
    expect(pickBuildForOwned([route], [], items).next).toBeNull()
  })

  it('没有核心组合时用完整出装的前三件', () => {
    expect(pickBuildForOwned([{ fullItems: [{ items: [101, 102, 103, 301] }] }], [], items).core).toEqual([101, 102, 103])
  })
})
