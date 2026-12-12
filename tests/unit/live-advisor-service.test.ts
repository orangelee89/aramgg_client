import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { readLiveClient, requestAdvice, recordSample, localAnalyze } = vi.hoisted(() => ({
  readLiveClient: vi.fn(),
  requestAdvice: vi.fn(),
  recordSample: vi.fn(async () => undefined),
  localAnalyze: vi.fn(),
}))
const LOCAL_ADVICE = { meta: { engineVersion: 'banma-local-test' }, itemRecommendation: { nextItems: [{ id: 3036 }] } }
const LIVE_GAME = { status: 200, data: {
  activePlayer: { riotId: 'LocalPlayer#TEST', currentGold: 950 },
  gameData: { gameMode: 'KIWI', gameTime: 240 },
  allPlayers: [
    { riotId: 'LocalPlayer#TEST', team: 'CHAOS', rawChampionName: 'game_character_displayname_Yasuo' },
    { team: 'ORDER', rawChampionName: 'game_character_displayname_Jhin' },
  ],
} }

vi.mock('electron', () => ({}))
vi.mock('../../src/main/auto-screenshot-service.ts', () => ({
  default: { getLiveAdvisorAugmentState: () => ({ myAugments: [1053], candidateAugments: [], observedAt: null }) },
}))
vi.mock('../../src/main/data-loader.ts', () => ({
  getDataLocale: () => 'zh-CN',
  loadChampionRoster: async () => [
    { championId: '157', alias: 'Yasuo', nameCN: '亚索' },
    { championId: '202', alias: 'Jhin', nameCN: '烬' },
  ],
}))
vi.mock('../../src/main/modules/app-store.ts', () => ({ default: new Map<string, unknown>() }))
vi.mock('../../src/main/modules/champion-monitor-state.ts', () => ({
  getChampionMonitorState: () => ({ phase: 'InProgress', selectedChampionId: 157, lastChampionId: 157 }),
}))
vi.mock('../../src/main/modules/logger.ts', () => ({ default: { info: vi.fn(), warn: vi.fn() } }))
vi.mock('../../src/main/services/lcu/lcu-service.ts', () => ({
  getLCUServiceInstance: () => ({ getLiveClientAllGameData: readLiveClient }),
}))
vi.mock('../../src/main/services/live-advisor/advisor-client.ts', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../src/main/services/live-advisor/advisor-client.ts')>()
  return { ...original, requestLiveMatchAdvice: requestAdvice }
})

vi.mock('../../src/main/services/live-advisor/fork-advice-recorder.ts', () => ({ recordForkAdviceSample: recordSample }))
vi.mock('../../src/main/services/local-advisor/service.ts', () => ({ analyzeLiveMatchWithBanma: localAnalyze }))

import { analyzeLiveMatch, clearLiveAdvisorApiKey, setLiveAdvisorApiKey, setLiveAdvisorSource } from '../../src/main/services/live-advisor/service.ts'

