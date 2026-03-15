import type { BBoxCssPx, PointCssPx, StrokeData } from '../types'

function clamp01(t: number): number {
  if (t < 0) return 0
  if (t > 1) return 1
  return t
}

export function clampPointToRectCssPx(p: PointCssPx, wCss: number, hCss: number): PointCssPx {
  return {
    x: Math.min(Math.max(0, p.x), wCss),
    y: Math.min(Math.max(0, p.y), hCss),
    t: p.t,
  }
}

export function distSq(a: PointCssPx, b: PointCssPx): number {
  const dx = a.x - b.x
  const dy = a.y - b.y
  return dx * dx + dy * dy
}

export function bboxFromPointsCssPx(points: PointCssPx[]): BBoxCssPx {
  if (points.length === 0) return { minX: 0, minY: 0, maxX: 0, maxY: 0 }
  let minX = points[0]!.x
  let minY = points[0]!.y
  let maxX = points[0]!.x
  let maxY = points[0]!.y
  for (let i = 1; i < points.length; i++) {
    const p = points[i]!
    if (p.x < minX) minX = p.x
    if (p.y < minY) minY = p.y
    if (p.x > maxX) maxX = p.x
    if (p.y > maxY) maxY = p.y
  }
  return { minX, minY, maxX, maxY }
}

export function bboxIntersectsCssPx(a: BBoxCssPx, b: BBoxCssPx): boolean {
  return !(a.maxX < b.minX || a.minX > b.maxX || a.maxY < b.minY || a.minY > b.maxY)
}

export function bboxExpandCssPx(b: BBoxCssPx, margin: number): BBoxCssPx {
  return {
    minX: b.minX - margin,
    minY: b.minY - margin,
    maxX: b.maxX + margin,
    maxY: b.maxY + margin,
  }
}

type Segment = { a: PointCssPx; b: PointCssPx }

function buildSegments(path: PointCssPx[]): Segment[] {
  if (path.length === 0) return []
  if (path.length === 1) return [{ a: path[0]!, b: path[0]! }]
  if (path.length < 2) return []
  const segs: Segment[] = []
  for (let i = 0; i < path.length - 1; i++) {
    segs.push({ a: path[i]!, b: path[i + 1]! })
  }
  return segs
}

function distSqPointToSegment(p: PointCssPx, a: PointCssPx, b: PointCssPx): number {
  const abx = b.x - a.x
  const aby = b.y - a.y
  const apx = p.x - a.x
  const apy = p.y - a.y
  const abLenSq = abx * abx + aby * aby
  if (abLenSq === 0) return apx * apx + apy * apy
  const t = clamp01((apx * abx + apy * aby) / abLenSq)
  const cx = a.x + abx * t
  const cy = a.y + aby * t
  const dx = p.x - cx
  const dy = p.y - cy
  return dx * dx + dy * dy
}

function distSqPointToPath(p: PointCssPx, segments: Segment[]): number {
  if (segments.length === 0) return Number.POSITIVE_INFINITY
  let min = Number.POSITIVE_INFINITY
  for (let i = 0; i < segments.length; i++) {
    const s = segments[i]!
    const d = distSqPointToSegment(p, s.a, s.b)
    if (d < min) min = d
  }
  return min
}

export function downsamplePathCssPx(points: PointCssPx[], minDistCssPx: number): PointCssPx[] {
  if (points.length <= 2) return points.slice()
  const out: PointCssPx[] = [points[0]!]
  const minDistSq = minDistCssPx * minDistCssPx
  for (let i = 1; i < points.length - 1; i++) {
    const p = points[i]!
    if (distSq(out[out.length - 1]!, p) >= minDistSq) out.push(p)
  }
  out.push(points[points.length - 1]!)
  return out
}

function interpolate(a: PointCssPx, b: PointCssPx, t: number): PointCssPx {
  return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t }
}

function densifyPathCssPx(points: PointCssPx[], maxStepCssPx: number): PointCssPx[] {
  if (points.length <= 2) return points.slice()
  const out: PointCssPx[] = []
  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i]!
    const b = points[i + 1]!
    out.push(a)
    const dx = b.x - a.x
    const dy = b.y - a.y
    const d = Math.hypot(dx, dy)
    if (d <= maxStepCssPx || maxStepCssPx <= 0) continue
    const steps = Math.ceil(d / maxStepCssPx)
    for (let s = 1; s < steps; s++) out.push(interpolate(a, b, s / steps))
  }
  out.push(points[points.length - 1]!)
  return out
}

