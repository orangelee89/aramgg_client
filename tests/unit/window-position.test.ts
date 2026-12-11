import { describe, expect, it } from 'vitest'
import {
  fitWindowBoundsToWorkArea,
  fitWindowPositionToWorkArea,
  parseWindowBounds,
  parseWindowPosition,
} from '../../src/main/modules/window-position.ts'

describe('window position persistence', () => {
  it('accepts finite saved coordinates and rejects invalid values', () => {
    expect(parseWindowPosition({ x: 123.4, y: -45.6 })).toEqual({ x: 123, y: -46 })
    expect(parseWindowPosition({ x: '123', y: 45 })).toBeNull()
    expect(parseWindowPosition({ x: Number.NaN, y: 45 })).toBeNull()
  })

  it('keeps a saved position visible when the display work area changes', () => {
    const workArea = { x: -1920, y: 0, width: 1920, height: 1040 }
    const size = { width: 360, height: 640 }

    expect(fitWindowPositionToWorkArea({ x: -2500, y: -100 }, size, workArea))
      .toEqual({ x: -1920, y: 0 })
    expect(fitWindowPositionToWorkArea({ x: 500, y: 900 }, size, workArea))
      .toEqual({ x: -360, y: 400 })
  })

  it('parses saved main window bounds and rejects missing or invalid sizes', () => {
    expect(parseWindowBounds({ x: 10.4, y: 20, width: 900.6, height: 700 }))
      .toEqual({ x: 10, y: 20, width: 901, height: 700 })
    expect(parseWindowBounds({ x: 10, y: 20 })).toBeNull()
    expect(parseWindowBounds({ x: 10, y: 20, width: 0, height: 700 })).toBeNull()
    expect(parseWindowBounds({ x: 10, y: 20, width: Number.NaN, height: 700 })).toBeNull()
    expect(parseWindowBounds(null)).toBeNull()
  })

  it('clamps saved bounds between the minimum size and the work area', () => {
    const workArea = { x: 0, y: 0, width: 1280, height: 680 }
    const minSize = { width: 380, height: 520 }

    expect(fitWindowBoundsToWorkArea({ x: 600, y: 300, width: 1600, height: 900 }, minSize, workArea))
      .toEqual({ x: 0, y: 0, width: 1280, height: 680 })
    expect(fitWindowBoundsToWorkArea({ x: 1200, y: -50, width: 200, height: 100 }, minSize, workArea))
      .toEqual({ x: 900, y: 0, width: 380, height: 520 })
    expect(fitWindowBoundsToWorkArea({ x: 100, y: 60, width: 900, height: 600 }, minSize, workArea))
      .toEqual({ x: 100, y: 60, width: 900, height: 600 })
  })
})
