// @vitest-environment happy-dom
import { createApp, defineComponent, h, nextTick, ref } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AppUpdateState } from '../../src/shared/ipc-contract.ts'
import { resolveUpdatePrompt, UPDATE_PROMPT_COUNTDOWN_SECONDS } from '../../src/renderer/composables/update-prompt.ts'
import { useUpdatePrompt } from '../../src/renderer/composables/use-update-prompt.ts'

const state = (patch: Record<string, unknown>) => ({ phase: 'idle', gamePhase: '', canInstall: false, ...patch }) as AppUpdateState
const open = { postponed: false, visible: true }

describe('fork 更新提醒：什么时候弹、什么时候自动装', () => {
  it('发现新版本正在下载时弹出；下载完且不在对局流程里时倒数自动安装', () => {
    expect(resolveUpdatePrompt(state({ phase: 'available' }), open)).toEqual({ mode: 'downloading', autoInstall: false })
    expect(resolveUpdatePrompt(state({ phase: 'downloading', gamePhase: 'Lobby' }), open)).toEqual({ mode: 'downloading', autoInstall: false })
    expect(resolveUpdatePrompt(state({ phase: 'downloaded', canInstall: true, gamePhase: 'None' }), open)).toEqual({ mode: 'ready', autoInstall: true })
  })

  it('没有更新、检查中、出错时不弹', () => {
    for (const phase of ['idle', 'checking', 'not-available', 'error', 'disabled', 'no-feed']) {
      expect(resolveUpdatePrompt(state({ phase }), open).mode).toBe('hidden')
    }
    expect(resolveUpdatePrompt(null, open).mode).toBe('hidden')
  })

  it('排队、选人、对局中、结算时不弹也不自动重启', () => {
    for (const gamePhase of ['Matchmaking', 'ReadyCheck', 'ChampSelect', 'GameStart', 'InProgress', 'Reconnect', 'WaitingForStats', 'PreEndOfGame', 'EndOfGame']) {
      expect(resolveUpdatePrompt(state({ phase: 'downloaded', canInstall: true, gamePhase }), open)).toEqual({ mode: 'hidden', autoInstall: false })
    }
    expect(resolveUpdatePrompt(state({ phase: 'available', downloadDeferred: true }), open).mode).toBe('hidden')
  })

  it('点了稍后就不再弹；窗口看不见时不倒数；已经在安装时一直显示', () => {
    const ready = state({ phase: 'downloaded', canInstall: true })
    expect(resolveUpdatePrompt(ready, { postponed: true, visible: true }).mode).toBe('hidden')
    expect(resolveUpdatePrompt(ready, { postponed: false, visible: false })).toEqual({ mode: 'ready', autoInstall: false })
    expect(resolveUpdatePrompt(state({ phase: 'installing', gamePhase: 'ChampSelect' }), { postponed: true, visible: false }).mode).toBe('installing')
  })

  it('macOS 没有自动更新，不弹', () => {
    expect(resolveUpdatePrompt(state({ phase: 'downloaded', canInstall: true, platformUnsupported: true }), open).mode).toBe('hidden')
  })
})

describe('fork 更新提醒：倒数', () => {
  let app: ReturnType<typeof createApp> | null = null
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => {
    app?.unmount()
    app = null
    vi.useRealTimers()
  })

  function mount(initial: AppUpdateState) {
    const updateState = ref<AppUpdateState | null>(initial)
    const install = vi.fn()
    let prompt!: ReturnType<typeof useUpdatePrompt>
    app = createApp(defineComponent({ setup() { prompt = useUpdatePrompt(updateState, install); return () => h('div') } }))
    app.mount(document.createElement('div'))
    return { updateState, install, prompt }
  }

  it('下载完倒数到 0 自动安装，只装一次', async () => {
    const { install, prompt } = mount(state({ phase: 'downloaded', canInstall: true }))
    expect(prompt.updatePromptSecondsLeft.value).toBe(UPDATE_PROMPT_COUNTDOWN_SECONDS)
    vi.advanceTimersByTime((UPDATE_PROMPT_COUNTDOWN_SECONDS - 1) * 1000)
    expect(install).not.toHaveBeenCalled()
    vi.advanceTimersByTime(5000)
    expect(install).toHaveBeenCalledTimes(1)
  })

  it('倒数中点稍后就不装；倒数中进了选人也停下', async () => {
    const first = mount(state({ phase: 'downloaded', canInstall: true }))
    vi.advanceTimersByTime(3000)
    first.prompt.postponeUpdatePrompt()
    await nextTick()
    vi.advanceTimersByTime(30_000)
    expect(first.install).not.toHaveBeenCalled()
    expect(first.prompt.showUpdatePrompt.value).toBe(false)
    app?.unmount()

    const second = mount(state({ phase: 'downloaded', canInstall: true, gamePhase: 'Lobby' }))
    vi.advanceTimersByTime(3000)
    second.updateState.value = state({ phase: 'downloaded', canInstall: true, gamePhase: 'ChampSelect' })
    await nextTick()
    vi.advanceTimersByTime(30_000)
    expect(second.install).not.toHaveBeenCalled()
  })

  it('下载中不倒数，下载完才开始', async () => {
    const { updateState, install, prompt } = mount(state({ phase: 'downloading' }))
    vi.advanceTimersByTime(30_000)
    expect(install).not.toHaveBeenCalled()
    expect(prompt.updatePromptMode.value).toBe('downloading')
    updateState.value = state({ phase: 'downloaded', canInstall: true })
    await nextTick()
    vi.advanceTimersByTime(UPDATE_PROMPT_COUNTDOWN_SECONDS * 1000)
    expect(install).toHaveBeenCalledTimes(1)
  })
})
