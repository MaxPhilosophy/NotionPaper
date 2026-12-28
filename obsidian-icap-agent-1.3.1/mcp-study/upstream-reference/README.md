# upstream-reference —— 真正的 MCP 客户端实现（不随本仓库跟踪）

本仓库只在 `package.json` 里声明依赖，**协议层代码不在这里**：它在 npm 包 `@earendil-works/pi-mcp`
和子模块 `pi/`（Pi coding-agent 的 fork `EdwinZhanCN/icap-pi`，分支 `icap`）里。
因为本快照里 `pi/` 是空目录、也没有 `node_modules`，所以把两处关键源码取出来放在这里备查。

## 1. `pi-mcp-1.5.2-src/` —— 独立的 MCP 客户端库

- 来源：npm `@earendil-works/pi-mcp@1.5.2`，正是 `package.json` 与 `pnpm-lock.yaml` 钉住的版本。
- 怎么来的：npm 包的 `.js.map` source map 里嵌着原始 TypeScript（`sourcesContent`），这里按原路径恢复了 28 个 `.ts` 文件。
- 许可：MIT（见 `../licenses/` 的第三方声明；包 `package.json` 里 `"license": "MIT"`，上游仓库
  `https://github.com/earendil-works/pi`，目录 `packages/mcp`）。
- 它不依赖官方 MCP TypeScript SDK，自己实现了 JSON-RPC 2.0 与两种传输，非常适合学习。

| 文件 | 作用 |
|---|---|
| `client.ts` | `McpClient`：连接状态机、请求 id 关联与超时、`initialize` / `tools/list` / `tools/call` / `resources/*`、进度通知、取消、关闭 |
| `transports/stdio.ts` | `StdioTransport`：用 cross-spawn 启动本地程序，stdin/stdout 上做**换行分隔** JSON-RPC framing，保留 stderr 尾部 |
| `transports/streamable-http.ts` | `StreamableHttpTransport`：POST + SSE 的 Streamable HTTP，处理 session id、401/OAuth |
| `transports/pipe.ts` / `in-memory.ts` / `lines.ts` / `transport.ts` | 其它传输（外部启动的进程管道、测试用内存传输）、按行切分、`McpTransport` 接口 |
| `protocol/jsonrpc.ts` / `protocol/types.ts` / `protocol/content.ts` | JSON-RPC 消息类型与错误码、MCP 协议类型（`Tool`、`CallToolResult` 等）、内容块 |
| `config.ts` | `validateMcpServerConfig()`：校验 `mcpServers` 里一条服务器配置（stdio / http / oauth / enabled / timeout） |
| `naming.ts` | `createMcpToolName(server, tool)` → `mcp__<server>__<tool>`（清洗、64 字符上限、冲突加哈希后缀）；`mcpNamespace()` |
| `input-schema.ts` | `normalizeMcpInputSchema()`：把 MCP 的 inputSchema 规范成模型提供商要求的 object schema |
| `output-limit.ts` | `limitMcpContent()`：模型可见文本超过 20KB 时去掉中间、保留首尾 |
| `oauth/` | MCP 的 OAuth 客户端子集：发现、动态客户端注册/CIMD、PKCE、回环回调、token 刷新 |
| `auth-provider.ts` / `index.ts` / `testing/` | 认证适配、导出入口、测试辅助 |

## 2. `pi-coding-agent-mcp-icap-fork/` —— Pi coding-agent 的 MCP 扩展（fork 实码）

- 来源：`https://github.com/EdwinZhanCN/icap-pi`，分支 `icap`（从上游 `earendil-works/pi` tag `v1.5.2` 切出），
  路径 `packages/coding-agent/src/extensions/mcp/`；`mcp-servers.ts` 来自 `packages/coding-agent/src/core/mcp-servers.ts`。
- 获取时间：2026-12-28，通过 GitHub API 原始文件下载。fork 的 `icap` 分支仍可能继续提交，
  因此与插件子模块 pin 的某个具体 commit 可能有细微差异；结构上与上游 v1.5.2 同名文件一致。
- 许可：MIT（上游 earendil-works/pi）。

| 文件 | 作用 |
|---|---|
| `config.ts` | `loadMcpConfig()`：读全局 `<agentDir>/mcp.json` 与（受信任项目的）`<cwd>/.pi/mcp.json`；`addMcpServerConfig` / `updateMcpServerConfig` / `removeMcpServerConfig` 写回时保留缩进和其它内容；项目条目只能覆盖 `enabled` / `exposure` / `toolExposure` |
| `index.ts` | `createMcpExtension()`：`session_start` 时加载配置并后台连接各服务器，`session_shutdown` 时关闭；`registerTools()` 把每个工具注册为 `mcp__…`；注册 `/mcp`、`/mcp login|logout|reconnect [server]` 命令；`waitForDirectServers()` 让首个 prompt 有限等待（默认 10 秒） |
| `runtime.ts` | `McpServerConnection`：状态机（connecting / connected / disconnected / needs-auth / failed / closed）、`createDefaultTransport()` 选 `StdioTransport` 或 `StreamableHttpTransport`、连接失败重试、`notifications/tools/list_changed` 刷新、OAuth 挑战处理 |
| `tools.ts` | `createMcpToolDefinition()`：把 MCP `Tool` 转成 Pi 工具（parameters、执行 `client.callTool`、`convertMcpResult` → 模型可见文本/图片；20KB 截断并落临时文件；`isError` 变错误结果） |
| `resources.ts` | `list_mcp_resources` / `list_mcp_resource_templates` / `read_mcp_resource` 三个资源工具的生成与实现 |
| `oauth.ts` | MCP OAuth 凭证存储（`<agentDir>/mcp-auth.json`，按服务器名与 URL 索引）与登录流程 |
| `log.ts` / `runtime.lazy.ts` | 服务器日志缓冲；按需加载 runner（没有配置服务器时无需加载客户端） |
| `mcp-servers.ts` | 曝光模型 `McpExposure`（`codemode` / `deferred` / `direct` / `hidden`）与 **fork 的差异点**：`effectiveMcpExposure()` 把非 `hidden` 一律映射为 `direct`，因为本 harness 没有 codemode 和 tool_search |

## 3. 如何自己拿到完整 fork（可选）

本仓库 `.gitmodules` 写的是：

```
[submodule "pi"]
	path = pi
	url = ../icap-pi
```

相对 URL 是相对**原仓库** `EdwinZhanCN/obsidian-icap-agent` 解析的，即
`https://github.com/EdwinZhanCN/icap-pi`。你现在的克隆 origin 是 `MaxPhilosophy/NotionPaper`，
相对路径不会指向它。可手动改为：

```bash
git submodule set-url pi https://github.com/EdwinZhanCN/icap-pi.git
git submodule update --init pi
# 或者直接：
git clone --branch icap https://github.com/EdwinZhanCN/icap-pi.git pi
```

之后 `pi/FORK.md` 会告诉你这个 fork 相对上游改了什么、删了什么（MCP 的 `cli.ts`、`ui.ts`、codemode、
tool search、llama.cpp 被移除，保留 stdio 与 streamable HTTP 以及 OAuth）。
