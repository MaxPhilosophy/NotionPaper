// NotionPaper 技术验证 —— 端到端自检（API 契约 + 浏览器实测 + 0 位移不变量）
// 运行前提：本地服务已启动（npm start → http://localhost:5173），已执行 npm run build。
// 运行方式：npm run verify
import { chromium } from "playwright-core";
import fs from "node:fs";
import path from "node:path";

const BASE = process.env.BASE_URL || "http://localhost:5173";
const CHROME = process.env.CHROME_PATH || "C:/Program Files/Google/Chrome/Application/chrome.exe";
const outDir = path.resolve("screenshots");
fs.mkdirSync(outDir, { recursive: true });

const results = [];
let currentSection = "";
function section(title) {
  currentSection = title;
  console.log(`\n=== ${title} ===`);
}
function check(name, ok, detail = "") {
  results.push({ section: currentSection, name, ok: !!ok, detail: String(detail ?? "") });
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${detail !== "" ? `  — ${detail}` : ""}`);
}
const near = (a, b, eps = 0.6) => Math.abs(a - b) <= eps;

async function api(pathname, opts) {
  const res = await fetch(BASE + pathname, opts);
  let body = null;
  try {
    body = await res.json();
  } catch {
    /* non-json */
  }
  return { status: res.status, ok: res.ok, body };
}
const postJson = (pathname, payload, method = "POST") =>
  api(pathname, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
const preview = (payload) => postJson("/api/agent/preview", payload);

// ---------------------------------------------------------------------------
// 0. 服务与静态资源
// ---------------------------------------------------------------------------
section("0. 本地服务与单一原始 PDF");
const health0 = await api("/api/health");
check("GET /api/health 可用", health0.status === 200 && health0.body?.ok === true, JSON.stringify(health0.body));
const initialHash = health0.body?.geometryHash;
const manifest = (await api("/api/manifest")).body;
const contract = (await api("/api/agent/contract")).body;
const initialAnnotations = ((await api(`/api/annotations?docId=${manifest.docId}`)).body?.annotations || []).map((a) => a.id);

const servedPdf = await fetch(BASE + manifest.pdfUrl);
const pdfBuf = Buffer.from(await servedPdf.arrayBuffer());
check("原始 PDF 以单文件完整提供", servedPdf.ok && pdfBuf.subarray(0, 5).toString() === "%PDF-" && pdfBuf.length > 100_000 && pdfBuf.subarray(-64).toString("latin1").includes("%%EOF"), `${manifest.pdfUrl} · ${pdfBuf.length} bytes`);
const localPdf = path.join("server", "public", "paper.pdf");
if (fs.existsSync(localPdf)) {
  check("服务端 PDF 与本地副本逐字节一致", Buffer.compare(pdfBuf, fs.readFileSync(localPdf)) === 0);
}
const nestPdf = path.resolve("..", "NIPS-2017-attention-is-all-you-need-Paper.pdf");
if (fs.existsSync(nestPdf)) {
  check("服务端 PDF 与原始论文 PDF 逐字节一致（未拆分/未改写）", Buffer.compare(pdfBuf, fs.readFileSync(nestPdf)) === 0);
}
const unknownApi = await api("/api/does-not-exist");
check("未知 API 返回 JSON 404", unknownApi.status === 404 && unknownApi.body?.error === "NOT_FOUND");

// ---------------------------------------------------------------------------
// 1. PaperManifest 契约字段
// ---------------------------------------------------------------------------
section("1. PaperManifest 结构与 MinerU 契约预留字段");
const blocks = Object.values(manifest.blocks);
const paragraphs = manifest.blockOrder.filter((id) => manifest.blocks[id]?.type === "paragraph");
const typeCount = {};
for (const b of blocks) typeCount[b.type] = (typeCount[b.type] || 0) + 1;
check("页面与区块数量", manifest.pageMeta.length === 11 && blocks.length === 134 && paragraphs.length === 56 && manifest.chapters.length === 24, `pages=${manifest.pageMeta.length} blocks=${blocks.length} paragraphs=${paragraphs.length} chapters=${manifest.chapters.length}`);
check("区块类型分布", typeCount.figure === 2 && typeCount.table === 3 && typeCount.equation === 5 && typeCount.heading === 23 && typeCount.reference === 32 && typeCount.footnote === 4, JSON.stringify(typeCount));
check("Wiki 词条与译文/精讲覆盖", manifest.wikiEntities.length === 67 && paragraphs.every((id) => !!manifest.blocks[id].translation) && paragraphs.filter((id) => !!manifest.blocks[id].insight).length === 32, `wiki=${manifest.wikiEntities.length} translation=56/56 insight=32/56`);

const contractFieldsOk = blocks.every(
  (b) =>
    typeof b.mineruLocator === "string" &&
    new RegExp(`^doc:attn17/tier:proxy/page:${b.page}/block:\\d+$`).test(b.mineruLocator) &&
    b.parseTier === "proxy" &&
    typeof b.hasVisualAsset === "boolean" &&
    b.hasVisualAsset === ["figure", "table", "equation"].includes(b.type)
);
check("全部区块带 mineruLocator / parseTier / hasVisualAsset", contractFieldsOk, blocks[0]?.mineruLocator);
const rectsOk = blocks.every((b) =>
  b.rects.length > 0 &&
  b.rects.every((r) => Number.isInteger(r.page) && r.page >= 1 && r.page <= 11 && [r.x0, r.y0, r.x1, r.y1].every((v) => Number.isFinite(v) && v >= 0 && v <= 1) && r.x1 > r.x0 && r.y1 > r.y0)
);
check("全部区块矩形已归一化到 [0,1]", rectsOk);
const figureBlocks = blocks.filter((b) => b.type === "figure");
check("插图块带原图裁剪矩形（用于原色贴回）", figureBlocks.length === 2 && figureBlocks.every((b) => Array.isArray(b.imageRects) && b.imageRects.length > 0), figureBlocks.map((b) => `${b.id}:${b.imageRects?.length}`).join(" "));
check("解析层如实标注为 PyMuPDF 代理", manifest.meta?.parser === "pymupdf-proxy", manifest.meta?.parser);

// ---------------------------------------------------------------------------
// 2. Pi-Agent 契约与工具层白名单校验
// ---------------------------------------------------------------------------
section("2. Pi-Agent 契约：子 Agent 产出槽位 / MCP 工具 / 工具层拒绝几何字段");
check("契约版本与几何指纹", contract.version === "0.1-validation" && contract.zeroDisplacement.geometryHash === initialHash && contract.parser === "pymupdf-proxy", `v${contract.version} hash=${contract.zeroDisplacement.geometryHash}`);
check("主协调 Agent 职责与硬性禁止", contract.orchestrator.responsibilities.length === 4 && contract.orchestrator.mustNot.length === 3);
const subNames = contract.subAgents.map((s) => s.id);
check("子 Agent → 产出 → 槽位映射", JSON.stringify(subNames) === JSON.stringify(["translator", "tutor", "wiki-curator", "visual-critic", "qa"]) && contract.subAgents.every((s) => s.output && s.slot), subNames.join(", "));
const toolNames = contract.mcpTools.map((t) => t.name);
check("MCP 工具清单（只读 + 白名单写）", toolNames.length === 6 && toolNames.includes("paper.read_block") && toolNames.includes("content.write_slot") && toolNames.includes("manifest.bind_wiki") && contract.mcpTools.every((t) => t.writesGeometry === false || t.name === "manifest.bind_wiki"), toolNames.join(", "));
const [slotTrans, slotInsight, slotWiki, slotAnn] = contract.contentSlots;
check("内容槽位清单与填充统计", contract.contentSlots.length === 4 && slotTrans.filled === 56 && slotTrans.total === 56 && slotInsight.filled === 32 && slotInsight.total === 56 && slotWiki.filled === 67 && slotAnn.geometryMutable === "user-only" && contract.contentSlots.every((s) => s.geometryMutable !== true));
check("0 位移保障条目（5 条）", contract.zeroDisplacement.guarantees.length === 5 && contract.zeroDisplacement.guarantees[0].includes("不是 HTML/CSS"));

const baseSamples = await preview({ blockId: "blk_p6_07", field: "insight" });
check("合法回填：insight 槽位被接受（HTTP 200）", baseSamples.status === 200 && baseSamples.body?.ok && baseSamples.body.code === "SLOT_WRITE_ACCEPTED" && baseSamples.body.content.length > 0, baseSamples.body?.code);
check("合法回填：geometryHash 前后一致且页面矩形改动为 0", baseSamples.body?.zeroDisplacement.geometryHashBefore === initialHash && baseSamples.body?.zeroDisplacement.geometryHashAfter === initialHash && baseSamples.body?.zeroDisplacement.unchanged === true && baseSamples.body?.zeroDisplacement.pageRectsTouched === 0, `${baseSamples.body?.zeroDisplacement.geometryHashBefore} → ${baseSamples.body?.zeroDisplacement.geometryHashAfter}`);
const transPreview = await preview({ blockId: "blk_p1_11", field: "translation", content: "校验用译文（不落盘）", sample: false });
check("合法回填：translation 槽位被接受且不动几何", transPreview.status === 200 && transPreview.body?.zeroDisplacement.unchanged === true);
const forbidden1 = await preview({ blockId: "blk_p6_07", field: "insight", content: "x", rects: [{ page: 9, x0: 0.1, y0: 0.1, x1: 0.5, y1: 0.2 }], style: "position:absolute" });
check("夹带 rects/style：422 GEOMETRY_WRITE_FORBIDDEN", forbidden1.status === 422 && forbidden1.body?.code === "GEOMETRY_WRITE_FORBIDDEN" && forbidden1.body.forbidden.includes("rects") && forbidden1.body.forbidden.includes("style") && forbidden1.body.forbidden.includes("rects[0].page"), `forbidden=[${forbidden1.body?.forbidden?.join(", ")}]`);
const forbidden2 = await preview({ blockId: "blk_p6_07", field: "insight", content: "x", layout: { top: 10 }, transform: "translateY(-20px)", html: "<div/>" });
check("夹带 layout/transform/html：同样被拒绝", forbidden2.status === 422 && forbidden2.body?.code === "GEOMETRY_WRITE_FORBIDDEN" && ["layout", "transform", "html"].every((k) => forbidden2.body.forbidden.includes(k)));
const forbidden3 = await preview({ blockId: "blk_p6_07", field: "width", content: "x" });
check("非白名单字段：422 FIELD_NOT_ALLOWED", forbidden3.status === 422 && forbidden3.body?.code === "FIELD_NOT_ALLOWED");
const notPara = await preview({ blockId: "blk_p3_01", field: "insight", content: "x" });
check("非段落块不允许写内容槽位：422 SLOT_NOT_WRITABLE", notPara.status === 422 && notPara.body?.code === "SLOT_NOT_WRITABLE");
const noBlock = await preview({ blockId: "blk_nope", field: "insight", content: "x" });
check("不存在的块：404 BLOCK_NOT_FOUND", noBlock.status === 404 && noBlock.body?.code === "BLOCK_NOT_FOUND");
const emptyContent = await preview({ blockId: "blk_p6_07", field: "insight", content: "   " });
check("空内容：422 EMPTY_CONTENT", emptyContent.status === 422 && emptyContent.body?.code === "EMPTY_CONTENT");
const healthAfterPreview = await api("/api/health");
check("多次回填/拒绝后 manifest 几何指纹仍不变", healthAfterPreview.body?.geometryHash === initialHash);

// ---------------------------------------------------------------------------
// 3. 批注 API（归一化坐标校验 + 持久化）
// ---------------------------------------------------------------------------
section("3. 批注 API：归一化坐标校验与原子持久化");
const goodRects = [{ page: 1, x0: 0.2, y0: 0.3, x1: 0.45, y1: 0.315 }];
const createdAnn = await postJson("/api/annotations", { docId: manifest.docId, page: 1, rects: goodRects, color: "sky", text: "API 校验用选区", note: "", blockId: "blk_p1_13" });
check("创建批注：201 且归一化坐标被接受", createdAnn.status === 201 && createdAnn.body?.annotation?.id?.startsWith("ann_") && createdAnn.body.annotation.color === "sky", createdAnn.body?.annotation?.id);
const annId = createdAnn.body?.annotation?.id;
const badRect = await postJson("/api/annotations", { docId: manifest.docId, page: 1, rects: [{ page: 1, x0: 0.5, y0: 0.3, x1: 0.2, y1: 0.315 }], color: "mint", text: "x" });
check("非法矩形（x1<x0）：400 INVALID_RECTS", badRect.status === 400 && badRect.body?.error === "INVALID_RECTS");
const outOfRange = await postJson("/api/annotations", { docId: manifest.docId, page: 1, rects: [{ page: 1, x0: -0.1, y0: 0.3, x1: 0.2, y1: 0.315 }], color: "mint", text: "x" });
check("越界矩形（<0）：400 INVALID_RECTS", outOfRange.status === 400 && outOfRange.body?.error === "INVALID_RECTS");
const badColor = await postJson("/api/annotations", { docId: manifest.docId, page: 1, rects: goodRects, color: "neon", text: "x" });
check("不支持的颜色：400 INVALID_COLOR", badColor.status === 400 && badColor.body?.error === "INVALID_COLOR");
const emptyText = await postJson("/api/annotations", { docId: manifest.docId, page: 1, rects: goodRects, color: "mint", text: "  " });
check("空选区文本：400 EMPTY_SELECTION", emptyText.status === 400 && emptyText.body?.error === "EMPTY_SELECTION");
const patched = await postJson(`/api/annotations/${annId}`, { color: "violet", note: "API 笔记" }, "PATCH");
check("修改颜色与笔记：200", patched.status === 200 && patched.body?.annotation?.color === "violet" && patched.body.annotation.note === "API 笔记");
const listed = await api(`/api/annotations?docId=${manifest.docId}`);
const persisted = listed.body?.annotations?.find((a) => a.id === annId);
const onDisk = JSON.parse(fs.readFileSync(path.join("server", "data", "annotations.json"), "utf8"));
check("批注已持久化到 server/data/annotations.json", !!persisted && onDisk.some((a) => a.id === annId && a.note === "API 笔记"));
const deleted = await api(`/api/annotations/${annId}`, { method: "DELETE" });
const afterDelete = await api(`/api/annotations?docId=${manifest.docId}`);
check("删除批注：从列表与磁盘移除", deleted.status === 200 && deleted.body?.ok === true && !afterDelete.body.annotations.some((a) => a.id === annId));

// ---------------------------------------------------------------------------
// 4. 浏览器端到端
// ---------------------------------------------------------------------------
const chapterById = Object.fromEntries(manifest.chapters.map((c) => [c.id, c]));
const browser = await chromium.launch({ executablePath: CHROME, headless: true, args: ["--no-sandbox", "--disable-gpu", "--font-render-hinting=none"] });
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
const page = await ctx.newPage();
page.setDefaultTimeout(8000);
const consoleErrors = [];
const pageErrors = [];
page.on("console", (m) => {
  if (m.type() !== "error") return;
  const t = m.text();
  if (/status of 422/.test(t)) return; // 契约演练中“夹带坐标”被拒绝属于预期 422
  consoleErrors.push(t);
});
page.on("pageerror", (e) => pageErrors.push(e.message));

const wait = (ms) => page.waitForTimeout(ms);

async function waitRendered(pn, timeout = 10000) {
  await page.waitForFunction(
    (pn) => {
      const pg = document.querySelector(`.pdf-page[data-page="${pn}"]`);
      const c = pg?.querySelector(".layer-canvas");
      return !!c && c.width > 0 && pg.querySelectorAll(".textLayer span").length > 20 && !pg.querySelector(".page-loading");
    },
    pn,
    { timeout }
  );
}

async function resetHome() {
  await page.goto(BASE + "/", { waitUntil: "domcontentloaded" });
  await page.waitForSelector(".pdf-page canvas");
  await waitRendered(1, 15000);
  await wait(250);
}

async function ensureTreePath(chapterId) {
  const chain = [];
  let cur = chapterById[chapterId]?.parentId ?? null;
  while (cur) {
    chain.unshift(cur);
    cur = chapterById[cur]?.parentId ?? null;
  }
  for (const a of chain) {
    await page.waitForSelector(`.tree-item[data-chapter="${a}"]`);
    const caret = page.locator(`.tree-item[data-chapter="${a}"] .tree-caret`);
    if (await caret.count()) {
      const open = await caret.evaluate((el) => el.classList.contains("open"));
      if (!open) {
        await caret.click();
        await wait(200);
      }
    }
  }
}

async function clickChapter(chapterId, settle = 1300) {
  await ensureTreePath(chapterId);
  await page.locator(`.tree-item[data-chapter="${chapterId}"]`).click();
  await wait(settle);
}

/** 滚动阅读区，使区块的某个矩形出现在视口中部；返回页面元素与归一化矩形 */
async function bringBlockIntoView(blockId, rectIndex = 0) {
  const r = manifest.blocks[blockId].rects[rectIndex];
  const sel = `.pdf-page[data-page="${r.page}"]`;
  await page.waitForSelector(sel);
  await waitRendered(r.page);
  let box = await page.locator(sel).boundingBox();
  for (let i = 0; i < 5; i++) {
    const cy = box.y + ((r.y0 + r.y1) / 2) * box.height;
    if (cy >= 140 && cy <= 740) break;
    await page.evaluate((delta) => {
      document.querySelector(".reader-scroll").scrollTop += delta;
    }, cy - 400);
    await wait(450);
    box = await page.locator(sel).boundingBox();
  }
  return { box, r };
}

async function clickParagraph(blockId, rectIndex = 0) {
  const { box, r } = await bringBlockIntoView(blockId, rectIndex);
  const x = box.x + (r.x0 + 0.55 * (r.x1 - r.x0)) * box.width;
  const y = box.y + ((r.y0 + r.y1) / 2) * box.height;
  await page.mouse.click(x, y);
  await wait(900);
}

/** 页面在文档坐标系中的几何（与视口滚动无关） */
async function measurePage(pn) {
  return page.evaluate((pn) => {
    const slot = document.querySelector(`.page-slot[data-page-slot="${pn}"]`);
    const pg = slot?.querySelector(`.pdf-page[data-page="${pn}"]`);
    if (!slot || !pg) return null;
    const m = slot.style.transform.match(/translateY\(([-\d.]+)px\)/);
    const ty = m ? parseFloat(m[1]) : NaN;
    const canvas = pg.querySelector(".layer-canvas");
    return {
      slotTy: ty,
      slotH: slot.offsetHeight,
      pageOffsetLeft: pg.offsetLeft,
      pageOffsetTop: pg.offsetTop,
      docTop: ty + pg.offsetTop,
      docLeft: pg.offsetLeft,
      W: pg.offsetWidth,
      H: pg.offsetHeight,
      canvasW: canvas?.width ?? 0,
      canvasH: canvas?.height ?? 0,
      spans: pg.querySelectorAll(".textLayer span").length,
    };
  }, pn);
}

function pageGeometryDiff(a, b) {
  if (!a || !b) return { same: false, diff: "missing" };
  const keys = ["docTop", "docLeft", "W", "H", "slotTy", "slotH", "pageOffsetLeft", "pageOffsetTop", "canvasW", "canvasH", "spans"];
  const diffs = keys.filter((k) => a[k] !== b[k]);
  return { same: diffs.length === 0, diff: diffs.map((k) => `${k}:${a[k]}→${b[k]}`).join(", ") };
}

async function anchorInfo() {
  return page.evaluate(() => {
    const wrap = document.querySelector(".focus-card-anchor");
    const card = document.querySelector(".focus-card");
    const inner = document.querySelector(".pages-inner");
    if (!wrap || !card || !inner) return null;
    const c = card.getBoundingClientRect();
    const it = inner.getBoundingClientRect();
    return {
      styleTop: parseFloat(wrap.style.top),
      styleLeft: parseFloat(wrap.style.left),
      styleWidth: parseFloat(wrap.style.width),
      cardH: c.height,
      cardTopInDoc: c.top - it.top,
      cardBottomInDoc: c.bottom - it.top,
      innerH: inner.offsetHeight,
    };
  });
}

async function clickHotspot(wiki, blockId, pageNo) {
  const loc = page.locator(`.pdf-page[data-page="${pageNo}"] .np-hotspot[data-wiki="${wiki}"][data-block="${blockId}"]`);
  await loc.waitFor({ state: "attached" });
  await loc.evaluate((el) => el.scrollIntoView({ block: "center", inline: "center" }));
  await wait(450);
  let bb = await loc.boundingBox();
  if (bb.y < 90) {
    await page.evaluate((d) => {
      document.querySelector(".reader-scroll").scrollTop += d;
    }, bb.y - 300);
    await wait(350);
    bb = await loc.boundingBox();
  }
  await page.mouse.click(bb.x + bb.width / 2, bb.y + bb.height / 2);
  await wait(550);
}

let browserFailure = null;
try {
  // -------------------------------------------------------------------------
  // A. 首页
  // -------------------------------------------------------------------------
  section("A. 首页加载：虚拟滚动只挂载视口附近的页面");
  await resetHome();
  const home = await page.evaluate(() => ({
    title: document.querySelector(".doc-title")?.textContent,
    stats: [...document.querySelectorAll(".doc-stats .stat b")].map((e) => e.textContent),
    pagePill: document.querySelector(".page-pill")?.textContent.replace(/\s+/g, " ").trim(),
    desc: document.querySelector(".view-desc")?.textContent,
    pdfPages: document.querySelectorAll(".pdf-page").length,
    canvases: document.querySelectorAll(".pdf-page canvas.layer-canvas").length,
    spans: document.querySelectorAll(".pdf-page .textLayer span").length,
    hotspots: document.querySelectorAll(".np-hotspot").length,
    loading: document.querySelectorAll(".page-loading").length,
  }));
  check("首页标题与文档统计", home.title === "Attention Is All You Need" && JSON.stringify(home.stats) === JSON.stringify(["56", "24", "67"]), `${home.title} · ${home.stats.join("/")}`);
  check("虚拟滚动：11 页中仅挂载视口附近页面", home.pdfPages >= 1 && home.pdfPages <= 4 && home.canvases === home.pdfPages && home.loading === 0, `挂载 ${home.pdfPages} 页 / 画布 ${home.canvases} / 文本 span ${home.spans} / 热区 ${home.hotspots}`);
  check("页码与连续阅读提示", home.pagePill === "第 1 / 11 页" && home.desc.includes("整篇原 PDF 连续滚动"), `${home.pagePill} · ${home.desc}`);
  await page.screenshot({ path: path.join(outDir, "verify-01-home.png") });

  // -------------------------------------------------------------------------
  // B. 聚焦 + 工具层回填 + 0 位移（页面 DOM 几何不变）
  // -------------------------------------------------------------------------
  section("B. 段落聚焦 + Pi-Agent 槽位回填：0 位移不变量");
  await clickChapter("sec_4");
  await waitRendered(6);
  await wait(300);
  const focusRect = manifest.blocks.blk_p6_07.rects[0];
  const g0 = await measurePage(6);
  check("聚焦前第 6 页已完整渲染", !!g0 && g0.canvasW > 0 && g0.spans > 80, `page=${g0?.W}×${g0?.H} canvas=${g0?.canvasW}×${g0?.canvasH} spans=${g0?.spans}`);
  const paraDocY0 = g0.docTop + focusRect.y0 * g0.H;

  await clickParagraph("blk_p6_07");
  const hash1 = await page.evaluate(() => location.hash);
  check("点击正文段落进入聚焦（URL 深链）", hash1 === "#/doc/attention-is-all-you-need/focus/blk_p6_07" && (await page.locator(".focus-card").count()) === 1, hash1);
  const focusDom = await page.evaluate(() => ({
    mask: document.querySelectorAll(".focus-mask").length,
    ring: document.querySelectorAll(".focus-ring").length,
    veil: document.querySelectorAll(".page-dim-veil").length,
    dimPages: document.querySelectorAll(".pdf-page.is-dim-page").length,
    focusPages: document.querySelectorAll(".pdf-page.is-focus-page").length,
    ptrEvents: getComputedStyle(document.querySelector(".pdf-page.is-dim-page .textLayer") || document.body).pointerEvents,
    hotspotsDim: [...document.querySelectorAll(".pdf-page.is-dim-page .layer-hotspots")].filter((el) => getComputedStyle(el).display !== "none").length,
  }));
  check("聚焦胶囊 / 蒙版 / 聚焦环 / 非聚焦页压暗层", (await page.locator(".focus-pill").isVisible()) && focusDom.mask === 1 && focusDom.ring === 1 && focusDom.veil >= 1 && focusDom.focusPages === 1 && focusDom.dimPages === focusDom.veil, `mask=${focusDom.mask} ring=${focusDom.ring} veil=${focusDom.veil} dimPages=${focusDom.dimPages} focusPages=${focusDom.focusPages}`);
  check("被压暗页禁用文本层交互与 Wiki 热区", focusDom.ptrEvents === "none" && focusDom.hotspotsDim === 0, `textLayer pointer-events=${focusDom.ptrEvents} · 压暗页可见热区层=${focusDom.hotspotsDim}`);

  const g1 = await measurePage(6);
  const d1 = pageGeometryDiff(g0, g1);
  check("进入聚焦：页面槽位/画布/文本层文档坐标完全不变", d1.same, d1.diff || "全部一致");
  check("原文段落文档坐标前后一致", near(paraDocY0, g1.docTop + focusRect.y0 * g1.H, 0.001), `${paraDocY0.toFixed(2)} → ${(g1.docTop + focusRect.y0 * g1.H).toFixed(2)}`);

  const a1 = await anchorInfo();
  const expTop = g1.docTop + focusRect.y1 * g1.H + 16;
  const expLeft = focusRect.x0 * g1.W;
  const expW = Math.max(300, (focusRect.x1 - focusRect.x0) * g1.W);
  check("聚焦卡片锚定于段落 rect 底边 y1 + 16px", near(a1.styleTop, expTop, 0.6), `top=${a1.styleTop} 期望=${expTop.toFixed(1)}`);
  check("聚焦卡片与段落列左对齐且等宽", near(a1.styleLeft, expLeft, 0.6) && near(a1.styleWidth, expW, 0.6), `left=${a1.styleLeft}/${expLeft.toFixed(1)} width=${a1.styleWidth}/${expW.toFixed(1)}`);
  check("聚焦卡片不覆盖原文（顶边位于段落底边之下）", a1.cardTopInDoc >= g1.docTop + focusRect.y1 * g1.H, `cardTop=${a1.cardTopInDoc.toFixed(1)} paraBottom=${(g1.docTop + focusRect.y1 * g1.H).toFixed(1)}`);

  check("空 insight 槽位显示「等待 Tutor 子 Agent」占位", (await page.locator(".fc-placeholder").isVisible()) && (await page.locator(".fc-agent-fill").count()) === 0);
  const beforeFill = { g: await measurePage(6), a: await anchorInfo(), innerH: await page.evaluate(() => document.querySelector(".pages-inner").offsetHeight) };
  await page.locator(".fc-placeholder .np-btn").click();
  await page.waitForSelector(".fc-agent-fill", { timeout: 6000 });
  await wait(350);
  const afterFill = { g: await measurePage(6), a: await anchorInfo(), innerH: await page.evaluate(() => document.querySelector(".pages-inner").offsetHeight) };
  const fillBody = await page.locator(".fc-agent-fill-body").innerText();
  check("回填内容进入固定槽位（仅当前会话）", (await page.locator(".fc-agent-fill").count()) === 1 && (await page.locator(".fc-placeholder").count()) === 0 && fillBody.includes("并行度指标"), fillBody.slice(0, 28).replace(/\n/g, " "));
  const d2 = pageGeometryDiff(beforeFill.g, afterFill.g);
  check("回填前后：页面槽位/画布/文本层 DOM 几何完全一致", d2.same, d2.diff || "全部一致");
  check("回填前后：卡片锚点 top/left/width 不变", beforeFill.a.styleTop === afterFill.a.styleTop && beforeFill.a.styleLeft === afterFill.a.styleLeft && beforeFill.a.styleWidth === afterFill.a.styleWidth, `top=${afterFill.a.styleTop}`);
  check("回填前后：卡片顶边不动，高度向下生长", near(beforeFill.a.cardTopInDoc, afterFill.a.cardTopInDoc, 0.6) && afterFill.a.cardBottomInDoc >= beforeFill.a.cardBottomInDoc - 0.6 && afterFill.a.cardH > 0, `top ${beforeFill.a.cardTopInDoc.toFixed(1)}→${afterFill.a.cardTopInDoc.toFixed(1)} · 高 ${beforeFill.a.cardH.toFixed(0)}→${afterFill.a.cardH.toFixed(0)} · 容器 ${beforeFill.innerH}→${afterFill.innerH}`);
  check("回填前后：原文段落文档坐标不变", near(paraDocY0, afterFill.g.docTop + focusRect.y0 * afterFill.g.H, 0.001));
  check("槽位内提示 geometryHash 前后一致", (await page.locator(".fc-fill-meta").innerText()).includes("geometryHash 前后一致") && (await page.locator(".fc-fill-badge").innerText()).includes("零位移回填"));
  const fillToast = await page.locator(".toast").innerText().catch(() => "");
  check("回填 toast 回报 geometryHash 未变", /geometryHash 未变/.test(fillToast), fillToast);
  await page.screenshot({ path: path.join(outDir, "verify-02-focus-agent-fill.png") });

  const nextPara = paragraphs[paragraphs.indexOf("blk_p6_07") + 1];
  await page.locator('.fc-nav button[title="下一段"]').click();
  await wait(900);
  const hashNext = await page.evaluate(() => location.hash);
  check("上一段/下一段：聚焦切换到下一个段落", hashNext === `#/doc/attention-is-all-you-need/focus/${nextPara}` && (await page.locator(".focus-card").count()) === 1, `${nextPara} · ${hashNext}`);
  await page.locator('.fc-nav button[title="上一段"]').click();
  await wait(900);
  check("上一段/下一段：回到原段落", (await page.evaluate(() => location.hash)).endsWith("/focus/blk_p6_07") && (await page.locator(".focus-card").count()) === 1);

  await page.keyboard.press("Escape");
  await wait(500);
  check("Esc 退出聚焦并还原 hash", (await page.locator(".focus-card").count()) === 0 && (await page.locator(".focus-pill").count()) === 0 && (await page.evaluate(() => location.hash)) === "#/doc/attention-is-all-you-need");

  await clickParagraph("blk_p6_07");
  check("再次点击段落可重新聚焦", (await page.locator(".focus-card").count()) === 1);
  await page.goBack();
  await wait(600);
  const hashBack = await page.evaluate(() => location.hash);
  check("浏览器后退退出聚焦", (await page.locator(".focus-card").count()) === 0 && (hashBack === "" || hashBack === "#/doc/attention-is-all-you-need"), `hash="${hashBack}"`);

  await clickParagraph("blk_p6_07");
  await page.locator(".focus-pill").click();
  await wait(450);
  check("点击「段落聚焦中」胶囊退出", (await page.locator(".focus-card").count()) === 0);

  await clickParagraph("blk_p6_07");
  const { box: fb, r: fr } = await bringBlockIntoView("blk_p6_07");
  await page.mouse.click(fb.x + 0.08 * fb.width, fb.y + ((fr.y0 + fr.y1) / 2) * fb.height);
  await wait(500);
  check("点击聚焦蒙版外的空白区域退出", (await page.locator(".focus-card").count()) === 0);

  // -------------------------------------------------------------------------
  // C. 深链刷新 + 跨页段落
  // -------------------------------------------------------------------------
  section("C. 深链直达聚焦 + 跨页段落的蒙版与卡片锚定");
  await page.goto(BASE + "/#/doc/attention-is-all-you-need/focus/blk_p4_08", { waitUntil: "domcontentloaded" });
  await page.waitForSelector(".focus-card", { timeout: 15000 });
  await wait(1600);
  check("深链加载后保持 URL 并直接渲染聚焦卡片", (await page.evaluate(() => location.hash)) === "#/doc/attention-is-all-you-need/focus/blk_p4_08" && (await page.locator(".focus-card").count()) === 1 && (await page.locator(".focus-pill").isVisible()));
  check("聚焦卡片标注所属章节 3.2.2", (await page.locator(".fc-chapter").innerText()).includes("3.2.2"), await page.locator(".fc-chapter").innerText());
  check("跨页段落：蒙版只出现在 p4 与 p5 两页（其余页为压暗层）", (await page.locator('.pdf-page[data-page="4"] .focus-mask').count()) === 1 && (await page.locator('.pdf-page[data-page="5"] .focus-mask').count()) === 1 && (await page.locator(".focus-mask").count()) === 2 && (await page.locator(".page-dim-veil").count()) >= 1, `mask=${await page.locator(".focus-mask").count()} ring=${await page.locator(".focus-ring").count()} veil=${await page.locator(".page-dim-veil").count()}`);
  const crossRects = manifest.blocks.blk_p4_08.rects.slice().sort((a, b) => a.page - b.page || a.y1 - b.y1);
  const lastR = crossRects[crossRects.length - 1];
  const g5 = await measurePage(lastR.page);
  const aCross = await anchorInfo();
  check("跨页段落的卡片锚定在末段矩形（p5）底边 + 16px", !!g5 && near(aCross.styleTop, g5.docTop + lastR.y1 * g5.H + 16, 0.6) && near(aCross.styleLeft, lastR.x0 * g5.W, 0.6), `top=${aCross.styleTop} 期望=${(g5.docTop + lastR.y1 * g5.H + 16).toFixed(1)}`);
  await page.screenshot({ path: path.join(outDir, "verify-03-cross-page-focus.png") });
  await page.keyboard.press("Escape");
  await wait(450);
  check("Esc 关闭跨页聚焦", (await page.locator(".focus-card").count()) === 0);

  // -------------------------------------------------------------------------
  // D. 纸面模式：暗色反色 + 插图真彩贴回 / 原色纸面
  // -------------------------------------------------------------------------
  section("D. 纸面模式：暗色纸面（正文反色 + 插图真彩还原）与原色纸面");
  await resetHome();
  await clickChapter("sec_3_2_2");
  await waitRendered(4);
  await wait(600);
  const darkInfo = await page.evaluate(() => {
    const pg = document.querySelector('.pdf-page[data-page="4"]');
    const filters = [...pg.querySelectorAll(".figure-restore canvas")].map((c) => getComputedStyle(c).filter);
    const canvases = [...pg.querySelectorAll(".figure-restore canvas")];
    let colored = 0;
    let total = 0;
    const dims = [];
    for (const c of canvases) {
      dims.push(`${c.width}×${c.height}`);
      if (!c.width || !c.height) continue;
      const data = c.getContext("2d").getImageData(0, 0, c.width, c.height).data;
      for (let i = 0; i < data.length; i += 12) {
        total++;
        const r = data[i], g = data[i + 1], b = data[i + 2], a = data[i + 3];
        if (a > 128 && Math.max(r, g, b) - Math.min(r, g, b) > 30) colored++;
      }
    }
    return {
      cls: pg.className,
      baseFilter: getComputedStyle(pg.querySelector(".layer-canvas")).filter,
      restores: canvases.length,
      filters,
      dims,
      coloredFrac: total ? colored / total : 0,
    };
  });
  check("暗色纸面：底图 canvas 使用反色滤镜", darkInfo.cls.includes("paper-dark") && /invert/.test(darkInfo.baseFilter), darkInfo.baseFilter);
  check("Figure 2 插图由独立 canvas 从底图裁剪贴回（原始像素未反色）", darkInfo.restores === 2 && darkInfo.filters.every((f) => f === "none") && darkInfo.dims.every((d) => !d.startsWith("0")), `${darkInfo.restores} 块 · ${darkInfo.dims.join(" / ")} · filter=${darkInfo.filters.join(",") || "none"}`);
  check("贴回的插图保持原彩（采样像素含彩色）", darkInfo.coloredFrac > 0.02, `彩色像素占比 ${(darkInfo.coloredFrac * 100).toFixed(1)}%`);
  await bringBlockIntoView("blk_p4_01", 0);
  await wait(600);
  await page.screenshot({ path: path.join(outDir, "verify-04-dark-figure-restore.png") });

  await page.locator(".tb-center .seg button").filter({ hasText: "原色纸面" }).click();
  await wait(600);
  const lightInfo = await page.evaluate(() => {
    const pg = document.querySelector('.pdf-page[data-page="4"]');
    return { cls: pg?.className ?? "", baseFilter: pg ? getComputedStyle(pg.querySelector(".layer-canvas")).filter : "", restores: document.querySelectorAll(".figure-restore").length };
  });
  check("原色纸面：底图无滤镜且不叠加插图还原层", lightInfo.cls.includes("paper-light") && lightInfo.baseFilter === "none" && lightInfo.restores === 0, `${lightInfo.cls} · filter=${lightInfo.baseFilter}`);
  await page.screenshot({ path: path.join(outDir, "verify-05-light-paper.png") });
  await page.locator(".tb-center .seg button").filter({ hasText: "暗色纸面" }).click();
  await wait(600);
  const restoreP4 = await page.locator('.pdf-page[data-page="4"].paper-dark .figure-restore').count();
  const restoreAll = await page.locator(".figure-restore").count();
  check("切回暗色纸面后插图还原层恢复", restoreP4 === 2 && restoreAll >= 2, `p4=${restoreP4} 全页=${restoreAll}`);

  // -------------------------------------------------------------------------
  // E. 缩放：只改 pageW/scale，原文按比例放大
  // -------------------------------------------------------------------------
  section("E. 缩放：只由 pageW(scale) 驱动画布与文本层");
  const zoomTxt = () => page.locator(".zoom-val").innerText();
  const pageWidth = () => page.evaluate(() => document.querySelector('.pdf-page[data-page="4"]')?.offsetWidth ?? 0);
  const w100 = await pageWidth();
  await page.locator('.zoom-seg button[title="放大"]').click();
  await wait(700);
  const w110 = await pageWidth();
  check("放大到 110%：页面宽度按比例变化", (await zoomTxt()) === "110%" && w110 === Math.round(w100 * 1.1), `${w100}px → ${w110}px`);
  await page.locator('.zoom-seg button[title="缩小"]').click();
  await wait(500);
  await page.locator('.zoom-seg button[title="缩小"]').click();
  await wait(700);
  const w90 = await pageWidth();
  check("缩小到 90%：页面宽度按比例变化", (await zoomTxt()) === "90%" && w90 === Math.round(w100 * 0.9), `${w100}px → ${w90}px`);
  await page.locator(".zoom-val").click();
  await wait(700);
  check("点击百分比重置为 100%", (await zoomTxt()) === "100%" && (await pageWidth()) === w100, `${await pageWidth()}px`);

  // -------------------------------------------------------------------------
  // F. Wiki 词条：Figure 2 → 聚焦段落；引用 [12] → 跳转参考文献
  // -------------------------------------------------------------------------
  section("F. Wiki 词条：释义浮层、确定性热区与跳转");
  await resetHome();
  await clickChapter("sec_3_2_2");
  await waitRendered(4);
  await wait(300);
  await clickHotspot("Figure 2", "blk_p4_07", 4);
  const wiki1 = await page.evaluate(() => ({
    open: !!document.querySelector(".wiki-pop"),
    term: document.querySelector(".wiki-pop-term")?.textContent,
    badge: document.querySelector(".wiki-pop .kind-badge")?.textContent,
    body: document.querySelector(".wiki-pop-body")?.textContent || "",
    buttons: [...document.querySelectorAll(".wiki-pop-foot button")].map((b) => b.textContent.trim()),
  }));
  check("点击 Figure 2 热区弹出 Wiki 词条卡", wiki1.open && wiki1.term === "Figure 2" && wiki1.badge === "图" && wiki1.body.includes("多头注意力"), `${wiki1.badge} · ${wiki1.term} · ${wiki1.body.slice(0, 24)}…`);
  check("词条卡提供「聚焦该段落」与「查看 Figure 2」", wiki1.buttons.includes("聚焦该段落") && wiki1.buttons.includes("查看 Figure 2"), wiki1.buttons.join(" | "));
  await page.screenshot({ path: path.join(outDir, "verify-06-wiki-popover.png") });
  await page.locator(".wiki-pop-foot .np-btn.primary").click();
  await wait(1000);
  check("「聚焦该段落」进入 blk_p4_07 聚焦并标注章节", (await page.evaluate(() => location.hash)) === "#/doc/attention-is-all-you-need/focus/blk_p4_07" && (await page.locator(".focus-card").count()) === 1 && (await page.locator(".fc-chapter").innerText()).includes("3.2.2"));
  check("聚焦段落的词条虚线（Layer 2）已绘出", (await page.locator(".wiki-line").count()) >= 1, `${await page.locator(".wiki-line").count()} 条`);
  await page.keyboard.press("Escape");
  await wait(450);

  await resetHome();
  await clickHotspot("[12]", "blk_p1_13", 1);
  const cite = await page.evaluate(() => ({
    open: !!document.querySelector(".wiki-pop"),
    term: document.querySelector(".wiki-pop-term")?.textContent,
    badge: document.querySelector(".wiki-pop .kind-badge")?.textContent,
    ref: document.querySelector(".wiki-pop-ref-text")?.textContent || "",
    buttons: [...document.querySelectorAll(".wiki-pop-foot button")].map((b) => b.textContent.trim()),
  }));
  check("点击引用 [12] 弹出引用词条卡并展示参考文献原文", cite.open && cite.term === "[12]" && cite.badge === "引用" && cite.ref.includes("Long short-term memory") && cite.buttons.includes("参考文献 [12]"), `${cite.badge} · ${cite.term} · ${cite.ref.slice(0, 40)}…`);
  await page.locator(".wiki-pop-foot .np-btn.ghost").click();
  await wait(1800);
  await page.waitForSelector('.pdf-page[data-page="10"]', { timeout: 8000 });
  await waitRendered(10, 12000);
  const pill10 = (await page.locator(".page-pill").innerText()).replace(/\s+/g, " ").trim();
  check("「参考文献 [12]」跳转到 p10 对应文献块", (await page.locator(".wiki-pop").count()) === 0 && pill10 === "第 10 / 11 页" && (await page.locator(".focus-card").count()) === 0, pill10);

  // -------------------------------------------------------------------------
  // G. 章节视图：只渲染当前章节覆盖页，非本章内容压暗
  // -------------------------------------------------------------------------
  section("G. 章节视图：按章节渲染页面 + 非本章内容压暗 + 回到连续阅读");
  await resetHome();
  await page.locator(".view-seg button").nth(1).click();
  await wait(1600);
  const renderedPages = () => page.locator(".page-slot").evaluateAll((els) => els.map((e) => e.getAttribute("data-page-slot")));
  const chAbstract = { desc: await page.locator(".view-desc").innerText(), pages: await renderedPages(), masks: await page.locator(".chapter-mask").count(), pill: (await page.locator(".page-pill").innerText()).replace(/\s+/g, " ").trim() };
  check("切到章节视图：Abstract 只渲染 p1 且压暗非本章内容", chAbstract.desc.includes("仅渲染「Abstract」") && JSON.stringify(chAbstract.pages) === JSON.stringify(["1"]) && chAbstract.masks > 5 && chAbstract.pill === "第 1 / 11 页", `${chAbstract.pages.join(",")} · masks=${chAbstract.masks} · ${chAbstract.pill}`);

  await clickChapter("sec_3_2_2", 1700);
  const ch322 = { desc: await page.locator(".view-desc").innerText(), pages: await renderedPages(), masks: await page.locator(".chapter-mask").count(), pill: (await page.locator(".page-pill").innerText()).replace(/\s+/g, " ").trim() };
  check("选择 3.2.2：只渲染 p4–p5，首尾页非本章内容压暗", ch322.desc.includes("仅渲染「3.2.2 Multi-Head Attention」") && ch322.desc.includes("p4–5") && JSON.stringify(ch322.pages) === JSON.stringify(["4", "5"]) && ch322.masks > 5 && ch322.pill === "第 4 / 11 页", `${ch322.pages.join(",")} · masks=${ch322.masks} · ${ch322.pill}`);
  await page.screenshot({ path: path.join(outDir, "verify-07-chapter-mode.png") });

  await clickParagraph("blk_p5_02");
  check("章节视图内聚焦本章段落：保持章节视图并出卡片", (await page.locator(".focus-card").count()) === 1 && (await page.evaluate(() => location.hash)).endsWith("/focus/blk_p5_02") && (await page.locator(".view-seg button").nth(1).getAttribute("aria-selected")) === "true" && JSON.stringify(await renderedPages()) === JSON.stringify(["4", "5"]), (await renderedPages()).join(","));
  await page.keyboard.press("Escape");
  await wait(450);

  await page.locator(".view-seg button").nth(0).click();
  await wait(1600);
  const backPages = await renderedPages();
  check("切回连续阅读：虚拟滚动恢复多页挂载且去除章节压暗", backPages.length >= 4 && (await page.locator(".chapter-mask").count()) === 0 && (await page.locator(".view-desc").innerText()).includes("整篇原 PDF 连续滚动"), `挂载 ${backPages.join(",")}`);

  // -------------------------------------------------------------------------
  // H. 划词 → 荧光笔 → 批注笔记 → 刷新持久化 → 删除
  // -------------------------------------------------------------------------
  section("H. 划词荧光笔与批注：归一化坐标、刷新持久化、删除");
  await resetHome();
  await clickChapter("sec_3_2_2");
  await waitRendered(4);
  await bringBlockIntoView("blk_p4_08", 0);
  const selInfo = await page.evaluate(() => {
    const pageEl = document.querySelector('.pdf-page[data-page="4"]');
    const spans = [...pageEl.querySelectorAll(".textLayer span")];
    const find = (needle) => {
      for (const s of spans) {
        const idx = s.textContent.indexOf(needle);
        if (idx >= 0) return { s, idx };
      }
      return null;
    };
    const a = find("Multi-head attention allows");
    const b = find("inhibits this");
    if (!a || !b) return { ok: false };
    const range = document.createRange();
    range.setStart(a.s.firstChild, a.idx);
    range.setEnd(b.s.firstChild, b.idx + "inhibits this".length);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
    const r = range.getBoundingClientRect();
    pageEl.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, button: 0, clientX: r.left + 10, clientY: r.top + 5 }));
    return { ok: true, text: sel.toString() };
  });
  await page.waitForSelector(".sel-toolbar", { timeout: 5000 });
  const toolbar = await page.evaluate(() => ({
    swatches: document.querySelectorAll(".sel-toolbar .swatch").length,
    label: document.querySelector(".sel-tool-label")?.textContent?.trim(),
    count: document.querySelector(".sel-count")?.textContent?.trim(),
  }));
  check("拖选正文文字弹出荧光笔工具条（5 色 + 复制 + 字数）", selInfo.ok && toolbar.swatches === 5 && toolbar.label === "荧光笔" && (await page.locator(".sel-toolbar .sel-copy").count()) === 1 && /字|\d/.test(toolbar.count || ""), `${selInfo.text.slice(0, 38)}… · ${toolbar.count}`);
  await page.screenshot({ path: path.join(outDir, "verify-08-selection-toolbar.png") });
  await page.locator(".sel-toolbar .swatch.color-mint").click();
  await page.waitForSelector('.pdf-page[data-page="4"] .ann-badge', { timeout: 5000 });
  await wait(350);
  const anns1 = (await api(`/api/annotations?docId=${manifest.docId}`)).body.annotations;
  const ann1 = anns1[anns1.length - 1];
  const mintRects = await page.locator('.pdf-page[data-page="4"] .hl-rect.color-mint').count();
  check("选择薄荷绿：归一化矩形保存为批注并绘制高亮", mintRects >= 2 && anns1.length === initialAnnotations.length + 1 && ann1.color === "mint" && ann1.page === 4 && ann1.blockId === "blk_p4_08" && ann1.rects.length >= 2 && ann1.rects.every((r) => r.x0 >= 0 && r.x1 <= 1 && r.y0 >= 0 && r.y1 <= 1), `hl-rect=${mintRects} · 批注 rects=${ann1?.rects?.length}`);
  const mintToast = await page.locator(".toast").innerText().catch(() => "");
  check("高亮成功 toast 提示已保存", /荧光笔已添加/.test(mintToast), mintToast);

  await page.reload({ waitUntil: "domcontentloaded" });
  await page.waitForSelector(".pdf-page canvas");
  await waitRendered(1, 15000);
  await clickChapter("sec_3_2_2");
  await waitRendered(4);
  await page.waitForSelector('.pdf-page[data-page="4"] .ann-badge', { timeout: 6000 });
  check("刷新页面后高亮仍从服务端恢复", (await page.locator('.pdf-page[data-page="4"] .ann-badge').count()) === 1 && (await page.locator('.pdf-page[data-page="4"] .hl-rect.color-mint').count()) >= 2);

  await page.locator(".side-tabs button").filter({ hasText: "批注" }).click();
  await wait(350);
  const notesTab = await page.evaluate(() => ({
    items: document.querySelectorAll(".ann-item").length,
    text: document.querySelector(".ann-item-text")?.textContent || "",
    badge: document.querySelector(".side-tabs .tab-count")?.textContent,
  }));
  check("侧栏「批注」标签列出已保存高亮", notesTab.items === 1 && notesTab.badge === "1" && notesTab.text.includes("Multi-head attention allows"), `${notesTab.items} 条 · ${notesTab.text.slice(0, 32)}…`);
  await page.locator(".ann-item").first().click();
  await wait(1000);
  await page.locator('.pdf-page[data-page="4"] .ann-badge').click();
  await page.waitForSelector(".ann-pop", { timeout: 5000 });
  await page.locator(".ann-pop-note").fill("验证笔记：多头注意力并行关注不同子空间。");
  await page.locator(".ann-pop-foot .np-btn.primary").click();
  await wait(650);
  const anns2 = (await api(`/api/annotations?docId=${manifest.docId}`)).body.annotations;
  check("批注气泡中保存笔记并落盘", anns2.find((a) => a.id === ann1.id)?.note === "验证笔记：多头注意力并行关注不同子空间。" && /批注已保存/.test(await page.locator(".toast").innerText().catch(() => "")), anns2.find((a) => a.id === ann1.id)?.note);

  await page.reload({ waitUntil: "domcontentloaded" });
  await page.waitForSelector(".pdf-page canvas");
  await waitRendered(1, 15000);
  await clickChapter("sec_3_2_2");
  await waitRendered(4);
  await page.locator(".side-tabs button").filter({ hasText: "批注" }).click();
  await page.waitForSelector(".ann-item", { timeout: 5000 });
  check("再次刷新后批注笔记仍保留", (await page.locator(".ann-item-note").innerText()).includes("验证笔记"), await page.locator(".ann-item-note").innerText());
  await page.locator('.pdf-page[data-page="4"] .ann-badge').click();
  await page.waitForSelector(".ann-pop", { timeout: 5000 });
  const noteVal = await page.locator(".ann-pop-note").inputValue();
  check("批注气泡回填已保存的笔记", noteVal === "验证笔记：多头注意力并行关注不同子空间。");
  await page.locator(".ann-pop-foot .np-btn.danger-ghost").click();
  await wait(800);
  const anns3 = (await api(`/api/annotations?docId=${manifest.docId}`)).body.annotations;
  check("删除高亮：页面高亮、徽章与服务端记录同步移除", (await page.locator(".ann-badge").count()) === 0 && (await page.locator(".hl-rect").count()) === 0 && anns3.length === initialAnnotations.length && (await page.locator(".ann-empty").count()) === 1, `剩余批注 ${anns3.length} 条`);

  // -------------------------------------------------------------------------
  // I. Pi-Agent 契约弹窗：职责 / 子 Agent / MCP / 演练 / 夹带坐标被拒
  // -------------------------------------------------------------------------
  section("I. Pi-Agent 契约弹窗：职责边界可视化 + 实时回填演练");
  await resetHome();
  await page.locator(".btn-agent").click();
  await page.waitForSelector(".agent-modal", { timeout: 5000 });
  await wait(450);
  const modal = await page.evaluate(() => ({
    title: document.querySelector(".am-title")?.textContent || "",
    hero: document.querySelector(".am-hero-line")?.textContent || "",
    hash: document.querySelector(".am-hero-hash code")?.textContent || "",
    flow: document.querySelectorAll(".agent-modal .flow-node").length,
    subs: document.querySelectorAll(".am-subagent").length,
    tools: document.querySelectorAll(".am-table tbody tr").length,
    guarantees: document.querySelectorAll(".am-guarantees li").length,
    mustNot: document.querySelectorAll(".am-mustnot-item").length,
    toolNames: [...document.querySelectorAll(".am-table .tool-name")].map((e) => e.textContent),
    options: [...document.querySelectorAll(".am-select option")].map((o) => o.value),
  }));
  check("契约弹窗：核心结论与几何指纹", modal.title.includes("「0 位移」契约") && modal.hero.includes("工具层让它无法") && modal.hash === initialHash, `hash=${modal.hash}`);
  check("契约弹窗：4 节点数据流 / 5 子 Agent / 6 MCP 工具 / 5 条保障 / 3 条硬性禁止", modal.flow === 4 && modal.subs === 5 && modal.tools === 6 && modal.guarantees === 5 && modal.mustNot === 3, `flow=${modal.flow} subs=${modal.subs} tools=${modal.tools} guarantees=${modal.guarantees} mustNot=${modal.mustNot}`);
  check("MCP 工具表含 read_block / search / inspect_visual / bind_wiki / write_slot", ["paper.read_block", "paper.search", "paper.inspect_visual", "manifest.bind_wiki", "content.write_slot"].every((n) => modal.toolNames.includes(n)), modal.toolNames.join(", "));
  check("演练槽位列表与契约 samples 一致", modal.options.length === Object.keys(contract.samples).length && modal.options[0] === "blk_p6_07:insight", modal.options.join(", "));

  await page.locator(".am-sim").scrollIntoViewIfNeeded();
  await wait(450);
  const headBox = await page.locator(".am-head").boundingBox();
  const bodyScroll = await page.evaluate(() => document.querySelector(".am-body")?.scrollTop ?? -1);
  check("弹窗内容滚动时标题栏保持可见（不发生整窗位移）", headBox.y >= -1 && headBox.y + headBox.height <= 140 && bodyScroll > 100, `head.y=${headBox.y.toFixed(1)} bodyScrollTop=${bodyScroll.toFixed(0)}`);

  await page.locator(".am-sim-btns .np-btn.primary").click();
  await page.waitForSelector(".am-result.ok", { timeout: 6000 });
  await wait(300);
  const okRes = await page.evaluate(() => ({
    code: document.querySelector(".am-result .am-result-head code")?.textContent,
    status: document.querySelector(".am-result .am-result-status")?.textContent,
    hashes: [...document.querySelectorAll(".am-hash-row code")].map((e) => e.textContent),
    eq: document.querySelector(".am-hash-row .hash-eq")?.textContent,
    kv: [...document.querySelectorAll(".am-result-kv")].map((e) => e.textContent.replace(/\s+/g, " ").trim()),
    text: document.querySelector(".am-result")?.textContent || "",
  }));
  check("演练①合法回填：SLOT_WRITE_ACCEPTED · HTTP 200 · before=after", okRes.code === "SLOT_WRITE_ACCEPTED" && okRes.status === "HTTP 200" && okRes.hashes.length === 2 && okRes.hashes[0] === initialHash && okRes.hashes[1] === initialHash && /unchanged/.test(okRes.eq || ""), `${okRes.code} ${okRes.status} · ${okRes.hashes.join(" → ")}`);
  check("演练①回执含写入字段与「页面矩形改动 0 个」", okRes.text.includes("blocks[blk_p6_07].insight") && okRes.text.includes("0 个") && okRes.text.includes("去该段落的聚焦卡片查看"), okRes.kv.join(" | "));
  await page.screenshot({ path: path.join(outDir, "verify-09-agent-modal-ok.png") });

  await page.locator(".am-sim-btns .np-btn.danger-ghost").click();
  await page.waitForSelector(".am-result.rejected", { timeout: 6000 });
  await wait(300);
  const rejRes = await page.evaluate(() => ({
    code: document.querySelector(".am-result .am-result-head code")?.textContent,
    status: document.querySelector(".am-result .am-result-status")?.textContent,
    text: document.querySelector(".am-result")?.textContent || "",
  }));
  check("演练②夹带 rects/style：GEOMETRY_WRITE_FORBIDDEN · HTTP 422", rejRes.code === "GEOMETRY_WRITE_FORBIDDEN" && rejRes.status === "HTTP 422" && /rects/.test(rejRes.text) && /style/.test(rejRes.text) && /请求被拒绝/.test(rejRes.text), `${rejRes.code} ${rejRes.status}`);
  await page.screenshot({ path: path.join(outDir, "verify-10-agent-modal-rejected.png") });

  await page.locator(".am-sim-btns .np-btn.primary").click();
  await page.waitForSelector(".am-result.ok", { timeout: 6000 });
  await wait(300);
  await page.locator(".am-result .np-btn.small").click();
  await wait(1200);
  check("从演练结果直达该段落聚焦卡片", (await page.locator(".agent-modal").count()) === 0 && (await page.locator(".focus-card").count()) === 1 && (await page.evaluate(() => location.hash)) === "#/doc/attention-is-all-you-need/focus/blk_p6_07");
  check("聚焦卡片出现演练回填的 insight（零位移槽位）", (await page.locator(".fc-agent-fill").count()) === 1 && (await page.locator(".fc-placeholder").count()) === 0 && (await page.locator(".fc-agent-fill-body").innerText()).includes("并行度指标"));
  await page.screenshot({ path: path.join(outDir, "verify-11-modal-to-focus.png") });
  await page.keyboard.press("Escape");
  await wait(450);

  // -------------------------------------------------------------------------
  // J. 收尾：服务端零残留、manifest 指纹未变
  // -------------------------------------------------------------------------
  section("J. 收尾校验");
  check("浏览器无未捕获异常", pageErrors.length === 0, pageErrors.join(" | "));
  check("浏览器无预期外的 console error", consoleErrors.length === 0, consoleErrors.join(" | "));
  const finalAnns = (await api(`/api/annotations?docId=${manifest.docId}`)).body.annotations.map((a) => a.id);
  check("测试后批注数据回到初始状态", JSON.stringify(finalAnns) === JSON.stringify(initialAnnotations), `[${finalAnns.join(", ")}]`);
  const healthEnd = await api("/api/health");
  const manifestEnd = (await api("/api/manifest")).body;
  const slotted = Object.values(manifestEnd.blocks).filter((b) => b.insight).length;
  check("全流程结束后 manifest geometryHash 未变、预置内容未被改写", healthEnd.body?.geometryHash === initialHash && slotted === 32, `hash=${healthEnd.body?.geometryHash}`);
} catch (err) {
  browserFailure = err;
  check("浏览器端到端流程未中断", false, String(err?.message || err));
} finally {
  // 清理任何测试期间产生的批注（按初始快照）
  try {
    const list = ((await api(`/api/annotations?docId=${manifest.docId}`)).body?.annotations || []).map((a) => a.id);
    for (const id of list) {
      if (!initialAnnotations.includes(id)) await api(`/api/annotations/${id}`, { method: "DELETE" });
    }
  } catch {
    /* ignore cleanup errors */
  }
  await browser.close();
}

// ---------------------------------------------------------------------------
// 汇总
// ---------------------------------------------------------------------------
const failed = results.filter((r) => !r.ok);
console.log(`\n──────────────────────────────────────────────`);
console.log(`验证结果：${results.length - failed.length} / ${results.length} 通过${failed.length ? `，${failed.length} 项失败` : ""}`);
if (failed.length) {
  for (const f of failed) console.log(`  ✗ [${f.section}] ${f.name}${f.detail ? ` — ${f.detail}` : ""}`);
  process.exitCode = 1;
}
if (browserFailure) {
  console.error(browserFailure);
  process.exitCode = 1;
}
