// ─────────────────────────────────────────────────────────────────────────────
// 摘录自：src/agent/desktop/icap-extension.ts（第 46–54、60–64、95–121 行）
// 作用：ICAP 自己的内联扩展。它在 Pi 的 tool_call 钩子上拦截：full 范围下，凡是
//       isConnectorTool() 认定的 MCP 工具调用，都先通过桥接向插件发 permit 请求；
//       插件拒绝则 block，调用不会到达 MCP 服务器。
// ─────────────────────────────────────────────────────────────────────────────

/** What the plugin said to a `permit` request (runtime: agent/permissions.ts decides, the learner may be asked). */
async function permitted(bridge: BridgeHandler, payload: Json): Promise<string | null> {
	try {
		const answer = await bridge("permit", payload);
		if (answer.status === "allowed") return null;
		return typeof answer.message === "string" && answer.message ? answer.message : "The learner did not allow this.";
	} catch (e) {
		return (e as Error).message || "The learner did not allow this.";
	}

 *   learner allowed. There is no shell and no connector to guard: they are not in the session.
 * - Full scope: a shell command and a call to one of the learner's connectors ask the plugin first
 *   (`permit`), which decides by the confirmation mode and may ask the learner in the task's block.
 * Writes are not guarded here: the edit and write tools hand them to the plugin (tool-ops.ts).
 */

		api.on("tool_call", async (event, ctx) => {
			const name = event.toolName;
			const input = event.input as { path?: unknown; command?: unknown };
			if (gate.scope === "isolated") {
				if (!(ISOLATED_FILE_TOOLS as readonly string[]).includes(name)) return undefined;
				const raw = typeof input?.path === "string" && input.path.trim() ? input.path.trim() : ".";
				// Reading reaches the vault and the folders the learner allowed; writing, the vault only.
				const roots = name === "read" ? (gate.roots ?? [gate.cwd]) : [gate.cwd];
				if (allowedPath(raw, ctx.cwd, roots)) return undefined;
				return { block: true, reason: name === "read" ? `"${raw}" is outside the vault and the folders the learner allowed.` : `"${raw}" is outside the vault: in this setup files are written only inside it.` };
			}
			if ((SHELL_TOOLS as readonly string[]).includes(name)) {
				const command = typeof input?.command === "string" ? input.command : "";
				const refused = await permitted(bridge, { kind: "shell", tool: name, command, protected: mentionsPath(command, gate.protectedFolders ?? [], gate.protectedNames ?? []) });
				return refused ? { block: true, reason: refused } : undefined;
			}
			if (isConnectorTool(name)) {
				const refused = await permitted(bridge, { kind: "connector", tool: name, input: event.input as Json });
				return refused ? { block: true, reason: refused } : undefined;
			}
			return undefined;
		});
	};
}
