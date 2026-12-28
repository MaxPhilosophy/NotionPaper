# MCP 在本项目中的使用 —— 分析报告

分析对象：`obsidian-icap-agent-1.3.1`（ICAP Learning Agent，Obsidian 插件，桌面 + 移动端）
分析日期：2026-12-28

---

## 0. 一句话结论

**用了。** 本项目是一个 **MCP Host（客户端侧）**，但不是自己实现协议：它内嵌了从 Pi coding-agent fork 来的
Agent 运行时，由 **`@earendil-works/pi-mcp@1.5.2`** 这个独立 MCP 客户端库完成 JSON-RPC / stdio / Streamable HTTP 通信；
本仓库自身的代码负责三件事：**配置界面与读写**、**在会话里是否/如何加载 MCP**、**调用时的权限闸门与记录**。

MCP 只在**桌面端 + 完整工具范围（full）**可用；隔离范围（isolated，默认）和移动端都没有 MCP。

---

## 1. 全景图

```
┌──────────────────────────── Obsidian 插件（本仓库）────────────────────────────┐
│                                                                              │
│  设置 → Connector（src/settings/settings.ts）                                 │
│      │  列出 / 添加 / 启停 / 删除 / 显示文件                                    │
│      ▼                                                                       │
│  DesktopConnectors（src/agent/desktop/connectors.ts）                          │
│      │  调用 pi-sdk-entry 重导出的 loadMcpConfig / addMcpServerConfig / ...    │
│      ▼                                                                       │
│  ~/.pi/agent/mcp.json  ←── 学习者的全局 Pi 也读同一份文件 ──────────────────────┐│
│                                    ▲                                         │ │
│  一个任务开始时（pi-session.ts → openSession）                                │ │
│      │  full 范围：挂上 createMcpExtension() 这个内建扩展                      │ │
│      ▼                                                                       │ │
│  ┌──── Pi coding-agent（fork，子模块 pi/）────┐     ┌─ 其它工具 ─┐             │ │
│  │ extensions/mcp/index.ts（MCP 扩展）        │     │ read/edit  │             │ │
│  │   session_start → loadMcpConfig            │     │ write      │             │ │
│  │   → McpServerConnection（runtime.ts）      │     │ bash       │             │ │
│  │       └→ McpClient + Stdio/StreamableHttp  │     │ ICAP 工具  │             │ │
│  │           （@earendil-works/pi-mcp）       │     └────────────┘             │ │
│  │   → 工具注册为 mcp__<server>__<tool>       │                                │ │
│  └────────────────────┬───────────────────────┘                                │ │
│                       │ 模型调用 mcp__echo__say                                 │ │
│                       ▼                                                        │ │
│  tool_call 钩子：ICAP 自己的内联扩展（src/agent/desktop/icap-extension.ts）      │ │
│      │  识别 isConnectorTool(name) → 通过本地 socket 桥接向插件发 "permit"       │ │
│      ▼                                                                         │ │
│  插件 runtime.permit()（src/runtime/runtime.ts）→ 在任务块里弹对话框            │ │
│      │  allow once / always in this block / deny                              │ │
│      ▼                                                                         │ │
│  允许 → 真正调 MCP 服务器 → 结果转成文本/图片回给模型                            │ │
└──────────────────────────────────────────────────────────────────────────────┴─┘
```

层次划分（很重要，学习时按这个分层去读）：

| 层 | 位置 | 职责 |
|---|---|---|
| 应用层 | 本仓库 `src/` | MCP 服务器配置的 UI 与文件读写；isolated/full 会话计划；connector 调用权限闸门；何时提示需登录 |
| 集成层 | fork `pi/packages/coding-agent/src/extensions/mcp/*` | 读 `mcp.json`、连接/重连、把 MCP 工具注册成 Agent 工具、结果转换、资源工具、OAuth、`/mcp` 命令 |
| 协议/传输层 | npm `@earendil-works/pi-mcp@1.5.2` | `McpClient`（JSON-RPC 2.0）、`StdioTransport`、`StreamableHttpTransport`、OAuth、工具命名、schema 规范化、输出限长 |

