import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import {
  autoUpdate,
  flip,
  FloatingPortal,
  offset,
  shift,
  size,
  useDismiss,
  useFloating,
  useInteractions,
  type Placement,
} from "@floating-ui/react";
import { ArrowUpRight, BookOpen, Check, Copy, Focus, Highlighter, Target, Trash2, X } from "lucide-react";
import { Markdown } from "./Markdown";
import { formatTime } from "../lib/geometry";
import {
  HIGHLIGHT_COLORS,
  type Annotation,
  type HighlightColor,
  type Manifest,
  type PendingSelection,
  type WikiEntity,
  type WikiKind,
} from "../types";

type Anchor = Element | { getBoundingClientRect(): DOMRect };

export function AnchoredPopover({
  anchor,
  placement = "bottom",
  offsetPx = 10,
  onClose,
  className = "",
  children,
}: {
  anchor: Anchor;
  placement?: Placement;
  offsetPx?: number;
  onClose: () => void;
  className?: string;
  children: ReactNode;
}) {
  const { refs, floatingStyles, context } = useFloating({
    open: true,
    onOpenChange: (open) => {
      if (!open) onClose();
    },
    placement,
    strategy: "fixed",
    whileElementsMounted: autoUpdate,
    middleware: [
      offset(offsetPx),
      flip({ padding: 12, fallbackPlacements: ["bottom", "top", "right", "left"] }),
      shift({ padding: 12 }),
      size({
        padding: 12,
        apply({ availableWidth, availableHeight, elements }) {
          elements.floating.style.maxWidth = `${Math.max(260, Math.min(440, availableWidth))}px`;
          elements.floating.style.maxHeight = `${Math.max(220, Math.min(availableHeight, window.innerHeight - 24))}px`;
        },
      }),
    ],
  });

  useLayoutEffect(() => {
    refs.setReference(anchor as any);
  }, [anchor, refs]);

  const dismiss = useDismiss(context, { outsidePress: true, escapeKey: true });
  useInteractions([dismiss]);

  return (
    <FloatingPortal>
      <div ref={refs.setFloating} style={{ ...floatingStyles, zIndex: 1200 }} className={`np-pop ${className}`}>
        {children}
      </div>
    </FloatingPortal>
  );
}

// ---------------------------------------------------------------------------
// Selection toolbar (荧光笔工具条)
// ---------------------------------------------------------------------------
export function SelectionToolbar({
  selection,
  anchor,
  onPickColor,
  onCopy,
  onClose,
}: {
  selection: PendingSelection;
  anchor: Anchor;
  onPickColor: (color: HighlightColor) => void;
  onCopy: () => void;
  onClose: () => void;
}) {
  const names: Record<HighlightColor, string> = {
    amber: "琥珀黄",
    mint: "薄荷绿",
    rose: "蔷薇粉",
    sky: "天空蓝",
    violet: "暮山紫",
  };
  return (
    <AnchoredPopover anchor={anchor} placement="top" offsetPx={10} onClose={onClose} className="sel-toolbar-wrap">
      <div className="sel-toolbar" onMouseDown={(e) => e.preventDefault()}>
        <span className="sel-tool-label">
          <Highlighter size={14} />
          荧光笔
        </span>
        <div className="sel-swatches">
          {HIGHLIGHT_COLORS.map((c) => (
            <button
              key={c.id}
              type="button"
              className={`swatch color-${c.id}`}
              title={names[c.id]}
              aria-label={`用${names[c.id]}高亮`}
              onClick={() => onPickColor(c.id)}
            >
              <Check size={11} strokeWidth={3} />
            </button>
          ))}
        </div>
        <span className="sel-divider" />
        <button type="button" className="sel-copy" onClick={onCopy} title="复制选中文本">
          <Copy size={13} />
          复制
        </button>
        <div className="sel-count" title={selection.text}>
          {selection.text.length} 字
        </div>
      </div>
    </AnchoredPopover>
  );
}

// ---------------------------------------------------------------------------
// Wiki card
// ---------------------------------------------------------------------------
const KIND_LABEL: Record<WikiKind, string> = {
  concept: "概念",
  method: "方法",
  metric: "指标",
  dataset: "数据集",
  tool: "工具",
  figure: "图",
  table: "表",
  citation: "引用",
};

function targetLabel(entity: WikiEntity): string | null {
  if (!entity.refTarget) return null;
  const raw = entity.refLabel || "";
  if (raw.startsWith("@ref:")) return `参考文献 [${raw.slice(5)}]`;
  if (raw.startsWith("@figure:")) return `查看 Figure ${raw.slice(8)}`;
  if (raw.startsWith("@table:")) return `查看 Table ${raw.slice(7)}`;
  if (raw.startsWith("@sec:")) return `查看 Section ${raw.slice(5)}`;
  return "定位关联内容";
}

