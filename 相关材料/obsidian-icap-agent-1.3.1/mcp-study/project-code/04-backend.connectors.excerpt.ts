// ─────────────────────────────────────────────────────────────────────────────
// 摘录自：src/agent/backend.ts（第 261–297、318–319 行）
// 作用：平台无关的 Connector 类型与 BackendConnectors 接口；AgentBackend.connectors
//       让设置界面在不依赖具体后端的前提下读写 MCP 服务器配置。
// ─────────────────────────────────────────────────────────────────────────────

/** One of the learner's connectors: an MCP server in Pi's global `mcp.json`. */
export interface Connector {
	name: string;
	kind: "stdio" | "http";
	/** The command line, or the URL. */
	target: string;
	enabled: boolean;
}

/** What a new connector is: a program to start, or a URL. */
export type ConnectorSpec = { command: string; args: string[] } | { url: string };

/**
 * The learner's connectors, read and written in Pi's global `mcp.json` (shared with their own Pi).
 * Changes apply to the next task. Desktop only: a phone cannot start a program or hold a connector.
 */
export interface BackendConnectors {
	/** The servers, the file they are in, and what in it could not be read. */
	list(): Promise<{ servers: Connector[]; file: string; errors: string[] }>;
	setEnabled(name: string, enabled: boolean): Promise<void>;
	/** Rejects when the name is taken or the entry is invalid, saying why. */
	add(name: string, spec: ConnectorSpec): Promise<void>;
	remove(name: string): Promise<void>;
	/** Show the file in the system's file manager. */
	reveal(): Promise<void>;
}

/**
 * An agent that is a program the learner installs themselves (desktop: their own Pi). The plugin looks
 * for it and says how to get it; it never installs or updates it.
 */
export interface OwnInstall {
	/** Where it is on this computer. Rejects with `SetupNeeded` (not found, too old), saying what to do. */
	locate(fresh?: boolean): Promise<string>;
	/** The official install command for this computer, to read and copy. Never run by the plugin. */
	installCommand: string;
}

// ── AgentBackend 中的属性（第 318–319 行）──
	readonly ownInstall?: OwnInstall;
	/** The learner's connectors (MCP servers). */
