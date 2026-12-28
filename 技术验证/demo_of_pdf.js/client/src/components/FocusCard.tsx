import { useState } from "react";
import { Bot, Check, ChevronDown, ChevronUp, Copy, Focus, Languages, Lock, Sparkles, X } from "lucide-react";
import { Markdown } from "./Markdown";
import type { AgentFill, Block, Chapter, WikiEntity } from "../types";

interface FocusCardProps {
  block: Block;
  chapter: Chapter | null;
  terms: WikiEntity[];
  agentFill?: AgentFill;
  hasInsightSample: boolean;
  hasExtraSample: boolean;
  filling: boolean;
  canPrev: boolean;
  canNext: boolean;
  onClose: () => void;
  onPrev: () => void;
  onNext: () => void;
  onCopy: () => void;
  onWikiChipClick: (entity: WikiEntity, anchor: DOMRect) => void;
  onFillSample: (field: "insight" | "agentExtra") => void;
}

export function FocusCard({
  block,
  chapter,
  terms,
  agentFill,
  hasInsightSample,
  hasExtraSample,
  filling,
  canPrev,
  canNext,
  onClose,
  onPrev,
  onNext,
  onCopy,
  onWikiChipClick,
  onFillSample,
}: FocusCardProps) {
  const [copied, setCopied] = useState(false);

  const doCopy = () => {
    onCopy();
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1400);
  };

  const showInsightPlaceholder = !block.insight && hasInsightSample && !agentFill;
  const showExtraCta = !!block.insight && hasExtraSample && !agentFill;
  const fillIsInsight = agentFill?.rawField === "insight";

  return (
    <div className="focus-card" role="dialog" aria-label="段落精读卡片" onClick={(e) => e.stopPropagation()}>
      <div className="fc-head">
        <div className="fc-head-left">
          <span className="fc-eyebrow">
            <Focus size={12} />
            段落精读
          </span>
          {chapter && (
            <span className="fc-chapter" title={chapter.title}>
              {chapter.title}
            </span>
          )}
        </div>
        <div className="fc-nav">
          <button type="button" className="mini-icon-btn" title="上一段" disabled={!canPrev} onClick={onPrev}>
            <ChevronUp size={16} />
          </button>
          <button type="button" className="mini-icon-btn" title="下一段" disabled={!canNext} onClick={onNext}>
            <ChevronDown size={16} />
          </button>
          <button type="button" className="mini-icon-btn" title="复制译文" onClick={doCopy}>
            {copied ? <Check size={15} /> : <Copy size={14} />}
          </button>
          <span className="fc-nav-divider" />
          <button type="button" className="mini-icon-btn" title="退出聚焦 (Esc)" onClick={onClose}>
            <X size={16} />
          </button>
        </div>
      </div>

      <div className="fc-body">
        <section className="fc-section">
          <div className="fc-label">
            <Languages size={14} />
            <span>译文</span>
            <span className="fc-slot-tag">translation 槽位 · Translator 子 Agent</span>
          </div>
          {block.translation ? (
            <Markdown className="fc-translation">{block.translation}</Markdown>
          ) : (
            <div className="fc-empty">此段落暂无译文。</div>
          )}
        </section>

        {block.insight && (
          <section className="fc-insight">
            <div className="fc-label">
              <Sparkles size={14} />
              <span>读懂这一段</span>
              <span className="fc-slot-tag">insight 槽位 · Tutor 子 Agent</span>
            </div>
            <Markdown className="fc-insight-body">{block.insight}</Markdown>
          </section>
        )}

        {showInsightPlaceholder && (
          <section className="fc-placeholder">
            <div className="fc-placeholder-text">
              <Sparkles size={14} />
              <span>
                <b>insight 槽位为空</b> · 等待 Tutor 子 Agent 生成「读懂这一段」
              </span>
            </div>
            <button type="button" className="np-btn small amber" disabled={filling} onClick={() => onFillSample("insight")}>
              <Bot size={14} />
              {filling ? "子 Agent 回填中…" : "让 Pi-Agent 补全（演练）"}
            </button>
          </section>
        )}

        {agentFill && (
          <section className={`fc-agent-fill ${fillIsInsight ? "as-insight" : ""}`}>
            <div className="fc-label">
              <Bot size={14} />
              <span>{fillIsInsight ? "Pi-Agent 补全 · 读懂这一段" : "Pi-Agent 现场补充"}</span>
              <span className="fc-fill-badge">
                <Lock size={10} />
                零位移回填
              </span>
            </div>
            <Markdown className="fc-agent-fill-body">{agentFill.content}</Markdown>
            <div className="fc-fill-meta">geometryHash 前后一致 · 页面矩形改动 0 · 仅写入内容槽位</div>
          </section>
        )}

        {showExtraCta && (
          <button type="button" className="fc-agent-cta" disabled={filling} onClick={() => onFillSample("agentExtra")}>
            <Bot size={14} />
            <span>{filling ? "Pi-Agent 思考中…" : "让 Pi-Agent 为本段追加一段补充（演练）"}</span>
          </button>
        )}
      </div>

      <div className="fc-foot">
        {terms.length > 0 && (
          <div className="fc-terms">
            <span className="fc-terms-label">本段词条</span>
            <div className="fc-term-list">
              {terms.map((t) => (
                <button
                  key={t.id}
                  type="button"
                  className={`term-chip kind-${t.kind}`}
                  onClick={(e) => onWikiChipClick(t, e.currentTarget.getBoundingClientRect())}
                >
                  <span className="term-chip-dot" />
                  {t.term}
                </button>
              ))}
            </div>
          </div>
        )}
        <div className="fc-safe">
          <Lock size={11} />
          原文原位锁定 · 卡片沿段落底边向下生长 · 0 位移
        </div>
      </div>
    </div>
  );
}
