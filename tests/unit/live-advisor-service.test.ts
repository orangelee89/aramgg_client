import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { readLiveClient, requestAdvice, recordSample } = vi.hoisted(() => ({
  readLiveClient: vi.fn(),
  requestAdvice: vi.fn(),
  recordSample: vi.fn(async () => undefined),
}))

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

import { analyzeLiveMatch, clearLiveAdvisorApiKey, setLiveAdvisorApiKey, setLiveAdvisorSource } from '../../src/main/services/live-advisor/service.ts'

describe('manual in-game advice', () => {
  beforeEach(() => {
    readLiveClient.mockReset()
    requestAdvice.mockReset()
    recordSample.mockClear()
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
    // 本机算出来的不是上游的输出，不记样本
    expect(recordSample).not.toHaveBeenCalled()
  })

  it('fork：线上分析成功时把实际发出的输入和上游返回的建议交给样本记录，失败时不记', async () => {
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
      requestBody: expect.objectContaining({ myChampion: 157, enemyChampions: [202], options: { mode: 'both', maxNextItems: 4 } }),
      response: advice,
    })

    requestAdvice.mockImplementationOnce(async ({ snapshot }) => ({ success: false, errorCode: 'quota_exceeded', snapshot }))
    await analyzeLiveMatch({ fallbackChampionId: 157 })
    expect(recordSample).toHaveBeenCalledTimes(1)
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