describe('manual in-game advice', () => {
  beforeEach(() => {
    readLiveClient.mockReset()
    requestAdvice.mockReset()
    recordSample.mockClear()
    localAnalyze.mockReset()
    localAnalyze.mockImplementation(async (snapshot: unknown) => ({ success: true, snapshot, data: LOCAL_ADVICE }))
    // 存 Key 会顺带清掉「线上额度已用完」的记忆，用例之间互不影响。
    setLiveAdvisorApiKey('hx_live_local_unit_test_only')
    // fork：这组用例测的是线上请求，显式切到线上（也是默认值）。
    setLiveAdvisorSource('online')
  })

  afterEach(() => { clearLiveAdvisorApiKey() })

  it('fork：来源是本地计算时不向线上服务发请求', async () => {
    setLiveAdvisorSource('local')
    readLiveClient.mockResolvedValue({ status: 200, data: {
      activePlayer: { riotId: 'LocalPlayer#TEST', currentGold: 950 },
      gameData: { gameMode: 'KIWI', gameTime: 240 },
      allPlayers: [
        { riotId: 'LocalPlayer#TEST', team: 'CHAOS', rawChampionName: 'game_character_displayname_Yasuo' },
        { team: 'ORDER', rawChampionName: 'game_character_displayname_Jhin' },
      ],
    } })
    const result = await analyzeLiveMatch({ fallbackChampionId: 157 })
    expect(requestAdvice).not.toHaveBeenCalled()
    expect(result.snapshot?.source).toBe('live-client')
    // 本机算出来的记成「斑马本机」样本，不是因为线上出问题，所以没有 fallback
    expect(recordSample).toHaveBeenCalledTimes(1)
    expect(recordSample).toHaveBeenCalledWith({
      snapshot: expect.objectContaining({ source: 'live-client' }),
      source: 'banma',
      requestBody: expect.objectContaining({ myChampion: 157, enemyChampions: [202], options: {} }),
      response: LOCAL_ADVICE,
    })
  })

  it('fork：线上额度用完后改用本机计算，这段时间不再请求线上；换 Key 后恢复', async () => {
    readLiveClient.mockResolvedValue(LIVE_GAME)
    const quota = { creditsRemaining: 0, retryAfterSeconds: 3600 }
    requestAdvice.mockImplementation(async ({ snapshot }) => ({ success: false, errorCode: 'quota_exceeded', quota, snapshot }))

    // 第一次：线上回「额度用完」，本机顶上，结果带着线上的额度信息
    const first = await analyzeLiveMatch({ fallbackChampionId: 157 })
    expect(first).toMatchObject({ success: true, data: LOCAL_ADVICE, quota })
    expect(requestAdvice).toHaveBeenCalledTimes(1)
    expect(recordSample).toHaveBeenLastCalledWith(expect.objectContaining({ source: 'banma', fallback: 'quota_exceeded', response: LOCAL_ADVICE }))

    // 第二次：直接本机计算，不再白请求一次
    const second = await analyzeLiveMatch({ fallbackChampionId: 157 })
    expect(second).toMatchObject({ success: true, data: LOCAL_ADVICE })
    expect(requestAdvice).toHaveBeenCalledTimes(1)
    expect(recordSample).toHaveBeenCalledTimes(2)
    expect(recordSample).toHaveBeenLastCalledWith(expect.objectContaining({ source: 'banma', fallback: 'quota_exceeded' }))

    // 换了 Key：额度是新的，重新走线上
    setLiveAdvisorApiKey('hx_live_another_unit_test_key')
    await analyzeLiveMatch({ fallbackChampionId: 157 })
    expect(requestAdvice).toHaveBeenCalledTimes(2)
  })

  it('fork：其他线上失败只兜底这一次并写明原因；连接测试不兜底，如实返回线上结果', async () => {
    readLiveClient.mockResolvedValue(LIVE_GAME)
    requestAdvice.mockImplementation(async ({ snapshot }) => ({ success: false, errorCode: 'request_timeout', snapshot }))
    expect(await analyzeLiveMatch({ fallbackChampionId: 157 })).toMatchObject({ success: true, data: LOCAL_ADVICE })
    expect(recordSample).toHaveBeenLastCalledWith(expect.objectContaining({ source: 'banma', fallback: 'request_timeout' }))
    await analyzeLiveMatch({ fallbackChampionId: 157 })
    expect(requestAdvice).toHaveBeenCalledTimes(2)

    recordSample.mockClear()
    localAnalyze.mockClear()
    requestAdvice.mockImplementation(async ({ snapshot }) => ({ success: false, errorCode: 'invalid_api_key', snapshot }))
    const test = await analyzeLiveMatch({ useSampleMatch: true, mode: 'items' })
    expect(test).toMatchObject({ success: false, errorCode: 'invalid_api_key' })
    expect(localAnalyze).not.toHaveBeenCalled()
    expect(recordSample).not.toHaveBeenCalled()
  })

  it('fork：线上分析成功时把实际发出的输入和上游返回的建议记成「原作者」样本', async () => {
    readLiveClient.mockResolvedValue({ status: 200, data: {
      activePlayer: { riotId: 'LocalPlayer#TEST', currentGold: 950 },
      gameData: { gameMode: 'KIWI', gameTime: 240 },
      allPlayers: [
        { riotId: 'LocalPlayer#TEST', team: 'CHAOS', rawChampionName: 'game_character_displayname_Yasuo' },
        { team: 'ORDER', rawChampionName: 'game_character_displayname_Jhin' },
      ],
    } })
    const advice = {
      meta: { engineVersion: 'advisor-test', latencyMs: 12 },
      champion: { id: 157, name: '亚索', damageType: 'ad' },
      matchSummary: { enemyProfile: { threats: [] }, allyProfile: { gaps: [] } },
      itemRecommendation: { nextItems: [{ id: 3031 }] },
    }
    requestAdvice.mockImplementationOnce(async ({ snapshot }) => ({ success: true, snapshot, data: advice }))
    await analyzeLiveMatch({ fallbackChampionId: 157 })
    expect(recordSample).toHaveBeenCalledTimes(1)
    expect(recordSample).toHaveBeenCalledWith({
      snapshot: expect.objectContaining({ source: 'live-client' }),
      source: 'upstream',
      requestBody: expect.objectContaining({ myChampion: 157, enemyChampions: [202], options: { mode: 'both', maxNextItems: 4 } }),
      response: advice,
    })
    expect(localAnalyze).not.toHaveBeenCalled()
  })

  it('sends a live snapshot with numeric IDs even when the roster stores strings', async () => {
    readLiveClient.mockResolvedValue({ status: 200, data: {
      activePlayer: { riotId: 'LocalPlayer#TEST', currentGold: 950 },
      gameData: { gameMode: 'KIWI', gameTime: 240 },
      allPlayers: [
        { riotId: 'LocalPlayer#TEST', team: 'CHAOS', rawChampionName: 'game_character_displayname_Yasuo' },
        { team: 'ORDER', rawChampionName: 'game_character_displayname_Jhin' },
      ],
    } })
    requestAdvice.mockImplementation(async ({ snapshot }) => ({ success: false, errorCode: 'service_unavailable', snapshot }))

    const result = await analyzeLiveMatch({ fallbackChampionId: 157 })
    expect(result.snapshot?.source).toBe('live-client')
    expect(requestAdvice).toHaveBeenCalledWith(expect.objectContaining({ requestBody: expect.objectContaining({
      myChampion: 157, enemyChampions: [202], gold: 950, myAugments: [1053],
    }) }))
  })

  it('returns feedback before requesting paid advice when the match cannot be read', async () => {
    readLiveClient.mockResolvedValue(null)

    const result = await analyzeLiveMatch({ fallbackChampionId: 157 })
    expect(result).toMatchObject({ success: false, errorCode: 'live_match_unavailable', snapshot: { source: 'fallback' } })
    expect(requestAdvice).not.toHaveBeenCalled()
  })
})
