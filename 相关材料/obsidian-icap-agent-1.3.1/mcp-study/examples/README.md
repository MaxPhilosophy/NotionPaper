# examples —— 可以直接拿来玩的最小 MCP 配置

## 文件

| 文件 | 说明 |
|---|---|
| `echo-server.mjs` | 手写的最小 stdio MCP 服务器（来自项目的集成测试），只用 Node 内置模块，支持 `initialize` / `tools/list` / `tools/call` |
| `mcp.json` | 一份 `~/.pi/agent/mcp.json` 示例：一个 stdio 服务器（echo）+ 一个被关闭的 Streamable HTTP 服务器（docs） |

## 先手动验证 echo-server（不启动 Obsidian）

`echo-server.mjs` 说的是“换行分隔的 JSON-RPC 2.0”。在 bash 里可以直接喂它两行：

```bash
node mcp-study/examples/echo-server.mjs <<'EOF'
{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"me","version":"1.0"}}}
{"jsonrpc":"2.0","id":2,"method":"tools/list"}
{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"say","arguments":{"text":"hello"}}}
EOF
```

预期输出（每行一条 JSON）：

```json
{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":"2025-06-18","capabilities":{"tools":{}},"serverInfo":{"name":"echo","version":"1"}}}
{"jsonrpc":"2.0","id":2,"result":{"tools":[{"name":"say","description":"Echo a text","inputSchema":{"type":"object","properties":{"text":{"type":"string"}},"required":["text"]}}]}}
{"jsonrpc":"2.0","id":3,"result":{"content":[{"type":"text","text":"echo: hello"}]}}
```

注意 `echo-server.mjs` 读的是 stdin 的换行：在 Windows 的 Git Bash 里 heredoc 给的是 `\n`，没问题。

## 放进 Obsidian 插件里试

1. 把 `mcp.json` 里的 `C:/path/to/mcp-study/examples/echo-server.mjs` 换成你电脑上这个文件的真实绝对路径
   （Windows 就是 `D:/Workplace/.../mcp-study/examples/echo-server.mjs` 这种形式；也可以写 `~` 或相对路径，
   相对路径以会话的工作目录——即你的库根目录——为基准，或者用 `cwd` 字段指定）。
2. 把这份 `mcp.json` 复制到 Pi 的全局配置目录：
   - Windows：`%USERPROFILE%\.pi\agent\mcp.json`（Git Bash 里是 `~/.pi/agent/mcp.json`）
   - macOS / Linux：`~/.pi/agent/mcp.json`
   如果这个文件已经存在，只把 `mcpServers.echo` 这一项合并进去，不要整份覆盖。
3. Obsidian → 设置 → **ICAP Learning Agent** → **Connector**（英文界面是 Connectors），应该能看到 `echo` 这一行，
   类型标记 `stdio`。也可以在界面里直接点 **添加…** 新建，插件会替你写上面这份文件。
4. 设置 → **高级** → **工具范围** 选 **加上 shell 和 Connector（完整）**；
   **确认方式** 保持 **逐项确认**。
5. 在笔记里发起一个请求块（request block），让它调用这个工具，例如：
   *“用名为 echo 的 Connector 里的 say 工具，对文字 hello 说一遍。”*
6. 预期：Agent 弹出对话框 “Agent 想使用一个 Connector”，显示 `mcp__echo__say` 与参数
   `{"text":"hello"}`，选择 **允许这一次** 后，工具返回 `echo: hello`。
   选择 **拒绝** 则模型收到 “The learner did not allow this connector call.”，调用不会到达服务器。

> 想不要 API Key 也能完整跑通，直接看集成测试 `test/integration/agent/desktop/pi-session.spec.test.ts`
>（第 398–425 行）：它用 faux provider + 真实 stdio 服务器验证了“声明 → permit → 调用 → 结果回传”整条链路。
> 测试摘录见 `../project-code/11-pi-session.spec.mcp.excerpt.ts`。

## mcp.json 常用字段速查

每种条目共用的字段：

- `enabled`：`false` 时保留条目但不连接（默认 `true`）
- `description`：一句话说明
- `timeout`：单次请求超时（秒）
- `exposure` / `toolExposure`：在完整版 Pi 里控制工具“怎么暴露给模型”；本插件的 harness 没有 codemode 与 tool_search，
  除了 `hidden` 之外一律按 `direct` 处理（见 `upstream-reference/pi-coding-agent-mcp-icap-fork/mcp-servers.ts` 的 `effectiveMcpExposure`）

stdio 服务器（本地程序，读 stdin / 写 stdout）：

```json
{ "command": "npx", "args": ["-y", "@modelcontextprotocol/server-filesystem", "."], "env": { "TOKEN": "${TOKEN}" }, "cwd": "." }
```

Streamable HTTP 服务器（远程 URL）：

```json
{ "url": "https://example.com/mcp", "headers": { "Authorization": "Bearer ${DOCS_TOKEN}" }, "oauth": { "clientId": "..." } }
```

说明：

- `command` / `args` / `env` / `cwd` 和 `headers` 里的值可以引用环境变量 `${NAME}`（Pi 负责解析）。
- 没有 `Authorization` 头的 HTTP 服务器遇到 401 时用 OAuth 登录；在请求块里输入 `/mcp login <服务器名>` 完成登录（仅完整工具范围、内置 Pi 时可用）。
- `mcpServers` 这个外层结构是各家 MCP 客户端通用的写法，所以可以直接从别的客户端复制配置过来。
- 库里的 `.pi/mcp.json` 也可以写项目级配置（只覆盖全局同名服务器的 `enabled` / `exposure` / `toolExposure`），
  但本插件的设置界面只读写全局的 `~/.pi/agent/mcp.json`，库里的那份留给学习者自己编辑。
