type Rect = Electron.Rectangle

export function minimumWindow(area: Pick<Rect, 'width' | 'height'>) {
  return {
    minWidth: Math.min(620, area.width),
    minHeight: Math.min(540, area.height)
  }
}

export function fitWindow(bounds: Rect, area: Rect): Rect {
  const { minWidth, minHeight } = minimumWindow(area)
  const width = Math.min(area.width, Math.max(minWidth, bounds.width))
  const height = Math.min(area.height, Math.max(minHeight, bounds.height))
  return {
    x: Math.max(area.x, Math.min(bounds.x, area.x + area.width - width)),
    y: Math.max(area.y, Math.min(bounds.y, area.y + area.height - height)),
    width,
    height
  }
}
