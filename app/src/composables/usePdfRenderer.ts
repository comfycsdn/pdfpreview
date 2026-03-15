import * as pdfjsLib from 'pdfjs-dist'
import workerSrc from 'pdfjs-dist/build/pdf.worker.min.mjs?url'

pdfjsLib.GlobalWorkerOptions.workerSrc = workerSrc

export type PdfSource = File | Blob | string
export type PdfDocument = pdfjsLib.PDFDocumentProxy
export type PdfPage = pdfjsLib.PDFPageProxy
export type PdfViewport = pdfjsLib.PageViewport

export async function loadPdfDocument(source: PdfSource): Promise<PdfDocument> {
  if (typeof source === 'string') {
    return pdfjsLib.getDocument({ url: source }).promise
  }
  return pdfjsLib.getDocument({ data: await source.arrayBuffer() }).promise
}

export async function renderPdfPageToCanvas(args: {
  page: PdfPage
  canvas: HTMLCanvasElement
  viewport: PdfViewport
  dpr: number
}): Promise<void> {
  const { page, canvas, viewport, dpr } = args
  const ctx = canvas.getContext('2d')
  if (!ctx) return

  const cssWidth = viewport.width
  const cssHeight = viewport.height
  const deviceWidth = Math.max(1, Math.round(cssWidth * dpr))
  const deviceHeight = Math.max(1, Math.round(cssHeight * dpr))

  canvas.width = deviceWidth
  canvas.height = deviceHeight
  canvas.style.width = `${cssWidth}px`
  canvas.style.height = `${cssHeight}px`

  const transform = dpr === 1 ? undefined : [dpr, 0, 0, dpr, 0, 0]

  const renderTask = page.render({
    canvas,
    viewport,
    transform,
    intent: 'display',
  })

  await renderTask.promise
}