---

## 2. 两条使用路径

### 2.1 内置 Pi（默认，`desktopPi !== "rpc"`）—— 本项目里 MCP 的主角

插件把 Pi coding-agent 的 fork 打包进 `main.js`，在 Obsidian 自己的进程里运行
（`src/agent/desktop/pi-host.ts`、`pi-sdk-entry.ts`）。一次任务的会话由 `openSession()` 构建：

- `sessionPlan()`（`src/agent/desktop/pi-session.ts:61-88`）根据工具范围决定 `connectors` 开关：
  - `isolated`：`connectors: false`，并且工具是精确白名单——ICAP 工具 + `read` / `edit` / `write`
    （见 `:65` 和 `permissions.ts:89` 的 `ISOLATED_FILE_TOOLS`）。**MCP 扩展根本不进这个会话。**
  - `full`：`connectors: true`（`:71`），另外还带 shell、库外文件、学习者的 Pi skills 与提示模板。
- 工厂列表里按需挂上 MCP 扩展（`pi-session.ts:107`）：

  ```ts
  ...(plan.connectors ? [{ name: "mcp", factory: pi.createMcpExtension(), builtin: true }] : []),
  ```

  指定的名字 `"mcp"` 是给内建扩展用的，这样 `/mcp` 命令和 MCP 工具都归属于它
  （注释原文：*named, so `/mcp` and its tools are attributed to it*）。
- 会话跑起来后，MCP 的生命周期由集成层接管（见第 4 节）。

### 2.2 学习者自己的 Pi（`desktopPi: "rpc"`，需要本机装了 Pi ≥ 1.5.0）

每个任务用 `pi --mode rpc` 启动一个独立进程（`src/agent/desktop/rpc/rpc-session.ts`）。
这时：

- MCP 服务器由**学习者自己的 Pi** 加载（连同他们的扩展、skills），插件不干预、也不审查它的动作；
- 配置是同一份 `~/.pi/agent/mcp.json`（“登录、模型、MCP 服务器和会话用的是同一批文件，两种方式通用”，`README.zh-CN.md:46`）；
- 设置里的 Connector 分组仍读写这份全局文件，所以改完两种模式都生效；
- 上面“工具范围 / 确认方式”两项设置对学习者自己的 Pi **不生效**；
- 进程组清理：`rpc-process.ts:58` 注释提到 Pi 启动的东西（shell 命令、MCP 服务器）会随它一起结束。

### 2.3 移动端

没有 Node / `~/.pi`，也就没有 Pi、没有 MCP（`DESIGN.md:155`、`README.zh-CN.md:62`）。移动端是 ICAP 自己的 agent loop，只有 ICAP 的工具。

---

## 3. 配置层：`mcp.json` 与设置界面

### 3.1 文件在哪、长什么样

- 路径：`~/.pi/agent/mcp.json`（Windows：`%USERPROFILE%\.pi\agent\mcp.json`），由**内置 Pi 和学习者自己的 Pi 共享**。
- 结构是各家 MCP 客户端通用的 `mcpServers` 形状（可以互相复制配置）：

  ```json
  {
    "mcpServers": {
      "filesystem": { "command": "npx", "args": ["-y", "@modelcontextprotocol/server-filesystem", "."] },
      "docs": { "url": "https://example.com/mcp", "headers": { "Authorization": "Bearer ${DOCS_TOKEN}" } }
    }
  }
  ```

- 共用字段：`enabled`（false 保留条目不连接）、`description`、`timeout`（秒）。
  Pi 自己的扩展字段：`exposure` / `toolExposure`（`codemode` / `deferred` / `direct` / `hidden`）。
  **在 ICAP 的 fork harness 里没有 codemode 和 tool_search，所以除 `hidden` 外一律按 `direct` 处理**
  ——每个工具都直接声明给模型（`mcp-servers.ts` 的 `effectiveMcpExposure()`；`AGENTS.md:219` 也这么说）。
