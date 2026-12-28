import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, Check, Info, Loader2 } from "lucide-react";
import { api } from "./api";
import { Reader } from "./components/Reader";
import { Sidebar } from "./components/Sidebar";
import { Toolbar } from "./components/Toolbar";
import { AgentModal } from "./components/AgentModal";
import { AnnotationPopover, SelectionToolbar, WikiPopover } from "./components/Popovers";
import { loadPdfDocument, type PDFDocumentProxy } from "./lib/pdf";
import { blockAtPoint, virtualAnchor } from "./lib/geometry";
import type {
  AgentContract,
  AgentFill,
  Annotation,
  Chapter,
  HighlightColor,
  Manifest,
  PendingSelection,
  ScrollTarget,
  WikiEntity,
} from "./types";

function parseFocusFromHash(): string | null {
  const m = window.location.hash.match(/focus\/([^/?#]+)/);
  return m ? decodeURIComponent(m[1]) : null;
}

type ToastState = { id: number; msg: string; tone: "ok" | "warn" | "info" };

export default function App() {
  const [manifest, setManifest] = useState<Manifest | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [pdfDoc, setPdfDoc] = useState<PDFDocumentProxy | null>(null);
  const [pdfError, setPdfError] = useState<string | null>(null);
  const [annotations, setAnnotations] = useState<Annotation[]>([]);
  const [contract, setContract] = useState<AgentContract | null>(null);

  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [sidebarTab, setSidebarTab] = useState<"toc" | "notes">("toc");
  const [viewMode, setViewMode] = useState<"scroll" | "chapter">("scroll");
  const [activeChapterId, setActiveChapterId] = useState<string | null>(null);
  const [paperMode, setPaperMode] = useState<"dark" | "light">("dark");
  const [zoom, setZoom] = useState(1);
  const [currentPage, setCurrentPage] = useState(1);

  const [focusBlockId, setFocusBlockId] = useState<string | null>(null);
  const [wikiOpen, setWikiOpen] = useState<{ entity: WikiEntity; anchor: DOMRect } | null>(null);
  const [pendingSelection, setPendingSelection] = useState<PendingSelection | null>(null);
  const [annotationPopover, setAnnotationPopover] = useState<{ id: string; anchor: DOMRect } | null>(null);
  const [scrollTarget, setScrollTarget] = useState<ScrollTarget | null>(null);
  const [pulseAnnotationId, setPulseAnnotationId] = useState<string | null>(null);

  const [agentOpen, setAgentOpen] = useState(false);
  const [agentExtras, setAgentExtras] = useState<Record<string, AgentFill>>({});
  const [fillingBlockId, setFillingBlockId] = useState<string | null>(null);

  const [toast, setToast] = useState<ToastState | null>(null);
  const toastTimer = useRef<number | undefined>(undefined);
  const targetSeq = useRef(0);
  const pulseTimer = useRef<number | undefined>(undefined);

  const showToast = useCallback((msg: string, tone: ToastState["tone"] = "info") => {
    setToast({ id: Date.now(), msg, tone });
    window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), 2800);
  }, []);

  // ------------------------------------------------------------------ 初始加载
  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const m = await api.manifest();
        if (!alive) return;
        setManifest(m);
        setActiveChapterId(m.chapters[0]?.id ?? null);
        const initialFocus = parseFocusFromHash();
        if (initialFocus && m.blocks[initialFocus]?.type === "paragraph") setFocusBlockId(initialFocus);
        try {
          const notes = await api.annotations(m.docId);
          if (alive) setAnnotations(notes);
        } catch (err) {
          console.warn("annotations load failed", err);
        }
      } catch (err: any) {
        if (alive) setLoadError(String(err?.message || err));
      }
    })();
    api
      .contract()
      .then((c) => {
        if (alive) setContract(c);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);

  // PDF.js 装载（原始完整 PDF，不拆分）
  useEffect(() => {
    if (!manifest) return;
    let alive = true;
    let doc: PDFDocumentProxy | null = null;
    setPdfError(null);
    loadPdfDocument(manifest.pdfUrl)
      .then((d) => {
        if (!alive) {
          d.destroy();
          return;
        }
        doc = d;
        setPdfDoc(d);
      })
      .catch((err: any) => {
        if (alive) setPdfError(String(err?.message || err));
      });
    return () => {
      alive = false;
      try {
        doc?.destroy();
      } catch {
        /* */
      }
    };
  }, [manifest]);

  // 浏览器前进/后退
  useEffect(() => {
    const onHash = () => {
      const id = parseFocusFromHash();
      setFocusBlockId(id && manifest?.blocks[id]?.type === "paragraph" ? id : null);
      setWikiOpen(null);
      setPendingSelection(null);
      setAnnotationPopover(null);
    };
    window.addEventListener("popstate", onHash);
    window.addEventListener("hashchange", onHash);
    return () => {
      window.removeEventListener("popstate", onHash);
      window.removeEventListener("hashchange", onHash);
    };
  }, [manifest]);

  // ------------------------------------------------------------------ 派生映射
  const chapterById = useMemo(() => {
    const m: Record<string, Chapter> = {};
    if (manifest) for (const c of manifest.chapters) m[c.id] = c;
    return m;
  }, [manifest]);

  const chapterForBlock = useMemo(() => {
    const map: Record<string, string> = {};
    if (!manifest) return map;
    const sorted = [...manifest.chapters].sort((a, b) => b.level - a.level || b.id.length - a.id.length);
    for (const ch of sorted) {
      for (const bid of ch.blockIds) {
        if (!map[bid]) map[bid] = ch.id;
      }
    }
    return map;
  }, [manifest]);

  const activeChapter = activeChapterId ? chapterById[activeChapterId] || null : null;
  const focusBlockRaw = focusBlockId && manifest ? manifest.blocks[focusBlockId] : null;
  const focusBlock = focusBlockRaw && focusBlockRaw.type === "paragraph" ? focusBlockRaw : null;
  const focusValidId = focusBlock?.id ?? null;
  const chapterTitle = activeChapter?.title ?? manifest?.chapters[0]?.title ?? null;
  const agentSamples = contract?.samples ?? {};

  const paragraphs = useMemo(() => {
    if (!manifest) return [] as string[];
    return manifest.blockOrder.filter((id) => manifest.blocks[id]?.type === "paragraph");
  }, [manifest]);

  // ------------------------------------------------------------------ 焦点：聚焦 / 退出
  const setFocus = useCallback(
    (id: string | null, opts?: { replace?: boolean }) => {
      const docId = manifest?.docId || "attention-is-all-you-need";
      const hash = id ? `#/doc/${docId}/focus/${id}` : `#/doc/${docId}`;
      try {
        if (id) {
          if (opts?.replace) history.replaceState(null, "", hash);
          else if (window.location.hash !== hash) history.pushState(null, "", hash);
        } else if (window.location.hash && window.location.hash !== `#/doc/${docId}`) {
          history.replaceState(null, "", `#/doc/${docId}`);
        }
      } catch {
        /* file:// 等环境忽略 */
      }
      setFocusBlockId(id);
      setWikiOpen(null);
      setPendingSelection(null);
      setAnnotationPopover(null);
      if (id && manifest) {
        const ch = chapterForBlock[id];
        if (ch && viewMode === "scroll") setActiveChapterId(ch);
      }
    },
    [manifest, chapterForBlock, viewMode]
  );

  const focusParagraph = useCallback(
    (blockId: string) => {
      if (!manifest) return;
      const b = manifest.blocks[blockId];
      if (!b || b.type !== "paragraph") return;
      setPendingSelection(null);
      setWikiOpen(null);
      setAnnotationPopover(null);
      if (viewMode === "chapter" && activeChapter && !activeChapter.blockIds.includes(blockId)) {
        setViewMode("scroll");
      }
      setFocus(blockId);
    },
    [manifest, viewMode, activeChapter, setFocus]
  );

  const exitFocus = useCallback(() => {
    if (focusBlockId) setFocus(null);
  }, [focusBlockId, setFocus]);

  const prevNextFocus = useCallback(
    (dir: -1 | 1) => {
      if (!focusValidId) return;
      const idx = paragraphs.indexOf(focusValidId);
      if (idx < 0) return;
      const next = paragraphs[idx + dir];
      if (!next) return;
      const b = manifest?.blocks[next];
      if (b && viewMode === "chapter") {
        const chId = chapterForBlock[next];
        const ch = chId ? chapterById[chId] : null;
        if (ch && ch.id !== activeChapterId) setActiveChapterId(ch.id);
      }
      setFocus(next, { replace: true });
    },
    [focusValidId, paragraphs, manifest, viewMode, chapterForBlock, chapterById, activeChapterId, setFocus]
  );

  // ------------------------------------------------------------------ 滚动目标
  const nextTs = () => {
    targetSeq.current += 1;
    return targetSeq.current;
  };

  const chapterScrollTarget = (chId: string, behavior: ScrollBehavior = "smooth"): ScrollTarget | null => {
    if (!manifest) return null;
    const ch = chapterById[chId];
    if (!ch) return null;
    const anchorId = ch.anchorBlockId || ch.blockIds[0];
    const ab = anchorId ? manifest.blocks[anchorId] : null;
    const r = ab ? [...ab.rects].sort((a, b) => a.page - b.page || a.y0 - b.y0)[0] : null;
    return {
      page: r?.page ?? ch.startPage,
      y: r ? Math.max(0, r.y0 - 0.006) : 0,
      offset: 34,
      behavior,
      ts: nextTs(),
    };
  };

  const selectChapter = (chId: string) => {
    if (!manifest) return;
    const ch = chapterById[chId];
    if (!ch) return;
    setPendingSelection(null);
    setWikiOpen(null);
    setAnnotationPopover(null);
    if (focusBlockId) setFocus(null);
    setActiveChapterId(chId);
    if (viewMode === "chapter") {
      const target = chapterScrollTarget(chId, "smooth");
      if (target) setScrollTarget(target);
    } else {
      const target = chapterScrollTarget(chId, "smooth");
      if (target) setScrollTarget(target);
    }
  };

  const changeViewMode = (mode: "scroll" | "chapter") => {
    if (!manifest || mode === viewMode) return;
    setPendingSelection(null);
    setWikiOpen(null);
    setAnnotationPopover(null);
    if (mode === "chapter") {
      let chId = activeChapterId && chapterById[activeChapterId] ? activeChapterId : manifest.chapters[0]?.id ?? null;
      if (focusBlock && chapterForBlock[focusBlock.id]) chId = chapterForBlock[focusBlock.id];
      if (!chId) return;
      setViewMode("chapter");
      setActiveChapterId(chId);
      // 等待章节页集合切换后由 Reader 处理
      const target = chapterScrollTarget(chId, "auto");
      if (target) setScrollTarget(target);
    } else {
      setViewMode("scroll");
      if (activeChapterId) {
        const target = chapterScrollTarget(activeChapterId, "auto");
        if (target) setScrollTarget(target);
      }
    }
  };

  const jumpToBlock = useCallback(
    (blockId: string) => {
      if (!manifest) return;
      const b = manifest.blocks[blockId];
      if (!b) return;
      const r = [...b.rects].sort((a, c) => a.page - c.page || a.y0 - c.y0)[0];
      if (!r) return;
      setWikiOpen(null);
      setAnnotationPopover(null);
      setPendingSelection(null);
      if (focusBlockId) setFocus(null);
      let willBeChapterMode = viewMode === "chapter";
      if (willBeChapterMode && activeChapter && !activeChapter.blockIds.includes(blockId)) {
        setViewMode("scroll");
        willBeChapterMode = false;
      }
      setScrollTarget({ page: r.page, y: r.y0, offset: 96, behavior: "smooth", ts: nextTs() });
    },
    [manifest, focusBlockId, setFocus, viewMode, activeChapter]
  );

  // ------------------------------------------------------------------ 滚动 / 章节同步
  const handleSectionInView = useCallback((chId: string) => {
    setActiveChapterId((prev) => (prev === chId ? prev : chId));
  }, []);

  const closeTransientOnScroll = useCallback(() => {
    setWikiOpen((prev) => (prev ? null : prev));
    setAnnotationPopover((prev) => (prev ? null : prev));
    setPendingSelection((prev) => (prev ? null : prev));
  }, []);

  // ------------------------------------------------------------------ 划词 / 荧光笔
  const handleSelectionChange = useCallback((p: PendingSelection | null) => {
    setPendingSelection(p);
    if (p) {
      setWikiOpen(null);
      setAnnotationPopover(null);
    }
  }, []);

  const createAnnotation = async (color: HighlightColor) => {
    if (!manifest || !pendingSelection) return;
    const sel = pendingSelection;
    const first = sel.rects[0];
    const hit = first ? blockAtPoint(manifest, sel.page, (first.x0 + first.x1) / 2, (first.y0 + first.y1) / 2) : null;
    try {
      const ann = await api.createAnnotation({
        docId: manifest.docId,
        page: sel.page,
        rects: sel.rects,
        color,
        text: sel.text,
        blockId: hit?.id ?? null,
      });
      setAnnotations((prev) => [...prev, ann]);
      setPendingSelection(null);
      window.getSelection()?.removeAllRanges();
      showToast(`荧光笔已添加 · 已保存 ${sel.rects.length} 个归一化矩形`, "ok");
    } catch (err: any) {
      showToast(String(err?.message || "保存批注失败"), "warn");
    }
  };

  const copySelection = async () => {
    if (!pendingSelection) return;
    try {
      await navigator.clipboard.writeText(pendingSelection.text);
      showToast("已复制选中文本", "ok");
    } catch {
      showToast("复制失败：当前环境不允许访问剪贴板", "warn");
    }
  };

  const patchAnnotation = async (id: string, patch: { color?: HighlightColor; note?: string }, okMsg?: string) => {
    try {
      const updated = await api.patchAnnotation(id, patch);
      setAnnotations((prev) => prev.map((a) => (a.id === id ? updated : a)));
      if (okMsg) showToast(okMsg, "ok");
    } catch (err: any) {
      showToast(String(err?.message || "更新批注失败"), "warn");
    }
  };

  const deleteAnnotation = async (id: string) => {
    try {
      await api.deleteAnnotation(id);
      setAnnotations((prev) => prev.filter((a) => a.id !== id));
      setAnnotationPopover((prev) => (prev?.id === id ? null : prev));
      showToast("高亮已删除", "ok");
    } catch (err: any) {
      showToast(String(err?.message || "删除失败"), "warn");
    }
  };

  const jumpToAnnotation = (a: Annotation) => {
    const r = [...a.rects].sort((x, y) => x.y0 - y.y0)[0];
    if (!r) return;
    setWikiOpen(null);
    setAnnotationPopover(null);
    setPendingSelection(null);
    if (focusBlockId) setFocus(null);
    if (viewMode === "chapter" && activeChapter && !activeChapter.blockIds.includes(a.blockId || "")) {
      // 若该批注属于本章则保持章节视图，否则切回连续阅读以展示目标页
      const inPages = a.page >= activeChapter.startPage && a.page <= activeChapter.endPage;
      if (!inPages) setViewMode("scroll");
    }
    setScrollTarget({ page: a.page, y: Math.max(0, r.y0 - 0.06), offset: 120, behavior: "smooth", ts: nextTs() });
    setPulseAnnotationId(a.id);
    window.clearTimeout(pulseTimer.current);
    pulseTimer.current = window.setTimeout(() => setPulseAnnotationId((cur) => (cur === a.id ? null : cur)), 1800);
  };

  const copyText = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      showToast("已复制到剪贴板", "ok");
    } catch {
      showToast("复制失败：当前环境不允许访问剪贴板", "warn");
    }
  };

  // ------------------------------------------------------------------ Wiki / 批注弹层
  const openWiki = useCallback((entity: WikiEntity, anchor: DOMRect) => {
    setWikiOpen({ entity, anchor });
    setPendingSelection(null);
    setAnnotationPopover(null);
  }, []);

  const openAnnotationPopover = useCallback((a: Annotation, anchor: DOMRect) => {
    setAnnotationPopover({ id: a.id, anchor });
    setWikiOpen(null);
    setPendingSelection(null);
  }, []);

  // ------------------------------------------------------------------ Pi-Agent 回填演练
  const applyAgentFill = useCallback(
    (blockId: string, rawField: "insight" | "agentExtra", content: string, source: AgentFill["source"] = "api") => {
      setAgentExtras((prev) => ({
        ...prev,
        [blockId]: {
          blockId,
          field: rawField === "agentExtra" ? "agentExtra" : "insight",
          rawField,
          content,
          source,
          ts: Date.now(),
        },
      }));
    },
    []
  );

  const fillSample = async (blockId: string, field: "insight" | "agentExtra") => {
    if (!manifest || fillingBlockId) return;
    const content = agentSamples[blockId]?.[field];
    if (!content) {
      showToast("该槽位本轮没有演练样本", "info");
      return;
    }
    setFillingBlockId(blockId);
    try {
      const res = await fetch("/api/agent/preview", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ blockId, field, content, jobId: `ui_${Date.now()}` }),
      });
      const body = await res.json();
      if (!res.ok || !body.ok) throw new Error(body?.message || "工具层拒绝了本次回填");
      applyAgentFill(blockId, field, body.content, "api");
      showToast(`Pi-Agent 演练回填完成 · geometryHash 未变（${body?.zeroDisplacement?.geometryHashAfter}）`, "ok");
    } catch (err: any) {
      showToast(String(err?.message || "回填失败"), "warn");
    } finally {
      setFillingBlockId(null);
    }
  };

  // Esc 退出聚焦（弹层打开时优先让弹层消费 Esc）
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      const t = e.target as HTMLElement | null;
      if (t && ["INPUT", "TEXTAREA", "SELECT"].includes(t.tagName)) return;
      if (agentOpen || wikiOpen || pendingSelection || annotationPopover) return;
      if (focusBlockId) exitFocus();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [agentOpen, wikiOpen, pendingSelection, annotationPopover, focusBlockId, exitFocus]);

  // ------------------------------------------------------------------ 渲染
  if (loadError) {
    return (
      <div className="boot-screen">
        <div className="boot-card error">
          <AlertTriangle size={24} />
          <h1>无法连接本地服务</h1>
          <p>{loadError}</p>
          <p className="boot-hint">
            请在项目根目录运行 <code>npm start</code>，并确认 <code>server/data/manifest.json</code> 已由解析脚本生成。
          </p>
          <button type="button" className="np-btn primary" onClick={() => window.location.reload()}>
            重试
          </button>
        </div>
      </div>
    );
  }

  if (!manifest) {
    return (
      <div className="boot-screen">
        <div className="boot-card">
          <div className="boot-mark">N</div>
          <div className="boot-brand">
            Notion<span>Paper</span>
          </div>
          <div className="boot-status">
            <Loader2 size={15} className="spin" />
            正在载入 PaperManifest…
          </div>
          <div className="boot-sub">本地端口 Web 架构 · 原始 PDF 单一副本 · 归一化坐标清单</div>
        </div>
      </div>
    );
  }

  const currentAnnotation = annotationPopover ? annotations.find((a) => a.id === annotationPopover.id) || null : null;
  const totalPages = manifest.pageMeta.length;

  return (
    <div className={`app ${sidebarOpen ? "" : "sidebar-collapsed"}`}>
      <Sidebar
        manifest={manifest}
        annotations={annotations}
        tab={sidebarTab}
        onTabChange={setSidebarTab}
        activeChapterId={activeChapterId}
        viewMode={viewMode}
        onViewModeChange={changeViewMode}
        onSelectChapter={selectChapter}
        onJumpAnnotation={jumpToAnnotation}
        onDeleteAnnotation={(a) => deleteAnnotation(a.id)}
      />

      <main className="main">
        <Toolbar
          manifest={manifest}
          chapterTitle={chapterTitle}
          focusActive={!!focusBlock}
          sidebarOpen={sidebarOpen}
          onToggleSidebar={() => setSidebarOpen((v) => !v)}
          zoom={zoom}
          onZoomDelta={(d) => setZoom((z) => Math.max(0.8, Math.min(1.5, Math.round((z + d) * 10) / 10)))}
          onZoomReset={() => setZoom(1)}
          paperMode={paperMode}
          onPaperModeChange={setPaperMode}
          currentPage={currentPage}
          totalPages={totalPages}
          onExitFocus={exitFocus}
          onOpenAgent={() => {
            setToast(null);
            setAgentOpen(true);
          }}
        />

        <div className="reader-shell">
          {pdfDoc ? (
            <Reader
              manifest={manifest}
              pdfDoc={pdfDoc}
              annotations={annotations}
              focusBlockId={focusValidId}
              viewMode={viewMode}
              activeChapterId={activeChapterId}
              chapterForBlock={chapterForBlock}
              paperMode={paperMode}
              zoom={zoom}
              scrollTarget={scrollTarget}
              pulseAnnotationId={pulseAnnotationId}
              agentExtras={agentExtras}
              agentSamples={agentSamples}
              fillingBlockId={fillingBlockId}
              onFocusBlock={focusParagraph}
              onExitFocus={exitFocus}
              onSectionInView={handleSectionInView}
              onPageChange={setCurrentPage}
              onWikiClick={openWiki}
              onAnnotationClick={openAnnotationPopover}
              onSelectionChange={handleSelectionChange}
              onPrevNextFocus={prevNextFocus}
              onCopyText={copyText}
              onFillSample={fillSample}
              onReaderScroll={closeTransientOnScroll}
            />
          ) : (
            <div className={`reader-boot ${pdfError ? "error" : ""}`}>
              {pdfError ? (
                <>
                  <AlertTriangle size={20} />
                  <span>PDF 加载失败：{pdfError}</span>
                </>
              ) : (
                <>
                  <Loader2 size={18} className="spin" />
                  <span>正在装载 PDF.js 渲染引擎…</span>
                </>
              )}
            </div>
          )}
        </div>
      </main>

      {wikiOpen && (
        <WikiPopover
          entity={wikiOpen.entity}
          anchor={virtualAnchor(wikiOpen.anchor)}
          manifest={manifest}
          onClose={() => setWikiOpen(null)}
          onFocusBlock={focusParagraph}
          onJumpTarget={jumpToBlock}
        />
      )}

      {pendingSelection && (
        <SelectionToolbar
          selection={pendingSelection}
          anchor={virtualAnchor(pendingSelection.anchor)}
          onPickColor={createAnnotation}
          onCopy={copySelection}
          onClose={() => setPendingSelection(null)}
        />
      )}

      {annotationPopover && currentAnnotation && (
        <AnnotationPopover
          annotation={currentAnnotation}
          anchor={virtualAnchor(annotationPopover.anchor)}
          onClose={() => setAnnotationPopover(null)}
          onChangeColor={(color) => patchAnnotation(currentAnnotation.id, { color })}
          onSaveNote={(note) => patchAnnotation(currentAnnotation.id, { note }, "批注已保存")}
          onDelete={() => deleteAnnotation(currentAnnotation.id)}
        />
      )}

      <AgentModal
        open={agentOpen}
        onClose={() => setAgentOpen(false)}
        manifest={manifest}
        contract={contract}
        agentExtras={agentExtras}
        onApplyFill={(blockId, rawField, content) => {
          applyAgentFill(blockId, rawField, content, "sample");
        }}
        onGoToBlock={(blockId) => {
          setSidebarTab("toc");
          focusParagraph(blockId);
        }}
      />

      {toast && (
        <div key={toast.id} className={`toast ${toast.tone}`} role="status">
          {toast.tone === "ok" ? <Check size={14} /> : toast.tone === "warn" ? <AlertTriangle size={14} /> : <Info size={14} />}
          <span>{toast.msg}</span>
        </div>
      )}
    </div>
  );
}
