import { sortAugmentsByDetectedOrder } from './augment-order.js'
import { compareAugmentPriority } from '../../shared/augment-ranking.ts'
import { getWeightedAugmentScore, normalizeAugmentHighlightMode } from '../../shared/augment-highlight.ts'
import { isAugmentSlotIndex } from '../../shared/augment-slots.ts'

export const getAugmentId = (augment) => augment?.augmentId ?? augment?.id ?? null

export const getAugmentKey = (augment, index) => {
  if (augment?.missing) {
    return `missing-${augment.detectedSlot ?? index}`
  }

  return getAugmentId(augment) || augment?.name || index
}

export const getAugmentScore = (augment) => {
  if (augment?.missing) return null

  if (augment?.recommendScore != null) {
    const score = Number(augment.recommendScore)
    if (Number.isFinite(score)) return score
  }

  if (augment?.winRate != null) {
    const winRate = Number(augment.winRate)
    if (Number.isFinite(winRate)) return winRate
  }

  return null
}

const getFiniteWinRate = (augment) => {
  const value = augment?.winRate ?? augment?.win_rate
  if (value == null || value === '') return null
  const number = Number(value)
  return Number.isFinite(number) ? number : null
}

const findBestIndexBy = (augments, getValue) => {
  let bestIndex = -1
  let bestValue = null
  augments.forEach((augment, index) => {
    const value = augment?.missing ? null : getValue(augment)
    if (value == null) {
      return
    }

    if (bestIndex < 0 || value > bestValue) {
      bestIndex = index
      bestValue = value
    }
  })

  return bestIndex
}

const getPickRatePriorityIndex = (augments) => {
  let bestIndex = -1

  augments.forEach((augment, index) => {
    const hasPriorityData = [
      augment?.rank,
      augment?.tier,
      augment?.pickRate,
      augment?.pick_rate,
      augment?.winRate,
      augment?.win_rate,
      augment?.recommendScore,
    ].some(value => value != null && Number.isFinite(Number(value)))
    if (augment?.missing || !hasPriorityData) {
      return
    }

    if (bestIndex < 0 || compareAugmentPriority(augment, augments[bestIndex]) < 0) {
      bestIndex = index
    }
  })

  return bestIndex
}

/**
 * 选出三卡里要高亮的那张：
 * - pickRate：按腾讯国服推荐名次（即单英雄选取率排名）；
 * - winRate：本英雄 × 该海克斯胜率最高；
 * - weighted：胜率 × 0.6 + 选取率 × 0.2 + min(场次 / 1000, 1) × 0.2 最高。
 * 胜率类模式下三张都没有胜率时退回 pickRate。
 */
/**
 * fork：本局实时决策给出的最佳海克斯 id。只有分析的候选正好覆盖当前浮窗里的卡时才算数，
 * 避免上一轮/重随前的结果串到新卡上。没有可用结果返回 null，调用方回退到胜率高光。
 */
export const getLiveAdvisorBestAugmentId = (augments = [], session = null) => {
  const result = session?.result
  const recommendation = result?.success ? result.data?.augmentRecommendation : null
  const candidates = Array.isArray(recommendation?.candidates) ? recommendation.candidates : []
  if (!candidates.length) return null
  const ids = augments
    .filter(augment => augment && !augment.missing)
    .map(augment => Number(getAugmentId(augment)))
    .filter(Number.isFinite)
  if (!ids.length) return null
  const scored = candidates.filter(candidate => candidate?.found && Number.isFinite(Number(candidate.id)))
  const advisedIds = new Set(scored.map(candidate => Number(candidate.id)))
  if (!ids.every(id => advisedIds.has(id))) return null
  const bestId = Number(recommendation.bestId)
  if (Number.isFinite(bestId) && ids.includes(bestId)) return bestId
  let best = null
  for (const candidate of scored) {
    const id = Number(candidate.id)
    const score = Number(candidate.totalScore)
    if (!ids.includes(id) || !Number.isFinite(score)) continue
    if (!best || score > best.score) best = { id, score }
  }
  return best?.id ?? null
}

/** 「对局自动计算」等结果最多等多久，超时退回胜率高亮。 */
export const LIVE_HIGHLIGHT_MAX_WAIT_MS = 25000

/**
 * fork：「对局自动计算」模式下浮窗该怎么高亮。
 * - 'live'：实时结果已覆盖当前候选，钻石色框
 * - 'waiting'：结果还没回来，先不高亮任何一张（不显示金色框）
 * - 'fallback'：没配 Key / 这次分析失败 / 等超时，退回胜率高亮
 * autoAnalyze 为 false（选海克斯时不自动分析，默认）时没有结果可等：直接按胜率高亮，
 * 用户点悬浮按钮手动分析期间才显示等待，结果回来换成钻石色框。
 */
