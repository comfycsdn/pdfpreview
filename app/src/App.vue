<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import PdfAnnotator from './components/PdfAnnotator.vue'
import type { BrushShape, InputMode, PointDevPx, StrokeData, ToolMode } from './types'

type PdfAnnotatorApi = {
  loadPdf: (source: File | Blob | string) => Promise<void>
  setInputMode: (mode: InputMode) => void
  setBrushShape: (shape: BrushShape) => void
  setToolMode: (mode: ToolMode) => void
  clearAllStrokes: () => void
  setBrushColor: (color: string) => void
  setBrushSize: (sizeCssPx: number) => void
  setEraserSize: (sizeCssPx: number) => void
  beginInput: (p: PointDevPx) => void
  appendInput: (points: PointDevPx[]) => void
  endInput: () => void
  getStrokes: () => StrokeData[]
}

const annotatorRef = ref<any>(null)
const overlayEl = ref<HTMLDivElement | null>(null)

function api(): PdfAnnotatorApi | null {
  return (annotatorRef.value as PdfAnnotatorApi | null) ?? null
}

const inputMode = ref<InputMode>('internal')
const toolMode = ref<ToolMode>('pen')
const brushShape = ref<BrushShape>('round')
const brushColor = ref('#ff2d55')
const brushSizeCssPx = ref(2)
const eraserSizeCssPx = ref(18)

const pdfUrl = ref('')
const lastLoadError = ref<string | null>(null)
const strokeCount = ref(0)

const isExternal = computed(() => inputMode.value === 'external')

async function loadFromUrl() {
  const url = pdfUrl.value.trim()
  if (!url) return
  lastLoadError.value = null
  try {
    await api()?.loadPdf(url)
  } catch (e) {
    lastLoadError.value = e instanceof Error ? e.message : String(e)
  }
}

async function onPickFile(e: Event) {
  const input = e.target as HTMLInputElement
  const file = input.files?.[0]
  if (!file) return
  lastLoadError.value = null
  try {
    await api()?.loadPdf(file)
  } catch (err) {
    lastLoadError.value = err instanceof Error ? err.message : String(err)
  } finally {
    // Allow picking the same file again.
    input.value = ''
  }
}

function refreshStrokeCount() {
  strokeCount.value = api()?.getStrokes().length ?? 0
}

function syncSettings() {
  const a = api()
  if (!a) return
  a.setToolMode(toolMode.value)
  a.setBrushShape(brushShape.value)
  a.setBrushColor(brushColor.value)
  a.setBrushSize(brushSizeCssPx.value)
  a.setEraserSize(eraserSizeCssPx.value)
}

watch(annotatorRef, () => syncSettings(), { immediate: true })
watch(toolMode, () => syncSettings())
watch(brushShape, () => syncSettings())
watch(brushColor, () => syncSettings())
watch(brushSizeCssPx, () => syncSettings())
watch(eraserSizeCssPx, () => syncSettings())

// External input overlay: capture pointer events and feed the component via begin/append/end.
const overlayPointerId = ref<number | null>(null)
const overlayPending = ref<PointDevPx[]>([])
let overlayRaf: number | null = null

function dpr(): number {
  return window.devicePixelRatio || 1
}

function overlayPointDevPx(e: PointerEvent): PointDevPx | null {
  const el = overlayEl.value
  if (!el) return null
  const rect = el.getBoundingClientRect()
  const xCss = e.clientX - rect.left
  const yCss = e.clientY - rect.top
  return { x: xCss * dpr(), y: yCss * dpr(), t: e.timeStamp }
}

function scheduleOverlayFlush() {
  if (overlayRaf != null) return
  overlayRaf = window.requestAnimationFrame(() => {
    overlayRaf = null
    const batch = overlayPending.value
    if (batch.length === 0) return
    overlayPending.value = []
    api()?.appendInput(batch)
  })
}

function onOverlayPointerDown(e: PointerEvent) {
  if (!isExternal.value) return
  if (e.button !== 0) return
  const p = overlayPointDevPx(e)
  if (!p) return

  // End any previous session defensively.
  api()?.endInput()

  overlayPointerId.value = e.pointerId
  overlayPending.value = []
  overlayEl.value?.setPointerCapture(e.pointerId)
  api()?.beginInput(p)
  e.preventDefault()
}

function onOverlayPointerMove(e: PointerEvent) {
  if (!isExternal.value) return
  if (overlayPointerId.value !== e.pointerId) return
  const p = overlayPointDevPx(e)
  if (!p) return
  overlayPending.value.push(p)
  scheduleOverlayFlush()
  e.preventDefault()
}