- stdio 条目：`command`、`args`、`env`、`cwd`；Streamable HTTP 条目：`url`、`headers`、`oauth`（或 `auth.provider`）。
- 没有 `Authorization` 头的 HTTP 服务器遇到 401 走 OAuth；token 存在 `<agentDir>/mcp-auth.json`（fork `oauth.ts` 头部注释）。
- 还有一个**库内项目级**配置 `<vault>/.pi/mcp.json`（仅项目受信任时加载），只能覆盖同名全局服务器的
  `enabled` / `exposure` / `toolExposure`。插件 UI **不读写**它，只读写全局文件（`desktop/connectors.ts` 顶部注释）。
- 完整字段参考：`upstream-reference/pi-mcp-1.5.2-src/config.ts`（`validateMcpServerConfig`）与
  `pi-coding-agent-mcp-icap-fork/config.ts`（`loadMcpConfig`）。

### 3.2 设置界面（设置 → ICAP Learning Agent → Connector）

代码：`src/settings/settings.ts:492-494`（入口）、`:609-687`（`connectorsGroup`）、`:665-715`（`ConnectorModal`）。

- 列表每行：服务器名 + 类型标记（`HTTP` / `stdio`）、目标（命令行或 URL）、启用开关、删除按钮。
  - 删除是**双击确认**：第一次点变对勾并变红，3 秒内再点才删。
  - 有错误（例如文件不是合法 JSON）时，标题旁显示警告图标和 `errors` 文本。
- 头部按钮：`显示 mcp.json`（用 Electron 的 `shell.showItemInFolder` 打开文件夹）；
  `添加…` 弹窗：名称、类型（命令 `stdio` / `URL` `http`）、目标；占位符分别提示
  `npx -y @modelcontextprotocol/server-filesystem ~/Documents` 和 `https://mcp.example.com/mcp`。
- 当使用内置 Agent 且处于 `isolated` 范围时，列表仍可编辑但不会被用，标题下注明“完整工具范围下可用”
  （`settings.ts:611`：`unused = s.desktopPi !== "rpc" && toolScope() === "isolated"`）。

### 3.3 本仓库自己的配置代码

| 代码                                                     | 说明                                                                                                                                                                                                                                       |
| ------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/agent/connectors.ts`（完整副本 `project-code/01`）      | 纯函数。`CONNECTOR_NAME = /^[A-Za-z0-9_-]+$/`（`pi-mcp` 的规则：名称是工具名字的基础）；`splitCommand()` 把命令行拆成程序 + 参数（空格分隔、引号保留、反斜杠转义）；`joinCommand()` 用于显示，带空格/引号的参数加引号                                                                                     |
| `src/agent/desktop/connectors.ts`（`project-code/02`）   | `DesktopConnectors` 实现 `BackendConnectors` 接口：`list()` 调 `pi.loadMcpConfig({ agentDir, cwd: agentDir, projectTrusted: false })` 只读全局文件；`add()` 校验名称（正则）、重名、URL 需 `http(s)://`、命令不能空；`setEnabled()` 写 `{ enabled }`；`remove()`；`reveal()` |
| `src/agent/desktop/pi-sdk-entry.ts`（`project-code/03`） | 插件用的 Pi SDK 入口：第 14 行导出 `createMcpExtension`，第 34 行导出 `addMcpServerConfig, loadMcpConfig, removeMcpServerConfig, updateMcpServerConfig`（来自 fork 的 `extensions/mcp/config.ts`）                                                            |
| `src/agent/backend.ts`（摘录 `project-code/04`）           | 平台无关类型：`Connector { name, kind: "stdio"\|"http", target, enabled }`、`ConnectorSpec`、`BackendConnectors`；`AgentBackend.connectors?` 让设置界面与具体后端解耦                                                                                          |

