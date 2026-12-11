import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  isPackaged: true,
  setFeedURL: vi.fn(),
  checkForUpdates: vi.fn(async () => ({ updateInfo: { version: '0.0.6' } })),
  loadDataApiConfig: vi.fn(),
}))

vi.mock('electron', () => ({
  app: { getVersion: () => '0.0.5', get isPackaged() { return mocks.isPackaged } },
  BrowserWindow: { getAllWindows: () => [] },
}))
vi.mock('electron-updater', () => {
  class CancellationToken { cancelled = false; cancel() { this.cancelled = true } }
  const autoUpdater = {
    on: vi.fn(), setFeedURL: mocks.setFeedURL, checkForUpdates: mocks.checkForUpdates,
    downloadUpdate: vi.fn(), quitAndInstall: vi.fn(),
  }
  return { default: { autoUpdater, CancellationToken } }
})
vi.mock('../../src/main/data-loader.ts', () => ({ loadDataApiConfig: mocks.loadDataApiConfig }))
vi.mock('../../src/main/modules/logger.ts', () => ({ default: { info: vi.fn(), warn: vi.fn(), debug: vi.fn(), error: vi.fn() } }))
vi.mock('../../src/main/modules/window-manager.ts', () => ({ allowMainWindowClose: vi.fn() }))

const service = await import('../../src/main/app-update-service.ts')
const { FORK_UPDATE_FEED_URL, FORK_RELEASES_URL } = await import('../../src/main/fork-info.ts')

describe('fork app update', () => {
  beforeEach(() => {
    mocks.isPackaged = true
    vi.clearAllMocks()
  })

  it('uses the fork GitHub release feed instead of the upstream config', async () => {
    service.initializeAppUpdateService({ isDev: false })
    const result = await service.checkForAppUpdate('manual')

    expect(mocks.loadDataApiConfig).not.toHaveBeenCalled()
    expect(mocks.setFeedURL).toHaveBeenCalledWith({ provider: 'generic', url: FORK_UPDATE_FEED_URL })
    expect(FORK_UPDATE_FEED_URL).toBe('https://github.com/orangelee89/aramgg_client/releases/latest/download')
    expect(mocks.checkForUpdates).toHaveBeenCalledOnce()
    expect(result.data.autoUpdateEnabled).toBe(true)
    expect(result.data.feedConfigured).toBe(true)
    expect(result.data.manualDownloadUrl).toBe(FORK_RELEASES_URL)
  })

  it('skips checking in an unpackaged dev run', async () => {
    mocks.isPackaged = false
    const result = await service.refreshAppUpdateConfig({ reason: 'startup' })
    expect(result.data.phase).toBe('disabled')
    expect(result.data.canCheck).toBe(false)
  })
})
