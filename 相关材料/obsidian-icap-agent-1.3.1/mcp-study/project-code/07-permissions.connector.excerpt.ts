// ─────────────────────────────────────────────────────────────────────────────
// 摘录自：src/agent/permissions.ts（第 22–70、88–96 行）
// 作用：纯函数权限规则。ToolScope（isolated/full）决定 Agent 有什么，ConfirmMode
//       决定何时停下来问；actionDecision() 是 connector 调用的裁决函数；
//       isConnectorTool() 按工具名识别 MCP 工具（mcp__ 前缀 + 三个资源工具）。
// ─────────────────────────────────────────────────────────────────────────────

/**
 * What the agent has.
 * - "isolated": ICAP's tools, and read, edit and write inside the vault (read also in the folders the
 *   learner allowed). No shell, no connectors: a remote connector can send what is in the vault
 *   elsewhere, which the vault as a boundary does not cover.
 * - "full": also the shell and the learner's connectors (MCP servers), and files outside the vault.
 *   With the learner's own installed Pi it is their whole Pi setup, extensions included.
 */
export type ToolScope = "isolated" | "full";

/** When the agent stops to ask. See the table above. */
export type ConfirmMode = "ask" | "auto-edits" | "skip";

export const CONFIRM_MODES: readonly ConfirmMode[] = ["ask", "auto-edits", "skip"];

/** Where a write lands. */
export type WriteTarget = "vault" | "protected" | "outside";

/** "refuse": the scope does not reach there. "ask": the learner decides. "direct": it happens at once. */
export type Decision = "refuse" | "ask" | "direct";

/** May a file be written (the edit and write tools)? */
export function writeDecision(scope: ToolScope, confirm: ConfirmMode, target: WriteTarget, protectedInVault = false): Decision {
	if (target === "protected") {
		// Pi's own folder is outside the vault: the isolated scope does not reach it at all.
		return scope === "isolated" && !protectedInVault ? "refuse" : "ask";
	}
	if (target === "outside") {
		if (scope === "isolated") return "refuse";
		return confirm === "skip" ? "direct" : "ask";
	}
	return confirm === "ask" ? "ask" : "direct";
}

/** What reaches beyond files: a shell command, or a call to one of the learner's connectors. */
export type ActionKind = "shell" | "connector";

/**
 * May a shell command or a connector call run? `touchesProtected`: the command names a protected folder
 * (see `mentionsPath`): the one case that asks even when everything else runs at once.
 */
export function actionDecision(scope: ToolScope, confirm: ConfirmMode, touchesProtected = false): Decision {
	if (scope === "isolated") return "refuse";
	if (confirm !== "skip") return "ask";
	return touchesProtected ? "ask" : "direct";
}

/**
 * Does a shell command name one of these folders? What a command writes cannot be known from its text, so

/** The tools of the harness the isolated scope keeps: files, never the shell. */
export const ISOLATED_FILE_TOOLS = ["read", "edit", "write"] as const;
/** The shell tools, by platform default: bash, and PowerShell where there is no bash (Windows without Git Bash). */
export const SHELL_TOOLS = ["bash", "powershell"] as const;

/** Is this one of the learner's connector tools (an MCP tool, as Pi names them)? */
export function isConnectorTool(name: string): boolean {
	return name.startsWith("mcp__") || name === "list_mcp_resources" || name === "list_mcp_resource_templates" || name === "read_mcp_resource";
}