export const getLiveHighlightState = ({
  augments = [], session = null, keyConfigured = false, sawAnalyzing = false, waitedMs = 0,
  maxWaitMs = LIVE_HIGHLIGHT_MAX_WAIT_MS, autoAnalyze = true,
} = {}) => {
  if (getLiveAdvisorBestAugmentId(augments, session) != null) return 'live'
  if (!keyConfigured || waitedMs >= maxWaitMs) return 'fallback'
  if (!autoAnalyze && !session?.analyzing) return 'fallback'
  const result = session?.result
  if (sawAnalyzing && !session?.analyzing && result && !result.success) return 'fallback'
  return 'waiting'
}

export const getTopPickKey = (augments = [], mode = undefined) => {
  const highlightMode = normalizeAugmentHighlightMode(mode)
  let bestIndex = -1
  // 'live' 没有可用的实时结果时由这里兜底，按胜率。
  if (highlightMode === 'winRate' || highlightMode === 'live') {
    bestIndex = findBestIndexBy(augments, getFiniteWinRate)
  } else if (highlightMode === 'weighted') {
    bestIndex = findBestIndexBy(augments, getWeightedAugmentScore)
  }

  if (bestIndex < 0) {
    bestIndex = getPickRatePriorityIndex(augments)
  }

  return bestIndex >= 0 ? getAugmentKey(augments[bestIndex], bestIndex) : null
}

const getDetectedSlot = (augment, index) => Number.isInteger(augment?.detectedSlot)
  ? augment.detectedSlot
  : index

const createPreviousSlotMap = (augments = []) => {
  const previousBySlotAndId = new Map()

  augments.forEach((augment, index) => {
    if (!augment || augment.missing) {
      return
    }

    const id = getAugmentId(augment)
    const slot = getDetectedSlot(augment, index)
    if (id == null || !isAugmentSlotIndex(slot)) {
      return
    }

    previousBySlotAndId.set(`${slot}:${id}`, augment)
  })

  return previousBySlotAndId
}

export const mapDetectedAugmentsForFallback = (augments = [], previousAugments = []) => {
  const previousBySlotAndId = createPreviousSlotMap(previousAugments.length === augments.length ? previousAugments : [])

  return augments.map((augment, index) => {
    const detectedSlot = getDetectedSlot(augment, index)
    if (augment?.missing) {
      return {
        augmentId: null,
        id: null,
        name: '',
        rarity: 'unknown',
        tier: null,
        rank: null,
        total: null,
        winRate: null,
        pickRate: null,
        playCount: null,
        recommendScore: null,
        iconPath: null,
        detectedSlot,
        missing: true,
      }
    }

    const id = getAugmentId(augment)
    const previous = previousBySlotAndId.get(`${detectedSlot}:${id}`) || null

    return {
      ...previous,
      augmentId: id,
      id,
      name: augment?.name || previous?.name || '',
      rarity: augment?.rarity || previous?.rarity || 'unknown',
      tier: augment?.tier ?? previous?.tier ?? null,
      rank: augment?.rank ?? previous?.rank ?? null,
      total: augment?.total ?? previous?.total ?? null,
      winRate: augment?.winRate ?? previous?.winRate ?? null,
      pickRate: augment?.pickRate ?? previous?.pickRate ?? null,
      playCount: augment?.playCount ?? previous?.playCount ?? null,
      recommendScore: augment?.recommendScore ?? previous?.recommendScore ?? null,
      iconPath: augment?.iconPath || augment?.iconUrl || previous?.iconPath || null,
      detectedSlot,
      missing: false,
    }
  })
}

export const mergeWinrateWithDetectedSlots = (
  winrateAugments = [],
  detectedAugments = [],
  previousAugments = []
) => {
  const fallbackSlots = sortAugmentsByDetectedOrder(
    mapDetectedAugmentsForFallback(detectedAugments, previousAugments),
    detectedAugments
  )
  const winrateById = new Map(
    winrateAugments
      .map(augment => [String(getAugmentId(augment)), augment])
      .filter(([id]) => id && id !== 'undefined' && id !== 'null')
  )

  return fallbackSlots.map(augment => {
    if (augment.missing) {
      return augment
    }

    const id = getAugmentId(augment)
    const winrate = winrateById.get(String(id))
    if (!winrate) {
      return augment
    }

    return {
      ...augment,
      ...winrate,
      id: winrate.id || winrate.augmentId || id,
      augmentId: winrate.augmentId || winrate.id || id,
      detectedSlot: augment.detectedSlot,
      missing: false,
    }
  })
}
