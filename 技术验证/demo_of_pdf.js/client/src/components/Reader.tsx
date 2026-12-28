import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { FocusCard } from "./FocusCard";
import { PdfPage } from "./PdfPage";
import { computeSelection, clamp } from "../lib/geometry";
import type { PDFDocumentProxy } from "../lib/pdf";
import type {
  AgentFill,
  Annotation,
  Chapter,
  Manifest,
  PendingSelection,
  ScrollTarget,
  WikiEntity,
} from "../types";

const TOP_PAD = 28;
const BOTTOM_PAD = 170;
const PAGE_GAP = 30;

interface ReaderProps {
  manifest: Manifest;
  pdfDoc: PDFDocumentProxy;
  annotations: Annotation[];
  focusBlockId: string | null;
  viewMode: "scroll" | "chapter";
  activeChapterId: string | null;
  chapterForBlock: Record<string, string>;
  paperMode: "dark" | "light";
  zoom: number;
  scrollTarget: ScrollTarget | null;
  pulseAnnotationId: string | null;
  agentExtras: Record<string, AgentFill>;
  agentSamples: Record<string, Partial<Record<"insight" | "agentExtra", string>>>;
  fillingBlockId: string | null;
  onFocusBlock: (blockId: string) => void;
  onExitFocus: () => void;
  onSectionInView: (chapterId: string) => void;
  onPageChange: (page: number) => void;
  onWikiClick: (entity: WikiEntity, anchor: DOMRect) => void;
  onAnnotationClick: (annotation: Annotation, anchor: DOMRect) => void;
  onSelectionChange: (selection: PendingSelection | null) => void;
  onPrevNextFocus: (dir: -1 | 1) => void;
  onCopyText: (text: string) => void;
  onFillSample: (blockId: string, field: "insight" | "agentExtra") => void;
  onReaderScroll: () => void;
}

