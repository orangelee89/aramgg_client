import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => {
  const storeData = new Map<string, unknown>()
  const cursor = { x: 100, y: 100 }
  const win = {
    visible: true,
    position: [12, 12] as [number, number],
    isDestroyed: () => false,
    isVisible: () => win.visible,
    getPosition: () => win.position,
    getBounds: () => ({ x: win.position[0], y: win.position[1], width: 44, height: 44 }),
    setPosition: vi.fn((x: number, y: number) => { win.position = [x, y] }),
    setBounds: vi.fn(),
    showInactive: vi.fn(),
    moveTop: vi.fn(),
    hide: vi.fn(() => { win.visible = false }),
  }
  return {
    storeData,
    cursor,
    win,
    listener: null as null | ((event: any) => void),
    hasKey: true,
    showAdvisorQuickGuide: vi.fn(async () => ({ success: true })),
    hideAdvisorQuickGuide: vi.fn(),
    extendAdvisorQuickGuide: vi.fn(),
    isAdvisorQuickGuideOpen: vi.fn(() => true),
    analyze: vi.fn(async () => ({ success: true })),
  }
})

vi.mock('electron', () => ({
  screen: {
    getCursorScreenPoint: () => ({ ...h.cursor }),
    getPrimaryDisplay: () => ({ bounds: { x: 0, y: 0, width: 3840, height: 2160 } }),
    getDisplayNearestPoint: () => ({ bounds: { x: 0, y: 0, width: 3840, height: 2160 } }),
  },
}))
vi.mock('../../src/main/modules/app-store.ts', () => ({
  default: { get: (key: string) => h.storeData.get(key), set: (key: string, value: unknown) => h.storeData.set(key, value) },
}))
vi.mock('../../src/main/modules/logger.ts', () => ({ default: { debug: vi.fn(), info: vi.fn(), warn: vi.fn() } }))
vi.mock('../../src/main/services/live-advisor/service.ts', () => ({
  hasLiveAdvisorApiKey: () => h.hasKey,
  isLiveAdvisorAvailable: () => h.hasKey,
  getLiveAdvisorSource: () => 'online',
  setLiveAdvisorSource: () => undefined,
}))
vi.mock('../../src/main/services/live-advisor/session.ts', () => ({
  analyzeLiveAdvisorManually: h.analyze,
  setLiveAdvisorInGameListener: (listener: (event: any) => void) => { h.listener = listener },
}))
vi.mock('../../src/main/modules/champion-guide.ts', () => ({
  showAdvisorQuickGuide: h.showAdvisorQuickGuide,
  hideAdvisorQuickGuide: h.hideAdvisorQuickGuide,
  extendAdvisorQuickGuide: h.extendAdvisorQuickGuide,
  isAdvisorQuickGuideOpen: h.isAdvisorQuickGuideOpen,
}))
vi.mock('../../src/main/modules/window-manager.ts', () => ({
  ADVISOR_BUTTON_SIZE: 44,
  ensureAdvisorButtonWindow: async () => h.win,
  getAdvisorButtonWindow: () => h.win,
}))

const mod = await import('../../src/main/modules/live-advisor-in-game.ts')

function emit(event: unknown) {
  h.listener?.(event)
}

describe('live advisor in-game presenter', () => {
  beforeEach(() => {
    vi.useRealTimers()
    h.storeData.clear()
    h.hasKey = true
    h.win.visible = true
    h.win.position = [12, 12]
    h.cursor.x = 100
    h.cursor.y = 100
    vi.clearAllMocks()
    mod.initLiveAdvisorInGame()
    emit({ type: 'phase', phase: 'InProgress' })
  })

  it('opens the quick guide on death and hides it on respawn', () => {
    mod.setLiveAdvisorInGamePrefs({ deathPopup: true })
    emit({ type: 'triggers', triggers: ['death'] })
    expect(h.showAdvisorQuickGuide).toHaveBeenCalledWith(mod.DEATH_HOLD_MS)
    emit({ type: 'triggers', triggers: ['respawn'] })
    expect(h.hideAdvisorQuickGuide).toHaveBeenCalled()
  })

  it('keeps automatic analysis and the death popup off by default, with the button on', () => {
    expect(mod.getLiveAdvisorInGamePrefs()).toEqual({ localEngine: false, autoAnalyze: false, deathPopup: false, inGameButton: true })
    emit({ type: 'triggers', triggers: ['death'] })
    expect(h.showAdvisorQuickGuide).not.toHaveBeenCalled()
    expect(mod.setLiveAdvisorInGamePrefs({ autoAnalyze: true }).autoAnalyze).toBe(true)
    expect(h.storeData.get('liveAdvisor.autoAnalyze')).toBe(true)
  })

  it('does not pop up on death when disabled or without a key', () => {
    mod.setLiveAdvisorInGamePrefs({ deathPopup: false })
    emit({ type: 'triggers', triggers: ['death'] })
    mod.setLiveAdvisorInGamePrefs({ deathPopup: true })
    h.hasKey = false
    emit({ type: 'triggers', triggers: ['death'] })
    expect(h.showAdvisorQuickGuide).not.toHaveBeenCalled()
  })

  it('treats a press without movement as a click that analyzes', async () => {
    mod.handleAdvisorButtonPointer('down')
    mod.handleAdvisorButtonPointer('up')
    await vi.waitFor(() => expect(h.analyze).toHaveBeenCalledWith({}))
    expect(h.showAdvisorQuickGuide).toHaveBeenCalledWith(mod.BUTTON_WAIT_MS)
    emit({ type: 'analysis-finished', trigger: 'manual', success: true })
    expect(h.extendAdvisorQuickGuide).toHaveBeenCalledWith(mod.RESULT_HOLD_MS)
  })

  it('treats a moved press as a drag and remembers the position', async () => {
    vi.useFakeTimers()
    mod.handleAdvisorButtonPointer('down')
    h.cursor.x = 400
    h.cursor.y = 300
    vi.advanceTimersByTime(20)
    mod.handleAdvisorButtonPointer('up')
    expect(h.win.setPosition).toHaveBeenCalledWith(312, 212)
    expect(h.storeData.get(mod.BUTTON_POSITION_KEY)).toEqual({ x: 312, y: 212 })
    expect(h.analyze).not.toHaveBeenCalled()
  })

  it('hides the button and guide when the game ends', () => {
    emit({ type: 'phase', phase: 'EndOfGame' })
    expect(h.hideAdvisorQuickGuide).toHaveBeenCalled()
    expect(h.win.hide).toHaveBeenCalled()
    expect(mod.shouldShowAdvisorButton()).toBe(false)
  })
})
