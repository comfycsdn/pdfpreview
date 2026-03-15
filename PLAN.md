# PDF 批注组件 v1（支持外部输入 + 内部捕获）

## Summary
- `pdf.js` 负责 PDF 多页渲染；每页一个 `inkCanvas` 负责笔迹与板擦。
- 写画模式支持两种：
  - `external`：外部调用点集接口输入（设备像素，相对组件视口左上）。
  - `internal`：组件自己捕获鼠标/触控点位（Pointer Events），并转换为同样的点集接口流。
- v1 聚焦：笔迹绘制、笔形切换、板擦局部擦除切分、清空；离线持久化暂不做。

## Public API（`defineExpose`）
```ts
type BrushShape = 'round' | 'square'
type ToolMode = 'pen' | 'eraser'
type InputMode = 'external' | 'internal'

type PointDevPx = { x: number; y: number; t?: number } // 设备像素，原点=组件视口左上

loadPdf(source: File | Blob | string): Promise<void>

setInputMode(mode: InputMode): void          // 或者用 prop + v-model，两者择一实现
setBrushShape(shape: BrushShape): void
setToolMode(mode: ToolMode): void
clearAllStrokes(): void

setBrushColor(color: string): void
setBrushSize(sizeCssPx: number): void
setEraserSize(sizeCssPx: number): void

// 外部输入（external 模式使用；internal 模式下也可用）
beginInput(p: PointDevPx): void
appendInput(points: PointDevPx[]): void
endInput(): void

getStrokes(): StrokeData[]
```

## Component Props/Behavior
- `inputMode: 'external' | 'internal'`（默认 `internal`，便于开箱即画；需要纯外部驱动时设为 `external` 禁用监听）
- 单活跃会话：同一时刻只允许一条“输入会话”（笔或橡皮）；若 `begin` 时已有 active，会先 `end` 再开始新的（避免卡死状态）。

## Rendering（每页两层 Canvas）
- 每页 wrapper：底层 `pdfCanvas`（pdf.js 渲染一次）+ 顶层 `inkCanvas`（只画批注）。
- 4K 清晰与对齐：
  - `dpr = devicePixelRatio`
  - canvas 的 `width/height` 用设备像素，CSS `style.width/height` 用 CSS 像素
  - 内部存点用“页内 CSS 坐标”，绘制时乘 `dpr`，避免 dpr 变化导致数据失真

## Input Pipeline（两种输入统一到页内 CSS 点）
- 统一引擎入口：`beginStroke(pageIndex, localCssPoint) / appendStroke(localCssPoints) / endStroke()`
- external：
  - `beginInput`：把 `PointDevPx` 转为 `PointCss`（除以 dpr），命中页（仅 begin 做 hit-test），计算页内局部 CSS 坐标，建立 active
  - `appendInput`：复用 active 的 `pageIndex` 与页几何，批量转局部坐标；不再命中页（你认可的前提）
- internal：
  - 监听每页 `inkCanvas` 的 `pointerdown/move/up/cancel`
  - `pointerdown` 已知 pageIndex，直接算页内局部 CSS 坐标并 begin
  - `pointermove` 收集点，按 rAF 合批后 append（点集模式）
  - 使用 `setPointerCapture` 保证拖出 canvas 也能收到 up；页外点做 clamp 或丢弃（v1 固定选 clamp，防止边缘断裂）

## Pen（增量绘制，性能对齐 pdf.js）
- `append` 只画新增段（维护 `lastRenderedIndex`），不重绘历史。
- 用 `requestAnimationFrame` 合并高频 `append`，每帧最多绘制一次。
- 可选点采样：相邻点距离小于阈值则丢弃，降低点数与 GC。

## Eraser（局部擦除 + 切分）
- 实时反馈：在 `inkCanvas` 上用 `destination-out` 盖圆章（半径= `eraserSizeCssPx/2`），获得流畅手感。
- `endStroke` 落数据：用记录的擦除轨迹对该页 strokes 做几何裁剪切分：
  - `bbox` 快速过滤候选 stroke
  - 依据“点到擦除轨迹最小距离 <= 阈值”标记擦除区
  - 在 keep/erase 边界处二分插值找近似交点，切成多段新 stroke
  - 清空并重绘该页一次，保证画面与数据一致

## Test Plan（验收场景）
- 3 页 PDF 可加载（File/Blob/URL），每页 ink 层可写。
- internal 模式：鼠标连续写 5 秒无明显卡顿；切换 round/square 线帽可见。
- external 模式：用 demo 模拟外部点集 begin+多次 append+end，笔迹连续无错乱。
- 板擦：第 2 页画长曲线，擦中间，`end` 后变成两段且保留，且只重绘第 2 页 ink 层。
- `clearAllStrokes` 只清批注层，不影响 PDF。

## Assumptions / Defaults
- 外部输入点：设备像素，原点=组件可视区域左上；`begin` 时命中页，`append` 不跨页。
- v1 不做离线持久化与网络同步；数据导出接口仅用于调试/验收。
