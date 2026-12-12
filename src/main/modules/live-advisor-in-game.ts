/**
 * fork：实时决策的局内展示。
 * - 对局中在屏幕左上角挂一个小按钮，点一下立即分析一次并弹出速查，按住可拖动，位置会记住（默认开）；
 * - 阵亡自动分析并弹出局内速查，复活后收起（默认关）；
 * - 选海克斯时自动分析（默认关）。
 * 默认只靠悬浮按钮手动分析，省线上额度；开关在「斑马设置」。
 */
import { screen, type Rectangle } from 'electron'
import type { GameflowPhase } from '../../shared/ipc-contract.ts'
import {
    LIVE_ADVISOR_AUTO_ANALYZE_STORE_KEY,
    LIVE_ADVISOR_DEATH_POPUP_STORE_KEY,
    type LiveAdvisorInGamePrefs,
} from '../../shared/live-advisor-types.ts'
import { getLiveAdvisorSource, isLiveAdvisorAvailable, setLiveAdvisorSource } from '../services/live-advisor/service.ts'
import {
    analyzeLiveAdvisorManually,
    setLiveAdvisorInGameListener,
    type LiveAdvisorInGameEvent,
} from '../services/live-advisor/session.ts'
import store from './app-store.ts'
import logger from './logger.ts'
import {
    extendAdvisorQuickGuide,
    hideAdvisorQuickGuide,
    isAdvisorQuickGuideOpen,
    showAdvisorQuickGuide,
} from './champion-guide.ts'
import { ADVISOR_BUTTON_SIZE, ensureAdvisorButtonWindow, getAdvisorButtonWindow } from './window-manager.ts'
import { fitWindowPositionToWorkArea, parseWindowPosition, type WindowPosition } from './window-position.ts'

export const DEATH_POPUP_KEY = LIVE_ADVISOR_DEATH_POPUP_STORE_KEY
export const AUTO_ANALYZE_KEY = LIVE_ADVISOR_AUTO_ANALYZE_STORE_KEY
export const IN_GAME_BUTTON_KEY = 'liveAdvisor.inGameButton'
export const BUTTON_POSITION_KEY = 'windows.advisorButtonPosition'
/** 阵亡速查最多留多久（正常情况下复活就收起）。 */
export const DEATH_HOLD_MS = 60_000
/** 点按钮后等分析结果的最长展示时间。 */
export const BUTTON_WAIT_MS = 30_000
/** 分析结果到了以后再留多久。 */
export const RESULT_HOLD_MS = 12_000
const DRAG_THRESHOLD_PX = 5
const DEFAULT_MARGIN = 12

let phase: GameflowPhase | null = null
let drag: { offset: WindowPosition; start: WindowPosition; moved: boolean; timer: ReturnType<typeof setInterval> } | null = null

export function getLiveAdvisorInGamePrefs(): LiveAdvisorInGamePrefs {
    return {
        localEngine: getLiveAdvisorSource() === 'local',
        autoAnalyze: store.get(AUTO_ANALYZE_KEY) === true,
        deathPopup: store.get(DEATH_POPUP_KEY) === true,
        inGameButton: store.get(IN_GAME_BUTTON_KEY) !== false,
    }
}

export function setLiveAdvisorInGamePrefs(input: unknown): LiveAdvisorInGamePrefs {
    const patch = (input && typeof input === 'object' ? input : {}) as Partial<LiveAdvisorInGamePrefs>
    if (typeof patch.localEngine === 'boolean') setLiveAdvisorSource(patch.localEngine ? 'local' : 'online')
    if (typeof patch.autoAnalyze === 'boolean') store.set(AUTO_ANALYZE_KEY, patch.autoAnalyze)
    if (typeof patch.deathPopup === 'boolean') store.set(DEATH_POPUP_KEY, patch.deathPopup)
    if (typeof patch.inGameButton === 'boolean') store.set(IN_GAME_BUTTON_KEY, patch.inGameButton)
    refreshAdvisorButton()
    return getLiveAdvisorInGamePrefs()
}

function handleEvent(event: LiveAdvisorInGameEvent): void {
    if (event.type === 'phase') {
        phase = event.phase
        if (phase !== 'InProgress') hideAdvisorQuickGuide()
        refreshAdvisorButton()
        return
    }
    if (event.type === 'triggers') {
        if (event.triggers.includes('respawn')) hideAdvisorQuickGuide()
        if (event.triggers.includes('death') && getLiveAdvisorInGamePrefs().deathPopup && isLiveAdvisorAvailable()) {
            void showAdvisorQuickGuide(DEATH_HOLD_MS).then(result => {
                if (!result.success) logger.debug('[live-advisor] death quick guide skipped', result.error)
            })
        }
        return
    }
    // 手动（按钮）分析出结果后再留一会儿；阵亡打开的速查留到复活。
    if (event.trigger === 'manual' && isAdvisorQuickGuideOpen()) extendAdvisorQuickGuide(RESULT_HOLD_MS)
}

