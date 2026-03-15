<script setup lang="ts">
import { nextTick, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import type { BrushShape, InputMode, PointCssPx, PointDevPx, StrokeData, ToolMode } from '../types'
import { bboxFromPointsCssPx, clampPointToRectCssPx, distSq, eraseStrokesOnPage } from '../composables/useDrawingLayer'
import { loadPdfDocument, renderPdfPageToCanvas, type PdfDocument, type PdfPage, type PdfViewport } from '../composables/usePdfRenderer'

type PageVm = {
  pageIndex: number
  widthCss: number
  heightCss: number
  wrapperEl: HTMLDivElement | null
  pdfCanvas: HTMLCanvasElement | null
  inkCanvas: HTMLCanvasElement | null
  inkCtx: CanvasRenderingContext2D | null
  strokes: StrokeData[]
}

type ExternalMapping = {
  viewerRect: DOMRect
  pageRect: DOMRect
}

type ActiveSession = {
  source: 'internal' | 'external'
  mode: ToolMode
  pageIndex: number
  pointerId?: number
  mapping?: ExternalMapping
  strokeId?: string
  lastRenderedIndex: number
  eraserPath?: PointCssPx[]
  dabbed?: boolean
  pending?: PointCssPx[]
}

const props = withDefaults(defineProps<{ inputMode?: InputMode }>(), { inputMode: 'internal' })
const emit = defineEmits<{ (e: 'update:inputMode', v: InputMode): void }>()

const viewerEl = ref<HTMLDivElement | null>(null)
const pages = ref<PageVm[]>([])
const isLoading = ref(false)
const errorMessage = ref<string | null>(null)

const inputMode = ref<InputMode>(props.inputMode)
watch(
  () => props.inputMode,
  (v) => {
    inputMode.value = v
  },
)

const toolMode = ref<ToolMode>('pen')
const brushShape = ref<BrushShape>('round')
const brushColor = ref('#ff2d55')
const brushSizeCssPx = ref(2)
const eraserSizeCssPx = ref(18)

let pdfDoc: PdfDocument | null = null
let loadSeq = 0
let rafHandle: number | null = null
let idSeq = 0

const active = shallowRef<ActiveSession | null>(null)

function dpr(): number {
  return window.devicePixelRatio || 1
}

function createId(): string {
  idSeq += 1
  return `s_${Date.now().toString(36)}_${idSeq.toString(36)}`
}

function getPageVm(pageIndex: number): PageVm | null {
  return pages.value[pageIndex] ?? null
}

function setPageWrapper(pageIndex: number, el: HTMLDivElement | null) {
  const p = getPageVm(pageIndex)
  if (!p) return
  p.wrapperEl = el
}

function setPdfCanvas(pageIndex: number, el: HTMLCanvasElement | null) {
  const p = getPageVm(pageIndex)
  if (!p) return
  p.pdfCanvas = el
}

function setInkCanvas(pageIndex: number, el: HTMLCanvasElement | null) {
  const p = getPageVm(pageIndex)
  if (!p) return
  p.inkCanvas = el
  p.inkCtx = el ? el.getContext('2d') : null
}

function configureInkCanvasSize(page: PageVm) {
  if (!page.inkCanvas || !page.inkCtx) return
  const scale = dpr()
  page.inkCanvas.width = Math.max(1, Math.round(page.widthCss * scale))
  page.inkCanvas.height = Math.max(1, Math.round(page.heightCss * scale))
  page.inkCtx.setTransform(scale, 0, 0, scale, 0, 0)
}

function clearInkCanvas(page: PageVm) {
  if (!page.inkCtx) return
  const scale = dpr()
  page.inkCtx.setTransform(scale, 0, 0, scale, 0, 0)
  page.inkCtx.globalCompositeOperation = 'source-over'
  page.inkCtx.clearRect(0, 0, page.widthCss, page.heightCss)
}

function applyStrokeStyle(ctx: CanvasRenderingContext2D, stroke: StrokeData) {
  ctx.globalCompositeOperation = 'source-over'
  ctx.strokeStyle = stroke.color
  ctx.lineWidth = stroke.sizeCssPx
  ctx.lineCap = stroke.shape
  ctx.lineJoin = 'round'
}

function drawDab(ctx: CanvasRenderingContext2D, shape: BrushShape, color: string, sizeCss: number, p: PointCssPx) {
  ctx.globalCompositeOperation = 'source-over'
  ctx.fillStyle = color
  const r = sizeCss / 2
  if (shape === 'round') {
    ctx.beginPath()
    ctx.arc(p.x, p.y, r, 0, Math.PI * 2)
    ctx.fill()
    return
  }
  const side = sizeCss
  ctx.fillRect(p.x - side / 2, p.y - side / 2, side, side)
}

function drawStrokeFull(ctx: CanvasRenderingContext2D, stroke: StrokeData) {
  const pts = stroke.points
  if (pts.length === 0) return
  if (pts.length === 1) {
    drawDab(ctx, stroke.shape, stroke.color, stroke.sizeCssPx, pts[0]!)
    return
  }

  applyStrokeStyle(ctx, stroke)
  ctx.beginPath()
  ctx.moveTo(pts[0]!.x, pts[0]!.y)
  for (let i = 1; i < pts.length; i++) {
    const p = pts[i]!
    ctx.lineTo(p.x, p.y)
  }
  ctx.stroke()
}

function redrawPageInk(pageIndex: number) {
  const page = getPageVm(pageIndex)
  if (!page || !page.inkCtx) return
  configureInkCanvasSize(page)
  clearInkCanvas(page)
  for (const s of page.strokes) drawStrokeFull(page.inkCtx, s)
}

function scheduleFlush() {
  if (rafHandle != null) return
  rafHandle = window.requestAnimationFrame(() => {
    rafHandle = null
    flushActive()
  })
}

function flushActive() {
  const session = active.value
  if (!session) return

  const page = getPageVm(session.pageIndex)
  if (!page || !page.inkCtx) return

  const ctx = page.inkCtx
  const scale = dpr()
  ctx.setTransform(scale, 0, 0, scale, 0, 0)

  const pending = session.pending ?? []
  if (pending.length > 0) {
    session.pending = []
    if (session.mode === 'pen') {
      if (!session.strokeId) return
      const stroke = page.strokes.find((s) => s.id === session.strokeId)
      if (!stroke) return

      const minDistSq = 0.25 * 0.25
      let last = stroke.points[stroke.points.length - 1]!
      for (const raw of pending) {
        const p = clampPointToRectCssPx(raw, page.widthCss, page.heightCss)
        if (distSq(p, last) < minDistSq) continue
        stroke.points.push(p)
        last = p
        if (p.x < stroke.bbox.minX) stroke.bbox.minX = p.x
        if (p.y < stroke.bbox.minY) stroke.bbox.minY = p.y
        if (p.x > stroke.bbox.maxX) stroke.bbox.maxX = p.x
        if (p.y > stroke.bbox.maxY) stroke.bbox.maxY = p.y
      }
    } else {
      const path = session.eraserPath ?? []
      const minDistSq = 0.5 * 0.5
      let last = path[path.length - 1]
      for (const raw of pending) {
        const p = clampPointToRectCssPx(raw, page.widthCss, page.heightCss)
        if (last && distSq(p, last) < minDistSq) continue
        path.push(p)
        last = p
      }
      session.eraserPath = path
    }
  }

  if (session.mode === 'pen') {
    if (!session.strokeId) return
    const stroke = page.strokes.find((s) => s.id === session.strokeId)
    if (!stroke) return
    const pts = stroke.points
    if (pts.length < 2) return

    const fromIndex = Math.max(0, session.lastRenderedIndex)
    const toIndex = pts.length - 1
    if (toIndex <= fromIndex) return

    applyStrokeStyle(ctx, stroke)
    ctx.beginPath()
    ctx.moveTo(pts[fromIndex]!.x, pts[fromIndex]!.y)
    for (let i = fromIndex + 1; i <= toIndex; i++) ctx.lineTo(pts[i]!.x, pts[i]!.y)
    ctx.stroke()

    session.lastRenderedIndex = toIndex
    return
  }

  const path = session.eraserPath ?? []
  if (path.length === 0) return

  ctx.globalCompositeOperation = 'destination-out'
  ctx.strokeStyle = '#000'
  ctx.lineWidth = eraserSizeCssPx.value
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'

  if (!session.dabbed) {
    // Ensure a single tap erases a dot.
    ctx.beginPath()
    ctx.arc(path[0]!.x, path[0]!.y, eraserSizeCssPx.value / 2, 0, Math.PI * 2)
    ctx.fill()
    session.dabbed = true
  }

  if (path.length < 2) return

  const fromIndex = Math.max(0, session.lastRenderedIndex)
  const toIndex = path.length - 1
  if (toIndex <= fromIndex) return

  ctx.beginPath()
  ctx.moveTo(path[fromIndex]!.x, path[fromIndex]!.y)
  for (let i = fromIndex + 1; i <= toIndex; i++) ctx.lineTo(path[i]!.x, path[i]!.y)
  ctx.stroke()

  session.lastRenderedIndex = toIndex
}

function endActiveSession() {
  const session = active.value
  if (!session) return

  if (rafHandle != null) {
    window.cancelAnimationFrame(rafHandle)
    rafHandle = null
  }

  flushActive()

  if (session.mode === 'eraser') {
    const page = getPageVm(session.pageIndex)
    if (page) {
      const newStrokes = eraseStrokesOnPage({
        strokes: page.strokes,
        eraserPathCssPx: session.eraserPath ?? [],
        eraserSizeCssPx: eraserSizeCssPx.value,
        createId,
      })
      page.strokes = newStrokes
      // Re-render this page only (matches perf requirement).
      redrawPageInk(session.pageIndex)
    }
  }

  active.value = null
}

function beginStrokeOnPage(pageIndex: number, localCss: PointCssPx, source: ActiveSession['source'], pointerId?: number) {
  // Single active session at a time.
  if (active.value) endActiveSession()

  const page = getPageVm(pageIndex)
  if (!page) return
  const p = clampPointToRectCssPx(localCss, page.widthCss, page.heightCss)

  if (toolMode.value === 'pen') {
    const stroke: StrokeData = {
      id: createId(),
      pageIndex,
      shape: brushShape.value,
      color: brushColor.value,
      sizeCssPx: brushSizeCssPx.value,
      points: [p],
      bbox: bboxFromPointsCssPx([p]),
    }
    page.strokes.push(stroke)
    if (page.inkCtx) {
      // Draw a dab immediately so single-click leaves a mark.
      drawDab(page.inkCtx, stroke.shape, stroke.color, stroke.sizeCssPx, p)
    }
    active.value = {
      source,
      mode: 'pen',
      pageIndex,
      pointerId,
      strokeId: stroke.id,
      lastRenderedIndex: 0,
    }
    return
  }

  active.value = {
    source,
    mode: 'eraser',
    pageIndex,
    pointerId,
    lastRenderedIndex: 0,
    eraserPath: [p],
    dabbed: false,
  }
  scheduleFlush()
}

function queuePointsOnActivePage(points: PointCssPx[]) {
  const session = active.value
  if (!session) return
  if (!session.pending) session.pending = []
  session.pending.push(...points)
  scheduleFlush()
}

function localCssFromPointerEvent(e: PointerEvent, pageIndex: number): PointCssPx | null {
  const page = getPageVm(pageIndex)
  if (!page || !page.wrapperEl) return null
  const rect = page.wrapperEl.getBoundingClientRect()
  const x = e.clientX - rect.left
  const y = e.clientY - rect.top
  return clampPointToRectCssPx({ x, y, t: e.timeStamp }, page.widthCss, page.heightCss)
}

function localCssFromExternalDevPx(pDev: PointDevPx): { pageIndex: number; local: PointCssPx; mapping: ExternalMapping } | null {
  const viewer = viewerEl.value
  if (!viewer) return null
  const viewerRect = viewer.getBoundingClientRect()
  const xCss = pDev.x / dpr()
  const yCss = pDev.y / dpr()
  const clientX = viewerRect.left + xCss
  const clientY = viewerRect.top + yCss

  for (const page of pages.value) {
    if (!page.wrapperEl) continue
    const pageRect = page.wrapperEl.getBoundingClientRect()
    if (clientX < pageRect.left || clientX > pageRect.right || clientY < pageRect.top || clientY > pageRect.bottom) continue
    const local = clampPointToRectCssPx({ x: clientX - pageRect.left, y: clientY - pageRect.top, t: pDev.t }, page.widthCss, page.heightCss)
    return { pageIndex: page.pageIndex, local, mapping: { viewerRect, pageRect } }
  }

  return null
}

function externalDevPxToLocalCss(session: ActiveSession, pDev: PointDevPx): PointCssPx {
  const xCss = pDev.x / dpr()
  const yCss = pDev.y / dpr()
  const mapping = session.mapping
  if (!mapping) return { x: 0, y: 0, t: pDev.t }
  const clientX = mapping.viewerRect.left + xCss
  const clientY = mapping.viewerRect.top + yCss
  return { x: clientX - mapping.pageRect.left, y: clientY - mapping.pageRect.top, t: pDev.t }
}

function beginInput(p: PointDevPx) {
  const hit = localCssFromExternalDevPx(p)
  if (!hit) return
  beginStrokeOnPage(hit.pageIndex, hit.local, 'external')
  const session = active.value
  if (session) session.mapping = hit.mapping
}

function appendInput(points: PointDevPx[]) {
  const session = active.value
  if (!session || session.source !== 'external' || !session.mapping) return
  const page = getPageVm(session.pageIndex)
  if (!page) return
  const locals = points.map((p) => clampPointToRectCssPx(externalDevPxToLocalCss(session, p), page.widthCss, page.heightCss))
  queuePointsOnActivePage(locals)
}

function endInput() {
  endActiveSession()
}

function onInkPointerDown(e: PointerEvent, pageIndex: number) {
  if (inputMode.value !== 'internal') return
  if (e.button !== 0) return
  const canvas = e.currentTarget as HTMLCanvasElement
  canvas.setPointerCapture(e.pointerId)
  const local = localCssFromPointerEvent(e, pageIndex)
  if (!local) return
  beginStrokeOnPage(pageIndex, local, 'internal', e.pointerId)
}

function onInkPointerMove(e: PointerEvent, pageIndex: number) {
  if (inputMode.value !== 'internal') return
  const session = active.value
  if (!session || session.source !== 'internal') return
  if (session.pointerId !== e.pointerId) return
  if (session.pageIndex !== pageIndex) return
  const local = localCssFromPointerEvent(e, pageIndex)
  if (!local) return
  queuePointsOnActivePage([local])
}

function onInkPointerUp(e: PointerEvent, pageIndex: number) {
  if (inputMode.value !== 'internal') return
  const session = active.value
  if (!session || session.source !== 'internal') return
  if (session.pointerId !== e.pointerId) return
  if (session.pageIndex !== pageIndex) return
  endActiveSession()
}

function onInkPointerCancel(e: PointerEvent, pageIndex: number) {
  if (inputMode.value !== 'internal') return
  const session = active.value
  if (!session || session.source !== 'internal') return
  if (session.pointerId !== e.pointerId) return
  if (session.pageIndex !== pageIndex) return
  endActiveSession()
}

async function loadPdf(source: File | Blob | string) {
  const seq = (loadSeq += 1)
  isLoading.value = true
  errorMessage.value = null

  endActiveSession()
  pages.value = []

  try {
    if (pdfDoc) {
      try {
        await pdfDoc.destroy()
      } catch {
        // ignore
      }
    }

    const doc = await loadPdfDocument(source)
    if (seq !== loadSeq) return
    pdfDoc = doc

    const viewerWidthCss = Math.max(320, viewerEl.value?.clientWidth ?? 900)
    const padCss = 24
    const targetWidthCss = Math.max(320, viewerWidthCss - padCss * 2)

    const first = await doc.getPage(1)
    const firstViewport = first.getViewport({ scale: 1 })
    const scale = targetWidthCss / firstViewport.width

    const metas: Array<{ pageIndex: number; page: PdfPage; widthCss: number; heightCss: number; viewport: PdfViewport }> = []
    for (let i = 1; i <= doc.numPages; i++) {
      const page = await doc.getPage(i)
      const viewport = page.getViewport({ scale })
      metas.push({ pageIndex: i - 1, page, widthCss: viewport.width, heightCss: viewport.height, viewport })
    }

    pages.value = metas.map((m) => ({
      pageIndex: m.pageIndex,
      widthCss: m.widthCss,
      heightCss: m.heightCss,
      wrapperEl: null,
      pdfCanvas: null,
      inkCanvas: null,
      inkCtx: null,
      strokes: [],
    }))

    await nextTick()
    if (seq !== loadSeq) return

    const scaleDpr = dpr()

    for (const meta of metas) {
      if (seq !== loadSeq) return
      const vm = getPageVm(meta.pageIndex)
      if (!vm) continue

      if (vm.pdfCanvas) await renderPdfPageToCanvas({ page: meta.page, canvas: vm.pdfCanvas, viewport: meta.viewport, dpr: scaleDpr })
      configureInkCanvasSize(vm)
      clearInkCanvas(vm)
    }
  } catch (err) {
    errorMessage.value = err instanceof Error ? err.message : String(err)
  } finally {
    if (seq === loadSeq) isLoading.value = false
  }
}

function setInputMode(mode: InputMode) {
  if (inputMode.value === mode) return
  inputMode.value = mode
  emit('update:inputMode', mode)
  endActiveSession()
}

function setBrushShape(shape: BrushShape) {
  brushShape.value = shape
}

function setToolMode(mode: ToolMode) {
  if (toolMode.value === mode) return
  toolMode.value = mode
  endActiveSession()
}

function setBrushColor(color: string) {
  brushColor.value = color
}

function setBrushSize(sizeCssPx: number) {
  brushSizeCssPx.value = Math.max(0.5, sizeCssPx)
}

function setEraserSize(sizeCssPx: number) {
  eraserSizeCssPx.value = Math.max(2, sizeCssPx)
}

function clearAllStrokes() {
  endActiveSession()
  for (const p of pages.value) {
    p.strokes = []
    clearInkCanvas(p)
  }
}

function getStrokes(): StrokeData[] {
  const out: StrokeData[] = []
  for (const p of pages.value) {
    for (const s of p.strokes) {
      out.push({
        id: s.id,
        pageIndex: s.pageIndex,
        shape: s.shape,
        color: s.color,
        sizeCssPx: s.sizeCssPx,
        points: s.points.map((pt) => ({ x: pt.x, y: pt.y, t: pt.t })),
        bbox: { ...s.bbox },
      })
    }
  }
  return out
}

watch(inputMode, () => endActiveSession())

onBeforeUnmount(() => {
  endActiveSession()
  if (pdfDoc) {
    try {
      void pdfDoc.destroy()
    } catch {
      // ignore
    }
  }
})

defineExpose({
  loadPdf,
  setInputMode,
  setBrushShape,
  setToolMode,
  clearAllStrokes,
  setBrushColor,
  setBrushSize,
  setEraserSize,
  beginInput,
  appendInput,
  endInput,
  getStrokes,
})
</script>

<template>
  <div ref="viewerEl" class="annotator">
    <div class="status">
      <div v-if="isLoading" class="pill">Loading…</div>
      <div v-else-if="errorMessage" class="pill error">{{ errorMessage }}</div>
    </div>

    <div v-if="pages.length === 0 && !isLoading" class="placeholder">Load a PDF to start</div>

    <div
      v-for="p in pages"
      :key="p.pageIndex"
      class="page"
      :style="{ width: `${p.widthCss}px`, height: `${p.heightCss}px` }"
      :ref="(el) => setPageWrapper(p.pageIndex, el as HTMLDivElement | null)"
    >
      <canvas class="layer pdf" :ref="(el) => setPdfCanvas(p.pageIndex, el as HTMLCanvasElement | null)"></canvas>
      <canvas
        class="layer ink"
        :class="{ 'is-internal': inputMode === 'internal' }"
        :ref="(el) => setInkCanvas(p.pageIndex, el as HTMLCanvasElement | null)"
        @pointerdown="(e) => onInkPointerDown(e, p.pageIndex)"
        @pointermove="(e) => onInkPointerMove(e, p.pageIndex)"
        @pointerup="(e) => onInkPointerUp(e, p.pageIndex)"
        @pointercancel="(e) => onInkPointerCancel(e, p.pageIndex)"
      ></canvas>
    </div>
  </div>
</template>

<style scoped>
.annotator {
  position: relative;
  height: 100%;
  overflow: auto;
  background: radial-gradient(1200px 900px at 10% 0%, rgba(34, 211, 238, 0.08), transparent 55%),
    radial-gradient(900px 700px at 90% 10%, rgba(244, 114, 182, 0.08), transparent 55%), var(--bg, #fff);
  border: 1px solid var(--border, rgba(0, 0, 0, 0.12));
  border-radius: 12px;
}

.status {
  position: sticky;
  top: 10px;
  display: flex;
  justify-content: center;
  z-index: 10;
  pointer-events: none;
}

.pill {
  pointer-events: none;
  padding: 6px 10px;
  border-radius: 999px;
  font-size: 12px;
  line-height: 1;
  background: rgba(0, 0, 0, 0.06);
  color: rgba(0, 0, 0, 0.78);
  backdrop-filter: blur(8px);
}

.pill.error {
  background: rgba(239, 68, 68, 0.14);
  color: rgba(239, 68, 68, 0.95);
}

.placeholder {
  margin: 28px auto;
  width: fit-content;
  padding: 10px 12px;
  font-size: 13px;
  border-radius: 10px;
  background: rgba(0, 0, 0, 0.04);
}

.page {
  position: relative;
  margin: 18px auto;
  box-shadow: rgba(0, 0, 0, 0.12) 0 12px 28px -16px;
  background: #fff;
  border-radius: 10px;
  overflow: hidden;
}

.layer {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
}

.ink {
  pointer-events: none;
  touch-action: auto;
}

.ink.is-internal {
  pointer-events: auto;
  touch-action: none;
  cursor: crosshair;
}
</style>
