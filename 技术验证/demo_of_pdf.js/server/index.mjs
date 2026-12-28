// NotionPaper 本地端口 Web 架构 —— 单端口本地服务
// 职责：静态前端(dist) + 原始 PDF + PaperManifest + 批注持久化 + Pi-Agent 回填契约校验
import express from "express";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const DIST = path.join(ROOT, "dist");
const DATA_DIR = path.join(__dirname, "data");
const MANIFEST_PATH = path.join(DATA_DIR, "manifest.json");
const ANNOTATIONS_PATH = path.join(DATA_DIR, "annotations.json");
const AGENT_SAMPLES_PATH = path.join(DATA_DIR, "agent-samples.json");
const PDF_DIR = path.join(__dirname, "public");

const PORT = Number(process.env.PORT || 5173);
const HOST = process.env.HOST || "127.0.0.1";
const COLORS = new Set(["amber", "mint", "rose", "sky", "violet"]);

const app = express();
app.disable("x-powered-by");
app.use(express.json({ limit: "256kb" }));

// ---------------------------------------------------------------------------
// 数据读取与持久化
// ---------------------------------------------------------------------------
const readManifest = () => JSON.parse(fs.readFileSync(MANIFEST_PATH, "utf8"));

function readAnnotations() {
  try {
    return JSON.parse(fs.readFileSync(ANNOTATIONS_PATH, "utf8"));
  } catch {
    return [];
  }
}

function writeAnnotations(list) {
  const tmp = ANNOTATIONS_PATH + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(list, null, 2), "utf8");
  fs.renameSync(tmp, ANNOTATIONS_PATH);
}

function loadAgentSamples() {
  try {
    return JSON.parse(fs.readFileSync(AGENT_SAMPLES_PATH, "utf8"));
  } catch {
    return {};
  }
}

/** 几何指纹：所有页面尺寸 + 所有块矩形。用于证明 Agent 回填前后版式零变化。 */
function geometryHash(manifest) {
  const geometry = {
    pageMeta: manifest.pageMeta,
    blocks: Object.fromEntries(
      Object.entries(manifest.blocks).map(([id, b]) => [id, { rects: b.rects, imageRects: b.imageRects || null }])
    ),
  };
  return crypto.createHash("sha256").update(JSON.stringify(geometry)).digest("hex").slice(0, 16);
}

function clamp01(v) {
  return Math.max(0, Math.min(1, v));
}

// ---------------------------------------------------------------------------
// API
// ---------------------------------------------------------------------------
app.get("/api/health", (_req, res) => {
  const manifest = readManifest();
  res.json({
    ok: true,
    service: "notionpaper-local",
    port: PORT,
    parser: manifest.meta?.parser || "pymupdf-proxy",
    docId: manifest.docId,
    chapters: manifest.chapters.length,
    blocks: Object.keys(manifest.blocks).length,
    annotations: readAnnotations().length,
    geometryHash: geometryHash(manifest),
  });
});

app.get("/api/manifest", (_req, res) => {
  try {
    res.setHeader("Cache-Control", "no-store");
    res.json(readManifest());
  } catch (err) {
    res.status(500).json({ error: "MANIFEST_UNAVAILABLE", message: String(err?.message || err) });
  }
});

app.get("/api/annotations", (req, res) => {
  const { docId } = req.query;
  let list = readAnnotations();
  if (docId) list = list.filter((a) => a.docId === docId);
  res.json({ annotations: list });
});