function defaultButtonBounds(): Rectangle {
    const { bounds } = screen.getPrimaryDisplay()
    return { x: bounds.x + DEFAULT_MARGIN, y: bounds.y + DEFAULT_MARGIN, width: ADVISOR_BUTTON_SIZE, height: ADVISOR_BUTTON_SIZE }
}

function savedButtonBounds(): Rectangle {
    const saved = parseWindowPosition(store.get(BUTTON_POSITION_KEY))
    if (!saved) return defaultButtonBounds()
    const display = screen.getDisplayNearestPoint(saved)
    const position = fitWindowPositionToWorkArea(saved, { ...saved, width: ADVISOR_BUTTON_SIZE, height: ADVISOR_BUTTON_SIZE }, display.bounds)
    return { ...position, width: ADVISOR_BUTTON_SIZE, height: ADVISOR_BUTTON_SIZE }
}

export function shouldShowAdvisorButton(): boolean {
    return process.platform === 'win32' && phase === 'InProgress' &&
        getLiveAdvisorInGamePrefs().inGameButton && isLiveAdvisorAvailable()
}

/** 阶段、开关或 Key 变化时调用。 */
export function refreshAdvisorButton(): void {
    if (!shouldShowAdvisorButton()) {
        stopDrag(false)
        const window = getAdvisorButtonWindow()
        if (window && !window.isDestroyed() && window.isVisible()) window.hide()
        return
    }
    void ensureAdvisorButtonWindow().then(window => {
        if (!window || window.isDestroyed() || !shouldShowAdvisorButton()) return
        window.setBounds(savedButtonBounds())
        if (!window.isVisible()) window.showInactive()
        window.moveTop()
    }).catch(error => logger.warn('[live-advisor] advisor button unavailable', (error as Error).message))
}

function stopDrag(save: boolean): boolean {
    if (!drag) return false
    clearInterval(drag.timer)
    const moved = drag.moved
    drag = null
    const window = getAdvisorButtonWindow()
    if (save && moved && window && !window.isDestroyed()) {
        const [x, y] = window.getPosition()
        store.set(BUTTON_POSITION_KEY, { x, y })
    }
    return moved
}

/** 按钮窗口的按下/抬起：移动超过阈值算拖动，否则算点击。 */
export function handleAdvisorButtonPointer(action: unknown): void {
    const window = getAdvisorButtonWindow()
    if (!window || window.isDestroyed() || !window.isVisible()) return
    if (action === 'down') {
        stopDrag(false)
        const cursor = screen.getCursorScreenPoint()
        const [x, y] = window.getPosition()
        const timer = setInterval(() => {
            if (!drag || window.isDestroyed()) return
            const point = screen.getCursorScreenPoint()
            if (!drag.moved && Math.hypot(point.x - drag.start.x, point.y - drag.start.y) < DRAG_THRESHOLD_PX) return
            drag.moved = true
            const display = screen.getDisplayNearestPoint(point)
            const next = fitWindowPositionToWorkArea(
                { x: point.x - drag.offset.x, y: point.y - drag.offset.y }, window.getBounds(), display.bounds)
            window.setPosition(next.x, next.y)
        }, 16)
        timer.unref()
        drag = { offset: { x: cursor.x - x, y: cursor.y - y }, start: cursor, moved: false, timer }
    } else if (action === 'up') {
        if (!drag) return
        if (!stopDrag(true)) void analyzeFromButton()
    } else if (action === 'cancel') {
        stopDrag(true)
    }
}

async function analyzeFromButton(): Promise<void> {
    if (phase !== 'InProgress' || !isLiveAdvisorAvailable()) return
    const shown = await showAdvisorQuickGuide(BUTTON_WAIT_MS)
    if (!shown.success) logger.debug('[live-advisor] button quick guide skipped', shown.error)
    const result = await analyzeLiveAdvisorManually({})
    // 已有自动分析在跑时直接复用它的结果，速查会跟着刷新。
    if (!result.success && result.errorCode !== 'analysis_in_progress') extendAdvisorQuickGuide(RESULT_HOLD_MS)
}

export function initLiveAdvisorInGame(): void {
    setLiveAdvisorInGameListener(handleEvent)
}
