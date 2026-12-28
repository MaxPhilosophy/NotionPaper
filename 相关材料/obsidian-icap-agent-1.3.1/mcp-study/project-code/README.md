# project-code —— 本仓库里与 MCP 直接相关的代码

这个目录把散落在 `src/` 和 `test/` 里的 MCP 相关代码集中在一起，方便顺着一条线读。
标 **完整** 的是原文件逐字复制；标 **摘录** 的是从大文件里截出的相关片段（每份开头都标了原路径与行号）。

| #   | 文件                                    | 来源（原仓库路径）                                                | 类型  | 讲什么                                                                                                                                         |
| --- | ------------------------------------- | -------------------------------------------------------- | --- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| 01  | `01-connectors.ts`                    | `src/agent/connectors.ts`                                | 完整  | 纯函数：服务器名称正则 `CONNECTOR_NAME`、命令行拆分 `splitCommand`、回显拼接 `joinCommand`                                                                        |
| 02  | `02-desktop-connectors.ts`            | `src/agent/desktop/connectors.ts`                        | 完整  | 桌面端 `DesktopConnectors`：在设置的 Connectors 分组里 读/加/启停/删 `~/.pi/agent/mcp.json`                                                                 |
| 03  | `03-pi-sdk-entry.ts`                  | `src/agent/desktop/pi-sdk-entry.ts`                      | 完整  | 插件从 fork 的 `pi/` 里导入了哪些东西：`createMcpExtension`、`addMcpServerConfig` / `loadMcpConfig` / `removeMcpServerConfig` / `updateMcpServerConfig` 等 |
| 04  | `04-backend.connectors.excerpt.ts`    | `src/agent/backend.ts`                                   | 摘录  | `Connector`、`ConnectorSpec`、`BackendConnectors` 接口；`AgentBackend.connectors`                                                                |
| 05  | `05-pi-session.mcp.excerpt.ts`        | `src/agent/desktop/pi-session.ts`                        | 摘录  | `sessionPlan()`：isolated 不加载 MCP，full 加载；`openSession()` 把 `createMcpExtension()` 作为名为 `mcp` 的内建扩展挂进会话                                      |
| 06  | `06-icap-extension.permit.excerpt.ts` | `src/agent/desktop/icap-extension.ts`                    | 摘录  | `tool_call` 钩子：识别 `mcp__…` 工具，向插件发 `permit` 请求，拒绝就 `block`                                                                                  |
| 07  | `07-permissions.connector.excerpt.ts` | `src/agent/permissions.ts`                               | 摘录  | 权限模型：`ToolScope` / `ConfirmMode`、`actionDecision()`、`isConnectorTool()`                                                                     |
| 08  | `08-runtime.permit.excerpt.ts`        | `src/runtime/runtime.ts`                                 | 摘录  | 插件侧 `permit()`：在任务块里弹“Agent 想使用一个 Connector”对话框，允许一次 / 本块内总是允许 / 拒绝                                                                         |
| 09  | `09-settings.connectors.excerpt.ts`   | `src/settings/settings.ts`                               | 摘录  | 设置 UI：`connectorsGroup()` 列表行 + `ConnectorModal` 添加弹窗                                                                                       |
| 10  | `10-connectors.spec.test.ts`          | `test/integration/agent/desktop/connectors.spec.test.ts` | 完整  | 集成测试：验证 mcp.json 的增删改、保留文件其他内容与缩进、名称/URL 校验、坏文件报错                                                                                           |
| 11  | `11-pi-session.spec.mcp.excerpt.ts`   | `test/integration/agent/desktop/pi-session.spec.test.ts` | 摘录  | 手写 stdio MCP 服务器 + 真实链路测试：isolated 看不到 MCP 工具；full 下声明工具 → permit → 调用 → 结果回传 / 被拒                                                          |

## 推荐阅读顺序

1. `01` → `02` → `09`：配置是怎么被读写到 `mcp.json` 的（先看界面和文件）。
2. `04` → `03` → `05`：配置如何进入一次 Agent 会话（接口、SDK 入口、会话计划）。
3. `07` → `06` → `08`：调用一次 MCP 工具时，权限是怎么拦的。
4. `10` → `11`：测试怎么跑、协议长什么样（`11` 里的 `echo-server.mjs` 也在 `../examples/` 单独放了一份）。

## 只想看“协议实现”？

本仓库**没有**实现 MCP 协议本身。真正的客户端在 `../upstream-reference/`：

- `@earendil-works/pi-mcp@1.5.2`（JSON-RPC、stdio / Streamable HTTP、OAuth）—— TypeScript 原码已恢复在 `pi-mcp-1.5.2-src/`。
- Pi coding-agent 的 MCP 扩展（配置加载、连接、工具注册与转换、`/mcp` 命令）—— fork `icap` 分支原码在 `pi-coding-agent-mcp-icap-fork/`。