export function Reader(props: ReaderProps) {
  const {
    manifest,
    pdfDoc,
    annotations,
    focusBlockId,
    viewMode,
    activeChapterId,
    chapterForBlock,
    paperMode,
    zoom,
    scrollTarget,
    pulseAnnotationId,
    agentExtras,
    agentSamples,
    fillingBlockId,
    onFocusBlock,
    onExitFocus,
    onSectionInView,
    onPageChange,
    onWikiClick,
    onAnnotationClick,
    onSelectionChange,
    onPrevNextFocus,
    onCopyText,
    onFillSample,
    onReaderScroll,
  } = props;

  const scrollRef = useRef<HTMLDivElement>(null);
  const [viewW, setViewW] = useState(0);
  const [cardH, setCardH] = useState(0);
  const cardWrapRef = useRef<HTMLDivElement>(null);
  const rafRef = useRef(0);
  const suppressSpyUntilRef = useRef(0);
  const consumedScrollRef = useRef<{ ts: number; key: string }>({ ts: -1, key: "" });
  const lastFocusKeyRef = useRef("");
  const spyRef = useRef({ lastPage: 0, lastChapter: "" });

  const dpr = useMemo(() => Math.min(typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1, 2), []);

  // ----- 尺寸测量（缩放 / 侧栏开合 / 窗口变化）-----
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setViewW(el.clientWidth));
    ro.observe(el);
    setViewW(el.clientWidth);
    return () => ro.disconnect();
  }, []);

  const firstMeta = manifest.pageMeta[0];
  const aspect = firstMeta.heightPt / firstMeta.widthPt;
  const availW = viewW;
  const baseW =
    availW <= 0
      ? 0
      : availW < 760
        ? Math.max(320, availW - 56)
        : Math.max(520, Math.min(820, availW - 180));
  const pageW = baseW > 0 ? Math.round(baseW * zoom) : 0;
  const pageH = pageW > 0 ? Math.round(pageW * aspect) : 0;
  const slotH = pageH + PAGE_GAP;
  const ready = pageW > 0 && pageH > 0 && availW > 0;

  // ----- 章节 / 可见页 -----
  const chapterById = useMemo(() => {
    const map: Record<string, Chapter> = {};
    for (const c of manifest.chapters) map[c.id] = c;
    return map;
  }, [manifest]);

  const activeChapter = activeChapterId ? chapterById[activeChapterId] : null;

  const visiblePages = useMemo(() => {
    if (viewMode === "chapter" && activeChapter) {
      const arr: number[] = [];
      for (let p = activeChapter.startPage; p <= activeChapter.endPage; p++) arr.push(p);
      return arr;
    }
    return manifest.pageMeta.map((p) => p.page);
  }, [viewMode, activeChapter, manifest]);

  const visibleKey = visiblePages.join(",");

  const chapterBlockIds = useMemo(() => {
    if (viewMode !== "chapter" || !activeChapter) return null;
    return new Set(activeChapter.blockIds);
  }, [viewMode, activeChapter]);

  const virtualizer = useVirtualizer({
    count: visiblePages.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => (slotH > 0 ? slotH : 1000),
    overscan: 2,
    getItemKey: (index) => visiblePages[index] ?? index,
  });

  useEffect(() => {
    virtualizer.measure();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [slotH, visibleKey]);

  // ----- 聚焦块 -----
  const focusBlock = focusBlockId ? manifest.blocks[focusBlockId] : null;
  const focusValid = focusBlock && focusBlock.type === "paragraph" ? focusBlock : null;
  const focusId = focusValid?.id ?? null;

  const focusTerms = useMemo(() => {
    if (!focusValid) return [] as WikiEntity[];
    const seen = new Set<string>();
    const uniq: WikiEntity[] = [];
    for (const e of manifest.wikiEntities) {
      if (e.blockId !== focusValid.id || seen.has(e.term)) continue;
      seen.add(e.term);
      uniq.push(e);
    }
    const keyOf = (e: WikiEntity) => {
      const r = [...e.rects].sort((a, b) => a.page - b.page || a.y0 - b.y0 || a.x0 - b.x0)[0];
      return r ? r.page * 100000 + r.y0 * 10000 + r.x0 * 100 : 0;
    };
    return uniq.sort((a, b) => keyOf(a) - keyOf(b));
  }, [focusValid, manifest]);

  // 供滚动监听使用的“块起点 → 章节”序列
  const chapterAnchors = useMemo(() => {
    const arr: { page: number; y: number; chapterId: string }[] = [];
    for (const id of manifest.blockOrder) {
      const b = manifest.blocks[id];
      const ch = chapterForBlock[id];
      if (!b || !ch) continue;
      const r = [...b.rects].sort((a, c) => a.page - c.page || a.y0 - c.y0)[0];
      if (!r) continue;
      arr.push({ page: r.page, y: r.y0, chapterId: ch });
    }
    return arr;
  }, [manifest, chapterForBlock]);

  const chapterAtPoint = useCallback(
    (page: number, y: number): string | null => {
      const arr = chapterAnchors;
      if (!arr.length) return null;
      let lo = 0;
      let hi = arr.length - 1;
      let ans = -1;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        const a = arr[mid];
        if (a.page < page || (a.page === page && a.y <= y)) {
          ans = mid;
          lo = mid + 1;
        } else {
          hi = mid - 1;
        }
      }
      return ans >= 0 ? arr[ans].chapterId : null;
    },
    [chapterAnchors]
  );

  // ----- 响应式滚动目标（章节跳转 / 批注定位 / Wiki 定位）-----
  useEffect(() => {
    const st = scrollTarget;
    const el = scrollRef.current;
    if (!st || !el || !ready) return;
    if (consumedScrollRef.current.ts === st.ts && consumedScrollRef.current.key === visibleKey) return;
    const first = visiblePages[0];
    const last = visiblePages[visiblePages.length - 1];
    let page = st.page;
    if (!visiblePages.includes(page)) page = clamp(page, first, last);
    const idx = visiblePages.indexOf(page);
    if (idx < 0) return;
    consumedScrollRef.current = { ts: st.ts, key: visibleKey };
    suppressSpyUntilRef.current = performance.now() + 700;
    const top = TOP_PAD + idx * slotH + st.y * pageH - (st.offset ?? 88);
    el.scrollTo({ top: Math.max(0, top), behavior: st.behavior ?? "smooth" });
  }, [scrollTarget, ready, visibleKey, visiblePages, slotH, pageH]);

  // 进入聚焦：自动把聚焦段落滚到视口上部（改变的是视口位置，不是段落相对页面的位置）
  useEffect(() => {
    const el = scrollRef.current;
    if (!focusValid) {
      lastFocusKeyRef.current = "";
      return;
    }
    if (!el || !ready) return;
    const key = `${focusValid.id}|${visibleKey}`;
    if (lastFocusKeyRef.current === key) return;
    const first = [...focusValid.rects].sort((a, b) => a.page - b.page || a.y0 - b.y0)[0];
    if (!first) return;
    if (!visiblePages.includes(first.page)) {
      lastFocusKeyRef.current = key;
      return;
    }
    lastFocusKeyRef.current = key;
    suppressSpyUntilRef.current = performance.now() + 700;
    const idx = visiblePages.indexOf(first.page);
    const top = TOP_PAD + idx * slotH + first.y0 * pageH - 96;
    el.scrollTo({ top: Math.max(0, top), behavior: "smooth" });
  }, [focusValid, ready, visibleKey, visiblePages, slotH, pageH]);

  // 聚焦卡片位置：锚定在段落最后一个矩形的底边 y1 + 16px，宽度与段落列对齐
  const focusCardPos = useMemo(() => {
    if (!focusValid || !ready) return null;
    const sorted = [...focusValid.rects].sort((a, b) => a.page - b.page || a.y1 - b.y1);
    const last = sorted[sorted.length - 1];
    if (!last) return null;
    const idx = visiblePages.indexOf(last.page);
    if (idx < 0) return null;
    return {
      top: TOP_PAD + idx * slotH + last.y1 * pageH + 16,
      left: last.x0 * pageW,
      width: Math.max(300, (last.x1 - last.x0) * pageW),
    };
  }, [focusValid, ready, visiblePages, slotH, pageW, pageH]);

  // 卡片高度变化（例如 Pi-Agent 演练回填）时，扩展滚动容器底部，避免内容被截断
  useEffect(() => {
    const el = cardWrapRef.current;
    if (!el) {
      setCardH(0);
      return;
    }
    const ro = new ResizeObserver((entries) => {
      const h = entries[0]?.contentRect.height ?? el.offsetHeight;
      setCardH(h);
    });
    ro.observe(el);
    setCardH(el.offsetHeight);
    return () => ro.disconnect();
  }, [focusId, focusCardPos?.top, focusCardPos?.width]);

  // ----- 滚动监听：当前页 + 当前章节 -----
  const handleScroll = () => {
    if (rafRef.current) return;
    rafRef.current = requestAnimationFrame(() => {
      rafRef.current = 0;
      onReaderScroll();
      const el = scrollRef.current;
      if (!el || !ready) return;
      const st = el.scrollTop;
      const rel = st + 118 - TOP_PAD;
      let idx = Math.floor(rel / slotH);
      let yIn = (rel - idx * slotH) / pageH;
      if (idx < 0) {
        idx = 0;
        yIn = 0;
      }
      if (idx >= visiblePages.length) {
        idx = visiblePages.length - 1;
        yIn = 1;
      }
      yIn = clamp(yIn, 0, 1);
      const page = visiblePages[idx];
      if (page !== spyRef.current.lastPage) {
        spyRef.current.lastPage = page;
        onPageChange(page);
      }
      if (viewMode === "scroll" && !focusValid && performance.now() > suppressSpyUntilRef.current) {
        const ch = chapterAtPoint(page, yIn);
        if (ch && ch !== spyRef.current.lastChapter) {
          spyRef.current.lastChapter = ch;
          onSectionInView(ch);
        }
      } else if (viewMode === "chapter" && activeChapterId) {
        spyRef.current.lastChapter = activeChapterId;
      }
    });
  };

  useEffect(() => {
    if (viewMode === "scroll" && activeChapterId) spyRef.current.lastChapter = activeChapterId;
  }, [activeChapterId, viewMode]);

  // 章节视图切换后，把滚动位置重置到对应章节锚点（由 scrollTarget 驱动）
  useEffect(() => {
    if (viewMode === "chapter" && ready) {
      spyRef.current.lastPage = 0;
    }
  }, [viewMode, ready]);

  // ----- 选区 → 归一化坐标 -----
  const handleTextMouseUp = useCallback(
    (pageNumber: number, pageEl: HTMLElement) => {
      window.setTimeout(() => {
        const allowed = focusValid ? focusValid.rects : null;
        const pending = computeSelection(pageEl, pageNumber, allowed);
        onSelectionChange(pending);
      }, 0);
    },
    [focusValid, onSelectionChange]
  );

  // ----- 渲染 -----
  const virtualItems = virtualizer.getVirtualItems();
  const baseTotal = TOP_PAD + (virtualizer.getTotalSize() || 0) + BOTTOM_PAD;
  const cardBottom = focusCardPos ? focusCardPos.top + cardH + 110 : 0;
  const innerHeight = Math.max(baseTotal, cardBottom, 600);

  const focusChapter = focusValid ? chapterById[chapterForBlock[focusValid.id]] || null : null;
  const focusFill = focusValid ? agentExtras[focusValid.id] : undefined;
  const focusSample = focusValid ? agentSamples[focusValid.id] : undefined;

  const prevNext = useMemo(() => {
    const paras = manifest.blockOrder.filter((id) => manifest.blocks[id]?.type === "paragraph");
    return paras;
  }, [manifest]);
  const focusIdx = focusId ? prevNext.indexOf(focusId) : -1;

  return (
    <div className="reader-scroll" ref={scrollRef} onScroll={handleScroll}>
      {!ready ? (
        <div className="reader-measure" aria-hidden="true" />
      ) : (
        <div className="pages-inner" style={{ width: pageW, height: innerHeight }}>
          {virtualItems.map((vi) => {
            const pageNumber = visiblePages[vi.index];
            if (!pageNumber) return null;
            const focusRects = focusValid ? focusValid.rects.filter((r) => r.page === pageNumber) : null;
            return (
              <div
                key={pageNumber}
                className="page-slot"
                data-page-slot={pageNumber}
                style={{ width: pageW, height: pageH, transform: `translateY(${TOP_PAD + vi.start}px)` }}
              >
                <div className="page-tag" aria-hidden="true">
                  <span>{String(pageNumber).padStart(2, "0")}</span>
                  <i />
                  <em>{String(manifest.pageMeta.length).padStart(2, "0")}</em>
                </div>
                <PdfPage
                  manifest={manifest}
                  pdfDoc={pdfDoc}
                  pageNumber={pageNumber}
                  pageW={pageW}
                  pageH={pageH}
                  dpr={dpr}
                  paperMode={paperMode}
                  annotations={annotations}
                  wikiEntities={manifest.wikiEntities}
                  focusActive={!!focusValid}
                  focusRects={focusValid ? focusValid.rects : null}
                  focusedBlockId={focusId}
                  chapterBlockIds={chapterBlockIds}
                  pulseAnnotationId={pulseAnnotationId}
                  onFocusBlock={onFocusBlock}
                  onExitFocus={onExitFocus}
                  onWikiClick={onWikiClick}
                  onAnnotationClick={onAnnotationClick}
                  onTextMouseUp={handleTextMouseUp}
                />
              </div>
            );
          })}

          {focusValid && focusCardPos && (
            <div
              ref={cardWrapRef}
              className="focus-card-anchor"
              style={{ top: focusCardPos.top, left: focusCardPos.left, width: focusCardPos.width }}
            >
              <FocusCard
                block={focusValid}
                chapter={focusChapter}
                terms={focusTerms}
                agentFill={focusFill}
                hasInsightSample={!!focusSample?.insight}
                hasExtraSample={!!focusSample?.agentExtra}
                filling={fillingBlockId === focusValid.id}
                canPrev={focusIdx > 0}
                canNext={focusIdx >= 0 && focusIdx < prevNext.length - 1}
                onClose={onExitFocus}
                onPrev={() => onPrevNextFocus(-1)}
                onNext={() => onPrevNextFocus(1)}
                onCopy={() => onCopyText(focusValid.translation || focusValid.text)}
                onWikiChipClick={(entity, anchor) => onWikiClick(entity, anchor)}
                onFillSample={(field) => onFillSample(focusValid.id, field)}
              />
            </div>
          )}
        </div>
      )}
    </div>
  );
}
