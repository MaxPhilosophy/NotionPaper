import {
  Bot,
  BookOpen,
  Focus,
  Minus,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  Sun,
  X,
} from "lucide-react";
import type { Manifest } from "../types";

interface ToolbarProps {
  manifest: Manifest;
  chapterTitle: string | null;
  focusActive: boolean;
  sidebarOpen: boolean;
  onToggleSidebar: () => void;
  zoom: number;
  onZoomDelta: (delta: number) => void;
  onZoomReset: () => void;
  paperMode: "dark" | "light";
  onPaperModeChange: (mode: "dark" | "light") => void;
  currentPage: number;
  totalPages: number;
  onExitFocus: () => void;
  onOpenAgent: () => void;
}

export function Toolbar(props: ToolbarProps) {
  const {
    manifest,
    chapterTitle,
    focusActive,
    sidebarOpen,
    onToggleSidebar,
    zoom,
    onZoomDelta,
    onZoomReset,
    paperMode,
    onPaperModeChange,
    currentPage,
    totalPages,
    onExitFocus,
    onOpenAgent,
  } = props;

  return (
    <header className="toolbar">
      <div className="tb-left">
        <button type="button" className="icon-btn" title={sidebarOpen ? "收起侧栏" : "展开侧栏"} aria-label="切换侧栏" onClick={onToggleSidebar}>
          {sidebarOpen ? <PanelLeftClose size={17} /> : <PanelLeftOpen size={17} />}
        </button>
        <div className="tb-crumb" title={`${manifest.title} / ${chapterTitle || ""}`}>
          <BookOpen size={14} className="crumb-icon" />
          <span className="crumb-doc">{manifest.title}</span>
          <span className="crumb-sep">/</span>
          <span className="crumb-ch">{chapterTitle || "Abstract"}</span>
        </div>
      </div>

      <div className="tb-center">
        <div className="seg" role="group" aria-label="纸面模式">
          <button type="button" className={paperMode === "dark" ? "active" : ""} onClick={() => onPaperModeChange("dark")} title="暗色纸面：整页反色，图表插图保留原始真彩">
            <Moon size={13} />
            <span className="seg-label">暗色纸面</span>
          </button>
          <button type="button" className={paperMode === "light" ? "active" : ""} onClick={() => onPaperModeChange("light")} title="原色纸面：PDF 原始白底">
            <Sun size={13} />
            <span className="seg-label">原色纸面</span>
          </button>
        </div>
        <div className="seg zoom-seg" role="group" aria-label="缩放">
          <button type="button" onClick={() => onZoomDelta(-0.1)} disabled={zoom <= 0.8} title="缩小">
            <Minus size={13} />
          </button>
          <button type="button" className="zoom-val" onClick={onZoomReset} title="重置为 100%">
            {Math.round(zoom * 100)}%
          </button>
          <button type="button" onClick={() => onZoomDelta(0.1)} disabled={zoom >= 1.5} title="放大">
            <Plus size={13} />
          </button>
        </div>
      </div>

      <div className="tb-right">
        <span className="page-pill" aria-label="当前页码">
          第 <b>{currentPage}</b> / {totalPages} 页
        </span>
        {focusActive && (
          <button type="button" className="focus-pill" onClick={onExitFocus} title="退出聚焦 (Esc)">
            <Focus size={13} />
            段落聚焦中
            <X size={13} />
          </button>
        )}
        <button type="button" className="btn-agent" onClick={onOpenAgent} title="查看 Pi-Agent 职责边界、MCP 工具与 0 位移校验">
          <Bot size={15} />
          Pi-Agent 契约
          <i className="agent-live-dot" />
        </button>
      </div>
    </header>
  );
}
