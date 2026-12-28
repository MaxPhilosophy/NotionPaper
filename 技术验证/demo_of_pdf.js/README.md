# NotionPaper · 技术验证 Demo（本地端口 Web 架构）

> 原始论文：*Attention Is All You Need*（NeurIPS 2017，11 页，单栏）
> 本轮定位：**技术验证阶段，不是可投入使用的产品**。目标是把「前端页面长什么样、Pi-Agent 负责什么、内容填进哪个槽位、暴露哪些 MCP 工具、0 位移靠什么保证」做成可点击、可复现、可自动验证的 demo。

本 demo **不接入本地大模型，也不调用云端 Pi-Agent**：脚本层用预置内容模拟子 Agent 的产出结构，前端与本地服务真实执行校验、渲染与落盘。

---

## 1. 快速开始

环境：Node.js 20+（开发用 24）、npm；仅在重新解析 PDF 时需要 Python 3.11+ 与 PyMuPDF（`fitz`）；端到端自检需要本机 Chrome。

```bash
npm install
npm run build        # 构建前端到 dist/
npm start            # 启动本地服务：http://localhost:5173 （仅监听 127.0.0.1）
```

打开 <http://localhost:5173> 即可。

```bash
npm run verify       # 端到端自检（需先 npm start 且服务在 5173）
npm run parse        # 可选：从原始 PDF + enrichment.json 重新生成 manifest.json
```

说明：

- `server/data/manifest.json` 与 `server/public/paper.pdf` 已随项目生成，**不重新解析也能直接运行**。
- `npm run parse` 默认读取项目上一级目录的 `NIPS-2017-attention-is-all-you-need-Paper.pdf`；若路径不同，直接调用脚本并传 `--pdf <路径>`。
- `npm run verify` 默认使用 `C:/Program Files/Google/Chrome/Application/chrome.exe`，可用环境变量 `CHROME_PATH` 覆盖；`BASE_URL` 可覆盖服务地址。自检会把关键状态的截图写到 `screenshots/verify-*.png`。

---

## 2. 这一版验证了什么

| 待验证问题 | demo 中的落点 | 如何验证 |
| --- | --- | --- |
| 暗色论文阅读页 + 原 PDF 不拆分 | PDF.js 单文件渲染 11 页；虚拟滚动只挂载视口附近页面；暗色纸面用反色滤镜、插图用独立 canvas 从底图裁回原始真彩 | 首页、滚动、`verify-04` |
| 4 层渲染 + 文本层选区 | ① PDF.js Canvas ② 视觉标注层（章节压暗 / 荧光笔 / Wiki 虚线 / 聚焦蒙版）③ 文本层 ④ 热区层 | 拖选文字出荧光笔工具条、Wiki 热区点击 |
| 划词高亮 → 归一化坐标 → 持久化 | 前端用 `Range.getClientRects()` 归一化到 `[0,1]`，`POST /api/annotations` 落盘到 `server/data/annotations.json`；刷新后恢复；可改色、写笔记、删除 | `verify-08`、自检 H 段（含两次刷新） |
| Wiki 词条只提交「内容」 | Agent/词条侧只提供 `term + summary`，热区坐标由解析层文本坐标确定性反查；悬浮卡片可「聚焦该段落」或跳转对应图/表/参考文献 | 点击 `Figure 2`、`[12]`，`verify-06` |
| 段落聚焦 + 跨页段落 | URL 深链 `#/doc/:id/focus/:blockId`；SVG `evenodd` 蒙版只留段落镂空；聚焦卡片锚定在段落底边并向下生长；支持上一段/下一段、Esc、浏览器后退、点空白退出 | 自检 B/C 段、`verify-02`、`verify-03` |
| 章节视图 | 只渲染当前章节覆盖的页（如 Abstract→p1，3.2.2→p4–p5），首尾页非本章内容压暗；切回连续阅读恢复整篇虚拟滚动 | 自检 G 段、`verify-07` |
| Pi-Agent 职责边界与 MCP 工具 | 顶部「Pi-Agent 契约」弹窗：主协调 Agent 职责/禁止项、5 个子 Agent → 产出 → 槽位、6 个 MCP 工具、5 条 0 位移保障；可现场模拟「合法回填」与「夹带坐标被拒」 | 自检 I 段、`verify-09`、`verify-10`、`verify-11` |
| **0 位移到底靠什么保证** | 见第 5 节：**工具层白名单 + 固定结构槽位**，不是要求主 Agent「会排版」 | `geometryHash` 前后比对 + 页面 DOM 几何前后比对 |

