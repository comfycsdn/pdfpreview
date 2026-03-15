export type BrushShape = 'round' | 'square'
export type ToolMode = 'pen' | 'eraser'
export type InputMode = 'external' | 'internal'

// Device-pixel coordinates, origin = component viewport top-left.
export type PointDevPx = { x: number; y: number; t?: number }

// CSS-pixel coordinates, typically local to a page wrapper.
export type PointCssPx = { x: number; y: number; t?: number }

export type BBoxCssPx = { minX: number; minY: number; maxX: number; maxY: number }

export type StrokeData = {
  id: string
  pageIndex: number
  shape: BrushShape
  color: string
  sizeCssPx: number
  points: PointCssPx[]
  bbox: BBoxCssPx
}

