// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'

const getTeammateAnalysis = vi.fn(async () => ({
  success: true,
  analysis: { status: 'ready', fetchCount: 20, players: [] },
}))

vi.mock('../../src/renderer/native/electron-api.ts', () => ({
  hasElectronAPI: () => true,
  electronAPI: {
    lcu: { getTeammateAnalysis },
    store: { get: vi.fn(async () => true) },
    events: { on: vi.fn(() => () => {}) },
  },
}))
vi.mock('vue-i18n', () => ({ useI18n: () => ({ t: (key: string) => key }) }))

const { default: TeammateStrengthPanel } = await import('../../src/renderer/components/TeammateStrengthPanel.vue')

describe('teammate strength panel', () => {
  it('queries when champ select starts after the panel was mounted', async () => {
    const wrapper = mount(TeammateStrengthPanel, { props: { active: false } })
    await flushPromises()
    expect(getTeammateAnalysis).not.toHaveBeenCalled()

    await wrapper.setProps({ active: true })
    await flushPromises()
    expect(getTeammateAnalysis).toHaveBeenCalledOnce()
    wrapper.unmount()
  })
})
