// ─────────────────────────────────────────────────────────────────────────────
// 摘录自：src/runtime/runtime.ts（第 2169–2207 行）
// 作用：插件侧的 permit 处理。按 actionDecision() 裁决：
//   refuse → 直接拒绝；direct（仅 isolated+skip 之外的 full+skip）→ allowed；
//   否则在任务块里弹对话框：允许这一次 / 本块内总是允许这个工具 / 拒绝。
//   "always" 只存在于当前块（block.allowed），不写入设置。
// ─────────────────────────────────────────────────────────────────────────────


	/**
	 * The built-in agent wants to run a shell command or call one of the learner's connectors
	 * (agent/desktop/icap-extension.ts). Asked in the task's block unless the confirmation mode lets it run,
	 * or the learner already said "always" for this block. "Always" lasts as long as the block: it is never
	 * written to the settings, and never covers a command that names a protected folder.
	 */
	private async permit(task: Task, p: Json): Promise<Json> {
		const connector = p.kind === "connector";
		const guarded = p.protected === true;
		const decision = actionDecision(this.toolScope(), this.confirmMode(), guarded);
		if (decision === "refuse") return { status: "refused", message: connector ? "Connectors are not available in this setup." : "The shell is not available in this setup." };
		if (decision === "direct") return { status: "allowed" };
		const tool = String(p.tool ?? "");
		const key = connector ? `connector:${tool}` : "shell";
		const block = (task.blockId ? this.blocks.get(task.blockId) : undefined) ?? (await this.ensureAgentBlock(task));
		if (!guarded && block.allowed.has(key)) return { status: "allowed" };
		const once = L("Allow once", "允许这一次");
		const always = connector ? L("Always allow this tool in this block", "本块内总是允许这个工具") : L("Always allow commands in this block", "本块内总是允许命令");
		const deny = L("Deny", "拒绝");
		const what = connector
			? `**${connectorLabel(tool)}**\n\n\`\`\`json\n${clipText(JSON.stringify(p.input ?? {}, null, 2), 1200)}\n\`\`\``
			: `\`\`\`sh\n${clipText(String(p.command ?? ""), 2000)}\n\`\`\``;
		const answer = await this.dialog(
			task,
			{
				method: "select",
				title: connector ? L("The agent wants to use a connector", "Agent 想使用一个 Connector") : L("The agent wants to run a command", "Agent 想运行一条命令"),
				message: guarded ? `${what}\n\n${L("It names a protected folder (Obsidian's or Pi's own), so it always asks.", "它涉及受保护的文件夹（Obsidian 或 Pi 自己的），所以总是要问。")}` : what,
				// A command that names a protected folder is decided one at a time.
				options: guarded ? [once, deny] : [once, always, deny],
			},
			new AbortController().signal,
		);
		const chosen = answer && "value" in answer ? answer.value : "";
		if (chosen === always) block.allowed.add(key);
		if (chosen === once || chosen === always) return { status: "allowed" };
		return { status: "denied", message: connector ? "The learner did not allow this connector call." : "The learner did not allow this command." };
	}
