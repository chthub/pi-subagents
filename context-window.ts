/** Child-process-local model metadata caps; Pi still owns context accounting and compaction. */
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

type WindowModel = { contextWindow: number };

/** Register against a child's runtime without replacing models or changing thinking/settings. */
export function registerContextWindowCap(pi: ExtensionAPI, cap: number): void {
	if (!Number.isSafeInteger(cap) || cap <= 0) return;

	const changed = new Map<WindowModel, { original: number; capped: number }>();
	const capModel = (model: WindowModel | undefined): void => {
		if (!model) return;
		const original = model.contextWindow;
		const capped = Math.min(original, cap);
		if (capped === original) return;
		changed.set(model, { original, capped });
		model.contextWindow = capped;
	};
	const capContext = (_event: unknown, ctx: ExtensionContext): void => {
		// Keep catalog object identity: same-ID selection may not emit model_select.
		for (const model of ctx.modelRegistry.getAll()) capModel(model);
		capModel(ctx.model);
	};

	pi.on("session_start", capContext);
	pi.on("before_agent_start", capContext);
	pi.on("model_select", (event, ctx) => {
		capModel(event.model);
		capContext(event, ctx);
	});
	pi.on("context", (_event, ctx) => {
		// A provider or another extension may have installed a fresh active clone.
		capModel(ctx.model);
	});
	pi.on("session_shutdown", () => {
		for (const [model, { original, capped }] of changed) {
			// Preserve metadata subsequently changed by another owner.
			if (model.contextWindow === capped) model.contextWindow = original;
		}
		changed.clear();
	});
}

export default function contextWindow(pi: ExtensionAPI): void {
	if (!process.env.PI_SUBAGENT_AGENT_ID?.trim()) return;
	const raw = process.env.PI_SUBAGENT_CONTEXT_WINDOW?.trim();
	if (!raw || !/^\d+$/.test(raw)) return;
	registerContextWindowCap(pi, Number(raw));
}