function onOverlayPointerUp(e: PointerEvent) {
  if (!isExternal.value) return
  if (overlayPointerId.value !== e.pointerId) return
  if (overlayRaf != null) {
    window.cancelAnimationFrame(overlayRaf)
    overlayRaf = null
  }
  if (overlayPending.value.length > 0) {
    api()?.appendInput(overlayPending.value)
    overlayPending.value = []
  }
  overlayPointerId.value = null
  api()?.endInput()
  refreshStrokeCount()
  e.preventDefault()
}

function onOverlayPointerCancel(e: PointerEvent) {
  if (!isExternal.value) return
  if (overlayPointerId.value !== e.pointerId) return
  overlayPointerId.value = null
  overlayPending.value = []
  api()?.endInput()
  e.preventDefault()
}

onBeforeUnmount(() => {
  if (overlayRaf != null) window.cancelAnimationFrame(overlayRaf)
})
</script>

<template>
  <div class="app">
    <header class="topbar">
      <div class="brand">
        <div class="title">PDF Annotator</div>
        <div class="subtitle">pdf.js + Canvas (pen, eraser, external input)</div>
      </div>

      <div class="load">
        <label class="file">
          <input type="file" accept="application/pdf" @change="onPickFile" />
          <span>Load PDF</span>
        </label>

        <input v-model="pdfUrl" class="url" placeholder="https://example.com/file.pdf" />
        <button class="btn" @click="loadFromUrl">Load URL</button>
      </div>
    </header>

    <div class="body">
      <aside class="panel">
        <div class="row">
          <div class="label">Input</div>
          <select v-model="inputMode" class="select">
            <option value="internal">internal</option>
            <option value="external">external</option>
          </select>
        </div>

        <div class="row">
          <div class="label">Tool</div>
          <div class="seg">
            <button class="segbtn" :class="{ on: toolMode === 'pen' }" @click="toolMode = 'pen'">Pen</button>
            <button class="segbtn" :class="{ on: toolMode === 'eraser' }" @click="toolMode = 'eraser'">Eraser</button>
          </div>
        </div>

        <div class="row">
          <div class="label">Shape</div>
          <div class="seg">
            <button class="segbtn" :class="{ on: brushShape === 'round' }" @click="brushShape = 'round'">Round</button>
            <button class="segbtn" :class="{ on: brushShape === 'square' }" @click="brushShape = 'square'">Square</button>
          </div>
        </div>

        <div class="row">
          <div class="label">Color</div>
          <input v-model="brushColor" type="color" class="color" />
        </div>

        <div class="row">
          <div class="label">Pen Size</div>
          <input v-model.number="brushSizeCssPx" type="range" min="0.5" max="16" step="0.5" class="range" />
          <div class="val">{{ brushSizeCssPx.toFixed(1) }}px</div>
        </div>

        <div class="row">
          <div class="label">Eraser</div>
          <input v-model.number="eraserSizeCssPx" type="range" min="4" max="64" step="1" class="range" />
          <div class="val">{{ eraserSizeCssPx.toFixed(0) }}px</div>
        </div>

        <div class="row actions">
          <button class="btn ghost" @click="api()?.clearAllStrokes(); refreshStrokeCount()">Clear</button>
          <button class="btn ghost" @click="refreshStrokeCount">Refresh Count</button>
        </div>

        <div class="hint" v-if="isExternal">
          External mode demo: draw on the viewer. The overlay captures pointer events and calls `beginInput/appendInput/endInput`.
        </div>

        <div class="stats">Strokes: {{ strokeCount }}</div>
        <div v-if="lastLoadError" class="err">Load error: {{ lastLoadError }}</div>
      </aside>

      <main class="viewer">
        <div class="viewerShell">
          <PdfAnnotator ref="annotatorRef" v-model:inputMode="inputMode" class="annotator" />
          <div
            v-if="isExternal"
            ref="overlayEl"
            class="externalOverlay"
            @pointerdown="onOverlayPointerDown"
            @pointermove="onOverlayPointerMove"
            @pointerup="onOverlayPointerUp"
            @pointercancel="onOverlayPointerCancel"
          ></div>
        </div>
      </main>
    </div>
  </div>
</template>

<style scoped>
.app {
  min-height: 100vh;
  display: grid;
  grid-template-rows: auto 1fr;
  background: radial-gradient(1200px 800px at 15% 0%, rgba(34, 211, 238, 0.12), transparent 55%),
    radial-gradient(900px 700px at 85% 15%, rgba(244, 114, 182, 0.12), transparent 55%),
    linear-gradient(180deg, rgba(0, 0, 0, 0.03), transparent 30%);
}