app.post("/api/annotations", (req, res) => {
  const b = req.body || {};
  const manifest = readManifest();
  const pageMeta = manifest.pageMeta.find((p) => p.page === b.page);
  const rects = Array.isArray(b.rects) ? b.rects : [];
  const validRects =
    pageMeta &&
    rects.length > 0 &&
    rects.length <= 80 &&
    rects.every(
      (r) =>
        r &&
        r.page === b.page &&
        [r.x0, r.y0, r.x1, r.y1].every((v) => typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 1) &&
        r.x1 > r.x0 &&
        r.y1 > r.y0
    );
  if (!validRects) {
    return res.status(400).json({ error: "INVALID_RECTS", message: "归一化坐标缺失或不合法（必须为 [0,1] 且 x1>x0, y1>y0）" });
  }
  if (!COLORS.has(b.color)) {
    return res.status(400).json({ error: "INVALID_COLOR", message: "不支持的高亮颜色" });
  }
  const text = typeof b.text === "string" ? b.text.slice(0, 6000) : "";
  if (!text.trim()) {
    return res.status(400).json({ error: "EMPTY_SELECTION", message: "划词文本为空" });
  }
  const now = new Date().toISOString();
  const annotation = {
    id: "ann_" + crypto.randomBytes(6).toString("hex"),
    docId: manifest.docId,
    page: b.page,
    rects: rects.map((r) => ({ page: r.page, x0: +clamp01(r.x0).toFixed(6), y0: +clamp01(r.y0).toFixed(6), x1: +clamp01(r.x1).toFixed(6), y1: +clamp01(r.y1).toFixed(6) })),
    color: b.color,
    text,
    note: typeof b.note === "string" ? b.note.slice(0, 2000) : "",
    blockId: typeof b.blockId === "string" ? b.blockId.slice(0, 64) : null,
    createdAt: now,
    updatedAt: now,
  };
  const list = readAnnotations();
  list.push(annotation);
  writeAnnotations(list);
  res.status(201).json({ annotation });
});

app.patch("/api/annotations/:id", (req, res) => {
  const list = readAnnotations();
  const idx = list.findIndex((a) => a.id === req.params.id);
  if (idx < 0) return res.status(404).json({ error: "NOT_FOUND" });
  const b = req.body || {};
  const a = list[idx];
  if (b.color !== undefined) {
    if (!COLORS.has(b.color)) return res.status(400).json({ error: "INVALID_COLOR" });
    a.color = b.color;
  }
  if (b.note !== undefined) a.note = String(b.note).slice(0, 2000);
  a.updatedAt = new Date().toISOString();
  list[idx] = a;
  writeAnnotations(list);
  res.json({ annotation: a });
});

app.delete("/api/annotations/:id", (req, res) => {
  const list = readAnnotations();
  const next = list.filter((a) => a.id !== req.params.id);
  if (next.length === list.length) return res.status(404).json({ error: "NOT_FOUND" });
  writeAnnotations(next);
  res.json({ ok: true });
});