export function WikiPopover({
  entity,
  anchor,
  manifest,
  onClose,
  onFocusBlock,
  onJumpTarget,
}: {
  entity: WikiEntity;
  anchor: Anchor;
  manifest: Manifest;
  onClose: () => void;
  onFocusBlock: (blockId: string) => void;
  onJumpTarget: (blockId: string) => void;
}) {
  const block = manifest.blocks[entity.blockId];
  const jumpLabel = targetLabel(entity);
  const refBlocks = entity.refTarget ? manifest.blocks[entity.refTarget] : null;
  const [copied, setCopied] = useState(false);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(`${entity.term}\n${entity.summary}`);
      setCopied(true);
      setTimeout(() => setCopied(false), 1400);
    } catch {
      /* ignore */
    }
  };

  return (
    <AnchoredPopover anchor={anchor} placement="bottom-start" offsetPx={10} onClose={onClose} className="wiki-pop">
      <div className={`wiki-pop-head kind-${entity.kind}`}>
        <div className="wiki-pop-title-row">
          <span className={`kind-badge kind-${entity.kind}`}>{KIND_LABEL[entity.kind] || "词条"}</span>
          <span className="wiki-pop-term">{entity.term}</span>
        </div>
        <div className="wiki-pop-actions">
          <button type="button" className="mini-icon-btn" title="复制词条" onClick={copy}>
            {copied ? <Check size={14} /> : <Copy size={14} />}
          </button>
          <button type="button" className="mini-icon-btn" title="关闭 (Esc)" onClick={onClose}>
            <X size={15} />
          </button>
        </div>
      </div>
      <div className="wiki-pop-body">
        <Markdown compact>{entity.summary}</Markdown>
      </div>
      {block && (
        <div className="wiki-pop-context">
          <div className="wiki-pop-context-label">出现位置</div>
          <div className="wiki-pop-context-text">
            {block.type === "paragraph" ? block.text : block.text || block.id}
          </div>
        </div>
      )}
      {refBlocks && (
        <div className="wiki-pop-ref">
          <div className="wiki-pop-context-label">{KIND_LABEL[entity.kind] === "引用" ? "参考文献原文" : "关联区块"}</div>
          <div className="wiki-pop-ref-text">{refBlocks.text}</div>
        </div>
      )}
      <div className="wiki-pop-foot">
        {block?.type === "paragraph" && (
          <button
            type="button"
            className="np-btn primary"
            onClick={() => {
              onClose();
              onFocusBlock(block.id);
            }}
          >
            <Focus size={14} />
            聚焦该段落
          </button>
        )}
        {entity.refTarget && jumpLabel && (
          <button
            type="button"
            className="np-btn ghost"
            onClick={() => {
              onClose();
              onJumpTarget(entity.refTarget!);
            }}
          >
            {entity.kind === "citation" ? <BookOpen size={14} /> : <Target size={14} />}
            {jumpLabel}
            <ArrowUpRight size={13} />
          </button>
        )}
      </div>
    </AnchoredPopover>
  );
}

// ---------------------------------------------------------------------------
// Annotation popover (高亮批注编辑 / 删除)
// ---------------------------------------------------------------------------
export function AnnotationPopover({
  annotation,
  anchor,
  onClose,
  onChangeColor,
  onSaveNote,
  onDelete,
}: {
  annotation: Annotation;
  anchor: Anchor;
  onClose: () => void;
  onChangeColor: (color: HighlightColor) => void;
  onSaveNote: (note: string) => void;
  onDelete: () => void;
}) {
  const [note, setNote] = useState(annotation.note || "");
  const noteRef = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    setNote(annotation.note || "");
  }, [annotation.id, annotation.note]);
  const dirty = note !== (annotation.note || "");

  return (
    <AnchoredPopover anchor={anchor} placement="bottom-end" offsetPx={10} onClose={onClose} className="ann-pop">
      <div className="ann-pop-head">
        <span className={`ann-pop-dot color-${annotation.color}`} />
        <span className="ann-pop-title">批注 · 第 {annotation.page} 页</span>
        <span className="ann-pop-time">{formatTime(annotation.createdAt)}</span>
        <button type="button" className="mini-icon-btn" title="关闭" onClick={onClose}>
          <X size={15} />
        </button>
      </div>
      <div className={`ann-pop-quote color-${annotation.color}`}>{annotation.text}</div>
      <div className="ann-pop-row">
        <span className="ann-pop-label">颜色</span>
        <div className="ann-swatches">
          {HIGHLIGHT_COLORS.map((c) => (
            <button
              key={c.id}
              type="button"
              className={`swatch sm color-${c.id} ${annotation.color === c.id ? "is-current" : ""}`}
              title={c.label}
              aria-label={c.label}
              onClick={() => onChangeColor(c.id)}
            >
              {annotation.color === c.id && <Check size={10} strokeWidth={3} />}
            </button>
          ))}
        </div>
      </div>
      <textarea
        ref={noteRef}
        className="ann-pop-note"
        placeholder="写点批注…（仅保存在本机 server/data/annotations.json）"
        value={note}
        rows={3}
        onChange={(e) => setNote(e.target.value)}
      />
      <div className="ann-pop-foot">
        <button type="button" className="np-btn danger-ghost" onClick={onDelete}>
          <Trash2 size={14} />
          删除高亮
        </button>
        <button
          type="button"
          className="np-btn primary"
          disabled={!dirty}
          onClick={() => onSaveNote(note.trim())}
        >
          {dirty ? "保存批注" : "已保存"}
        </button>
      </div>
    </AnchoredPopover>
  );
}