写回 `mcp.json` 时用的是 fork 的 `add/update/removeMcpServerConfig`：**保留文件里其它内容与原有缩进**
（测试 `10-connectors.spec.test.ts` 特意验证了 `autoEnableCodemode: false` 和 4 空格缩进不被破坏）。
读取用 `loadMcpConfig`，原始 JSON 读不了时返回 `errors` 而不是让界面崩。

---

## 4. 从配置到模型工具：会话、连接、注册

这一节进入集成层（fork 的 `extensions/mcp/`，代码在 `upstream-reference/pi-coding-agent-mcp-icap-fork/`）。

### 4.1 时序（完整工具范围，内置 Pi）

1. **会话开始** `openSession()`（`pi-session.ts:98+`）把 `createMcpExtension()` 放进
   `DefaultResourceLoader.extensionFactories`，然后 `resourceLoader.reload()` + `createAgentSession()`。
2. **`session_start` 事件**（fork `index.ts:836`）：`loadMcpConfig({ agentDir, cwd, projectTrusted })`
   读全局 `mcp.json`（受信任时再读 `<vault>/.pi/mcp.json`），得到 `servers`、`errors`、`autoEnableCodemode`。
3. 对每个 `enabled !== false` 的服务器**后台启动连接**（`startConnection` → `McpServerConnection`，`runtime.ts`）：
   - `createDefaultTransport()`：有 `url` 用 `StreamableHttpTransport`，否则 `StdioTransport`
     （`command` / `args` 可含 `~` 与 `${ENV}`，`cwd` 相对会话 cwd 解析，stderr 管道化保留尾部用于报错）。
   - `new McpClient({ name: "pi", version: VERSION, requestTimeoutMs, roots: [cwd 的 file URI] })`
     → `client.connect(transport)`：发 `initialize`，协商协议版本与 capabilities。
   - `client.serverCapabilities?.tools` 存在时 `await client.listTools()` 拿工具清单；
     同时记下服务器 `instructions`、是否有 `resources`。
   - `notifications/tools/list_changed` → 重新拉 `tools/list` 并刷新注册。
   - 状态机：`connecting → connected`，失败后下次调用懒重连；瞬时错误（408/429/5xx/网络）有 250ms、1s 两次重试；
     401 变成 `needs-auth`，提示 `/mcp login <server>`（或 `/login <provider>`）。
4. **首个 prompt 的等待**：`waitForDirectServers()` 让第一条消息最多等 `direct` 工具的服务器
   `startupWaitMs`（默认 10 秒），保证工具在第一次请求里就被声明；慢服务器不会无限拖住 prompt。
5. **注册工具**（`index.ts` 的 `registerTools`）：每个 MCP 工具用 `createMcpToolName(server, tool)` 命名后
   `pi.registerTool(definition)`（`tools.ts` 的 `createMcpToolDefinition`）：
   - `name`: `mcp__<server>__<tool>`（见第 6 节）
   - `parameters`: `normalizeMcpInputSchema(tool.inputSchema)`（保证是带 `properties` 的 object schema）
   - `execute`: `client.callTool(tool.name, params, { signal, timeoutMs, onProgress })`
   - 结果 `convertMcpResult()` → 模型可见的 `text` / `image` 内容块
6. **服务器有 resources 时**，额外注册三个资源工具：`list_mcp_resources`、`list_mcp_resource_templates`、
   `read_mcp_resource`（`resources.ts`）。资源不在连接时全部列举（大磁盘可能很慢），按需列/读。
7. **会话结束** `session_shutdown`：中止 session 信号，关闭所有连接（stdio 服务器子进程随之结束）。

### 4.2 同一个工具流里的权限钩子

MCP 工具和内置工具走的是**同一条 Pi 工具管线**，所以 ICAP 的内联扩展在 `tool_call` 钩子上能拦到它
（`AGENTS.md:209` 之后那段说明，“Every call runs through pi's tool pipeline, so `tool_call`/`tool_result`
hooks and permission extensions apply to MCP tools the same way”）。这就是第 5 节的闸门。

---

## 5. 权限与安全闸门（本仓库代码的重点）

### 5.1 两个独立设置