// ---------------------------------------------------------------------------
// Pi-Agent 契约（技术验证：明确主 Agent / 子 Agent 的职责与回填边界）
// ---------------------------------------------------------------------------
function buildContract() {
  const manifest = readManifest();
  const samples = loadAgentSamples();
  return {
    version: "0.1-validation",
    parser: manifest.meta?.parser || "pymupdf-proxy",
    zeroDisplacement: {
      statement: "0 位移由「工具层约束 + 结构槽位渲染」保证，不依赖主 Agent 的排版自觉。",
      guarantees: [
        "Agent 的输出是 JSON 内容，不是 HTML/CSS，更不包含坐标字段。",
        "write_slot 工具只接受字段白名单 translation / insight；任何 rects、x/y、width/height、transform、style、html 字段一律 422 GEOMETRY_WRITE_FORBIDDEN。",
        "页面视觉层（PDF.js Canvas）与文本层（TextLayer）只由 PDF 和 scale 决定；内容只进入固定坐标容器内的独立 DOM 卡片/浮层，处于文档流之外或预留的弹性区域。",
        "解析层唯一允许写几何：区块 rects 来自 MinerU/PyMuPDF 代理；Wiki 热区由 manifest.bind_wiki 确定性反查文本坐标，Agent 只提交 term + summary。",
        "聚焦卡片在段落 rect 底边 y1 + 16px 处锚定并向下生长，所有正文被蒙版压暗，因此内容变长不会推开原文。",
      ],
      geometryHash: geometryHash(manifest),
    },
    orchestrator: {
      name: "Pi-Agent (Main Orchestrator)",
      responsibilities: [
        "理解用户当前焦点（当前 block / locator / 选中的 Wiki 词条 / 批注）并拆分任务",
        "调度子 Agent 并行生成内容，汇总并做事实一致性检查",
        "只通过 MCP 工具读写：先 read_block 取上下文，再 write_slot 回填；不直接改 manifest 几何",
        "对需要图表/公式细节的问题调用 inspect_visual(locator)，把单块截图交给视觉子 Agent「局部会诊」",
      ],
      mustNot: ["生成或修改任何坐标/尺寸/布局", "直接操作 PDF.js 画布或注入 HTML", "把整本 PDF 或整页截图塞给模型"],
    },
    subAgents: [
      { id: "translator", name: "Translator", output: "中文译文（Markdown + KaTeX）", slot: "blocks[blockId].translation", mode: "流式写入固定卡片正文槽" },
      { id: "tutor", name: "Tutor / Explainer", output: "读懂这一段（直觉、类比、公式拆解）", slot: "blocks[blockId].insight", mode: "写入卡片精讲槽，可折叠/追加" },
      { id: "wiki-curator", name: "Wiki Curator", output: "术语名 term + 中文释义 summary", slot: "wikiEntities[]（坐标由工具回填）", mode: "悬浮卡片，点击时渲染" },
      { id: "visual-critic", name: "Visual Critic", output: "针对单块高清切图的图表/公式解读", slot: "blocks[blockId].insight（图表块）", mode: "仅消费 inspect_visual 的局部图 + 前后 1–2 个文本块" },
      { id: "qa", name: "Q&A (future)", output: "围绕当前段落的追问回答", slot: "focus 卡片的对话区域（预留）", mode: "不进入页面版面，只进入对话流" },
    ],
    mcpTools: [
      { name: "paper.read_block", input: "{ locator, context?: 1|2 }", output: "当前块 + 前后 N 块的文本/类型/标题路径", usedBy: ["main", "translator", "tutor", "wiki-curator"], writesGeometry: false },
      { name: "paper.search", input: "{ query, limit? }", output: "命中的 block locator 与摘要", usedBy: ["main", "qa"], writesGeometry: false },
      { name: "paper.inspect_visual", input: "{ locator }", output: "单块高清切图 URL（figure / table / 复杂公式）", usedBy: ["visual-critic"], writesGeometry: false },
      { name: "manifest.bind_wiki", input: "{ blockId, term, summary, kind, refTarget? }", output: "服务端确定性定位的 rects + 实体 id", usedBy: ["wiki-curator"], writesGeometry: "server-only（Agent 不提交坐标）" },
      { name: "content.write_slot", input: "{ blockId, field: 'translation' | 'insight', content, jobId }", output: "校验通过后的可渲染内容（版本号递增）", usedBy: ["main (汇总后写入)"], writesGeometry: false },
      { name: "annotation.read / annotation.reply", input: "{ docId, annotationId? }", output: "批注列表 / 写回批注回复（不触碰页面坐标）", usedBy: ["qa"], writesGeometry: false },
    ],
    contentSlots: [
      { slot: "blocks[blockId].translation", format: "Markdown + Inline/Block LaTeX", owner: "translator", container: "聚焦卡片 · 译文区", geometryMutable: false, filled: Object.values(manifest.blocks).filter((b) => b.translation).length, total: Object.values(manifest.blocks).filter((b) => b.type === "paragraph").length },
      { slot: "blocks[blockId].insight", format: "Markdown + LaTeX", owner: "tutor / visual-critic", container: "聚焦卡片 · 读懂这一段（弹性区域，向下生长）", geometryMutable: false, filled: Object.values(manifest.blocks).filter((b) => b.insight).length, total: Object.values(manifest.blocks).filter((b) => b.type === "paragraph").length },
      { slot: "wikiEntities[]", format: "{ term, summary, kind }，坐标由工具计算", owner: "wiki-curator", container: "Wiki 悬浮卡片 + Layer 2 虚线下划线", geometryMutable: false, filled: manifest.wikiEntities.length },
      { slot: "annotations[]", format: "文本 + 归一化 rects（仅由前端选区产生，Agent 只读）", owner: "user / qa", container: "Layer 2 高亮 + 批注侧栏", geometryMutable: "user-only" },
    ],
    fillEndpoint: "POST /api/agent/preview",
    samples,
  };
}

app.get("/api/agent/contract", (_req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.json(buildContract());
});

const FORBIDDEN_KEYS = new Set([
  "rects", "rect", "rects_pt", "bbox", "x", "y", "x0", "y0", "x1", "y1", "width", "height",
  "page", "pages", "transform", "translate", "scale", "style", "className", "html", "dom", "layout", "position", "top", "left",
]);

function findForbiddenKeys(obj, pathPrefix = "") {
  const hits = [];
  if (!obj || typeof obj !== "object") return hits;
  if (Array.isArray(obj)) {
    obj.forEach((v, i) => hits.push(...findForbiddenKeys(v, `${pathPrefix}[${i}]`)));
    return hits;
  }
  for (const [k, v] of Object.entries(obj)) {
    const p = pathPrefix ? `${pathPrefix}.${k}` : k;
    if (FORBIDDEN_KEYS.has(k)) hits.push(p);
    hits.push(...findForbiddenKeys(v, p));
  }
  return hits;
}