.topbar {
  position: sticky;
  top: 0;
  z-index: 20;
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 16px;
  padding: 14px 18px;
  border-bottom: 1px solid rgba(0, 0, 0, 0.08);
  backdrop-filter: blur(10px);
  background: rgba(255, 255, 255, 0.78);
}

.brand .title {
  font-size: 14px;
  font-weight: 700;
  letter-spacing: 0.2px;
}

.brand .subtitle {
  font-size: 12px;
  opacity: 0.7;
}

.load {
  display: flex;
  gap: 10px;
  align-items: center;
  min-width: 520px;
}

.file {
  position: relative;
  overflow: hidden;
  border-radius: 10px;
  border: 1px solid rgba(0, 0, 0, 0.12);
  background: rgba(0, 0, 0, 0.04);
  padding: 8px 10px;
  font-size: 12px;
  cursor: pointer;
  user-select: none;
}

.file input {
  position: absolute;
  inset: 0;
  opacity: 0;
  cursor: pointer;
}

.url {
  flex: 1;
  min-width: 280px;
  padding: 8px 10px;
  border-radius: 10px;
  border: 1px solid rgba(0, 0, 0, 0.12);
  background: rgba(255, 255, 255, 0.9);
  font-size: 12px;
}

.btn {
  padding: 8px 10px;
  border-radius: 10px;
  border: 1px solid rgba(0, 0, 0, 0.12);
  background: rgba(0, 0, 0, 0.86);
  color: white;
  font-size: 12px;
  cursor: pointer;
}

.btn.ghost {
  background: rgba(255, 255, 255, 0.85);
  color: rgba(0, 0, 0, 0.78);
}

.body {
  display: grid;
  grid-template-columns: 280px 1fr;
  gap: 14px;
  padding: 14px;
  align-items: stretch;
}

.panel {
  border-radius: 14px;
  border: 1px solid rgba(0, 0, 0, 0.12);
  background: rgba(255, 255, 255, 0.72);
  backdrop-filter: blur(10px);
  padding: 12px;
  display: grid;
  gap: 12px;
  align-content: start;
}

.row {
  display: grid;
  grid-template-columns: 70px 1fr auto;
  gap: 10px;
  align-items: center;
}

.row.actions {
  grid-template-columns: 1fr 1fr;
}

.label {
  font-size: 12px;
  opacity: 0.7;
}

.select {
  grid-column: 2 / 4;
  padding: 8px 10px;
  border-radius: 10px;
  border: 1px solid rgba(0, 0, 0, 0.12);
  background: rgba(255, 255, 255, 0.9);
  font-size: 12px;
}

.seg {
  grid-column: 2 / 4;
  display: grid;
  grid-template-columns: 1fr 1fr;
  border-radius: 12px;
  border: 1px solid rgba(0, 0, 0, 0.12);
  overflow: hidden;
}

.segbtn {
  padding: 8px 10px;
  font-size: 12px;
  cursor: pointer;
  background: rgba(255, 255, 255, 0.7);
  border: 0;
}

.segbtn.on {
  background: rgba(0, 0, 0, 0.88);
  color: white;
}

.color {
  grid-column: 2 / 4;
  width: 100%;
  height: 34px;
  padding: 0;
  border: 1px solid rgba(0, 0, 0, 0.12);
  border-radius: 10px;
  background: rgba(255, 255, 255, 0.9);
}

.range {
  width: 100%;
}

.val {
  font-size: 12px;
  opacity: 0.75;
  width: 62px;
  text-align: right;
}

.hint {
  font-size: 12px;
  opacity: 0.7;
  line-height: 1.35;
  padding: 10px;
  border-radius: 12px;
  background: rgba(0, 0, 0, 0.04);
}

.stats {
  font-size: 12px;
  opacity: 0.8;
}

.err {
  font-size: 12px;
  color: rgba(239, 68, 68, 0.95);
  line-height: 1.35;
}

.viewer {
  min-height: 0;
}

.viewerShell {
  position: relative;
  height: calc(100vh - 86px - 28px);
}

.annotator {
  height: 100%;
}

.externalOverlay {
  position: absolute;
  inset: 0;
  touch-action: none;
  cursor: crosshair;
}

@media (max-width: 980px) {
  .body {
    grid-template-columns: 1fr;
  }

  .load {
    min-width: unset;
  }

  .viewerShell {
    height: 70vh;
  }
}
</style>