`src/agent/permissions.ts:1-35`（表在文件头注释里）：

| 确认方式 \ 工具范围 | isolated：ICAP 工具 + 库内 read/edit/write | full：+ shell + connectors + 库外文件 |
|---|---|---|
| `ask`（逐项确认，默认） | 每处改动先出 diff，同意才落盘 | 同上；**shell 命令和 connector 调用每次都要问** |
| `auto-edits`（自动接受编辑） | 库内改动直接落盘，保留 diff | 同上；shell / connector **仍然要问** |
| `skip`（跳过全部确认） | 如 auto-edits；库是边界 | 全部直接执行，没有边界（开启时弹警告 `UnboundedModal`） |

三条任何模式都不变：`ask_learner` 总是等待；写入受保护文件夹（`.obsidian`、Pi 自己的文件夹 `~/.pi/agent`、
库里的 `.pi`）总要问；每个被改文件的原文保留一个月（`runtime/backups.ts`）。
“受保护”列表在 `src/agent/desktop/tool-ops.ts:20-23`，注释解释了原因之一：库里的 `.pi` “can name connectors to start”,
Pi 自己的文件夹里有凭证和 connector 配置。

### 5.2 裁决函数

`permissions.ts:63`：

```ts
export function actionDecision(scope: ToolScope, confirm: ConfirmMode, touchesProtected = false): Decision {
	if (scope === "isolated") return "refuse";
	if (confirm !== "skip") return "ask";
	return touchesProtected ? "ask" : "direct";
}
```

- isolated：**一律 refuse**——不是“问”，而是根本没有（`runtime.ts:2180` 会回
  `"Connectors are not available in this setup."`）。
  `DESIGN.md` 给的理由：“a remote connector can send what is in the vault elsewhere, and the vault as a boundary would then mean nothing.”
- full + ask / auto-edits：**每次都 ask**。
- full + skip：直接放行（`touchesProtected` 只对 shell 命令的 `mentionsPath` 有意义）。

### 5.3 拦截链路（一次 connector 工具调用）

1. Pi 准备执行工具 → 触发 `tool_call` 事件。
2. **ICAP 内联扩展**（`src/agent/desktop/icap-extension.ts:95-120`）：
   - isolated：只检查 `read/edit/write` 的路径是否在允许根内，其它不管（因为 shell/connector 本就不在会话里）。
   - full：先看是不是 shell 工具；再看 **`isConnectorTool(name)`**（`icap-extension.ts:111`）：

     ```ts
     if (isConnectorTool(name)) {
         const refused = await permitted(bridge, { kind: "connector", tool: name, input: event.input as Json });
         return refused ? { block: true, reason: refused } : undefined;
     }
     ```
   - `isConnectorTool`（`permissions.ts:94-96`）：

     ```ts
     return name.startsWith("mcp__") || name === "list_mcp_resources" || name === "list_mcp_resource_templates" || name === "read_mcp_resource";
     ```
   - `permitted()` 通过本地 socket（Unix domain socket / Windows 命名管道，只有本机用户能连）向插件发 `permit` 请求；
     插件返回 `status: "allowed"` 才返回 `null` 放行，否则返回消息文本 → 扩展返回 `{ block: true, reason }`，
     Pi 不会去调服务器，模型看到的就是那句 reason。
3. **插件 runtime.permit()**（`src/runtime/runtime.ts:2176-2207`）：
   - `actionDecision(...)` 裁决：`refuse` / `direct` / 走对话框；
   - 对话框在**任务块里**渲染（不是系统弹窗），标题 `Agent 想使用一个 Connector`（英文 `The agent wants to use a connector`），
     内容是指令工具名 + 参数 JSON（截断到 1200 字符），按钮：**允许这一次 / 本块内总是允许这个工具 / 拒绝**；
   - 选“本块内总是允许”→ 记进 `block.allowed`（key 是 `connector:<tool>`）。**只存在于当前块**，
     不写入设置文件；块结束就失效（`:2169-2175` 的注释）；
   - 拒绝时回给模型的消息是 `"The learner did not allow this connector call."`（`:2206`）。