---

## 3. 本地端口 Web 架构

```
原始 PDF（单文件完整副本 server/public/paper.pdf）
        │
        ▼
解析代理层  server/parser/build_manifest.py （PyMuPDF；本轮为 MinerU 契约的 proxy 实现）
        │   + server/parser/enrichment.json（人工整理的译文 / 精讲 / 词条语料，代替本轮不存在的云端 Pi-Agent）
        ▼
PaperManifest  server/data/manifest.json    （134 blocks / 56 paragraphs / 24 chapters / 67 wiki entities）
        │
        ▼
本地服务  server/index.mjs  （Express 5，127.0.0.1:5173）
        ├── GET  /api/manifest                 清单（无缓存）
        ├── GET  /api/health                   状态 + geometryHash
        ├── GET  /api/agent/contract           Pi-Agent 职责 / 槽位 / MCP 工具 / 演练样本
        ├── POST /api/agent/preview            内容槽位校验（白名单 + 禁止几何字段 + geometryHash 前后比对）
        ├── GET/POST/PATCH/DELETE /api/annotations[...]   批注读写（原子写入 JSON）
        └── 静态：dist/ 前端、/pdf/paper.pdf、/pdfjs/cmaps、/pdfjs/standard_fonts
        │
        ▼
浏览器客户端  client/src（React 19 + TypeScript + Vite 8 + pdfjs-dist 5.7）
        └── 四层渲染：PDF Canvas → 视觉标注 SVG/DOM → 文本层 → 热区层；虚拟滚动按需挂载
```

目录结构：

```
demo_of_pdf.js/
├── client/                    前端
│   ├── index.html
│   └── src/
│       ├── App.tsx            状态编排：聚焦 / 路由 / 批注 / 弹窗 / 回填演练
│       ├── api.ts             API 封装
│       ├── types.ts           数据类型（Manifest / WikiEntity / Annotation / AgentContract…）
│       ├── lib/pdf.ts         PDF.js 装载（cmaps / standard_fonts 本地提供）
│       ├── lib/geometry.ts    坐标归一化、选区计算、块命中测试
│       ├── components/        Reader / PdfPage / FocusCard / Sidebar / Toolbar / Popovers / AgentModal / Markdown
│       └── styles/            base / sidebar / reader / overlays / agent
├── server/
│   ├── index.mjs              本地服务（静态 + API + 契约校验）
│   ├── parser/
│   │   ├── build_manifest.py  解析脚本（PyMuPDF 代理）
│   │   └── enrichment.json    译文 / 精讲 / 词条增强数据
│   ├── data/
│   │   ├── manifest.json      生成的 PaperManifest
│   │   ├── agent-samples.json Pi-Agent 回填演练样本（6 条）
│   │   └── annotations.json   用户批注（初始为 []）
│   └── public/paper.pdf       原始 PDF 副本（与源文件逐字节一致）
├── scripts/verify.mjs         端到端自检（109 项）
├── screenshots/verify-*.png   自检过程截图
└── package.json
```

### 3.1 PaperManifest 与 MinerU 契约预留字段

- 坐标一律为**归一化矩形** `{ page, x0, y0, x1, y1 }`，原点在页面左上角，取值 `[0,1]`；前端按 `pageW / pageH` 还原。
- 每个区块带三个 v1.1 契约字段（本轮为 proxy 标注，不冒充 MinerU）：

| 字段 | 本轮取值 | 说明 |
| --- | --- | --- |
| `mineruLocator` | `doc:attn17/tier:proxy/page:{p}/block:{nn}` | 稳定定位符；接入 MinerU 后替换为其输出定位符 |
| `parseTier` | `"proxy"` | 解析档位；真实 MinerU 输出应为对应档位 |
| `hasVisualAsset` | `figure / table / equation` 为 `true`，其余 `false` | 是否含视觉资产（供 `inspect_visual` 决策） |

- `manifest.meta.parser = "pymupdf-proxy"`，侧栏底部同步标注「解析代理 · proxy」。
- 结构统计：11 页；134 区块（title 1、meta 8、heading 23、paragraph 56、footnote 4、figure 2、equation 5、table 3、reference 32）；56 段正文全部有译文，32 段有「读懂这一段」精讲；67 个 Wiki 词条；24 个章节节点。
- 插图块额外带 `imageRects`（原图裁剪矩形），用于暗色模式下把 Figure 1 / Figure 2 以原始真彩贴回。

