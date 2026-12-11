import type { OperationResult } from '../../shared/ipc-contract.ts'
import { getChampionMonitorState } from './champion-monitor-state.ts'
import { applyPopupWindowLayout, ensurePopupWindow, getPopupPresentation, getPopupWindow, setPopupPresentation } from './window-manager.ts'
import { shouldHideChampionInsightOnGameStart, shouldShowChampionDetails } from './user-preferences.ts'

let requestGeneration = 0
const QUICK_GUIDE_DURATION_MS = 8_000
const QUICK_GUIDE_SAMPLE_CHAMPION_ID = 119
let quickGuideTimer: ReturnType<typeof setTimeout> | null = null
// fork：局内速查是否由实时决策（阵亡/左上角按钮）打开，复活时只收起自己打开的那次。
let advisorGuideOwned = false

function cancelQuickGuideTimer() {
    if (quickGuideTimer) clearTimeout(quickGuideTimer)
    quickGuideTimer = null
}

function scheduleQuickGuideHide(durationMs = QUICK_GUIDE_DURATION_MS) {
    quickGuideTimer = setTimeout(() => {
        const { clickThrough, dragging } = getPopupPresentation()
        if (dragging) scheduleQuickGuideHide(durationMs)
        else if (clickThrough) hideCurrentChampionGuide()
    }, durationMs)
    quickGuideTimer.unref()
}

export async function showCurrentChampionGuide(
    source: 'manual' | 'quick' | 'tab' | 'preference' | 'quick-preview' = 'manual',
    stillWanted: () => boolean = () => true,
): Promise<OperationResult> {
    const request = ++requestGeneration
    advisorGuideOwned = false
    const state = getChampionMonitorState()
    const inGame = state.phase === 'GameStart' || state.phase === 'InProgress'
    const preview = source === 'quick-preview'
    const quick = source === 'quick' || preview
    const passive = source === 'tab' || quick
    const championId = preview ? QUICK_GUIDE_SAMPLE_CHAMPION_ID : state.selectedChampionId
    if (!championId || (!preview && !inGame && (passive || state.phase !== 'ChampSelect'))) {
        return { success: false, error: 'no-current-champion' }
    }
    const allowed = () => source !== 'preference' || (shouldShowChampionDetails() &&
        !(inGame && shouldHideChampionInsightOnGameStart()))
    if (!allowed()) return { success: false, error: 'hidden-by-preference' }
    const window = await ensurePopupWindow()
    const latest = getChampionMonitorState()
    if (request !== requestGeneration || !stillWanted() || !allowed() || window.isDestroyed() || latest.revision !== state.revision) {
        return { success: false, error: 'state-changed' }
    }
    cancelQuickGuideTimer()
    setPopupPresentation(source !== 'preference', passive)
    applyPopupWindowLayout()
    window.webContents.send('for-popup', {
        championId,
        augments: [], benchRecommendation: null, champSelect: false,
        presentation: source === 'tab' ? 'tab-guide' : passive ? 'quick-guide' : inGame ? 'in-game' : 'full',
        dataSource: preview ? 'quick-guide-test' : 'current-champion', timestamp: Date.now(),
    })
    window.showInactive()
    window.moveTop()
    if (quick) scheduleQuickGuideHide()
    return { success: true }
}

/** fork：实时决策触发的局内速查，holdMs 后自动收起（拖动中会顺延）。 */
export async function showAdvisorQuickGuide(holdMs: number): Promise<OperationResult> {
    const result = await showCurrentChampionGuide('quick')
    if (result.success) {
        advisorGuideOwned = true
        extendAdvisorQuickGuide(holdMs)
    }
    return result
}

/** fork：分析结果到了以后，把仍由实时决策打开的速查再留 holdMs。 */
export function extendAdvisorQuickGuide(holdMs: number): void {
    if (!advisorGuideOwned || !getPopupPresentation().clickThrough || !getPopupWindow()?.isVisible()) return
    cancelQuickGuideTimer()
    scheduleQuickGuideHide(holdMs)
}

export const isAdvisorQuickGuideOpen = () =>
    advisorGuideOwned && getPopupPresentation().clickThrough && getPopupWindow()?.isVisible() === true

/** fork：复活/离开对局时收起实时决策打开的速查，不动用户手动打开的攻略。 */
export function hideAdvisorQuickGuide(): void {
    if (advisorGuideOwned && getPopupPresentation().clickThrough) hideCurrentChampionGuide()
    advisorGuideOwned = false
}

export function hideCurrentChampionGuide(): void {
    advisorGuideOwned = false
    cancelQuickGuideTimer()
    requestGeneration++
    const window = getPopupWindow()
    if (window && !window.isDestroyed()) window.hide()
    setPopupPresentation(false)
}