### 5.4 测试里看到的行为

- `test/integration/agent/desktop/pi-session.spec.test.ts:251-262`（isolated）：
  即使任务把 `"mcp__echo__say"` 列进 `tools`，模型收到的工具表里也没有任何 `mcp__`、`bash`、`powershell`，system prompt 里也没有 `mcp__`。
- `:398-416`（full，允许）：模型声明的工具包含 `mcp__echo__say`；模型调用时插件的桥接恰好收到一次
  `["permit", { kind: "connector", tool: "mcp__echo__say", input: { text: "hello" } }]`；允许后模型收到 `echo: hello`。
- `:418-422`（full，拒绝）：工具结果只包含 "did not allow"，不包含 `echo: hello`——调用没到达服务器。
- `:393-396`：模型试图通过 `write` 直接改 `mcp.json` 时，写入被标记为 `protected`（PI 自己的文件夹），先交给插件审。
- `src/agent/permissions.test.ts:72`：`mentionsPath("cat ~/.pi/agent/mcp.json")` 为 true——shell 命令提到它就标记为受保护。

---

## 6. 命名、结果转换、资源、OAuth、斜杠命令

### 6.1 工具命名

`@earendil-works/pi-mcp` 的 `naming.ts`（`upstream-reference/pi-mcp-1.5.2-src/naming.ts`）：

- `createMcpToolName(server, tool)` → `mcp__<server>__<tool>`，除 `[A-Za-z0-9_]` 外全部变成 `_`；
  超长（提供商上限 64 字符）或清洗后撞名时加哈希后缀；`isTaken` 回调用来检测与其它 MCP 工具撞名。
  和 Codex 的命名风格一致，好处是**名字本身也是 code mode 脚本里的合法标识符**。
- `mcpNamespace(server)` → `mcp__<server>`（`-` 换成 `_`）；因此 `a-b` 与 `a_b` 属于同一命名空间，
  配置文件里不允许同时存在（`config.ts` 的 clash 检查）。
- 模型实际看到的例子（测试里）：`mcp__echo__say`。

### 6.2 结果转换（`tools.ts` 的 `convertMcpResult`）

- MCP `content` 的 `text`、`image` 块直接变成 Pi/模型的内容块（模型不支持的图片会被过滤，由 Pi 处理）；
  `resource_link` 变成一行说明，若服务器可读资源则提示用 `read_mcp_resource`；
  `resource`：文本 MIME 直接展开为文本，二进制存临时文件并给出路径。
- 没有 `content` 但有 `structuredContent` → 变成 JSON 文本。
- 面向模型的文本超过 **20KB** 时掐头留尾（去掉中间），完整文本存到临时文件，模型可读该路径；
  与 Codex 的做法相同（`limitMcpContent`）。
- `isError: true` 的结果对模型表现为**错误结果**（内容保留），模型能据此重试/改参数。
- 工具 `annotations`（`readOnlyHint`、`destructiveHint`、`idempotentHint`、`openWorldHint`）会被保留到工具定义上。
- `execute` 把 `signal` 与服务器 `timeout` 传给 `client.callTool`，服务器的 `notifications/progress` 会变成工具执行中的进度更新。

### 6.3 资源（resources）

当已连接、已启用且未 `hidden` 的服务器声明了 `resources` capability 时，注册：

| 工具 | 对应的 MCP 方法 |
|---|---|
| `list_mcp_resources` | `resources/list` |
| `list_mcp_resource_templates` | `resources/templates/list` |
| `read_mcp_resource` | `resources/read` |

这三个名字也在 `isConnectorTool()` 里，所以它们和 `mcp__…` 一样被 permit 闸门拦住。

### 6.4 OAuth 与 `/mcp` 命令

- fork 保留 OAuth 的完整实现（`oauth.ts`、`pi-mcp/oauth`）：动态客户端注册或 CIMD、PKCE、回环回调、token 存储与刷新；
  凭证在 `<agentDir>/mcp-auth.json`。