---

## 4. 界面与交互速览

- **侧栏**：文档卡（56 段落 / 24 章节 / 67 词条）、视图切换（连续阅读 / 章节视图）、目录树、批注列表、解析层标注。
- **顶栏**：侧栏开关、面包屑（文档 / 当前章节）、纸面模式（暗色纸面 / 原色纸面）、缩放（80%–150%，点百分比重置）、页码、聚焦胶囊、**Pi-Agent 契约**入口。
- **点击正文段落** → 进入聚焦（深链）：
  - 其余内容被蒙版压暗；聚焦段落保留原像素并描金色环；
  - 聚焦卡片出现在段落**最后一个矩形的底边下方 16px**，与段落列对齐，内容向下生长；
  - 卡片内含：`translation` 译文槽位、`insight` 精讲槽位、空槽位占位（「让 Pi-Agent 补全（演练）」）、Agent 追加补充入口、本段词条、上一段/下一段/复制/关闭；
  - Esc、点空白、点「段落聚焦中」胶囊、浏览器后退均可退出。
- **拖选文字** → 荧光笔工具条（5 色 + 复制 + 字数）→ 生成批注与徽章；点徽章可改色、写笔记、删除；侧栏「批注」页可跳转定位。
- **Wiki 虚线下划线 + 热区**：点击弹出词条卡（类型徽章、术语、释义、出现位置、关联区块/参考文献原文），可「聚焦该段落」或跳到 Figure / Table / 参考文献。
- **章节视图**：只渲染当前章节 `startPage..endPage`，页内非本章区块用 `.chapter-mask` 压暗。
- **Pi-Agent 契约弹窗**：见第 5 节；内置 6 个演练槽位，可现场点「模拟子 Agent 回填并校验」与「尝试夹带坐标（应被拒绝）」。

关键截图：

| | |
| --- | --- |
| ![首页](screenshots/verify-01-home.png) | ![聚焦 + Agent 回填](screenshots/verify-02-focus-agent-fill.png) |
| 首页：暗色纸面 + 虚拟滚动 | 空 `insight` 槽位经模拟回填后直接出现在卡片下方，页面不动 |
| ![跨页段落聚焦](screenshots/verify-03-cross-page-focus.png) | ![暗色纸面原文真彩插图](screenshots/verify-04-dark-figure-restore.png) |
| 跨页段落（p4→p5）两段分别镂空，卡片锚在末段底边 | 暗色纸面下 Figure 2 以原始真彩贴回 |
| ![Wiki 词条卡](screenshots/verify-06-wiki-popover.png) | ![章节视图](screenshots/verify-07-chapter-mode.png) |
| Figure 2 词条卡（坐标由文本反查，Agent 只提交内容） | 章节视图 3.2.2：仅渲染 p4–p5，非本章内容压暗 |
| ![Pi-Agent 契约弹窗](screenshots/verify-09-agent-modal-ok.png) | ![夹带坐标被拒](screenshots/verify-10-agent-modal-rejected.png) |
| 合法回填：`SLOT_WRITE_ACCEPTED`，geometryHash 前后一致 | 夹带 `rects` / `style`：`422 GEOMETRY_WRITE_FORBIDDEN` |

更多截图：`verify-05-light-paper.png`（原色纸面）、`verify-08-selection-toolbar.png`（划词荧光笔工具条）、`verify-11-modal-to-focus.png`（从演练结果直达聚焦卡片）。

---

## 5. Pi-Agent 契约与「0 位移」如何保证

### 5.1 结论先说

> **0 位移不是靠主 Agent「主动排版、自觉不动坐标」，而是工具层让它既无法、也无需触碰排版；页面位置只由解析层坐标与固定的前端结构决定，Agent 的输出只有内容。**

- **不是**：给主 Agent 一段 prompt 要求它「不要改版式」，然后信任它。
- **是**：① 写入通道白名单（带任何几何/样式/HTML 字段直接 422）；② 内容只进入坐标预先固定的槽位容器；③ 页面视觉层由 PDF + 解析坐标 + 缩放唯一决定，Agent 没有写入页面矩形/样式的工具。

### 5.2 主协调 Agent（Pi-Agent Orchestrator）

职责：理解当前焦点（block / locator / 词条 / 批注）并拆分任务；调度子 Agent 并行生成；汇总做事实一致性检查；只通过 MCP 工具读写；对图表/公式细节调用 `paper.inspect_visual(locator)` 做局部会诊。

