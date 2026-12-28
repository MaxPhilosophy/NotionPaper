import { useEffect, useMemo, useRef, useState, type CSSProperties, type MutableRefObject } from "react";
import { Loader2, StickyNote } from "lucide-react";
import { TextLayer, type RenderTask } from "pdfjs-dist";
import type { PDFDocumentProxy } from "../lib/pdf";
import { blockAtPoint, padRect, rectContains, rectStyle } from "../lib/geometry";
import type { Annotation, Manifest, NormalizedRect, WikiEntity } from "../types";

interface PdfPageProps {
  manifest: Manifest;
  pdfDoc: PDFDocumentProxy;
  pageNumber: number;
  pageW: number;
  pageH: number;
  dpr: number;
  paperMode: "dark" | "light";
  annotations: Annotation[];
  wikiEntities: WikiEntity[];
  focusActive: boolean;
  focusRects: NormalizedRect[] | null;
  focusedBlockId: string | null;
  chapterBlockIds: Set<string> | null;
  pulseAnnotationId: string | null;
  onFocusBlock: (blockId: string) => void;
  onExitFocus: () => void;
  onWikiClick: (entity: WikiEntity, anchor: DOMRect) => void;
  onAnnotationClick: (annotation: Annotation, anchor: DOMRect) => void;
  onTextMouseUp: (pageNumber: number, pageEl: HTMLElement) => void;
}

function FocusMask({ rects }: { rects: NormalizedRect[] }) {
  const holes = rects
    .map((r) => {
      const p = padRect(r, 0.007, 0.0035);
      const x0 = (p.x0 * 1000).toFixed(2);
      const y0 = (p.y0 * 1000).toFixed(2);
      const x1 = (p.x1 * 1000).toFixed(2);
      const y1 = (p.y1 * 1000).toFixed(2);
      return `M${x0} ${y0} H${x1} V${y1} H${x0} Z`;
    })
    .join(" ");
  return (
    <svg className="focus-mask" viewBox="0 0 1000 1000" preserveAspectRatio="none" aria-hidden="true">
      <path d={`M0 0 H1000 V1000 H0 Z ${holes}`} fillRule="evenodd" clipRule="evenodd" />
    </svg>
  );
}

function FigureRestore({
  baseCanvasRef,
  rect,
  renderTick,
  pageW,
  pageH,
  dpr,
}: {
  baseCanvasRef: MutableRefObject<HTMLCanvasElement | null>;
  rect: [number, number, number, number];
  renderTick: number;
  pageW: number;
  pageH: number;
  dpr: number;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const base = baseCanvasRef.current;
    const c = canvasRef.current;
    if (!base || !c || !base.width || renderTick === 0) return;
    const [x0, y0, x1, y1] = rect;
    const w = Math.max(1, Math.round((x1 - x0) * pageW * dpr));
    const h = Math.max(1, Math.round((y1 - y0) * pageH * dpr));
    c.width = w;
    c.height = h;
    const ctx = c.getContext("2d");
    if (!ctx) return;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    // 底图 canvas 的像素本身未被 CSS filter 改动，这里直接裁出原始真彩像素贴回
    ctx.drawImage(base, x0 * base.width, y0 * base.height, (x1 - x0) * base.width, (y1 - y0) * base.height, 0, 0, w, h);
    return () => {
      c.width = 0;
      c.height = 0;
    };
  }, [renderTick, baseCanvasRef, rect, pageW, pageH, dpr]);
  return (
    <div
      className="figure-restore"
      style={{ left: `${rect[0] * 100}%`, top: `${rect[1] * 100}%`, width: `${(rect[2] - rect[0]) * 100}%`, height: `${(rect[3] - rect[1]) * 100}%` }}
    >
      <canvas ref={canvasRef} />
    </div>
  );
}