- 命令（fork `index.ts:982` 注册）：`/mcp`（显示各服务器状态）、`/mcp login [server]`、`/mcp logout [server]`、`/mcp reconnect [server]`。
  上游的交互式管理器（TUI）被 fork 删掉了（`cli.ts` / `ui.ts` 不在），所以 `/mcp` 无参数时只是 `notify` 一段状态文本。
- 在本插件里，斜杠命令**只在请求块（request block）里**生效（`AGENTS.md` 的一条规则）；完整范围下 `probeCommands()`
  会把扩展命令列给用户补全（测试 `pi-session.spec.test.ts:346` 期望其中有 `mcp`）。
- 服务器要登录时，状态行会提示 `run /mcp login <server>`。

---

## 7. 源码地图与推荐阅读顺序

本目录 `mcp-study/` 已经按这三层整理好：

```
mcp-study/
├── README.md                     ← 导航
├── MCP-分析报告.md                ← 你正在读的这份
├── project-code/                 ← 第 1 层：本仓库相关代码（完整/摘录+注释+原路径行号）
├── examples/                     ← 可直接玩的最小 mcp.json + echo-server.mjs
└── upstream-reference/           ← 第 2、3 层：Pi fork 的 MCP 扩展 + pi-mcp 原码
    ├── pi-mcp-1.5.2-src/         ← 28 个 .ts（从 source map 恢复的原码）
    ├── pi-coding-agent-mcp-icap-fork/
    └── licenses/
```

**推荐顺序（由外到内）：**

1. `examples/README.md` + `examples/echo-server.mjs`：先看清 MCP 协议最小长什么样（三行 JSON-RPC 就够）。
2. `project-code/01 → 02 → 09`：配置怎么进 `mcp.json`。
3. `project-code/04 → 03 → 05`：配置怎么进会话、什么范围才加载。
4. `project-code/07 → 06 → 08`：工具调用怎么被权限闸门拦住。
5. `project-code/10 → 11`：测试怎么把整条链路跑起来。
6. `upstream-reference/pi-coding-agent-mcp-icap-fork/{config,index,runtime,tools}.ts`：MCP 扩展如何连接与注册。
7. `upstream-reference/pi-mcp-1.5.2-src/{client,transports/stdio,transports/streamable-http,protocol/jsonrpc}.ts`：最底层的 JSON-RPC 与传输。

原仓库里值得对照的文档：`AGENTS.md:219`（Connectors 那段）、`DESIGN.md:120-165`、`README.zh-CN.md:41-47`。

---

## 8. 值得借鉴的设计取舍

1. **配置与用户的其它工具共享**：`~/.pi/agent/mcp.json` 是通用 `mcpServers` 形状，内置 Agent 与用户自己装的 Pi 共用；
   插件从不安装任何东西，MCP 服务器是用户自己通过 `npx` / 命令或远程 URL 提供的。
2. **默认不给 MCP**：isolated 是默认范围，里面连 shell 都没有；要 MCP 必须显式切到 full。
   理由写得很清楚：远程 connector 可以把库里的内容带出去，那样“库作为边界”就失去意义（`permissions.ts:22-28`）。
3. **每次调用都问**：full 范围下 connector 调用在 ask / auto-edits 两种模式下都逐次确认；“本块内总是允许”
   只活在当前块，不写入设置——权限不是全局开关，而是每段对话里的决定。
4. **配置文件本身是受保护写入目标**：`mcp.json` 能指定“启动哪个程序”，所以对它写操作永远要问（`tool-ops.ts:20-23`）。
5. **同名/撞名防护**：服务器名正则 `[A-Za-z0-9_-]+`；命名空间把 `-` 和 `_` 视为相同并拒绝冲突；工具名清洗+哈希后缀防撞。
6. **简洁优先**：fork 砍掉了 codemode 与 tool_search，所有非 hidden 的工具直接声明给模型
   （`effectiveMcpExposure`），让 harness 小、行为可预测；`mcp.json` 与上游 Pi 仍可互通（读法一样，只是效果不同）。
