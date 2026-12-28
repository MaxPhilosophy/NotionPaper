// ─────────────────────────────────────────────────────────────────────────────
// 摘录自：src/agent/desktop/pi-session.ts（第 42–90、104–108 行）
// 作用：决定一次会话是否加载 MCP（sessionPlan.connectors），并在 openSession 中把
//       Pi 内置的 createMcpExtension() 作为名为 "mcp" 的内建扩展挂进会话工厂列表。
// ─────────────────────────────────────────────────────────────────────────────


/** What the session factory is told for each tool scope. Pure. */
export interface SessionPlan {
	/** Skip what is discovered on disk: the learner's skills and prompt templates. */
	bare: boolean;
	/** Which AGENTS.md / CLAUDE.md apply: the vault's only, or also Pi's global one (see vaultContextFiles). */
	contextFiles: "vault" | "vault+pi";
	/** The learner's connectors (MCP servers, ~/.pi/agent/mcp.json): full scope only. */
	connectors: boolean;
	systemPrompt?: string;
	appendSystemPrompt?: string[];
	tools?: string[];
	excludeTools?: string[];
}

/**
 * `shell`: which shell tool the full scope has. "bash" everywhere a bash exists; "powershell" on Windows
 * without one (no Git Bash), so nothing has to be installed.
 */
export function sessionPlan(o: Pick<RunOptions, "scope" | "systemPrompt" | "tools">, shell: "bash" | "powershell" = "bash"): SessionPlan {
	if (o.scope === "isolated") {
		// The exact allowlist, and of the harness's own tools never more than the file tools.
		const tools = o.tools.filter((t) => ICAP_TOOLS.includes(t) || (ISOLATED_FILE_TOOLS as readonly string[]).includes(t));
		return { bare: true, contextFiles: "vault", connectors: false, systemPrompt: o.systemPrompt, tools };
	}
	const hidden = ICAP_TOOLS.filter((t) => !o.tools.includes(t));
	return {
		bare: false,
		contextFiles: "vault+pi",
		connectors: true,
		appendSystemPrompt: [o.systemPrompt],
		...(shell === "powershell" ? { tools: ["+powershell", "-bash"] } : {}),
		...(hidden.length ? { excludeTools: hidden } : {}),
	};
}

/**
 * The context files (AGENTS.md, CLAUDE.md) a task sees: those inside the vault and, unless `vaultOnly`,
 * Pi's global one (~/.pi/agent/AGENTS.md). Pi also walks up from the vault to the filesystem root,
 * which picks up files written for other work — ~/AGENTS.md, the AGENTS.md of a repository the vault
 * sits in — so those are left out. Pure.
 */
export function vaultContextFiles<T extends { path: string }>(files: T[], vault: string, agentDir: string, vaultOnly = false): T[] {
	const root = resolve(vault);
	const global = resolve(agentDir);
	return files.filter((f) => {
		const dir = dirname(resolve(f.path));
		return (!vaultOnly && dir === global) || inside(dir, root);
	});
}


// ── openSession：仅当 plan.connectors 为 true（即 full 工具范围）时加载 MCP 扩展（第 104–108 行）──
	const factories = [
		icapExtension(pi, o.onBridge, { scope: o.scope, cwd, roots: o.allowedRoots, protectedFolders: protectedFolders(places), protectedNames: [places.configDir, ".pi"] }),
		// A built-in of the harness: named, so `/mcp` and its tools are attributed to it.
		...(plan.connectors ? [{ name: "mcp", factory: pi.createMcpExtension(), builtin: true }] : []),
	];
