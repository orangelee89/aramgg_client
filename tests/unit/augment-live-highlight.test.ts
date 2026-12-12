import { describe, expect, it } from 'vitest'
import { getLiveAdvisorBestAugmentId, getLiveHighlightState, getTopPickKey } from '../../src/renderer/service/augment-display.js'

const cards = [{ id: 1344 }, { id: 1194 }, { id: 1323 }]
const session = (candidates: Array<{ id: number; totalScore: number; found?: boolean }>, bestId: number | null = null, success = true) => ({
  result: {
    success,
    data: { augmentRecommendation: { bestId, candidates: candidates.map(c => ({ found: true, ...c })) } },
  },
})

describe('getLiveAdvisorBestAugmentId', () => {
  it('uses the live advisor best pick when it covers the current cards', () => {
    expect(getLiveAdvisorBestAugmentId(cards, session(
      [{ id: 1344, totalScore: 65.7 }, { id: 1194, totalScore: 39 }, { id: 1323, totalScore: 38.2 }], 1344))).toBe(1344)
  })

  it('falls back to the highest live score when bestId is missing', () => {
    expect(getLiveAdvisorBestAugmentId(cards, session(
      [{ id: 1344, totalScore: 30 }, { id: 1194, totalScore: 70 }, { id: 1323, totalScore: 38 }]))).toBe(1194)
  })

  it('ignores stale results from another augment round', () => {
    expect(getLiveAdvisorBestAugmentId(cards, session(
      [{ id: 1344, totalScore: 65 }, { id: 9999, totalScore: 90 }, { id: 1323, totalScore: 38 }], 9999))).toBeNull()
  })

  it('ignores failed or missing results', () => {
    expect(getLiveAdvisorBestAugmentId(cards, session([{ id: 1344, totalScore: 65 }], 1344, false))).toBeNull()
    expect(getLiveAdvisorBestAugmentId(cards, null)).toBeNull()
  })

  it('skips missing OCR slots when matching', () => {
    const partial = [{ id: 1344 }, { missing: true, detectedSlot: 1 }, { id: 1323 }]
    expect(getLiveAdvisorBestAugmentId(partial, session(
      [{ id: 1344, totalScore: 20 }, { id: 1194, totalScore: 99 }, { id: 1323, totalScore: 50 }], 1194))).toBe(1323)
  })

  it('handles four-card rounds the same way', () => {
    const four = [{ id: 1 }, { id: 2 }, { id: 3 }, { id: 4 }]
    const scores = [{ id: 1, totalScore: 40 }, { id: 2, totalScore: 55 }, { id: 3, totalScore: 30 }, { id: 4, totalScore: 71 }]
    expect(getLiveAdvisorBestAugmentId(four, session(scores, 4))).toBe(4)
    // 只分析了其中三张的旧结果不能用在四张卡上
    expect(getLiveAdvisorBestAugmentId(four, session(scores.slice(0, 3), 2))).toBeNull()
  })

  it('falls back to win rate in live mode when no live result is usable', () => {
    const withRates = [{ id: 1, winRate: 0.4 }, { id: 2, winRate: 0.6 }, { id: 3, winRate: 0.5 }]
    expect(getTopPickKey(withRates, 'live')).toBe(2)
  })
})

describe('getLiveHighlightState', () => {
  const good = session([{ id: 1344, totalScore: 65 }, { id: 1194, totalScore: 39 }, { id: 1323, totalScore: 38 }], 1344)

  it('is live as soon as the result covers the current cards', () => {
    expect(getLiveHighlightState({ augments: cards, session: good, keyConfigured: true })).toBe('live')
  })

  it('waits without a gold frame while the result is pending or stale', () => {
    expect(getLiveHighlightState({ augments: cards, session: null, keyConfigured: true })).toBe('waiting')
    expect(getLiveHighlightState({ augments: [{ id: 1 }, { id: 2 }, { id: 3 }], session: good, keyConfigured: true, sawAnalyzing: true })).toBe('waiting')
    // 上一次（别的触发）失败的旧结果，在这一组开始分析前不算失败
    expect(getLiveHighlightState({ augments: cards, session: { analyzing: false, result: { success: false } }, keyConfigured: true })).toBe('waiting')
  })

  it('falls back to win rate without a key, on failure, or on timeout', () => {
    expect(getLiveHighlightState({ augments: cards, session: null, keyConfigured: false })).toBe('fallback')
    expect(getLiveHighlightState({ augments: cards, session: { analyzing: false, result: { success: false } }, keyConfigured: true, sawAnalyzing: true })).toBe('fallback')
    expect(getLiveHighlightState({ augments: cards, session: null, keyConfigured: true, waitedMs: 25000 })).toBe('fallback')
  })

  it('does not wait when automatic analysis is off, except while a manual analysis is running', () => {
    // 默认（选海克斯时不自动分析）：没有结果可等，直接按胜率高亮
    expect(getLiveHighlightState({ augments: cards, session: null, keyConfigured: true, autoAnalyze: false })).toBe('fallback')
    expect(getLiveHighlightState({ augments: [{ id: 1 }, { id: 2 }, { id: 3 }], session: good, keyConfigured: true, autoAnalyze: false })).toBe('fallback')
    // 点了悬浮按钮：分析期间等待，结果覆盖当前卡片后变成实时高亮
    expect(getLiveHighlightState({ augments: cards, session: { analyzing: true, result: null }, keyConfigured: true, autoAnalyze: false })).toBe('waiting')
    expect(getLiveHighlightState({ augments: cards, session: good, keyConfigured: true, autoAnalyze: false })).toBe('live')
  })
})
