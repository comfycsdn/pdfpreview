# PDF Annotator (Vue 3 + pdf.js + Canvas)

## Run

```bash
npm install
npm run dev
```

## Features (v1)

- Multi-page PDF rendering via `pdfjs-dist`
- Per-page ink canvas overlay
- Pen: round/square cap, color, size; point-chunk incremental drawing (rAF throttled)
- Eraser: realtime pixel erase + end-of-stroke geometry cut (splits strokes)
- Two input modes:
  - `internal`: component captures Pointer Events
  - `external`: host feeds device-pixel points via `beginInput/appendInput/endInput`

Main component: `src/components/PdfAnnotator.vue`