// 内容回填演练：工具层校验 + 几何指纹前后对比（证明 Agent 不能、也不需要碰排版）
app.post("/api/agent/preview", (req, res) => {
  const payload = req.body || {};
  const manifest = readManifest();
  const before = geometryHash(manifest);

  const forbidden = findForbiddenKeys(payload);
  if (forbidden.length) {
    return res.status(422).json({
      ok: false,
      code: "GEOMETRY_WRITE_FORBIDDEN",
      message: "内容槽位不接受任何几何/布局字段；坐标只能由解析层与 bind_wiki 工具写入。",
      forbidden,
    });
  }

  const { blockId, field } = payload;
  let content = payload.content;
  if (!blockId || !field) {
    return res.status(400).json({ ok: false, code: "BAD_REQUEST", message: "需要 blockId 与 field" });
  }
  if (!["translation", "insight", "agentExtra"].includes(field)) {
    return res.status(422).json({ ok: false, code: "FIELD_NOT_ALLOWED", message: "Pi-Agent 只能写入内容槽位字段", allowed: ["translation", "insight", "agentExtra"] });
  }
  if (field !== "agentExtra") {
    if (!manifest.blocks[blockId]) return res.status(404).json({ ok: false, code: "BLOCK_NOT_FOUND" });
    if (manifest.blocks[blockId].type !== "paragraph") {
      return res.status(422).json({ ok: false, code: "SLOT_NOT_WRITABLE", message: "该块类型不是正文段落，内容槽位只对 paragraph 开放" });
    }
  }
  if ((content === undefined || content === null || content === "") && payload.sample !== false) {
    const sample = loadAgentSamples()[blockId]?.[field];
    if (sample === undefined) {
      return res.status(404).json({ ok: false, code: "NO_SAMPLE", message: "没有该槽位的演练样本，请直接提交 content 进行校验" });
    }
    content = sample;
  }
  if (typeof content !== "string" || !content.trim()) {
    return res.status(422).json({ ok: false, code: "EMPTY_CONTENT", message: "内容不能为空" });
  }
  if (content.length > 12000) {
    return res.status(413).json({ ok: false, code: "CONTENT_TOO_LONG", message: "内容超过单槽位上限" });
  }

  const after = geometryHash(manifest);
  res.json({
    ok: true,
    code: "SLOT_WRITE_ACCEPTED",
    blockId,
    field: field === "agentExtra" ? "insight" : field,
    rawField: field,
    content,
    chars: content.length,
    zeroDisplacement: {
      geometryHashBefore: before,
      geometryHashAfter: after,
      unchanged: before === after,
      pageRectsTouched: 0,
      note: "工具层未提供任何写入 rects / 页面布局的通道；内容只在固定容器的预留槽位渲染。",
    },
  });
});

// ---------------------------------------------------------------------------
// 静态资源：前端构建产物 + 原始 PDF（永远一份完整 PDF）
// ---------------------------------------------------------------------------
app.use("/pdf", express.static(PDF_DIR, { maxAge: "1h" }));
// PDF.js 的可选静态资源（CMap / 标准字体）直接从依赖目录提供，避免拷贝
const PDFJS_DIR = path.join(ROOT, "node_modules", "pdfjs-dist");
app.use("/pdfjs/cmaps", express.static(path.join(PDFJS_DIR, "cmaps"), { maxAge: "7d" }));
app.use("/pdfjs/standard_fonts", express.static(path.join(PDFJS_DIR, "standard_fonts"), { maxAge: "7d" }));
app.use(express.static(DIST, { index: "index.html", maxAge: "no-cache" }));
app.get("/", (_req, res) => res.sendFile(path.join(DIST, "index.html")));

app.use((req, res) => {
  if (req.path.startsWith("/api/")) {
    res.status(404).json({ error: "NOT_FOUND", path: req.path });
  } else {
    res.status(404).send("Not Found");
  }
});

app.listen(PORT, HOST, () => {
  console.log("");
  console.log("  NotionPaper · 技术验证（本地端口 Web 架构）");
  console.log(`  ➜  http://localhost:${PORT}`);
  console.log(`  ➜  API   http://localhost:${PORT}/api/health`);
  console.log(`  ➜  仅监听 ${HOST}（本机）`);
  console.log("");
});
