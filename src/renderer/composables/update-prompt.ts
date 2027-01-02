// fork：打开 app 时的更新提醒。发现新版本就弹出来，下载完倒数几秒后自动安装并重新打开。
// 这里只放判断逻辑（不依赖 Vue / Electron），方便单测。
import type { AppUpdateState } from '../../shared/ipc-contract.ts'

/** 倒数多少秒后自动安装，给用户留出点「稍后再说」的时间。 */
export const UPDATE_PROMPT_COUNTDOWN_SECONDS = 10

/**
 * 只有这些阶段才弹提醒、才自动重启：没开游戏客户端，或者停在大厅。
 * 排队、接受对局、选人、对局中、结算都不打扰——那时重启会让人错过对局或丢掉界面。
 */
const SAFE_GAME_PHASES = new Set(['', 'None', 'Lobby'])

export type UpdatePromptMode = 'hidden' | 'downloading' | 'ready' | 'installing'

export interface UpdatePromptView {
  mode: UpdatePromptMode
  /** 下载完且此刻适合重启：开始倒数，数完自动安装。 */
  autoInstall: boolean
}

export function resolveUpdatePrompt(
  state: AppUpdateState | null | undefined,
  options: { postponed: boolean; visible: boolean },
): UpdatePromptView {
  const hidden: UpdatePromptView = { mode: 'hidden', autoInstall: false }
  if (!state || state.platformUnsupported) return hidden
  const phase = String(state.phase || '')
  // 已经开始安装就一直显示到 app 退出，不受「稍后」影响。
  if (phase === 'installing') return { mode: 'installing', autoInstall: false }
  if (options.postponed || !SAFE_GAME_PHASES.has(String(state.gamePhase || ''))) return hidden
  if (phase === 'downloaded' && state.canInstall !== false) return { mode: 'ready', autoInstall: options.visible }
  // 因为对局而推迟的下载不算「正在下载」。
  if ((phase === 'available' || phase === 'downloading') && !state.downloadDeferred) {
    return { mode: 'downloading', autoInstall: false }
  }
  return hidden
}
