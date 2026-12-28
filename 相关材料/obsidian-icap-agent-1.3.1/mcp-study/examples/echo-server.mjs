// 一个最小可用的 stdio MCP 服务器（来自 test/integration/agent/desktop/pi-session.spec.test.ts，
// 仅加了注释与 CRLF 兼容）。它不依赖官方 MCP SDK，只用 Node 内置模块，便于看清协议本身。
//
// 运行方式：由 MCP 客户端（这里是 Pi）作为子进程启动，通过 stdin/stdout 收发
// “换行分隔的 JSON-RPC 2.0 消息”（LSP 风格 framing）。
//
// 支持的方法：
//   initialize  → 协商协议版本，声明 capabilities.tools
//   tools/list  → 返回唯一工具 say（输入：{ text: string }）
//   tools/call  → 回显 "echo: <text>"
//   其他带 id 的请求 → 返回空对象 {}（兜底，例如 ping、resources/list）

let buffer = "";
const send = (m) => process.stdout.write(JSON.stringify(m) + "\n");

process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
	buffer += chunk;
	for (;;) {
		const i = buffer.indexOf("\n");
		if (i < 0) break;
		const line = buffer.slice(0, i).trim();
		buffer = buffer.slice(i + 1);
		if (!line) continue;
		const m = JSON.parse(line);
		if (m.method === "initialize") {
			send({
				jsonrpc: "2.0",
				id: m.id,
				result: {
					protocolVersion: m.params.protocolVersion,
					capabilities: { tools: {} },
					serverInfo: { name: "echo", version: "1" },
				},
			});
		} else if (m.method === "tools/list") {
			send({
				jsonrpc: "2.0",
				id: m.id,
				result: {
					tools: [
						{
							name: "say",
							description: "Echo a text",
							inputSchema: { type: "object", properties: { text: { type: "string" } }, required: ["text"] },
						},
					],
				},
			});
		} else if (m.method === "tools/call") {
			send({
				jsonrpc: "2.0",
				id: m.id,
				result: { content: [{ type: "text", text: "echo: " + m.params.arguments.text }] },
			});
		} else if (m.id !== undefined) {
			send({ jsonrpc: "2.0", id: m.id, result: {} });
		}
	}
});
