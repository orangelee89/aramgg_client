import { describe, expect, it } from 'vitest'
import aliases from '../../src/main/data/augment-ocr-aliases.zh-MY.json' with { type: 'json' }

describe('内置 zh_MY 海克斯名字表', () => {
  const names = aliases.names as Record<string, string[]>

  it('同一个名字不会指向两个海克斯（否则识别时分不清是哪张）', () => {
    const owners = new Map<string, string[]>()
    for (const [id, list] of Object.entries(names)) {
      for (const name of list) owners.set(name, [...(owners.get(name) ?? []), id])
    }
    expect([...owners].filter(([, ids]) => ids.length > 1)).toEqual([])
  })

  it('收录了 16.24 新增海克斯的马服名字', () => {
    expect(names['3086']).toContain('蜜蜂来袭！！！')
    expect(names['3116']).toContain('统统打倒')
    expect(names['3265']).toContain('固若金汤')
    expect(Object.values(names).every((list) => list.length > 0 && list.every((name) => name.trim().length > 0))).toBe(true)
  })
})