硬性禁止（由工具层兜底，不是口头约定）：生成或修改任何坐标/尺寸/布局；直接操作 PDF.js 画布或注入 HTML；把整本 PDF / 整页截图塞给模型。

### 5.3 子 Agent → 产出 → 填入哪里

| 子 Agent           | 产出                                      | 槽位                             | 渲染方式                              |
| ----------------- | --------------------------------------- | ------------------------------ | --------------------------------- |
| Translator        | 中文译文（Markdown + KaTeX）                  | `blocks[blockId].translation`  | 聚焦卡片译文区（固定容器，流式写入）                |
| Tutor / Explainer | 「读懂这一段」直觉、类比、公式拆解                       | `blocks[blockId].insight`      | 聚焦卡片精讲槽，向下生长                      |
| Wiki Curator      | `term + summary + kind`（可选 `refTarget`） | `wikiEntities[]`（坐标由服务端反查）     | 悬浮词条卡 + Layer 2 虚线下划线             |
| Visual Critic     | 针对单块高清切图的图表/公式解读                        | `blocks[blockId].insight`（图表块） | 仅消费 `inspect_visual` 的局部图 + 邻近文本块 |
| Q&A（future）       | 围绕当前段落的追问回答                             | 聚焦卡片预留对话区                      | 只进对话流，不进页面版面                      |

### 5.4 暴露给 Pi-Agent 的 MCP 工具（6 个）

| 工具                                   | 输入                                                               | 产出                                | 使用方                                   | 能写几何？             |
| ------------------------------------ | ---------------------------------------------------------------- | --------------------------------- | ------------------------------------- | ----------------- |
| `paper.read_block`                   | `{ locator, context?: 1\|2 }`                                    | 当前块 + 前后 N 块文本/类型/标题路径            | main, translator, tutor, wiki-curator | 否                 |
| `paper.search`                       | `{ query, limit? }`                                              | 命中的 block locator 与摘要             | main, qa                              | 否                 |
| `paper.inspect_visual`               | `{ locator }`                                                    | 单块高清切图 URL（figure / table / 复杂公式） | visual-critic                         | 否                 |
| `manifest.bind_wiki`                 | `{ blockId, term, summary, kind, refTarget? }`                   | 服务端确定性定位的 rects + 实体 id           | wiki-curator                          | 仅服务端（Agent 不提交坐标） |
| `content.write_slot`                 | `{ blockId, field: 'translation' \| 'insight', content, jobId }` | 校验通过后的可渲染内容                       | main（汇总后写入）                           | 否                 |
| `annotation.read / annotation.reply` | `{ docId, annotationId? }`                                       | 批注列表 / 写回批注回复（不触碰页面坐标）            | qa                                    | 否                 |

> 本轮这些工具以**契约定义 + 校验端点**的形式存在（`GET /api/agent/contract`、`POST /api/agent/preview`），尚未实现为真正的 MCP Server；回填内容也只写入当前会话内存，用于验证职责边界与 0 位移机制。

### 5.5 内容槽位

| 槽位 | 格式 | 归属 | 容器 |
| --- | --- | --- | --- |
| `blocks[blockId].translation` | Markdown + 行内/块级 LaTeX | Translator | 聚焦卡片译文区（本轮 56/56 已有内容） |
| `blocks[blockId].insight` | Markdown + LaTeX | Tutor / Visual Critic | 聚焦卡片「读懂这一段」弹性区（本轮 32/56 已有内容，其余留空用于演练） |
| `wikiEntities[]` | `{ term, summary, kind }`，坐标由工具计算 | Wiki Curator | 词条浮层 + Layer 2 虚线下划线（本轮 67 个） |
| `annotations[]` | 文本 + 归一化 rects（仅由用户划词产生，Agent 只读） | 用户 / Q&A | Layer 2 高亮 + 批注侧栏 |

### 5.6 0 位移是如何被强制保证的（5 条）

