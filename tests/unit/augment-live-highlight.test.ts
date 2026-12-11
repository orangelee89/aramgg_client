import { describe, expect, it } from 'vitest'
import { getLiveAdvisorBestAugmentId, getTopPickKey } from '../../src/renderer/service/augment-display.js'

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

  it('falls back to win rate in live mode when no live result is usable', () => {
    const withRates = [{ id: 1, winRate: 0.4 }, { id: 2, winRate: 0.6 }, { id: 3, winRate: 0.5 }]
    expect(getTopPickKey(withRates, 'live')).toBe(2)
  })
})