function findBoundaryKeepPoint(
  a: PointCssPx,
  b: PointCssPx,
  isErased: (p: PointCssPx) => boolean,
  aErased: boolean,
  iterations = 10,
): PointCssPx {
  // Preconditions: isErased(a) === aErased && isErased(b) !== aErased
  let lo = 0
  let hi = 1
  for (let i = 0; i < iterations; i++) {
    const mid = (lo + hi) / 2
    const p = interpolate(a, b, mid)
    const erased = isErased(p)
    if (erased === aErased) lo = mid
    else hi = mid
  }
  // If a is erased, boundary keep point is at hi (first keep).
  // If a is keep, boundary keep point is at lo (last keep).
  const t = aErased ? hi : lo
  return interpolate(a, b, t)
}

function buildStrokeSegment(source: StrokeData, points: PointCssPx[], createId: () => string): StrokeData {
  const bbox = bboxFromPointsCssPx(points)
  return {
    id: createId(),
    pageIndex: source.pageIndex,
    shape: source.shape,
    color: source.color,
    sizeCssPx: source.sizeCssPx,
    points,
    bbox,
  }
}

function splitStrokeByEraser(
  stroke: StrokeData,
  eraserSegments: Segment[],
  thresholdCssPx: number,
  createId: () => string,
): StrokeData[] {
  const points = densifyPathCssPx(stroke.points, Math.max(0.75, thresholdCssPx / 2))
  if (points.length === 0) return []

  const thresholdSq = thresholdCssPx * thresholdCssPx
  const isErased = (p: PointCssPx) => distSqPointToPath(p, eraserSegments) <= thresholdSq

  if (points.length === 1) return isErased(points[0]!) ? [] : [stroke]

  const erasedFlags = new Array<boolean>(points.length)
  let anyErased = false
  let anyKept = false
  for (let i = 0; i < points.length; i++) {
    const erased = isErased(points[i]!)
    erasedFlags[i] = erased
    anyErased = anyErased || erased
    anyKept = anyKept || !erased
  }

  if (!anyErased) return [stroke]
  if (!anyKept) return []

  const parts: StrokeData[] = []
  let current: PointCssPx[] = []

  for (let i = 0; i < points.length; i++) {
    const p = points[i]!
    const erased = erasedFlags[i]!
    if (!erased) {
      if (current.length === 0 && i > 0 && erasedFlags[i - 1]!) {
        const prev = points[i - 1]!
        current.push(findBoundaryKeepPoint(prev, p, isErased, true))
      }
      current.push(p)
      continue
    }

    if (current.length === 0) continue

    if (i > 0 && !erasedFlags[i - 1]!) {
      const prev = points[i - 1]!
      current.push(findBoundaryKeepPoint(prev, p, isErased, false))
    }

    if (current.length >= 2) parts.push(buildStrokeSegment(stroke, current, createId))
    current = []
  }

  if (current.length >= 2) parts.push(buildStrokeSegment(stroke, current, createId))
  return parts
}

export function eraseStrokesOnPage(args: {
  strokes: StrokeData[]
  eraserPathCssPx: PointCssPx[]
  eraserSizeCssPx: number
  createId: () => string
}): StrokeData[] {
  const { strokes, eraserPathCssPx, eraserSizeCssPx, createId } = args
  if (strokes.length === 0) return []
  if (eraserPathCssPx.length === 0) return strokes.slice()

  const radiusCss = eraserSizeCssPx / 2
  const reducedPath = downsamplePathCssPx(eraserPathCssPx, Math.max(0.5, radiusCss / 3))
  const eraserBBox = bboxFromPointsCssPx(reducedPath)
  const eraserSegments = buildSegments(reducedPath)

  const out: StrokeData[] = []
  for (const stroke of strokes) {
    const threshold = radiusCss + stroke.sizeCssPx / 2
    const expandedStrokeBBox = bboxExpandCssPx(stroke.bbox, threshold)
    if (!bboxIntersectsCssPx(expandedStrokeBBox, eraserBBox)) {
      out.push(stroke)
      continue
    }

    const parts = splitStrokeByEraser(stroke, eraserSegments, threshold, createId)
    out.push(...parts)
  }

  return out
}