1. **Agent 的输出是 JSON 内容，不是 HTML/CSS，更不包含坐标字段。** 前端只把 `content` 交给受控的 Markdown/KaTeX 渲染器。
2. **`content.write_slot` 只接受字段白名单** `translation` / `insight`（演练端点另含 `agentExtra`）。任何 `rects / rect / bbox / x / y / x0..y1 / width / height / page / transform / translate / scale / style / className / html / dom / layout / position / top / left` 字段一律返回 ;，并列出非法字段路径（如 `rects[0].page`、`style`）。
3. **页面视觉层只由 PDF 与缩放决定。** PDF.js Canvas 与 TextLayer 的尺寸/内容完全由 PDF 页面 + `scale(pageW)` 计算；跨页虚拟滚动中，页面位置由 `.page-slot` 的固定 `translateY(TOP_PAD + index × 槽高)` 决定。Agent 内容只进入独立 DOM 卡片/浮层（`position:absolute` 锚定或 portal），不参与页面文档流。
4. **解析层是唯一允许写几何的通道。** 区块 `rects` 来自解析层（本轮 PyMuPDF 代理，后续 MinerU）；Wiki 热区由 `manifest.bind_wiki` 在服务端按 `term` 反查文本坐标，Agent 只交 `term + summary`。
5. **聚焦卡片锚定在段落最后一个矩形的底边 `y1 + 16px`、与段落列左对齐，并向下生长。** 所有正文被 SVG `evenodd` 蒙版压暗；卡片变长只会撑开 `.pages-inner` 的尾部留白，不会推动任何页面槽位、画布或文本层。

### 5.7 自检中如何被实测

`scripts/verify.mjs`（`npm run verify`）对本轮实测 **109 / 109 项通过**，与 0 位移直接相关的断言包括：

- `geometryHash`（所有 `pageMeta` + 所有块 `rects` / `imageRects` 的 SHA-256 前 16 位，本轮为 `0a3136f883a7c40a`）在合法回填 `SLOT_WRITE_ACCEPTED` 前后一致、`pageRectsTouched: 0`；全部测试跑完后仍为同一值。
- 夹带 `rects + style` 的载荷返回 `422 GEOMETRY_WRITE_FORBIDDEN`，非法字段为 `rects, rects[0].page, rects[0].x0, rects[0].y0, rects[0].x1, rects[0].y1, style`；夹带 `layout / transform / html` 同样被拒。
- 浏览器 DOM 实测：进入聚焦前后、以及回填前后，`.page-slot` 的 `translateY`、页面 `offsetLeft/offsetTop/宽高`、`canvas` 像素尺寸、TextLayer `span` 数量**逐项完全相等**；原文段落在文档坐标系中的位置不变。
- 视角上会动的只有滚动容器的 `scrollTop`（把聚焦段落滚进视口），不是段落在页面里的位置。
- 焦点卡片锚点实测：`top = 页面文档顶 + y1 × 页高 + 16px`（如 `6247.49` vs 期望 `6247.5`），`left = x0 × 页宽`，`width = max(300, (x1−x0) × 页宽)`；回填前后卡片顶边不变、高度增加（307 → 378px），卡片顶边始终位于段落底边之下，不覆盖原文。
- 跨页段落（`blk_p4_08`：p4 底部 + p5 顶部）蒙版只出现在 p4 / p5 两页，其余渲染页用压暗层，卡片锚定在 p5 末段矩形底边。

---

## 6. 验证脚本覆盖范围（`npm run verify`）

109 项断言，分 13 组：

| 组 | 内容 |
| --- | --- |
| 0 | 服务可用、单一原始 PDF 与源文件逐字节一致、未知 API 404 |
| 1 | Manifest 结构、类型分布、译文/精讲覆盖、`mineruLocator / parseTier / hasVisualAsset`、归一化坐标、`imageRects`、`meta.parser` |
| 2 | 契约（主 Agent / 5 子 Agent / 6 MCP 工具 / 4 槽位 / 5 条保障）；合法回填 200 与 geometryHash 一致；各类非法载荷 422/404；`FIELD_NOT_ALLOWED`、`SLOT_NOT_WRITABLE`、`EMPTY_CONTENT` |
| 3 | 批注 API：归一化坐标校验、非法矩形/颜色/空文本 400、修改、落盘文件检查、删除 |
| A | 首页：只挂载 3 页、画布/文本/热区数量、统计数字 |
| B | 聚焦 + 回填：0 位移 DOM 比对、卡片锚点、空槽位占位、模拟回填、toast、上一段/下一段、Esc、浏览器后退、胶囊退出、点空白退出、压暗页禁用文本层与热区 |
| C | 深链刷新直达聚焦、跨页段落蒙版与卡片锚定 |
| D | 暗色纸面反色滤镜；Figure 2 真彩贴回（像素级采样 10.1% 彩色像素、无滤镜）；原色纸面；切回恢复 |
| E | 缩放 110% / 90% / 重置 100% 的页面宽度比例 |
| F | Wiki：`Figure 2` 词条卡 → 聚焦段落 → 词条虚线；`[12]` 引用卡 → 跳转 p10 参考文献 |
| G | 章节视图：Abstract→p1、3.2.2→p4–p5 + 压暗块、章节内聚焦保持视图、切回连续阅读 |
| H | 划词工具条 → 荧光笔 → 刷新恢复 → 批注列表 → 保存笔记 → 再刷新仍保留 → 删除同步 |
| I | 契约弹窗内容与数量、滚动时标题栏不位移、合法回填 / 夹带坐标两种演练、从结果直达聚焦卡片 |
| J | 无未捕获异常 / 预期外 console error；测试后批注回到初始状态；manifest 指纹与预置内容未被改写 |

