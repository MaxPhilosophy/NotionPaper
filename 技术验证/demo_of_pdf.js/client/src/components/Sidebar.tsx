import { useEffect, useMemo, useState } from "react";
import {
  AlignJustify,
  BookOpen,
  ChevronDown,
  ChevronRight,
  Highlighter,
  ListTree,
  StickyNote,
  Trash2,
} from "lucide-react";
import { formatTime } from "../lib/geometry";
import type { Annotation, Chapter, Manifest } from "../types";

interface SidebarProps {
  manifest: Manifest;
  annotations: Annotation[];
  tab: "toc" | "notes";
  onTabChange: (tab: "toc" | "notes") => void;
  activeChapterId: string | null;
  viewMode: "scroll" | "chapter";
  onViewModeChange: (mode: "scroll" | "chapter") => void;
  onSelectChapter: (chapterId: string) => void;
  onJumpAnnotation: (annotation: Annotation) => void;
  onDeleteAnnotation: (annotation: Annotation) => void;
}

export function Sidebar(props: SidebarProps) {
  const {
    manifest,
    annotations,
    tab,
    onTabChange,
    activeChapterId,
    viewMode,
    onViewModeChange,
    onSelectChapter,
    onJumpAnnotation,
    onDeleteAnnotation,
  } = props;

  const chapterById = useMemo(() => {
    const m: Record<string, Chapter> = {};
    for (const c of manifest.chapters) m[c.id] = c;
    return m;
  }, [manifest]);
  const roots = useMemo(() => manifest.chapters.filter((c) => !c.parentId), [manifest]);

  const [expanded, setExpanded] = useState<Record<string, boolean>>({ sec_3: true });

  // 自动展开当前章节的祖先路径
  useEffect(() => {
    if (!activeChapterId) return;
    const chain: string[] = [];
    let cur = chapterById[activeChapterId];
    while (cur?.parentId) {
      chain.push(cur.parentId);
      cur = chapterById[cur.parentId];
    }
    if (!chain.length) return;
    setExpanded((prev) => {
      let changed = false;
      const next = { ...prev };
      for (const id of chain) {
        if (!next[id]) {
          next[id] = true;
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [activeChapterId, chapterById]);

  const activeAncestors = useMemo(() => {
    const set = new Set<string>();
    let cur = activeChapterId ? chapterById[activeChapterId] : null;
    while (cur?.parentId) {
      set.add(cur.parentId);
      cur = chapterById[cur.parentId];
    }
    return set;
  }, [activeChapterId, chapterById]);

  const counts = useMemo(() => {
    const blocks = Object.values(manifest.blocks);
    return {
      paragraphs: blocks.filter((b) => b.type === "paragraph").length,
      chapters: manifest.chapters.length,
      wiki: manifest.wikiEntities.length,
    };
  }, [manifest]);

  const activeChapter = activeChapterId ? chapterById[activeChapterId] : null;
  const sortedAnnotations = useMemo(
    () => [...annotations].sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1)),
    [annotations]
  );

  const toggleExpand = (e: React.MouseEvent, id: string) => {
    e.stopPropagation();
    setExpanded((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const renderChapter = (ch: Chapter, depth: number) => {
    const hasChildren = ch.children.length > 0;
    const isExpanded = !!expanded[ch.id];
    const isActive = activeChapterId === ch.id;
    const isAncestor = activeAncestors.has(ch.id);
    const m = ch.title.match(/^(\d+(?:\.\d+)*)\s+(.*)$/);
    const num = m?.[1] ?? "";
    const label = m?.[2] ?? ch.title;
    return (
      <div key={ch.id} className="tree-group">
        <div
          role="button"
          tabIndex={0}
          className={`tree-item lvl-${ch.level} ${isActive ? "active" : ""} ${isAncestor ? "is-ancestor" : ""}`}
          data-chapter={ch.id}
          title={`${ch.title} · p${ch.startPage}–${ch.endPage}`}
          onClick={() => onSelectChapter(ch.id)}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              onSelectChapter(ch.id);
            }
          }}
        >
          {hasChildren ? (
            <button
              type="button"
              className={`tree-caret ${isExpanded ? "open" : ""}`}
              aria-label={isExpanded ? "折叠" : "展开"}
              onClick={(e) => toggleExpand(e, ch.id)}
            >
              {isExpanded ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
            </button>
          ) : (
            <span className="tree-caret placeholder" />
          )}
          {num && <span className="ch-num">{num}</span>}
          <span className="ch-title">{label}</span>
          <span className="tree-page">p{ch.startPage}</span>
        </div>
        {hasChildren && isExpanded && <div className="tree-children">{ch.children.map((cid) => renderChapter(chapterById[cid], depth + 1))}</div>}
      </div>
    );
  };

  return (
    <aside className="sidebar" aria-label="文档导航">
      <div className="brand">
        <div className="brand-mark" aria-hidden="true">
          <span>N</span>
          <i />
        </div>
        <div className="brand-text">
          <div className="brand-name">
            Notion<span>Paper</span>
          </div>
          <div className="brand-sub">论文精读工作台</div>
        </div>
        <span className="brand-tag">技术验证</span>
      </div>

      <div className="doc-card">
        <div className="doc-kicker">NeurIPS 2017 · {manifest.pageMeta.length} PAGES</div>
        <div className="doc-title">{manifest.title}</div>
        <div className="doc-sub">{manifest.meta.subtitleZh || "纯注意力架构的开山论文"}</div>
        <div className="doc-meta">
          <span>Vaswani et al.</span>
          <span>·</span>
          <span>单栏</span>
          <span>·</span>
          <span>{manifest.meta.venue || "NeurIPS 2017"}</span>
        </div>
        <div className="doc-summary">{manifest.meta.summary}</div>
        <div className="doc-stats">
          <div className="stat">
            <b>{counts.paragraphs}</b>
            <span>段落</span>
          </div>
          <div className="stat">
            <b>{counts.chapters}</b>
            <span>章节</span>
          </div>
          <div className="stat">
            <b>{counts.wiki}</b>
            <span>词条</span>
          </div>
        </div>
      </div>

      <div className="view-switch">
        <div className="view-seg" role="tablist" aria-label="阅读视图">
          <button
            type="button"
            role="tab"
            aria-selected={viewMode === "scroll"}
            className={viewMode === "scroll" ? "active" : ""}
            onClick={() => onViewModeChange("scroll")}
          >
            <AlignJustify size={13} />
            连续阅读
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={viewMode === "chapter"}
            className={viewMode === "chapter" ? "active" : ""}
            onClick={() => onViewModeChange("chapter")}
          >
            <BookOpen size={13} />
            章节视图
          </button>
        </div>
        <div className="view-desc">
          {viewMode === "scroll"
            ? "整篇原 PDF 连续滚动，点击目录平滑定位"
            : activeChapter
              ? `仅渲染「${activeChapter.title}」· p${activeChapter.startPage}–${activeChapter.endPage}，首尾页非本章内容压暗`
              : "仅渲染当前章节覆盖的页面，首尾页非本章内容压暗"}
        </div>
      </div>

      <div className="side-tabs" role="tablist">
        <button type="button" role="tab" aria-selected={tab === "toc"} className={tab === "toc" ? "active" : ""} onClick={() => onTabChange("toc")}>
          <ListTree size={13} />
          目录
        </button>
        <button type="button" role="tab" aria-selected={tab === "notes"} className={tab === "notes" ? "active" : ""} onClick={() => onTabChange("notes")}>
          <Highlighter size={13} />
          批注
          {annotations.length > 0 && <span className="tab-count">{annotations.length}</span>}
        </button>
      </div>

      {tab === "toc" ? (
        <div className="tree-scroll" role="tree" aria-label="章节目录">
          {roots.map((ch) => renderChapter(ch, 0))}
          <div className="tree-hint">
            <span className="kbd">单击</span> 正文段落进入零位移聚焦
            <br />
            <span className="kbd">拖选</span> 文字添加荧光笔
          </div>
        </div>
      ) : (
        <div className="ann-scroll">
          {sortedAnnotations.length === 0 ? (
            <div className="ann-empty">
              <div className="ann-empty-icon">
                <Highlighter size={20} />
              </div>
              <b>还没有批注</b>
              <span>在正文中拖选任意文字，选择荧光笔颜色即可添加；批注保存在本机服务端，刷新不丢。</span>
            </div>
          ) : (
            sortedAnnotations.map((a) => (
              <div key={a.id} className={`ann-item color-${a.color}`} role="button" tabIndex={0} onClick={() => onJumpAnnotation(a)} onKeyDown={(e) => e.key === "Enter" && onJumpAnnotation(a)}>
                <div className="ann-item-bar" />
                <div className="ann-item-main">
                  <div className="ann-item-text">{a.text}</div>
                  {a.note && (
                    <div className="ann-item-note">
                      <StickyNote size={11} />
                      {a.note}
                    </div>
                  )}
                  <div className="ann-item-meta">
                    <span>p{a.page}</span>
                    <span>·</span>
                    <span>{formatTime(a.createdAt)}</span>
                  </div>
                </div>
                <button
                  type="button"
                  className="ann-item-del"
                  title="删除高亮"
                  aria-label="删除高亮"
                  onClick={(e) => {
                    e.stopPropagation();
                    onDeleteAnnotation(a);
                  }}
                >
                  <Trash2 size={13} />
                </button>
              </div>
            ))
          )}
        </div>
      )}

      <div className="side-foot">
        <span className="side-status">
          <i className="status-dot" />
          本地 {typeof window !== "undefined" ? window.location.host : "localhost:5173"}
        </span>
        <span className="foot-parser" title="解析层：PyMuPDF 代理（manifest 字段按 MinerU 契约预留：locator / parseTier / hasVisualAsset）">
          解析代理 · proxy
        </span>
      </div>
    </aside>
  );
}
