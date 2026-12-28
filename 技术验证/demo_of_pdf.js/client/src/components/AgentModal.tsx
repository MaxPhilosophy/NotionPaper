import { useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  ArrowRight,
  ArrowUpRight,
  Ban,
  Bot,
  Check,
  Layers,
  Loader2,
  Lock,
  Play,
  ShieldCheck,
  Sparkles,
  Workflow,
  Wrench,
  X,
} from "lucide-react";
import { Markdown } from "./Markdown";
import type { AgentContract, AgentFill, Manifest } from "../types";

interface AgentModalProps {
  open: boolean;
  onClose: () => void;
  manifest: Manifest;
  contract: AgentContract | null;
  agentExtras: Record<string, AgentFill>;
  onApplyFill: (blockId: string, rawField: "insight" | "agentExtra", content: string) => void;
  onGoToBlock: (blockId: string) => void;
}

interface SampleItem {
  key: string;
  blockId: string;
  field: "insight" | "agentExtra";
  content: string;
  label: string;
}

interface SimResult {
  kind: "ok" | "rejected" | "error";
  status: number;
  body: any;
  item: SampleItem | null;
}

const SUBAGENT_ICONS = [Layers, Sparkles, Workflow, Wrench];

export function AgentModal({ open, onClose, manifest, contract, agentExtras, onApplyFill, onGoToBlock }: AgentModalProps) {
  const sampleList = useMemo<SampleItem[]>(() => {
    if (!contract) return [];
    const out: SampleItem[] = [];
    for (const [blockId, fields] of Object.entries(contract.samples || {})) {
      for (const field of ["insight", "agentExtra"] as const) {
        const content = fields?.[field];
        if (!content) continue;
        out.push({
          key: `${blockId}:${field}`,
          blockId,
          field,
          content,
          label: `${blockId} · ${field === "insight" ? "insight 槽位（原为空）" : "agentExtra · 追加补充"}`,
        });
      }
    }
    return out;
  }, [contract]);

  const [selectedKey, setSelectedKey] = useState("");
  const [running, setRunning] = useState<"fill" | "forbidden" | null>(null);
  const [result, setResult] = useState<SimResult | null>(null);

  useEffect(() => {
    if (!open) return;
    if (!selectedKey || !sampleList.some((s) => s.key === selectedKey)) {
      setSelectedKey(sampleList[0]?.key || "");
      setResult(null);
    }
  }, [open, sampleList, selectedKey]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;

  const selected = sampleList.find((s) => s.key === selectedKey) || null;
  const block = selected ? manifest.blocks[selected.blockId] : null;
  const existing = selected ? agentExtras[selected.blockId] : null;
  const geoHash = contract?.zeroDisplacement.geometryHash || "…";

  const runPreview = async (mode: "fill" | "forbidden") => {
    if (!selected || running) return;
    setRunning(mode);
    setResult(null);
    try {
      const payload: Record<string, unknown> =
        mode === "fill"
          ? { blockId: selected.blockId, field: selected.field, content: selected.content, jobId: `sim_${Date.now()}` }
          : {
              blockId: selected.blockId,
              field: "insight",
              content: "试图顺手调整一下段落位置",
              rects: [{ page: 9, x0: 0.1, y0: 0.1, x1: 0.5, y1: 0.2 }],
              style: "position:absolute; top:-40px",
            };
      const res = await fetch("/api/agent/preview", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const body = await res.json();
      if (res.ok && mode === "fill") {
        onApplyFill(selected.blockId, selected.field, body.content);
        setResult({ kind: "ok", status: res.status, body, item: selected });
      } else if (!res.ok) {
        setResult({ kind: "rejected", status: res.status, body, item: selected });
      } else {
        setResult({ kind: "error", status: res.status, body, item: selected });
      }
    } catch (err: any) {
      setResult({ kind: "error", status: 0, body: { message: String(err?.message || err) }, item: selected });
    } finally {
      setRunning(null);
    }
  };

  return (
    <div className="modal-backdrop" role="presentation" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="agent-modal" role="dialog" aria-modal="true" aria-label="Pi-Agent 职责边界与 0 位移契约">
        <div className="am-head">
          <div className="am-title-wrap">
            <div className="am-icon">
              <Bot size={19} />
            </div>
            <div>
              <div className="am-kicker">TECH VALIDATION · AGENT CONTRACT v{contract?.version || "0.1"}</div>
              <h2 className="am-title">Pi-Agent 职责边界与「0 位移」契约</h2>
            </div>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="关闭">
            <X size={18} />
          </button>
        </div>

        <div className="am-body">
          {/* 核心结论 */}
          <div className="am-hero">
            <div className="am-hero-icon">
              <ShieldCheck size={22} />
            </div>
            <div className="am-hero-main">
              <div className="am-hero-line">
                0 位移不是要求主 Agent「会排版」，而是<strong>工具层让它无法、也无需触碰排版</strong>。
              </div>
              <p>
                主 Agent 只做协调：读上下文 → 派子 Agent 生成内容 → 校验 → 通过 MCP 写入<strong>内容槽位</strong>。坐标、尺寸、页面布局全部来自解析层与前端只读结构；任何带坐标/样式字段的回填都会被工具层以
                <code>422 GEOMETRY_WRITE_FORBIDDEN</code> 拒绝。
              </p>
            </div>
            <div className="am-hero-hash" title="所有页面尺寸 + 所有块矩形的 SHA-256 前 16 位">
              <span>GEOMETRY HASH</span>
              <code>{geoHash}</code>
              <em>回填前后必须一致</em>
            </div>
          </div>

          {/* 数据流 */}
          <div className="am-flow">
            <div className="flow-node main">
              <div className="flow-kicker">ORCHESTRATOR</div>
              <div className="flow-title">
                <Bot size={15} />
                Pi-Agent 主协调
              </div>
              <div className="flow-desc">拆解任务 · 取上下文 · 调度子 Agent · 事实校验 · 调 MCP</div>
              <div className="flow-subchips">
                {(contract?.subAgents || []).map((s, i) => {
                  const Icon = SUBAGENT_ICONS[i % SUBAGENT_ICONS.length];
                  return (
                    <span key={s.id} className="flow-subchip" title={s.output}>
                      <Icon size={11} />
                      {s.name.split(" ")[0].split("/")[0]}
                    </span>
                  );
                })}
              </div>
            </div>
            <ArrowRight size={16} className="flow-arrow" />
            <div className="flow-node">
              <div className="flow-kicker">MCP TOOLS</div>
              <div className="flow-title">
                <Wrench size={15} />
                工具层校验
              </div>
              <div className="flow-desc">
                <code>content.write_slot</code>
                <br />
                <code>manifest.bind_wiki</code>
              </div>
              <div className="flow-foot">拒绝坐标 / 样式 / HTML 字段</div>
            </div>
            <ArrowRight size={16} className="flow-arrow" />
            <div className="flow-node">
              <div className="flow-kicker">CONTENT SLOTS</div>
              <div className="flow-title">
                <Sparkles size={15} />
                固定内容槽位
              </div>
              <div className="flow-desc">
                <code>blocks[id].translation</code>
                <br />
                <code>blocks[id].insight</code>
                <br />
                <code>wikiEntities[]</code>
              </div>
              <div className="flow-foot">只写文本 + 受控 Markdown/LaTeX</div>
            </div>
            <ArrowRight size={16} className="flow-arrow" />
            <div className="flow-node accent">
              <div className="flow-kicker">RENDER</div>
              <div className="flow-title">
                <Lock size={15} />
                零位移渲染
              </div>
              <div className="flow-desc">页面 Canvas / TextLayer 像素只由 PDF + scale 决定；内容在预留容器内向下生长</div>
              <div className="flow-foot">页面矩形改动恒为 0</div>
            </div>
          </div>

          {/* 职责 / 子 Agent 产出 */}
          <div className="am-grid2">
            <section className="am-card">
              <div className="am-card-head">
                <Bot size={15} />
                <h3>主 Agent（协调者）</h3>
              </div>
              <ul className="am-list">
                {(contract?.orchestrator.responsibilities || []).map((r) => (
                  <li key={r}>
                    <Check size={13} />
                    <span>{r}</span>
                  </li>
                ))}
              </ul>
              <div className="am-mustnot">
                <div className="am-mustnot-title">
                  <Ban size={13} />
                  硬性禁止（由工具层兜底）
                </div>
                {(contract?.orchestrator.mustNot || []).map((r) => (
                  <div key={r} className="am-mustnot-item">
                    {r}
                  </div>
                ))}
              </div>
            </section>

            <section className="am-card">
              <div className="am-card-head">
                <Layers size={15} />
                <h3>子 Agent → 产出 → 填入哪里</h3>
              </div>
              <div className="am-subagents">
                {(contract?.subAgents || []).map((s) => (
                  <div key={s.id} className="am-subagent">
                    <div className="am-subagent-top">
                      <b>{s.name}</b>
                      <code>{s.slot}</code>
                    </div>
                    <div className="am-subagent-out">{s.output}</div>
                    <div className="am-subagent-mode">{s.mode}</div>
                  </div>
                ))}
              </div>
            </section>
          </div>

          {/* MCP 工具 */}
          <section className="am-card">
            <div className="am-card-head">
              <Wrench size={15} />
              <h3>暴露给 Pi-Agent 的 MCP 工具（只读上下文 + 白名单写入）</h3>
            </div>
            <div className="am-table-wrap">
              <table className="am-table">
                <thead>
                  <tr>
                    <th>工具</th>
                    <th>输入</th>
                    <th>产出</th>
                    <th>使用方</th>
                    <th>能写几何？</th>
                  </tr>
                </thead>
                <tbody>
                  {(contract?.mcpTools || []).map((t) => (
                    <tr key={t.name}>
                      <td>
                        <code className="tool-name">{t.name}</code>
                      </td>
                      <td>
                        <code className="tool-io">{t.input}</code>
                      </td>
                      <td>{t.output}</td>
                      <td className="tool-used">{t.usedBy.join(" / ")}</td>
                      <td>
                        {t.writesGeometry === false ? (
                          <span className="geo-tag no">否</span>
                        ) : (
                          <span className="geo-tag server" title={String(t.writesGeometry)}>
                            仅服务端
                          </span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          {/* 0 位移保障 */}
          <section className="am-card">
            <div className="am-card-head">
              <ShieldCheck size={15} />
              <h3>0 位移如何被强制保证</h3>
            </div>
            <ol className="am-guarantees">
              {(contract?.zeroDisplacement.guarantees || []).map((g, i) => (
                <li key={i}>
                  <span>{String(i + 1).padStart(2, "0")}</span>
                  <p>{g}</p>
                </li>
              ))}
            </ol>
          </section>

          {/* 回填演练 */}
          <section className="am-card am-sim">
            <div className="am-card-head">
              <Play size={15} />
              <h3>回填演练：子 Agent 返回内容 → MCP 校验 → 固定槽位渲染</h3>
            </div>
            <div className="am-sim-grid">
              <div className="am-sim-left">
                <label className="am-label" htmlFor="sim-slot">
                  选择一个演练槽位
                </label>
                <select id="sim-slot" className="am-select" value={selectedKey} onChange={(e) => { setSelectedKey(e.target.value); setResult(null); }}>
                  {sampleList.map((s) => (
                    <option key={s.key} value={s.key}>
                      {s.label}
                    </option>
                  ))}
                </select>
                {selected && block && (
                  <>
                    <div className="am-sample-meta">
                      <span>{block.mineruLocator}</span>
                      <span>·</span>
                      <span>原段落：{block.text.slice(0, 58)}…</span>
                    </div>
                    <div className="am-sample-content">
                      <Markdown compact>{selected.content}</Markdown>
                    </div>
                    <div className="am-sim-btns">
                      <button type="button" className="np-btn primary" disabled={!!running} onClick={() => runPreview("fill")}>
                        {running === "fill" ? <Loader2 size={14} className="spin" /> : <Play size={14} />}
                        {running === "fill" ? "校验中…" : "模拟子 Agent 回填并校验"}
                      </button>
                      <button type="button" className="np-btn danger-ghost" disabled={!!running} onClick={() => runPreview("forbidden")} title="给回填载荷塞入 rects 与 style，验证工具层会拒绝">
                        {running === "forbidden" ? <Loader2 size={14} className="spin" /> : <Ban size={14} />}
                        尝试夹带坐标（应被拒绝）
                      </button>
                    </div>
                  </>
                )}
              </div>
              <div className="am-sim-right">
                <div className="am-label">工具返回</div>
                {!result ? (
                  <div className="am-sim-empty">
                    <Workflow size={18} />
                    <span>点击左侧按钮，观察 MCP 工具层的校验结果。回填成功后，对应段落的聚焦卡片会立即多出一段内容，而页面像素与段落位置保持不变。</span>
                  </div>
                ) : (
                  <div className={`am-result ${result.kind}`}>
                    <div className="am-result-head">
                      {result.kind === "ok" ? <Check size={15} /> : <AlertTriangle size={15} />}
                      <code>{result.body?.code || (result.kind === "rejected" ? "REJECTED" : "ERROR")}</code>
                      <span className="am-result-status">HTTP {result.status}</span>
                    </div>
                    {result.kind === "ok" && (
                      <>
                        <div className="am-result-msg">{result.body?.zeroDisplacement?.note}</div>
                        <div className="am-hash-row">
                          <div>
                            <span>before</span>
                            <code>{result.body?.zeroDisplacement?.geometryHashBefore}</code>
                          </div>
                          <ArrowRight size={13} />
                          <div>
                            <span>after</span>
                            <code>{result.body?.zeroDisplacement?.geometryHashAfter}</code>
                          </div>
                          <span className="hash-eq">unchanged ✓</span>
                        </div>
                        <div className="am-result-kv">
                          <span>写入字段</span>
                          <code>
                            blocks[{result.body.blockId}].{result.body.rawField}
                          </code>
                        </div>
                        <div className="am-result-kv">
                          <span>页面矩形改动</span>
                          <code>{result.body?.zeroDisplacement?.pageRectsTouched} 个</code>
                        </div>
                        {existing && (
                          <div className="am-applied-note">
                            <Check size={12} />
                            已填入当前会话的槽位，可在聚焦卡片查看
                          </div>
                        )}
                        {result.item && (
                          <button
                            type="button"
                            className="np-btn small"
                            onClick={() => {
                              onClose();
                              onGoToBlock(result.item!.blockId);
                            }}
                          >
                            <ArrowUpRight size={13} />
                            去该段落的聚焦卡片查看
                          </button>
                        )}
                      </>
                    )}
                    {result.kind === "rejected" && (
                      <>
                        <div className="am-result-msg">{result.body?.message}</div>
                        <div className="am-result-kv">
                          <span>检测到的非法字段</span>
                          <code>{(result.body?.forbidden || []).join(", ")}</code>
                        </div>
                        <div className="am-result-kv">
                          <span>处理结果</span>
                          <code>请求被拒绝 · 槽位未被写入 · 版式未受影响</code>
                        </div>
                      </>
                    )}
                    {result.kind === "error" && <div className="am-result-msg">{result.body?.message || "请求失败"}</div>}
                  </div>
                )}
              </div>
            </div>
          </section>

          <div className="am-note">
            <strong>本轮验证边界：</strong>
            不接入本地大模型，也不调用云端 Pi-Agent。以上“子 Agent 回填”使用本地预置样本模拟云端返回结构，用来验证：① 内容应该填进哪些槽位；② 工具层如何强制 0 位移；③ 后续 Pi-Agent 只需暴露哪些 MCP 工具。解析层当前为 PyMuPDF 代理（
            <code>parseTier: proxy</code>），manifest 字段已按 MinerU 契约预留。
          </div>
        </div>
      </div>
    </div>
  );
}
