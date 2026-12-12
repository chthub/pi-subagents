/**
 * pi-subagents — the bottom agent list.
 *
 * Show running agents and the latest failure below the editor, and count
 * the rest by status. Click an agent row to open it or use `/agents` for
 * the full conversation roster.
 *
 * The list renders the Roster. AgentWidget is also the adapter the registry
 * and tree telemetry write through (add / addNested / remove / setStatus /
 * updateActivity). Folding a row never removes its roster entry.
 */

import type { ExtensionUIContext, Theme } from "@earendil-works/pi-coding-agent";
import { type TuiMouseEvent, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import type { AgentProcess } from "./agent-process.js";
import type { AgentActivity } from "./event-interpret.js";
import type { Roster, RosterActivity, RosterEntry, RosterStatus } from "./roster.js";
import { displayAgentId } from "./tree-display.js";
import { primaryClick } from "./ui/mouse.js";
import { formatElapsed, SPINNER_TICK_MS, Spinner } from "./ui/spinner.js";
import { type TickerHandle, ticker } from "./ui/ticker.js";
import type { WidgetResult, WidgetRow, WidgetStatus } from "./ui/widget.js";
import { atId } from "./views.js";

const WIDGET_KEY = "pi-subagents-list";
const MAX_RUNNING = 5;

interface MouseEventLite {
	type: TuiMouseEvent["type"];
	button: TuiMouseEvent["button"];
	y: number;
	screenY?: number;
}

/** One SGR mouse report (`ESC [ < b ; x ; y M|m`); group 1 = the 1-based row. */
const SGR_MOUSE = new RegExp(`${String.fromCharCode(27)}\\[<\\d+;\\d+;(\\d+)[Mm]`, "g");

export class AgentWidget {
	private registered = false;
	private tui: { requestRender(): void } | undefined;
	private animation: TickerHandle | undefined;
	private readonly spinner = new Spinner();
	/** Rendered line index → agent id (click targets of the last render). */
	private lineAgents: (string | undefined)[] = [];
	/** Do not navigate to a replacement row if the roster changes mid-click. */
	private pressedAgent: string | undefined;
	private readonly unsubscribe: () => void;
	/** Agent line under the pointer (fullscreen mode reports pointer motion). */
	private hovered: string | undefined;
	/** Where the list sat on screen at the last pointer event it received. */
	private screenTop: number | undefined;
	private readonly unsubscribeInput: () => void;

	constructor(
		private readonly ui: ExtensionUIContext,
		private readonly roster: Roster,
		private readonly onOpen: (agentId: string) => void,
	) {
		this.unsubscribe = roster.onChange(() => this.reconcile());
		// pi has no pointer-leave event: watch raw mouse reports and drop the
		// hover once the pointer is outside the rows the list occupies.
		this.unsubscribeInput =
			typeof ui.onTerminalInput === "function" ? ui.onTerminalInput((data) => this.watchPointer(data)) : () => {};
		this.reconcile();
	}

	/** Track a local agent (background, resident, or revived). */
	add(agent: AgentProcess, status: "running" | "idle" = "running"): void {
		this.roster.upsert({
			agentId: agent.agentId,
			label: agent.label,
			startedAt: agent.startedAt,
			status,
			sessionPath: agent.sessionPath,
			model: agent.model,
			indent: 0,
		});
	}

	/** Track a nested agent (tree telemetry from a descendant's own spawns). */
	addNested(agent: {
		agentId: string;
		label: string;
		startedAt: number;
		indent: number;
		status: "running" | "idle";
		parentId?: string;
	}): void {
		this.roster.upsert({ ...agent });
	}

	/** Keep the terminal status in the full roster. */
	remove(agentId: string, result?: WidgetResult): void {
		this.roster.setStatus(agentId, result ?? "stopped");
	}

	setStatus(agentId: string, status: WidgetStatus): void {
		this.roster.setStatus(agentId, status);
	}

	updateActivity(agentId: string, activity: AgentActivity | undefined): void {
		this.roster.setActivity(agentId, activityToRows(activity)[0]);
	}

	/** Unregister the widget (session shutdown). The roster is owned by the caller. */
	dispose(): void {
		this.unsubscribe();
		this.unsubscribeInput();
		this.stopAnimation();
		if (this.registered) this.ui.setWidget(WIDGET_KEY, undefined);
		this.registered = false;
		this.tui = undefined;
	}

	// ── Internal ───────────────────────────────────────────

	private reconcile(): void {
		const entries = this.roster.list();
		if (entries.length === 0) {
			this.stopAnimation();
			if (this.registered) this.ui.setWidget(WIDGET_KEY, undefined);
			this.registered = false;
			return;
		}
		this.register();
		// The clock runs only while something is running (spinner + elapsed).
		if (entries.some((e) => e.status === "running")) {
			this.animation ??= ticker.subscribe(() => this.tui?.requestRender(), SPINNER_TICK_MS);
		} else {
			this.stopAnimation();
		}
		this.tui?.requestRender();
	}

	private stopAnimation(): void {
		this.animation?.unsubscribe();
		this.animation = undefined;
	}

	private register(): void {
		if (this.registered) return;
		this.ui.setWidget(
			WIDGET_KEY,
			(tui, theme) => {
				this.tui = tui as { requestRender(): void };
				return {
					render: (width: number) => this.render(theme, width),
					invalidate: () => {},
					handleMouse: (event: MouseEventLite) => this.handleMouse(event),
				};
			},
			{ placement: "belowEditor" },
		);
		this.registered = true;
	}

	private handleMouse(event: MouseEventLite): ReturnType<typeof primaryClick> {
		const agentId = this.lineAgents[event.y];
		if (event.screenY !== undefined) this.screenTop = event.screenY - event.y;
		if (event.type === "move") {
			this.setHovered(agentId);
			return undefined; // motion stays available to the renderer
		}
		if (event.button === "left") {
			if (event.type === "press") this.pressedAgent = agentId;
			if (event.type === "click") {
				const pressed = this.pressedAgent;
				this.pressedAgent = undefined;
				if (pressed && pressed !== agentId) return { handled: true, render: false };
			}
		}
		if (!agentId) return undefined;
		return primaryClick(event, () => {
			this.setHovered(undefined);
			this.onOpen(agentId);
		});
	}

	private setHovered(agentId: string | undefined): void {
		if (agentId === this.hovered) return;
		this.hovered = agentId;
		this.tui?.requestRender();
	}

	private watchPointer(data: string): undefined {
		if (this.hovered === undefined || this.screenTop === undefined) return undefined;
		for (const match of data.matchAll(SGR_MOUSE)) {
			const row = Number(match[1]) - 1;
			if (row < this.screenTop || row >= this.screenTop + this.lineAgents.length) this.setHovered(undefined);
		}
		return undefined;
	}

	private render(theme: Theme, width: number): string[] {
		const { shown, hidden } = pickVisible(this.roster.list());
		const idWidth = Math.max(0, ...shown.map((e) => visibleWidth(atId(displayAgentId(e.agentId)))));
		const lines: string[] = [];
		this.lineAgents = [];
		for (const entry of shown) {
			const hovered = entry.agentId === this.hovered;
			lines.push(renderAgentLine(entry, theme, this.spinner, idWidth, width, hovered));
			this.lineAgents.push(entry.indent === 0 || entry.sessionPath ? entry.agentId : undefined);
		}
		const counts = Object.entries(hidden)
			.filter(([, count]) => count > 0)
			.map(([status, count]) => `${status === "running" || status === "failed" ? "+" : ""}${count} ${status}`);
		const summary = counts.join(" · ") || "Click to open";
		const room = width - visibleWidth("  · /agents");
		const tail = room > 0 ? ` ${truncateToWidth(summary, room, "…")} · /agents` : "/agents";
		lines.push(truncateToWidth(theme.fg("dim", tail), width, ""));
		this.lineAgents.push(undefined);
		return lines;
	}
}

/** Running rows keep spawn order. The latest failure has its own slot. */
function pickVisible(entries: RosterEntry[]) {
	const shown: RosterEntry[] = [];
	const hidden: Record<RosterStatus, number> = { running: 0, failed: 0, idle: 0, done: 0, stopped: 0 };
	let latestFailure: RosterEntry | undefined;
	for (const entry of entries) {
		if (entry.status === "running" && shown.length < MAX_RUNNING) {
			shown.push(entry);
			continue;
		}
		hidden[entry.status]++;
		if (
			entry.status === "failed" &&
			(!latestFailure || (entry.endedAt ?? entry.startedAt) >= (latestFailure.endedAt ?? latestFailure.startedAt))
		) {
			latestFailure = entry;
		}
	}
	if (latestFailure) {
		shown.push(latestFailure);
		hidden.failed--;
	}
	return { shown, hidden };
}

const STATUS_ICON: Record<
	RosterStatus,
	{ glyph: string; color: "accent" | "muted" | "success" | "error" | "warning" }
> = {
	running: { glyph: "", color: "accent" },
	idle: { glyph: "‖", color: "muted" },
	done: { glyph: "✓", color: "success" },
	failed: { glyph: "✗", color: "error" },
	stopped: { glyph: "■", color: "warning" },
};

function statusMeta(entry: RosterEntry): string {
	switch (entry.status) {
		case "running":
			return formatElapsed(Date.now() - entry.startedAt);
		case "done":
			return entry.endedAt !== undefined ? formatElapsed(entry.endedAt - entry.startedAt) : "done";
		default:
			return entry.status;
	}
}

/** `<indent> ⠋ @id  label  meta  activity` — always exactly fits `width`.
 *  A hovered line gets a `▸` marker, an underlined label and the selection
 *  background across the full width. */
export function renderAgentLine(
	entry: RosterEntry,
	theme: Theme,
	spinner: Spinner,
	idWidth: number,
	width: number,
	hovered = false,
): string {
	const line = plainAgentLine(entry, theme, spinner, idWidth, width, hovered);
	return hovered ? withBackground(line, width, theme) : line;
}

function plainAgentLine(
	entry: RosterEntry,
	theme: Theme,
	spinner: Spinner,
	idWidth: number,
	width: number,
	hovered: boolean,
): string {
	const icon = STATUS_ICON[entry.status];
	const glyph = entry.status === "running" ? spinner.current() : icon.glyph;
	const id = atId(displayAgentId(entry.agentId));
	const marker = hovered ? theme.fg("accent", "\u25b8") : " ";
	const prefix = `${"  ".repeat(entry.indent)}${marker}${theme.fg(icon.color, glyph)} ${theme.fg("accent", id)}${" ".repeat(Math.max(0, idWidth - visibleWidth(id)))}  `;
	const meta = statusMeta(entry);
	const metaStyled = theme.fg(entry.status === "failed" ? "error" : "muted", meta);
	let room = width - visibleWidth(prefix) - visibleWidth(meta) - 2;
	if (room < 4) return truncateToWidth(prefix + metaStyled, width, "");

	const activity = entry.activity ? flatten(entry.activity.content) : "";
	// The label gets what it needs up to half the room when an activity
	// excerpt competes for it, and all of it otherwise.
	const labelRoom = activity ? Math.max(8, Math.min(visibleWidth(entry.label), Math.floor(room / 2))) : room;
	const label = truncateToWidth(flatten(entry.label), labelRoom, "…");
	const labelPad = " ".repeat(Math.max(0, Math.min(visibleWidth(entry.label), labelRoom) - visibleWidth(label)));
	const labelStyled = theme.fg("bashMode", hovered ? theme.underline(label) : label);
	let line = `${prefix}${labelStyled}${labelPad}  ${metaStyled}`;
	room -= visibleWidth(label) + visibleWidth(labelPad);
	if (activity && room > 6) {
		// Keep the tail of streamed text (the newest words), the head of a tool call.
		const text =
			entry.activity?.style === "text" && visibleWidth(activity) > room - 2
				? `…${activity.slice(-(room - 3))}`
				: activity;
		line += `  ${theme.fg(entry.activity?.style === "thinking" ? "thinkingText" : "dim", truncateToWidth(text, room - 2, "…"))}`;
	}
	return truncateToWidth(line, width, "");
}

/** Paint the selection background across the whole line. Styled segments end
 *  in full resets, so the background is reopened after each one. */
function withBackground(line: string, width: number, theme: Theme): string {
	const open = theme.bg("selectedBg", "\u0000").split("\u0000")[0] ?? "";
	const padded = truncateToWidth(line, width, "", true);
	return `${open}${padded.replaceAll("\x1b[0m", `\x1b[0m${open}`)}\x1b[0m`;
}

function flatten(text: string): string {
	return text.replace(/\s+/g, " ").trim();
}

/** Map the latest activity to structured rows (pure data, not formatted).
 *  Tool args are flattened to one line; streamed text passes through. */
export function activityToRows(activity: AgentActivity | undefined): WidgetRow[] {
	if (!activity) return [];
	if (activity.kind === "thinking") return [{ style: "thinking", content: "Thinking..." }];
	if (activity.kind === "tool")
		return [{ style: "tool", content: `${activity.name}: ${activity.args.replace(/\s+/g, " ")}` }];
	return [{ style: "text", content: activity.text }];
}

export type { RosterActivity };