export function PdfPage(props: PdfPageProps) {
  const {
    manifest,
    pdfDoc,
    pageNumber,
    pageW,
    pageH,
    dpr,
    paperMode,
    annotations,
    wikiEntities,
    focusActive,
    focusRects,
    focusedBlockId,
    chapterBlockIds,
    pulseAnnotationId,
    onFocusBlock,
    onExitFocus,
    onWikiClick,
    onAnnotationClick,
    onTextMouseUp,
  } = props;

  const pageMeta = manifest.pageMeta[pageNumber - 1];
  const pageRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const textLayerRef = useRef<HTMLDivElement>(null);
  const downRef = useRef<{ x: number; y: number } | null>(null);
  const [rendered, setRendered] = useState(false);
  const [renderTick, setRenderTick] = useState(0);

  const cssScale = pageW / pageMeta.widthPt;
  // 聚焦页判定必须限定到“本页确有聚焦矩形”，否则未聚焦页会被误标为聚焦页、压暗层不生效
  const pageFocusRects = useMemo(
    () => (focusActive && focusRects ? focusRects.filter((r) => r.page === pageNumber) : []),
    [focusActive, focusRects, pageNumber]
  );
  const isFocusPage = pageFocusRects.length > 0;
  const isDimPage = focusActive && !isFocusPage;

  // ----- PDF.js Canvas 渲染 + TextLayer -----
  useEffect(() => {
    let cancelled = false;
    let renderTask: RenderTask | null = null;
    let textLayer: TextLayer | null = null;
    const canvas = canvasRef.current;
    const tl = textLayerRef.current;
    if (!canvas || !tl) return;
    setRendered(false);

    (async () => {
      try {
        const page = await pdfDoc.getPage(pageNumber);
        if (cancelled) return;
        const scale = pageW / pageMeta.widthPt;
        const renderViewport = page.getViewport({ scale: scale * dpr });
        canvas.width = Math.max(1, Math.round(renderViewport.width));
        canvas.height = Math.max(1, Math.round(renderViewport.height));
        renderTask = page.render({ canvas, viewport: renderViewport, intent: "display" });
        await renderTask.promise;
        if (cancelled) return;

        tl.replaceChildren();
        tl.style.setProperty("--total-scale-factor", String(scale));
        const textViewport = page.getViewport({ scale });
        const textContent = await page.getTextContent();
        if (cancelled) return;
        textLayer = new TextLayer({ textContentSource: textContent, container: tl, viewport: textViewport });
        await textLayer.render();
        if (cancelled) return;
        setRendered(true);
        setRenderTick((t) => t + 1);
      } catch (err: any) {
        if (err?.name !== "RenderingCancelledException") {
          console.error(`[PdfPage] page ${pageNumber} render failed`, err);
        }
      }
    })();

    return () => {
      cancelled = true;
      try {
        renderTask?.cancel();
      } catch {
        /* */
      }
      try {
        textLayer?.cancel();
      } catch {
        /* */
      }
      if (canvas) {
        canvas.width = 0;
        canvas.height = 0;
      }
      if (tl) tl.replaceChildren();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pdfDoc, pageNumber, pageW, dpr]);

  // ----- 本页派生数据 -----
  const pageAnnotations = useMemo(() => annotations.filter((a) => a.rects.some((r) => r.page === pageNumber)), [annotations, pageNumber]);

  const figureBlocks = useMemo(
    () =>
      manifest.blockOrder
        .map((id) => manifest.blocks[id])
        .filter((b) => b && b.type === "figure" && b.page === pageNumber && b.imageRects && b.imageRects.length),
    [manifest, pageNumber]
  );

  const chapterMaskRects = useMemo(() => {
    if (!chapterBlockIds) return [] as NormalizedRect[];
    const out: NormalizedRect[] = [];
    for (const id of manifest.blockOrder) {
      if (chapterBlockIds.has(id)) continue;
      const b = manifest.blocks[id];
      if (!b) continue;
      for (const r of b.rects) if (r.page === pageNumber) out.push(r);
    }
    return out;
  }, [manifest, pageNumber, chapterBlockIds]);

  const pageWikis = useMemo(
    () =>
      wikiEntities.filter(
        (e) => e.rects.some((r) => r.page === pageNumber) && (!focusActive || e.blockId === focusedBlockId) && (!chapterBlockIds || chapterBlockIds.has(e.blockId))
      ),
    [wikiEntities, pageNumber, focusActive, focusedBlockId, chapterBlockIds]
  );

  // ----- 交互：先记录 pointerdown，用于区分“点击聚焦”与“拖拽划词” -----
  const handleMouseDown = (e: React.MouseEvent) => {
    if (e.button !== 0) return;
    if ((e.target as Element).closest(".np-hotspot, .ann-badge")) return;
    downRef.current = { x: e.clientX, y: e.clientY };
  };

  const handleMouseUp = (e: React.MouseEvent) => {
    if (e.button !== 0) return;
    if ((e.target as Element).closest(".np-hotspot, .ann-badge")) return;
    if (pageRef.current) onTextMouseUp(pageNumber, pageRef.current);
  };

  const handleClick = (e: React.MouseEvent) => {
    const target = e.target as Element;
    if (target.closest(".np-hotspot, .ann-badge")) return;
    const down = downRef.current;
    downRef.current = null;
    if (down && Math.hypot(e.clientX - down.x, e.clientY - down.y) > 5) return; // 拖拽划词，不触发聚焦
    const sel = window.getSelection();
    if (sel && !sel.isCollapsed && sel.toString().trim()) return; // 存在选区，不触发聚焦

    const pageEl = pageRef.current;
    if (!pageEl) return;
    const pr = pageEl.getBoundingClientRect();
    const nx = (e.clientX - pr.left) / pr.width;
    const ny = (e.clientY - pr.top) / pr.height;
    if (nx < 0 || nx > 1 || ny < 0 || ny > 1) return;

    if (focusActive) {
      const inside = (focusRects || []).some((r) => rectContains(padRect(r, 0.01, 0.008), nx, ny));
      if (!inside) onExitFocus();
      return;
    }
    const block = blockAtPoint(manifest, pageNumber, nx, ny);
    if (!block) return;
    if (chapterBlockIds && !chapterBlockIds.has(block.id)) return;
    onFocusBlock(block.id);
  };

  const pageStyle = {
    width: `${pageW}px`,
    height: `${pageH}px`,
    "--total-scale-factor": cssScale,
    "--scale-round-x": "1px",
    "--scale-round-y": "1px",
  } as CSSProperties;

  return (
    <div
      ref={pageRef}
      data-page={pageNumber}
      className={`pdf-page paper-${paperMode} ${isFocusPage ? "is-focus-page" : ""} ${isDimPage ? "is-dim-page" : ""} ${chapterBlockIds ? "in-chapter-mode" : ""}`}
      style={pageStyle}
      onMouseDown={handleMouseDown}
      onMouseUp={handleMouseUp}
      onClick={handleClick}
    >
      <canvas ref={canvasRef} className="layer-canvas" style={{ opacity: rendered ? 1 : 0 }} />

      {/* Layer 1.5：深色模式下的原始真彩插图（从底图像素裁剪贴回） */}
      {paperMode === "dark" &&
        rendered &&
        figureBlocks.map((b) =>
          (b.imageRects || []).map((rect, i) => (
            <FigureRestore key={`${b.id}-${i}`} baseCanvasRef={canvasRef} rect={rect} renderTick={renderTick} pageW={pageW} pageH={pageH} dpr={dpr} />
          ))
        )}

      {/* Layer 2：视觉标注层（pointer-events: none） */}
      <div className="layer-annotations">
        {chapterMaskRects.map((r, i) => (
          <div key={`cm-${i}`} className="chapter-mask" style={rectStyle(r)} />
        ))}
        {pageAnnotations.map((a) =>
          a.rects
            .filter((r) => r.page === pageNumber)
            .map((r, i) => (
              <div key={`hl-${a.id}-${i}`} className={`hl-rect color-${a.color} ${pulseAnnotationId === a.id ? "pulse" : ""}`} style={rectStyle(r)} />
            ))
        )}
        {pageWikis.map((e) =>
          e.rects
            .filter((r) => r.page === pageNumber)
            .map((r, i) => (
              <div
                key={`wl-${e.id}-${i}`}
                className={`wiki-line kind-${e.kind}`}
                style={{ left: `${r.x0 * 100}%`, top: `${r.y1 * 100}%`, width: `${(r.x1 - r.x0) * 100}%` }}
              />
            ))
        )}
        {isDimPage && <div className="page-dim-veil" />}
        {isFocusPage && (
          <>
            <FocusMask rects={pageFocusRects} />
            {pageFocusRects.map((r, i) => (
              <div key={`fr-${i}`} className="focus-ring" style={rectStyle(padRect(r, 0.008, 0.004))} />
            ))}
          </>
        )}
      </div>

      {/* Layer 3：PDF.js 原生文本层（划词 / 复制 / 双击选词） */}
      <div ref={textLayerRef} className="textLayer" />

      {/* Layer 4：精准热区层（Wiki 词条 / 批注徽章） */}
      <div className="layer-hotspots">
        {pageWikis.map((e) =>
          e.rects
            .filter((r) => r.page === pageNumber)
            .map((r, i) => (
              <button
                key={`hs-${e.id}-${i}`}
                type="button"
                className={`np-hotspot kind-${e.kind}`}
                style={rectStyle(r)}
                tabIndex={-1}
                aria-label={`Wiki 词条：${e.term}`}
                data-wiki={e.term}
                data-block={e.blockId}
                onMouseDown={(ev) => ev.stopPropagation()}
                onClick={(ev) => {
                  ev.stopPropagation();
                  onWikiClick(e, ev.currentTarget.getBoundingClientRect());
                }}
              />
            ))
        )}
        {pageAnnotations.map((a) => {
          const r = a.rects.find((x) => x.page === pageNumber);
          if (!r) return null;
          return (
            <button
              key={`badge-${a.id}`}
              type="button"
              className={`ann-badge color-${a.color} ${a.note ? "has-note" : ""}`}
              style={{ left: `${r.x1 * 100}%`, top: `${r.y0 * 100}%` }}
              aria-label="查看批注"
              title={a.note || "查看 / 编辑这条高亮"}
              onMouseDown={(ev) => ev.stopPropagation()}
              onClick={(ev) => {
                ev.stopPropagation();
                onAnnotationClick(a, ev.currentTarget.getBoundingClientRect());
              }}
            >
              <StickyNote size={10} strokeWidth={2.2} />
            </button>
          );
        })}
      </div>

      {!rendered && (
        <div className="page-loading" aria-hidden="true">
          <Loader2 size={18} className="spin" />
          <span>渲染第 {pageNumber} 页…</span>
        </div>
      )}
    </div>
  );
}
