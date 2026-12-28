// ─────────────────────────────────────────────────────────────────────────────
// 摘录自：test/integration/agent/desktop/pi-session.spec.test.ts
//   第 38–66 行：测试在临时 agent 目录里写了一个手写的 stdio MCP 服务器（echo-server.mjs）
//                和一份 mcp.json —— 这就是本仓库里“真正跑起来的 MCP 服务器”样例。
//   第 248–265 行：isolated 范围：模型看不到 bash / powershell / mcp__ 工具。
//   第 398–425 行：full 范围：connector 工具被声明给模型、每次调用先问 permit、
//                结果回到模型；被拒绝时调用不会到达服务器。
// ─────────────────────────────────────────────────────────────────────────────

// ── 1. 手写的 stdio MCP 服务器与 mcp.json（第 38–66 行）──
// A subscription login a learner made with their own Pi: the built-in agent must not use it.
writeFileSync(join(agentDir, "auth.json"), JSON.stringify({ anthropic: { type: "oauth", access: "a", refresh: "r", expires: Date.now() + 86_400_000 } }));

// A connector: a stdio MCP server with one tool, written by hand so the test needs no MCP SDK.
const server = join(agentDir, "echo-server.mjs");
writeFileSync(
	server,
	`let buffer = "";
const send = (m) => process.stdout.write(JSON.stringify(m) + "\\n");
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
	buffer += chunk;
	for (;;) {
		const i = buffer.indexOf("\\n");
		if (i < 0) break;
		const line = buffer.slice(0, i).trim();
		buffer = buffer.slice(i + 1);
		if (!line) continue;
		const m = JSON.parse(line);
		if (m.method === "initialize") send({ jsonrpc: "2.0", id: m.id, result: { protocolVersion: m.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "echo", version: "1" } } });
		else if (m.method === "tools/list") send({ jsonrpc: "2.0", id: m.id, result: { tools: [{ name: "say", description: "Echo a text", inputSchema: { type: "object", properties: { text: { type: "string" } }, required: ["text"] } }] } });
		else if (m.method === "tools/call") send({ jsonrpc: "2.0", id: m.id, result: { content: [{ type: "text", text: "echo: " + m.params.arguments.text }] } });
		else if (m.id !== undefined) send({ jsonrpc: "2.0", id: m.id, result: {} });
	}
});
`,
);
writeFileSync(join(agentDir, "mcp.json"), JSON.stringify({ mcpServers: { echo: { command: process.execPath, args: [server] } } }));


// ── 2. isolated：模型拿不到 shell 和 connector（第 248–265 行）──
describe("isolated scope: ICAP's tools and files in the vault", () => {
	it("the model is offered read, edit and write, and neither a shell nor a connector", async () => {
		let system = "";
		let tools: string[] = [];
		faux.setResponses([
			(ctx) => {
				system = systemText(ctx.messages);
				tools = declared(ctx.messages);
				return fauxAssistantMessage("ok");
			},
		]);
		// Even a task that lists them does not get them.
		await run("hi", { tools: [...ISOLATED_TOOLS, "bash", "powershell", "mcp__echo__say"] }).run();
		for (const t of ["read", "edit", "write", "ask_learner"]) expect(tools).toContain(t);
		expect(tools.filter((t) => t === "bash" || t === "powershell" || t.startsWith("mcp__") || t === "grep" || t === "find" || t === "ls")).toEqual([]);
		expect(system).not.toContain("mcp__");
	});


// ── 3. full：connector 工具声明、permit 询问、结果返回、拒绝（第 398–425 行）──
	it("a connector's tool is declared to the model, asks before each call, and its result comes back", async () => {
		let tools: string[] = [];
		let told = "";
		const b = bridge({ permit: { status: "allowed" } });
		faux.setResponses([
			(ctx) => {
				tools = declared(ctx.messages);
				return fauxAssistantMessage(fauxToolCall("mcp__echo__say", { text: "hello" }), { stopReason: "toolUse" });
			},
			(ctx) => {
				told = lastText(ctx.messages);
				return fauxAssistantMessage("ok");
			},
		]);
		await run("use it", full(b)).run();
		expect(tools).toContain("mcp__echo__say");
		expect(b.calls).toEqual([["permit", { kind: "connector", tool: "mcp__echo__say", input: { text: "hello" } }]]);
		expect(told).toContain("echo: hello");
	});

	it("a connector call the learner denies does not reach the server", async () => {
		const told = await toolCall("mcp__echo__say", { text: "hello" }, full(bridge({ permit: { status: "denied", message: "The learner did not allow this connector call." } })));
		expect(told).toContain("did not allow");
		expect(told).not.toContain("echo: hello");
	});
});

describe("logins", () => {
