/**
 * fork：线上实时决策成功后，把这次的输入和上游返回的建议记到本机待传文件。
 * 这里只是 Electron 侧的薄封装（读开关、读当前对局 ID、定位文件），整理和上传逻辑在 fork-advice-samples.ts。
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
import { appendForkAdviceSample, buildForkAdviceSample, FORK_ADVICE_SAMPLES_FILE } from './fork-advice-samples.ts'

export const getForkAdviceSamplesPath = (): string => path.join(getMatchHistoryDataDir(), FORK_ADVICE_SAMPLES_FILE)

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
  requestBody: LiveAdvisorRequestInput
  response: unknown
}): Promise<void> {
  // 只记真实对局里的线上结果；示例对局、选人阶段的预估不记。
  if (!IS_FORK_BUILD || input.snapshot.source !== 'live-client') return
  if (store.get(FORK_COLLECTOR_STORE_KEY) === false) return
  try {
    const sample = buildForkAdviceSample({
      requestBody: input.requestBody,
      combat: input.snapshot.combat,
      response: input.response,
      locale: input.snapshot.locale,
      capturedAt: Date.now(),
      gameId: await readCurrentGameId(),
    })
    if (!sample) return
    const pending = await appendForkAdviceSample(getForkAdviceSamplesPath(), sample)
    logger.info('[fork-advice] sample recorded', { pending, hasGameId: sample.gameId != null })
  } catch (error) {
    logger.debug('[fork-advice] record skipped', { error: error instanceof Error ? error.message : String(error) })
  }
}