自检可重复运行：测试用批注通过 API 创建并在结束时清理，`agent/preview` 不落盘。

---

## 7. 本轮边界与已知缺口（如实说明）

1. **没有本地大模型，也没有云端 Pi-Agent**：`enrichment.json` 中的译文 / 精讲 / 词条是预置语料，直接烘进 `manifest.json`；界面里的「让 Pi-Agent 补全」「模拟子 Agent 回填」是演练，内容取自 `server/data/agent-samples.json`，经 `/api/agent/preview` 校验后**只写入当前会话内存**，刷新即消失。真实 Pi-Agent（1 主 + 多子）接入后应替换这一步。
2. **解析层是 PyMuPDF 代理，不是 MinerU**：`parseTier: "proxy"`，`mineruLocator` 为本轮约定的 proxy 格式；`manifest.meta.parser = "pymupdf-proxy"`。真实 MinerU 输出结构（含 OCR / 复杂表格 / 多栏）尚未接入验证。
3. **版式启发式只针对这篇单栏 NIPS 论文**：段落续接、跨页合并、脚注/示例框/公式/图表检测均按该论文调过参数（有若干人工规则与 `enrichment.json` 的键映射），不能假设换一篇或双栏论文仍成立。
4. **MCP 工具目前是契约与校验端点，不是 MCP Server**：`GET /api/agent/contract` 定义工具表，`POST /api/agent/preview` 实现 `write_slot` 的白名单校验；`paper.read_block / search / inspect_visual / manifest.bind_wiki / annotation.read` 尚未以 MCP 协议对外暴露（其中 `bind_wiki` 的坐标反查逻辑已用于预生成 67 个词条；`inspect_visual` 的局部切图尚未提供端点）。
5. **批注存储是本地 JSON 文件**：`server/data/annotations.json` 原子写入，单用户、无鉴权、仅监听 `127.0.0.1`；未引入技术路径中的 FastAPI + SQLite（属于 Pi-Agent 服务阶段）。
6. **0 位移的验证范围**：已验证「聚焦蒙版 / 卡片 / 槽位回填 / 弹窗」不改页面几何与文档流；缩放与纸面模式是用户主动操作，会按比例改变 `pageW`（不属于位移）。真实 Agent 以流式长内容写入、超长内容导致卡片超出文档尾部、多卡片并存等场景尚未覆盖。
7. **「读懂这一段」覆盖率 32/56**：其余 24 段刻意留空，作为空槽位与回填演练位。
8. **Wiki 词条与关联目标以 `enrichment.json` 为准**（40 条规格：27 条概念/方法/指标/数据集/工具 + 5 条图表引用 + 8 条文献引用，展开为 67 个实体）；自检实际点击验证了 `Figure 2` 与 `[12]` 两条链路，其余图表/文献引用未逐一做端到端点击。
9. **Q&A 子 Agent / 对话区**仅保留契约与槽位定义，未实现。

---

## 8. 数据与脚本备注

- 原始 PDF：`../NIPS-2017-attention-is-all-you-need-Paper.pdf`（相对项目根目录）；`server/public/paper.pdf` 与其逐字节一致（自检会比对）。
- `npm run parse` 读取 `server/parser/enrichment.json` 后生成 `server/data/manifest.json`；重新生成的 `geometryHash` 应为 `0a3136f883a7c40a`。
- 演练样本：`server/data/agent-samples.json`（`blk_p6_07`、`blk_p2_07`、`blk_p9_06` 的 insight；`blk_p4_02`、`blk_p5_07`、`blk_p1_11` 的 agentExtra）。
- 依赖版本见 `package.json`；`pdfjs-dist` 的 `cmaps / standard_fonts / worker` 均由本地服务提供，不访问外网。
