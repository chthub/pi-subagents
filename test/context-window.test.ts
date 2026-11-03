import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { getModel } from "@earendil-works/pi-ai/compat";
import {
	createAgentSession,
	DefaultResourceLoader,
	type ExtensionAPI,
	type ExtensionContext,
	ModelRuntime,
	SessionManager,
	SettingsManager,
} from "@earendil-works/pi-coding-agent";
import contextWindow, { registerContextWindowCap } from "../context-window.js";

type WindowModel = { id: string; contextWindow: number };
type Handler = (event: never, ctx: ExtensionContext) => unknown;

function harness(active: WindowModel | undefined, catalog: WindowModel[] = []) {
	const handlers = new Map<string, Handler[]>();
	const state = { model: active, catalog };
	const ctx = {
		get model() {
			return state.model;
		},
		modelRegistry: { getAll: () => state.catalog },
	} as unknown as ExtensionContext;
	const pi = {
		on: (name: string, handler: Handler) => {
			const list = handlers.get(name) ?? [];
			list.push(handler);
			handlers.set(name, list);
		},
		setModel: () => assert.fail("capping must not select a model"),
		setThinkingLevel: () => assert.fail("capping must not change thinking"),
		getSettings: () => assert.fail("capping must not read or modify settings"),
	} as unknown as ExtensionAPI;
	return {
		pi,
		state,
		handlers,
		fire: (name: string, event: unknown = {}) => {
			for (const handler of handlers.get(name) ?? []) assert.equal(handler(event as never, ctx), undefined);
		},
	};
}

function model(id = "large", contextWindow = 1_000_000): WindowModel {
	return { id, contextWindow };
}

test("caps active and the full catalog in place, retaining smaller models and object identity", () => {
	const large = model();
	const small = model("small", 128_000);
	const active = model("active", 800_000);
	const catalog = [large, small];
	const h = harness(active, catalog);
	registerContextWindowCap(h.pi, 500_000);
	h.fire("session_start");
	assert.equal(active.contextWindow, 500_000);
	assert.equal(large.contextWindow, 500_000);
	assert.equal(small.contextWindow, 128_000);
	assert.equal(h.state.catalog, catalog);
	assert.equal(catalog[0], large);
	assert.equal(h.state.model, active);
	// Repeated hooks must not replace the recorded native window with the cap.
	h.fire("before_agent_start");
	h.fire("session_shutdown");
	assert.equal(active.contextWindow, 800_000);
	assert.equal(large.contextWindow, 1_000_000);
	assert.equal(small.contextWindow, 128_000);
});

test("same-ID reselection from the capped catalog needs no model_select event", () => {
	const selected = model();
	const h = harness({ ...selected }, [selected]);
	registerContextWindowCap(h.pi, 500_000);
	h.fire("session_start");
	h.state.model = selected;
	assert.equal(h.state.model.contextWindow, 500_000);
	h.fire("session_shutdown");
	assert.equal(selected.contextWindow, 1_000_000);
});

test("model_select caps event.model as well as a distinct active model and refreshed catalog", () => {
	const h = harness(undefined);
	registerContextWindowCap(h.pi, 500_000);
	h.fire("session_start");
	const eventModel = model("event", 900_000);
	const active = model("active", 750_000);
	const refreshed = model("refreshed", 600_000);
	h.state.model = active;
	h.state.catalog = [refreshed];
	h.fire("model_select", { model: eventModel });
	for (const m of [eventModel, active, refreshed]) assert.equal(m.contextWindow, 500_000);
	h.fire("session_shutdown");
	assert.equal(eventModel.contextWindow, 900_000);
	assert.equal(active.contextWindow, 750_000);
	assert.equal(refreshed.contextWindow, 600_000);
});

test("before_agent_start covers refreshed catalogs and context covers new active clones", () => {
	const h = harness(model());
	registerContextWindowCap(h.pi, 500_000);
	h.fire("session_start");
	const refreshed = model("refreshed", 850_000);
	h.state.catalog = [refreshed];
	h.state.model = { ...refreshed };
	h.fire("before_agent_start");
	assert.equal(refreshed.contextWindow, 500_000);
	assert.equal(h.state.model.contextWindow, 500_000);
	const clone = model("request-clone", 700_000);
	h.state.model = clone;
	h.fire("context", { messages: [] });
	assert.equal(clone.contextWindow, 500_000);
	h.fire("session_shutdown");
	assert.equal(clone.contextWindow, 700_000);
});

test("shutdown preserves later external changes and restores the latest value we capped", () => {
	const externallyChanged = model("external");
	const recapped = model("recapped");
	const h = harness(externallyChanged, [recapped]);
	registerContextWindowCap(h.pi, 500_000);
	h.fire("session_start");
	externallyChanged.contextWindow = 300_000;
	recapped.contextWindow = 800_000;
	h.fire("before_agent_start");
	assert.equal(recapped.contextWindow, 500_000);
	h.fire("session_shutdown");
	assert.equal(externallyChanged.contextWindow, 300_000);
	assert.equal(recapped.contextWindow, 800_000);
	h.fire("session_shutdown");
	assert.equal(recapped.contextWindow, 800_000);
});

test("shutdown/reload restores native windows before a new runtime installs a different cap", () => {
	const shared = model();
	const old = harness(shared, [shared]);
	registerContextWindowCap(old.pi, 500_000);
	old.fire("session_start", { reason: "startup" });
	old.fire("session_shutdown", { reason: "reload" });
	assert.equal(shared.contextWindow, 1_000_000);
	const reloaded = harness(shared, [shared]);
	registerContextWindowCap(reloaded.pi, 700_000);
	reloaded.fire("session_start", { reason: "reload" });
	assert.equal(shared.contextWindow, 700_000);
	reloaded.fire("session_shutdown");
	assert.equal(shared.contextWindow, 1_000_000);
	const revived = harness(model(), [model("revived")]);
	registerContextWindowCap(revived.pi, 500_000);
	revived.fire("session_start", { reason: "resume" });
	assert.equal(revived.state.model?.contextWindow, 500_000);
	assert.equal(revived.state.catalog[0].contextWindow, 500_000);
	revived.fire("session_shutdown");
});