7. **结果要有界**：20KB 文本中间截断 + 全文落临时文件；二进制资源落临时文件——防止一个 MCP 工具把上下文撑爆。
8. **失败可诊断**：连接失败保留 stdio 的 stderr 尾部；配置解析错误逐条报告到设置界面（`errors`）；
   登录/连接失败在会话里提示 `/mcp` 命令。
9. **权限判断用规则不用模型**：“There is no mode in which a model judges each action”（`permissions.ts` 顶部注释）。

（另一个容易误认的点：`DESIGN.md:206` 与 `src/genui/widget.ts:10` 提到 “MCP Apps sandbox model”——这是指交互式
可视化的 iframe 沙箱借鉴了 MCP Apps 的模型，**不是**在使用 MCP 协议本身。）

---

## 9. 学习 MCP 的术语补充

| 术语 | 在本项目里的对应 |
|---|---|
| MCP Host / Client / Server | Host = Obsidian 插件里的 Agent；Client = `McpClient`（`pi-mcp`）；Server = `mcp.json` 里配置的程序或远程服务 |
| Transport: stdio | `StdioTransport`：启动本地子进程，stdin/stdout 上**换行分隔的 JSON-RPC**，stderr 用于日志 |
| Transport: Streamable HTTP | `StreamableHttpTransport`：向 URL POST JSON-RPC，响应可为 JSON 或 SSE 流，可带 session id |
| JSON-RPC 2.0 | `protocol/jsonrpc.ts`：request / notification / response；请求带 `id`，通知无 `id` |
| `initialize` / capabilities | 连接第一步：协商协议版本，返回 `capabilities: { tools, resources, ... }` 与 `serverInfo` |
| `tools/list` / `tools/call` | 拉工具清单（含 `inputSchema`）与调用；调用结果 `content[]` + `isError?` + `structuredContent?` |
| `resources/list` / `resources/read` | 透过 `list_mcp_resources` / `read_mcp_resource` 暴露给模型 |
| notifications | `notifications/tools/list_changed`（刷新工具）、`notifications/progress`（工具进度）、`notifications/message`（服务器日志） |
| OAuth | 无 `Authorization` 头的 HTTP 服务器 401 后走 OAuth 登录，凭证存 `mcp-auth.json` |
| 工具命名约定 | `mcp__<server>__<tool>`；清洗、64 字符内、冲突哈希 |

**动手建议**：不要先读 `pi-mcp` 的 `client.ts`（最长），先用 `examples/echo-server.mjs` 理解 framing，
再读 `pi-mcp-src/transports/stdio.ts`（约 200 行）和 `client.ts` 的 `connect` / `listTools` / `callTool` 几个方法，
最后回到本仓库 `project-code/` 看“一个成熟的 Agent 应用怎么把 MCP 接入权限与 UI”。

---

## 10. 本文件夹里有什么

| 路径 | 内容 |
|---|---|
| `README.md` | 总导航 |
| `MCP-分析报告.md` | 本文 |
| `project-code/README.md` | 11 个摘录/副本的清单与来源行号 |
| `project-code/01–11` | 本仓库 MCP 相关代码 |
| `examples/README.md` | 如何手动跑 echo-server、如何放进 Obsidian 试、`mcp.json` 字段速查 |
| `examples/echo-server.mjs`、`examples/mcp.json` | 最小 stdio MCP 服务器与示例配置（已用三行 JSON-RPC 验证可运行） |
| `upstream-reference/README.md` | 上游来源、许可、如何拿到完整 fork |
| `upstream-reference/pi-mcp-1.5.2-src/` | `@earendil-works/pi-mcp@1.5.2` 原始 TypeScript（MIT） |
| `upstream-reference/pi-coding-agent-mcp-icap-fork/` | fork `icap` 分支的 MCP 扩展源码（MIT） |
| `upstream-reference/licenses/` | 第三方许可声明 |
