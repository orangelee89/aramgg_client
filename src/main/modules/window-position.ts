export interface WindowPosition {
  x: number
  y: number
}

export interface WindowSize {
  width: number
  height: number
}

export type WorkArea = WindowPosition & WindowSize

export function parseWindowPosition(value: unknown): WindowPosition | null {
  if (!value || typeof value !== 'object') {
    return null
  }

  const position = value as Partial<WindowPosition>
  if (
    typeof position.x !== 'number' ||
    typeof position.y !== 'number' ||
    !Number.isFinite(position.x) ||
    !Number.isFinite(position.y)
  ) {
    return null
  }

  return {
    x: Math.round(position.x),
    y: Math.round(position.y),
  }
}

export function fitWindowPositionToWorkArea(
  position: WindowPosition,
  size: WindowSize,
  workArea: WorkArea,
): WindowPosition {
  const maxX = workArea.x + Math.max(0, workArea.width - size.width)
  const maxY = workArea.y + Math.max(0, workArea.height - size.height)

  return {
    x: Math.min(Math.max(position.x, workArea.x), maxX),
    y: Math.min(Math.max(position.y, workArea.y), maxY),
  }
}

export function parseWindowBounds(value: unknown): WorkArea | null {
  const position = parseWindowPosition(value)
  const size = value as Partial<WindowSize> | null
  if (
    !position || !size ||
    typeof size.width !== 'number' ||
    typeof size.height !== 'number' ||
    !Number.isFinite(size.width) ||
    !Number.isFinite(size.height) ||
    size.width <= 0 ||
    size.height <= 0
  ) {
    return null
  }

  return { ...position, width: Math.round(size.width), height: Math.round(size.height) }
}

/** 把保存的窗口矩形收进工作区：尺寸夹在 [minSize, 工作区] 内，位置保证整窗可见。 */
export function fitWindowBoundsToWorkArea(
  bounds: WorkArea,
  minSize: WindowSize,
  workArea: WorkArea,
): WorkArea {
  const size = {
    width: Math.min(Math.max(bounds.width, minSize.width), workArea.width),
    height: Math.min(Math.max(bounds.height, minSize.height), workArea.height),
  }

  return { ...size, ...fitWindowPositionToWorkArea(bounds, size, workArea) }
}
