// fork：更新提醒弹窗的状态和倒数，判断逻辑在 update-prompt.ts。
import { computed, onBeforeUnmount, onMounted, ref, watch, type Ref } from 'vue'
import type { AppUpdateState } from '../../shared/ipc-contract.ts'
import { resolveUpdatePrompt, UPDATE_PROMPT_COUNTDOWN_SECONDS } from './update-prompt.ts'

export function useUpdatePrompt(appUpdateState: Ref<AppUpdateState | null>, install: () => Promise<void> | void) {
  // 点了「稍后再说」后这次运行不再弹；退出 app 时仍会照旧自动安装已下载的更新。
  const postponed = ref(false)
  const visible = ref(typeof document === 'undefined' || document.visibilityState !== 'hidden')
  const secondsLeft = ref(UPDATE_PROMPT_COUNTDOWN_SECONDS)
  let timer: ReturnType<typeof setInterval> | null = null

  const view = computed(() => resolveUpdatePrompt(appUpdateState.value, { postponed: postponed.value, visible: visible.value }))
  const updatePromptMode = computed(() => view.value.mode)
  const showUpdatePrompt = computed(() => view.value.mode !== 'hidden')

  const stopCountdown = () => {
    if (timer) clearInterval(timer)
    timer = null
  }
  const installUpdateNow = () => {
    stopCountdown()
    void install()
  }
  const postponeUpdatePrompt = () => {
    postponed.value = true
  }

  watch(() => view.value.autoInstall, (autoInstall) => {
    stopCountdown()
    secondsLeft.value = UPDATE_PROMPT_COUNTDOWN_SECONDS
    if (!autoInstall) return
    timer = setInterval(() => {
      secondsLeft.value -= 1
      if (secondsLeft.value <= 0) installUpdateNow()
    }, 1000)
  }, { immediate: true })

  const onVisibilityChange = () => {
    visible.value = document.visibilityState !== 'hidden'
  }
  onMounted(() => document.addEventListener('visibilitychange', onVisibilityChange))
  onBeforeUnmount(() => {
    stopCountdown()
    document.removeEventListener('visibilitychange', onVisibilityChange)
  })

  return { showUpdatePrompt, updatePromptMode, updatePromptSecondsLeft: secondsLeft, installUpdateNow, postponeUpdatePrompt }
}
