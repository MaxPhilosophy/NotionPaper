# mcp-study —— 本项目 MCP 用法资料夹

这个文件夹是围绕“**这个项目有没有用 MCP、怎么用的**”整理出来的，所有内容都来自
`obsidian-icap-agent-1.3.1` 及其直接依赖。先看结论：

> **用了。** 项目本身是 MCP Host（客户端侧）。它内嵌 Pi coding-agent 的 fork，由 **`@earendil-works/pi-mcp@1.5.2`**
> 完成协议通信；本仓库自己的代码负责 **Connector 设置界面与 `~/.pi/agent/mcp.json` 读写**、
> **在“完整工具范围（full）”的会话里加载 MCP 扩展**、以及 **每次 MCP 工具调用前的权限确认（permit 对话框）**。
> 默认的“隔离（isolated）”范围和移动端都没有 MCP。

## 从这里开始

| 想做什么 | 打开 |
|---|---|
| 先读完整分析（含架构图、时序、源码行号） | [`MCP-分析报告.md`](./MCP-分析报告.md) |
| 手动跑一个最小 MCP 服务器 / 看 `mcp.json` 怎么写 | [`examples/README.md`](./examples/README.md) |
| 按行号看本仓库相关代码摘录 | [`project-code/README.md`](./project-code/README.md) |
| 看真正的协议实现（Pi 的 MCP 扩展 + pi-mcp 原码） | [`upstream-reference/README.md`](./upstream-reference/README.md) |

## 目录

```
mcp-study/
├── README.md                        ← 本文件
├── MCP-分析报告.md                   ← 主文档
├── project-code/                    ← 本仓库里与 MCP 有关的代码（11 份，完整副本或带行号摘录）
├── examples/                        ← 最小 stdio MCP 服务器 echo-server.mjs + 示例 mcp.json
└── upstream-reference/              ← 上游参考（MIT）
    ├── pi-mcp-1.5.2-src/            ← @earendil-works/pi-mcp@1.5.2 原始 TypeScript（28 个文件）
    ├── pi-coding-agent-mcp-icap-fork/ ← fork EdwinZhanCN/icap-pi 的 MCP 扩展源码
    └── licenses/
```

## 三句话说清调用链

1. 用户在设置里加服务器（或手写 `~/.pi/agent/mcp.json`）→ `DesktopConnectors` 调 fork 的
   `addMcpServerConfig` 等函数写进这个共享文件。
2. 任务开始时，若工具范围是 full，`openSession()` 挂上 `createMcpExtension()`；它在 `session_start`
   读 `mcp.json`、用 `StdioTransport` / `StreamableHttpTransport` 连接，把每个工具注册为 `mcp__<server>__<tool>`。
3. 模型调用 `mcp__…` → ICAP 的内联扩展在 `tool_call` 钩子里发 `permit` → 插件弹 “Agent 想使用一个 Connector” →
   允许才调用，拒绝则调用不会到达服务器。

> 说明：本快照里 `pi/` 子模块是空目录、`node_modules` 也未安装，所以上游参考源码是从
> npm 包（`@earendil-works/pi-mcp@1.5.2`）与 GitHub 的 `EdwinZhanCN/icap-pi`（分支 `icap`）取回的，
> 时间和许可写在各 `README.md` 里。`examples/echo-server.mjs` 已在本机用三行 JSON-RPC 验证可响应。
