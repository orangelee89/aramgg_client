<template>
  <section class="config-card">
    <div class="card-header">
      <Sparkles class="card-icon" />
      <h3 class="card-title">{{ t('banmaSettings.title') }}</h3>
    </div>

    <div class="card-content">
      <div v-for="item in switchItems" :key="item.key" class="setting-row">
        <div class="setting-copy">
          <strong>{{ item.title }}</strong>
          <span>{{ item.description }}</span>
        </div>

        <button
          class="switch-control"
          type="button"
          role="switch"
          :aria-label="item.title"
          :aria-checked="String(values[item.key])"
          :class="{ active: values[item.key] }"
          :disabled="savingKey === item.key"
          @click="toggle(item)"
        >
          <span class="switch-thumb"></span>
        </button>
      </div>

      <div class="setting-row">
        <div class="setting-copy">
          <strong>{{ t('preferences.highlightModeTitle') }}</strong>
          <span>{{ t(`preferences.highlightModeHints.${highlightMode}`) }}</span>
        </div>

        <Select
          :model-value="highlightMode"
          :disabled="highlightModeSaving"
          @update:model-value="changeHighlightMode"
        >
          <SelectTrigger
            class="highlight-mode-trigger"
            :aria-label="t('preferences.highlightModeTitle')"
            :title="t('preferences.highlightModeDescription')"
          >
            <SelectValue>{{ t(`preferences.highlightModes.${highlightMode}`) }}</SelectValue>
          </SelectTrigger>
          <SelectContent align="end" :side-offset="6">
            <SelectItem
              v-for="mode in AUGMENT_HIGHLIGHT_MODES"
              :key="mode"
              :value="mode"
              :text-value="t(`preferences.highlightModes.${mode}`)"
            >
              {{ t(`preferences.highlightModes.${mode}`) }}
            </SelectItem>
          </SelectContent>
        </Select>
      </div>
    </div>
  </section>
</template>

<script setup>
// fork：「斑马设置」——把 fork 自己加的开关集中到一张卡片里。
// 牛马检测器 / 无 CD 换英雄走通用 store；自动检测 / 悬浮按钮走实时决策的局内展示偏好。
import { computed, onMounted, reactive, ref } from 'vue'
import { Sparkles } from 'lucide-vue-next'
import { useI18n } from 'vue-i18n'
import { electronAPI, hasElectronAPI } from '../native/electron-api.ts'
import {
  AUGMENT_HIGHLIGHT_MODES,
  AUGMENT_HIGHLIGHT_MODE_STORE_KEY,
  DEFAULT_AUGMENT_HIGHLIGHT_MODE,
  isAugmentHighlightMode,
  normalizeAugmentHighlightMode,
} from '../../shared/augment-highlight.ts'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from './ui/select/index.js'

const { t } = useI18n()

const definitions = [
  { key: 'aramTeammateAnalysis', storeKey: 'aram.teammateAnalysis', defaultValue: true,
    titleKey: 'preferences.teammateAnalysisTitle', descriptionKey: 'preferences.teammateAnalysisDescription' },
  { key: 'aramBenchNoCooldown', storeKey: 'aram.benchNoCooldown', defaultValue: false,
    titleKey: 'preferences.benchNoCooldownTitle', descriptionKey: 'preferences.benchNoCooldownDescription' },
  { key: 'localEngine', inGamePref: 'localEngine', defaultValue: false,
    titleKey: 'banmaSettings.localEngineTitle', descriptionKey: 'banmaSettings.localEngineDescription' },
  { key: 'shareMatchData', storeKey: 'banma.shareMatchData', defaultValue: true,
    titleKey: 'banmaSettings.shareMatchDataTitle', descriptionKey: 'banmaSettings.shareMatchDataDescription' },
  { key: 'inGameButton', inGamePref: 'inGameButton', defaultValue: true,
    titleKey: 'banmaSettings.floatButtonTitle', descriptionKey: 'banmaSettings.floatButtonDescription' },
  { key: 'autoAnalyze', inGamePref: 'autoAnalyze', defaultValue: false,
    titleKey: 'banmaSettings.autoAnalyzeTitle', descriptionKey: 'banmaSettings.autoAnalyzeDescription' },
  { key: 'deathPopup', inGamePref: 'deathPopup', defaultValue: false,
    titleKey: 'banmaSettings.autoDetectTitle', descriptionKey: 'banmaSettings.autoDetectDescription' },
]

const switchItems = computed(() => definitions.map(item => ({
  ...item,
  title: t(item.titleKey),
  description: t(item.descriptionKey),
})))
const values = reactive(Object.fromEntries(definitions.map(item => [item.key, item.defaultValue])))
const savingKey = ref('')

const hasInGamePrefsApi = () => typeof window.electronAPI?.liveAdvisor?.getInGamePrefs === 'function'

async function load() {
  if (!hasElectronAPI()) return
  for (const item of definitions.filter(entry => entry.storeKey)) {
    try {
      const stored = await electronAPI.store.get(item.storeKey)
      values[item.key] = stored == null ? item.defaultValue : Boolean(stored)
    } catch (error) {
      console.warn('读取斑马设置失败:', item.storeKey, error)
    }
  }
  if (hasInGamePrefsApi()) {
    try {
      Object.assign(values, await electronAPI.liveAdvisor.getInGamePrefs())
    } catch (error) {
      console.warn('读取实时决策局内偏好失败:', error)
    }
  }
}

async function toggle(item) {
  const next = !values[item.key]
  if (!hasElectronAPI()) {
    values[item.key] = next
    return
  }
  savingKey.value = item.key
  try {
    if (item.inGamePref) {
      Object.assign(values, await electronAPI.liveAdvisor.setInGamePrefs({ [item.inGamePref]: next }))
    } else {
      await electronAPI.store.set(item.storeKey, next)
      values[item.key] = next
    }
  } catch (error) {
    console.warn('保存斑马设置失败:', item.key, error)
  } finally {
    savingKey.value = ''
  }
}

const highlightMode = ref(DEFAULT_AUGMENT_HIGHLIGHT_MODE)
const highlightModeSaving = ref(false)

async function loadHighlightMode() {
  if (!hasElectronAPI()) return
  try {
    highlightMode.value = normalizeAugmentHighlightMode(await electronAPI.store.get(AUGMENT_HIGHLIGHT_MODE_STORE_KEY))
  } catch (error) {
    console.warn('读取高亮计算方式失败:', error)
  }
}

async function changeHighlightMode(mode) {
  if (!isAugmentHighlightMode(mode) || mode === highlightMode.value) return
  const previous = highlightMode.value
  highlightMode.value = mode
  if (!hasElectronAPI()) return
  highlightModeSaving.value = true
  try {
    await electronAPI.store.set(AUGMENT_HIGHLIGHT_MODE_STORE_KEY, mode)
  } catch (error) {
    highlightMode.value = previous
    console.warn('保存高亮计算方式失败:', error)
  } finally {
    highlightModeSaving.value = false
  }
}

onMounted(() => {
  load()
  loadHighlightMode()
})
</script>

<style scoped>
.highlight-mode-trigger {
  width: 128px;
  height: 32px;
  flex: 0 0 auto;
  padding: 0 10px;
  border-radius: 4px;
  color: var(--lol-ivory);
  background: rgba(7, 18, 27, 0.78) !important;
  border-color: rgba(226, 192, 143, 0.22) !important;
}
</style>
