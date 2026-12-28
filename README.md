# NotionPaper · 智能体开发应用

论文精读阅读器（Notion 风味的 AI 辅助论文阅读）的探索与验证项目。
核心理念见 [docs/产品介绍.md](docs/产品介绍.md)：**本质是做内容**——先用 skills 生成高质量的论文解释性文本，再配上零位移的原版 PDF 阅读载体。

## 仓库结构

```
.
├── demo_of_pdf.js/         主项目：NotionPaper 技术验证 Demo（本地端口 Web 架构，可运行）
│   ├── client/             前端：React 19 + TypeScript + Vite + pdfjs-dist
│   ├── server/             本地服务：Express 5（manifest / 批注 / Pi-Agent 契约校验）
│   ├── scripts/verify.mjs  端到端自检
│   ├── screenshots/        自检截图
│   ├── README.md           ★ Demo 详细说明，从这里看起
│   ├── 技术路径.md          技术方案（PDF 原生层 + 坐标叠加层）
│   └── 追加信息@技术路径.md   v1.1 架构修订（MinerU 4.x 解析层等）
├── docs/                   产品与方案文档
│   ├── 产品介绍.md          产品定位与功能设想
│   ├── 项目方案.md          前端方案 C 与总体路径
│   └── 小团队开发准则.md
├── try1/                   早先的论文结构化阅读实验（文本脉络 / Obsidian 笔记样例）
└── NIPS-2017-attention-is-all-you-need-Paper.pdf   示例论文原文
```

## 快速开始（运行 demo）

环境：Node.js 20+（开发用 24）、npm；仅重新解析 PDF 时需要 Python 3.11+ 与 PyMuPDF；自检需要本机 Chrome。

```bash
cd demo_of_pdf.js
npm install
npm run build        # 构建前端到 dist/
npm start            # 启动本地服务：http://localhost:5173（仅监听 127.0.0.1）
```

更多说明、接口与架构见 [demo_of_pdf.js/README.md](demo_of_pdf.js/README.md)。

## 参与协作

- 默认分支 `main`，**所有修改通过分支 + Pull Request（合并请求）进入 `main`**，不直接向 `main` 推送。
- 分支命名：`feat/<简述>`、`fix/<简述>`、`docs/<简述>`。
- 提交前请在 `demo_of_pdf.js` 下运行 `npm run build` 确认能构建通过；涉及交互/接口改动请再跑 `npm run verify`（需先 `npm start`）。
- 不要提交 `node_modules/`、`dist/`、`server/data/annotations.json`、`.env` 及任何密钥（已在 `.gitignore` 中排除）。
- 文档、方案类改动欢迎直接提 PR 到 `docs/`。
