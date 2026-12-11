<template>
  <button
    type="button"
    class="advisor-button"
    :class="{ analyzing }"
    :title="t('liveAdvisor.inGame.buttonTitle')"
    @pointerdown="onDown"
    @pointerup="onUp"
    @pointercancel="onCancel"
    @lostpointercapture="onCancel"
  >
    <Sparkles class="advisor-button-icon" />
  </button>
</template>

<script setup>
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { Sparkles } from 'lucide-vue-next'
import { useI18n } from 'vue-i18n'
import { electronAPI, hasElectronAPI } from '../native/electron-api.ts'

// fork：局内左上角「实时决策」按钮。点击/拖动的判断在主进程（按光标移动距离），这里只上报按下/抬起。
const { t } = useI18n()
const analyzing = ref(false)
const bodyClass = 'advisor-button-body'
let pressed = false
let unsubscribe = null

function onDown(event) {
  if (event.button !== 0) return
  pressed = true
  event.currentTarget.setPointerCapture?.(event.pointerId)
  electronAPI.liveAdvisor.advisorButtonPointer('down')
}

function onUp(event) {
  if (!pressed || event.button !== 0) return
  pressed = false
  electronAPI.liveAdvisor.advisorButtonPointer('up')
}

function onCancel() {
  if (!pressed) return
  pressed = false
  electronAPI.liveAdvisor.advisorButtonPointer('cancel')
}

onMounted(async () => {
  document.documentElement.classList.add(bodyClass)
  document.body.classList.add(bodyClass)
  if (!hasElectronAPI()) return
  unsubscribe = electronAPI.events.on('live-advisor-session-changed', (session) => {
    analyzing.value = session?.analyzing === true
  })
  try {
    analyzing.value = (await electronAPI.liveAdvisor.getSession())?.analyzing === true
  } catch {
    analyzing.value = false
  }
})

onBeforeUnmount(() => {
  unsubscribe?.()
  document.documentElement.classList.remove(bodyClass)
  document.body.classList.remove(bodyClass)
})
</script>

<style scoped>
.advisor-button {
  width: 40px;
  height: 40px;
  margin: 2px;
  display: grid;
  place-items: center;
  border-radius: 999px;
  border: 1px solid rgba(251, 191, 36, 0.55);
  background: rgba(15, 23, 42, 0.72);
  color: #fcd34d;
  cursor: pointer;
  user-select: none;
  touch-action: none;
  transition: background 0.15s, transform 0.1s;
}

.advisor-button:hover {
  background: rgba(30, 41, 59, 0.9);
}

.advisor-button:active {
  transform: scale(0.94);
}

.advisor-button.analyzing .advisor-button-icon {
  animation: advisor-spin 1.1s linear infinite;
}

.advisor-button-icon {
  width: 20px;
  height: 20px;
  pointer-events: none;
}

@keyframes advisor-spin {
  to { transform: rotate(360deg); }
}

:global(html.advisor-button-body),
:global(body.advisor-button-body),
:global(html.advisor-button-body #app) {
  background: transparent !important;
}

:global(body.advisor-button-body) {
  margin: 0;
  overflow: hidden;
}
</style>
