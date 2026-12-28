import * as pdfjsLib from "pdfjs-dist";
import workerSrc from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import type { PDFDocumentProxy } from "pdfjs-dist";

pdfjsLib.GlobalWorkerOptions.workerSrc = workerSrc;

export { pdfjsLib };
export type { PDFDocumentProxy };

export function loadPdfDocument(url: string): Promise<PDFDocumentProxy> {
  const task = pdfjsLib.getDocument({
    url,
    cMapUrl: "/pdfjs/cmaps/",
    cMapPacked: true,
    standardFontDataUrl: "/pdfjs/standard_fonts/",
    // 本地验证环境：按需加载整份 PDF，不做范围请求
    disableRange: true,
    disableStream: true,
  });
  return task.promise;
}
