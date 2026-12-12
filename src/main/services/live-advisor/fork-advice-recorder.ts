/**
 * fork：实时决策出结果后，把这次的输入和得到的建议记到本机待传文件，并标明来源：
 * upstream = 原作者的线上服务，banma = 斑马本机计算（fallback 写明是线上出了什么问题才改用本机）。
 * 另外记下每一轮选海克斯给了哪几张（不管有没有点分析），见文件后半部分。
 * 这里只是 Electron 侧的薄封装（读开关、读当前对局 ID、定位文件），
 * 整理和上传逻辑在 fork-advice-samples.ts / fork-augment-offers.ts。
 * 任何失败都只记日志，不影响分析结果的展示。
 */
import path from 'node:path'
import type { LiveAdvisorMatchSnapshot, LiveAdvisorRequestInput } from '../../../shared/live-advisor-types.ts'
import { IS_FORK_BUILD } from '../../fork-info.ts'
import { getMatchHistoryDataDir } from '../../modules/app-paths.ts'
import store from '../../modules/app-store.ts'
import logger from '../../modules/logger.ts'
import { getLCUServiceInstance } from '../lcu/lcu-service.ts'
import { FORK_COLLECTOR_STORE_KEY } from '../match-history/fork-collector.ts'
import {
  appendForkAdviceSample, buildForkAdviceSample, FORK_ADVICE_SAMPLES_FILE, type ForkAdviceSource,
} from './fork-advice-samples.ts'
import {
  appendForkAugmentOffer, buildForkAugmentOffer, createForkOfferTracker, flushForkOfferTracker,
  FORK_AUGMENT_OFFERS_FILE, trackForkAugmentOffer, type FinishedForkOffer,
} from './fork-augment-offers.ts'

export const getForkAdviceSamplesPath = (): string => path.join(getMatchHistoryDataDir(), FORK_ADVICE_SAMPLES_FILE)
export const getForkAugmentOffersPath = (): string => path.join(getMatchHistoryDataDir(), FORK_AUGMENT_OFFERS_FILE)

/** 当前对局的 ID，只用来之后和本机战绩对上并算对局哈希；读不到返回 null。 */
async function readCurrentGameId(): Promise<number | null> {
  try {
    const session = await getLCUServiceInstance().getReadOnlyJsonEndpoint('/lol-gameflow/v1/session')
    const gameId = Number((session?.data as { gameData?: { gameId?: unknown } } | undefined)?.gameData?.gameId)
    return Number.isSafeInteger(gameId) && gameId > 0 ? gameId : null
  } catch {
    return null
  }
}

export async function recordForkAdviceSample(input: {
  snapshot: LiveAdvisorMatchSnapshot
  source: ForkAdviceSource
  fallback?: string
  requestBody: LiveAdvisorRequestInput
  response: unknown
}): Promise<void> {
  // 只记真实对局里的结果；示例对局、选人阶段的预估不记。
  if (!IS_FORK_BUILD || input.snapshot.source !== 'live-client') return
  if (store.get(FORK_COLLECTOR_STORE_KEY) === false) return
  try {
    const sample = buildForkAdviceSample({
      source: input.source,
      fallback: input.fallback,
      requestBody: input.requestBody,
      combat: input.snapshot.combat,
      response: input.response,
      locale: input.snapshot.locale,
      capturedAt: Date.now(),
      gameId: await readCurrentGameId(),
    })
    if (!sample) return
    const pending = await appendForkAdviceSample(getForkAdviceSamplesPath(), sample)
    logger.info('[fork-advice] sample recorded', { source: sample.source, fallback: sample.fallback ?? null, pending, hasGameId: sample.gameId != null })
  } catch (error) {
    logger.debug('[fork-advice] record skipped', { error: error instanceof Error ? error.message : String(error) })
  }
}

// ---------------------------------------------------------------- 每一轮选海克斯给了哪几张

const offerTracker = createForkOfferTracker<LiveAdvisorMatchSnapshot>()

async function saveForkAugmentOffers(finished: FinishedForkOffer<LiveAdvisorMatchSnapshot>[]): Promise<void> {
  if (!finished.length || store.get(FORK_COLLECTOR_STORE_KEY) === false) return
  try {
    const gameId = await readCurrentGameId()
    for (const offer of finished) {
      const record = buildForkAugmentOffer({
        requestBody: offer.context.request,
        combat: offer.context.combat,
        locale: offer.context.locale,
        capturedAt: offer.startedAt,
        sets: offer.sets,
        picked: offer.picked,
        gameId,
      })
      if (!record) continue
      const pending = await appendForkAugmentOffer(getForkAugmentOffersPath(), record)
      logger.info('[fork-offers] offer recorded', {
        sets: record.sets.length, cards: record.sets[0].ids.length, picked: record.picked ?? null,
        pending, hasGameId: record.gameId != null,
      })
    }
  } catch (error) {
    logger.debug('[fork-offers] record skipped', { error: error instanceof Error ? error.message : String(error) })
  }
}

/**
 * 对局中每次轮询调用一次：跟踪这一轮选海克斯给了哪几张（含重随），一轮结束时写到本机待传文件。
 * 只用已经识别出来的结果，不发任何请求；示例对局不记。
 */
export function observeForkAugmentOffers(input: {
  gameTimeSeconds: number
  candidates: number[]
  owned: number[]
  snapshot: LiveAdvisorMatchSnapshot | null
}): void {
  if (!IS_FORK_BUILD) return
  void saveForkAugmentOffers(trackForkAugmentOffer(offerTracker, {
    now: Date.now(),
    gameTimeSeconds: input.gameTimeSeconds,
    candidates: input.candidates,
    owned: input.owned,
    context: input.snapshot?.source === 'live-client' ? input.snapshot : null,
  }))
}

/** 离开对局时调用：把还没结束的那一轮也记下来，并清空跟踪状态。 */
export function finishForkAugmentOffers(): void {
  if (!IS_FORK_BUILD) return
  void saveForkAugmentOffers(flushForkOfferTracker(offerTracker))
}