test("invalid numeric caps install no hooks", () => {
	for (const cap of [0, -1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
		const h = harness(model());
		registerContextWindowCap(h.pi, cap);
		assert.equal(h.handlers.size, 0);
	}
});

test("default extension gates on child identity and ignores absent or invalid environment caps", (t) => {
	const savedId = process.env.PI_SUBAGENT_AGENT_ID;
	const savedCap = process.env.PI_SUBAGENT_CONTEXT_WINDOW;
	t.after(() => {
		if (savedId === undefined) delete process.env.PI_SUBAGENT_AGENT_ID;
		else process.env.PI_SUBAGENT_AGENT_ID = savedId;
		if (savedCap === undefined) delete process.env.PI_SUBAGENT_CONTEXT_WINDOW;
		else process.env.PI_SUBAGENT_CONTEXT_WINDOW = savedCap;
	});
	for (const identity of [undefined, "", "   ", "child"]) {
		if (identity === undefined) delete process.env.PI_SUBAGENT_AGENT_ID;
		else process.env.PI_SUBAGENT_AGENT_ID = identity;
		for (const cap of [
			undefined,
			"",
			" ",
			"bad",
			"0",
			"-1",
			"1.5",
			"Infinity",
			"0x10",
			"1e6",
			"9007199254740992",
			"500000",
		]) {
			if (cap === undefined) delete process.env.PI_SUBAGENT_CONTEXT_WINDOW;
			else process.env.PI_SUBAGENT_CONTEXT_WINDOW = cap;
			const active = model();
			const h = harness(active, [active]);
			contextWindow(h.pi);
			h.fire("session_start");
			assert.equal(active.contextWindow, identity === "child" && cap === "500000" ? 500_000 : 1_000_000);
			h.fire("session_shutdown");
		}
	}
});

test("real token-free Pi session uses the cap for context usage and its native compaction predicate", async (t) => {
	const dir = mkdtempSync(join(tmpdir(), "pi-context-window-test-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const settingsManager = SettingsManager.inMemory();
	const settingsBefore = settingsManager.getSettings();
	let ctx: ExtensionContext | undefined;
	const resourceLoader = new DefaultResourceLoader({
		cwd: dir,
		agentDir: dir,
		settingsManager,
		noExtensions: true,
		noSkills: true,
		noPromptTemplates: true,
		noThemes: true,
		noContextFiles: true,
		extensionFactories: [
			(pi) => {
				registerContextWindowCap(pi, 100_000);
				pi.on("session_start", (_event, context) => {
					ctx = context;
				});
			},
		],
	});
	await resourceLoader.reload();
	const modelRuntime = await ModelRuntime.create({
		authPath: join(dir, "auth.json"),
		modelsPath: null,
		modelsStorePath: join(dir, "models-cache"),
		allowModelNetwork: false,
		refreshOnCreate: false,
	});
	await modelRuntime.setRuntimeApiKey("openai", "offline-test-not-a-real-key");
	const native = getModel("openai", "gpt-4.1");
	assert.ok(native);
	const active = { ...native };
	const sessionManager = SessionManager.inMemory(dir);
	sessionManager.appendMessage({ role: "user", content: "x".repeat(360_000), timestamp: Date.now() });
	const { session } = await createAgentSession({
		cwd: dir,
		agentDir: dir,
		modelRuntime,
		model: active,
		resourceLoader,
		settingsManager,
		sessionManager,
		noTools: "builtin",
		thinkingLevel: "off",
	});
	t.after(() => session.dispose());
	session.agent.streamFunction = () => assert.fail("this test must never make a model request");
	const entriesBefore = sessionManager.getEntries();
	const projection = sessionManager.buildSessionProjection();
	// Exercise the exact Pi 1.4.0 predicate without starting a run or generating a summary.
	const nativeCheck = session as unknown as {
		_exceedsCompactionThreshold: (model: typeof active, currentProjection: typeof projection) => boolean;
	};
	assert.equal(nativeCheck._exceedsCompactionThreshold(active, projection), false);
	const errors: string[] = [];
	await session.bindExtensions({ mode: "rpc", onError: (error) => errors.push(error.error) });
	assert.ok(ctx);
	assert.equal(ctx.getContextUsage()?.contextWindow, 100_000);
	assert.equal(nativeCheck._exceedsCompactionThreshold(active, projection), true);
	assert.equal(session.model, active);
	assert.equal(session.thinkingLevel, "off");
	assert.deepEqual(settingsManager.getSettings(), settingsBefore);
	assert.deepEqual(sessionManager.getEntries(), entriesBefore);
	// Pi suppresses model_select for this same-ID selection, so the original
	// catalog object itself must already carry the cap.
	const catalogModel = modelRuntime.getModel(native.provider, native.id);
	assert.ok(catalogModel);
	assert.equal(catalogModel.contextWindow, 100_000);
	await session.setModel(catalogModel);
	assert.equal(session.model, catalogModel);
	assert.equal(ctx.getContextUsage()?.contextWindow, 100_000);
	assert.equal(session.thinkingLevel, "off");
	await session.extensionRunner.emit({ type: "session_shutdown", reason: "reload" });
	assert.equal(active.contextWindow, native.contextWindow);
	assert.equal(nativeCheck._exceedsCompactionThreshold(active, projection), false);
	assert.deepEqual(errors, []);
});
