import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { RpcClient } from "../rpc-client.js";

const cli = fileURLToPath(new URL("./cli.js", import.meta.resolve("@earendil-works/pi-coding-agent")));
const extension = fileURLToPath(new URL("../context-window.ts", import.meta.url));

for (const child of [false, true]) {
	test(`real Pi RPC loads the cap extension without model requests (${child ? "child" : "parent"})`, async (t) => {
		const dir = mkdtempSync(join(tmpdir(), "pi-window-rpc-"));
		t.after(() => rmSync(dir, { recursive: true, force: true }));
		writeFileSync(
			join(dir, "models.json"),
			JSON.stringify({
				providers: {
					"window-test": {
						api: "openai-completions",
						baseUrl: "http://127.0.0.1:1/v1",
						apiKey: "offline-test-not-a-real-key",
						models: [
							{
								id: "large",
								name: "Offline window test",
								reasoning: true,
								input: ["text"],
								contextWindow: 1_000_000,
								maxTokens: 1024,
								cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
							},
						],
					},
				},
			}),
		);
		const client = new RpcClient({
			command: process.execPath,
			args: [
				cli,
				"--mode",
				"rpc",
				"--no-session",
				"--no-extensions",
				"--no-skills",
				"--no-prompt-templates",
				"--extension",
				extension,
				"--model",
				"window-test/large",
				"--thinking",
				"high",
			],
			cwd: dir,
			env: {
				PI_CODING_AGENT_DIR: dir,
				PI_SUBAGENT_AGENT_ID: child ? "offline-child" : "",
				PI_SUBAGENT_CONTEXT_WINDOW: "500000",
			},
		});
		t.after(async () => {
			client.endInput();
			const kill = setTimeout(() => client.kill("SIGKILL"), 2000);
			try {
				await client.waitForExit();
			} finally {
				clearTimeout(kill);
			}
		});
		const response = await client.sendCommand({ type: "get_state" });
		if (!response.success) assert.fail(response.error || client.stderrText);
		const state = response.data as {
			model: { provider: string; id: string; contextWindow: number };
			thinkingLevel: string;
			autoCompactionEnabled: boolean;
		};
		assert.equal(state.model.provider, "window-test");
		assert.equal(state.model.id, "large");
		assert.equal(state.model.contextWindow, child ? 500_000 : 1_000_000);
		assert.equal(state.thinkingLevel, "high");
		assert.equal(state.autoCompactionEnabled, true);
		assert.equal(client.stderrText, "");
	});
}
