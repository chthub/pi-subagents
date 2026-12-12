# pi-subagents Specification

A minimal, complete sub-agent framework for pi. This file is the design contract; [docs/ui.md](docs/ui.md) records the internal UI module boundaries.

## Design principles

### Minimal interface, complete lifecycle

Three operations — spawn, send, stop — cover delegation, communication, follow-ups, and cancellation. The framework owns process lifecycle, automatic result delivery, session persistence and recovery, and native inspection. Minimalism reduces the concepts callers must learn; it does not omit the machinery needed to finish and revisit work.

Provide mechanisms for callers to compose, not a workflow engine. Do not hard-code roles, workflow templates, automatic retries, result postprocessing, or scheduling. Coordination guidance belongs in the on-demand skill, not tool implementations.

### Pi-native integration

- Reuse pi's RPC, session storage, model configuration, and native rendering components rather than introducing another harness or session format.
- Follow built-in tool naming and schema conventions. Keep operational descriptions separate from coordination instructions.
- Cards, notifications, and widgets use pi's typography, colors, folding, and status conventions, without promotional branding or decorative emoji.
- Keep execution independent of rendering so non-interactive modes remain functional.

### Context economy and explicit policy

- Model-facing `content` contains only necessary data; display-only titles, usage, and metadata live in `details`.
- Agent tools activate on demand. Advertise the coordination skill without loading its full body into every context.
- Push background results automatically; do not add polling or result-query tools. Report each event once: a spawn failure returned as a tool error needs no extra completion notification.
- No hidden token ceiling, default timeout, or concurrency cap. Limits such as `timeoutMs` and nesting depth are explicit caller choices.
- Keep protocol serialization, parsing, and model resolution independently testable pure boundaries.

### Visual and implementation conventions

- Place status icons first and retain the card wrapper through pending, success, and failure.
- Separate metadata with `·`; time belongs in header metadata, paths in the footer. Align body content to the card's left edge, with blank lines between sections.
- Collapsed output uses a preview and expansion hint; expanded output retains the complete rendering source. Cap model-facing text at bash's output limits, not the UI source.
- In fullscreen mode, left-clicking a tool, completion notification, or question card toggles only that card. Local folding survives renderer invalidation; Ctrl+O remains the global expand/collapse control. Regular mode uses Ctrl+O. Handle the primary-button press as well as the click so Pi 1.4 routes the click directly to the component instead of relying on its text-selection fallback. Presses do not activate actions, and drags do not toggle cards or open agents.
- Missing output uses a dim parenthesized placeholder. Show meaningful activity as execution changes state; long silence without feedback is a defect. Use `working…` only when no more specific operation is available.
- Development previews must reflect actual behavior. Do not add third-party UI libraries.
- Use `StringEnum` for parameter enums for Gemini compatibility. For blank lines, use `Text("\n" + content)`, not `Text("")`. Never call `context.invalidate()` synchronously from a render function.

## Problem statement

Pi has no built-in sub-agents. Delegation is useful when verbose intermediate output (search results, logs, and tests) would crowd the main context, or when independent tasks should run concurrently without blocking the main conversation:

- **Context isolation**: intermediate child work stays out of the main context.
- **Parallel execution**: independent tasks can run concurrently without blocking the main agent.
- **Control**: messages redirect running work (`agent_send`), and `agent_stop` stops it.
- **Observability**: the TUI shows activity, and saved sessions support later review.

> Pi provides parallel tool execution: multiple tool calls in one response run concurrently. This extension does not add a worker queue.

## Solution

A Pi extension registers three verb-suffixed primitives, consistent with built-in names such as `read`, `write`, `edit`, and `web_search`. There is no action enum or predefined agent type system:

- **`agent_spawn`**: create an isolated agent, either foreground or background, with optional persistent residency.
- **`agent_stop`**: stop a running or resident child process.
- **`agent_send`**: message a direct child; every child may also address `@parent`, its direct parent. At the default depth, a child's only agent tool is this one, restricted to `@parent` and used only for non-blocking questions; final replies return automatically and carry blocking questions and the final report, and the parent handles coordination.

Each child is a resident `pi --mode rpc` process with an independent context and a persisted session.

## User stories

1. Delegate research without filling the main context with intermediate output; return a usable text result.
2. Run independent background tasks concurrently, show their status, and deliver ready results in batches.
3. Redirect work with `agent_send` or stop incorrect execution with `agent_stop`.
4. Override the model, thinking level, and tool allowlist per child.
5. Find a child's session path in its tool or notification card and review it with `pi --session <path>`.
6. Keep nesting disabled by default (`maxDepth=1`); raise the shared tree depth limit when needed.
7. On host exit, close child stdin for orderly shutdown without orphan processes; remove descendant display rows together. Never delete saved sessions.
8. When missing information prevents progress, the child asks a question and ends its reply. The parent receives it automatically and answers with `agent_send`, preserving context.
9. Keep persistent children idle after completion, with no model tokens consumed; resume them with `agent_send` instead of spawning again.
10. When the child has a non-blocking question (one it can keep working around), it sends it to `@parent` with `agent_send` and keeps working; the parent's reply appears in the child's conversation once its current tool calls finish or its turn ends (a finished turn is resumed by the reply). `agent_send` is not used for blocking questions, progress updates, or results.

## UI design

### agent_spawn tool card

```text
✓ agent_spawn "Check CI configuration" (sonnet · high · Took 27.5s · done 2/3 · 1 running)
⠙ agent_spawn "Check CI configuration" (claude-sonnet · high · Elapsed 12.3s)
Thinking...
bash: pnpm check
<blank line>
... (12 earlier lines, ctrl+o to expand)
<last five lines of child output>
<blank line>
session: /path/to/session.jsonl
```

- Header: status icon, `agent_spawn`, quoted label, and muted metadata. Time comes from shared state. Background `renderCall` is empty because background spawn uses a separate result card. Foreground metadata includes nested-subtree counters (`done n/total · n running · …`) using the widget vocabulary; see the single-display rule below.
- Body: a mixed activity stream starting with the prompt, then thinking, tool calls, and streamed text. Older content leaves the collapsed preview as output grows.
- Footer: only `session: <path>`.
- Thinking: the `thinking` parameter accepts `"off"` through `"max"`; omission uses the plugin's configured default, then inherits the dispatching session's level.
- The tools call-record field distinguishes omission (`all (default)`) from an explicit empty allowlist (`[] (agent_send always kept)`). Nonempty allowlists show their supplied names. An empty array must never be labeled as the default or as all tools.

**Background spawn result card**, updated in place:

```text
⠋ agent_spawn "Check CI configuration" starting…
✓ agent_spawn "Check CI configuration" started
✗ agent_spawn "Check CI configuration" start failed
  Model not found
```

- Status is visible through the leading icon. Failures use the shared collapsed-preview and full-expansion rules, consistent with bash.
- The background agent ID appears in model-facing tool content, not on the spawn card.

### agent_stop / agent_send result cards

```text
✓ agent_stop "@zoe — research db schema" stopped

✓ agent_send "@zoe — research db schema" delivered
  Focus on indexes and slow queries in the orders table

✓ agent_send "@parent" delivered
  Should the report also cover the archived tables?

✗ agent_stop "@max" stop failed
  agent not found
```

- `agent_send.to` is a short child ID returned by spawn/notification, or `@parent` in a child. A child at the depth limit accepts only `@parent`.
- Message text appears in full, including multiple lines; messages over ten lines use a head preview when collapsed, consistent with write.
- Animation updates the same line, never appends new lines.
- Errors retain the same shape: an error-colored status line and a dim explanation.

### Non-blocking question card

A child's `agent_send` to `@parent`, as the parent sees it:

```text
? Agent "@zoe — research db schema" asks (non-blocking)
<blank line>
Should the report also cover the archived tables?
```

- Same `customMessageBg` shell as the completion card; the `?` icon and `asks (non-blocking)` set it apart from a final reply.
- Model content is `{kind: "non_blocking_question", agent_id, question}`; the card title and label stay in `details`.

### Completion notification card

Persistent completion includes an idle marker:

```text
✓ Agent "@max — Check CI configuration" completed (sonnet · high · Took 27.5s · 1,250 tokens · 3 tool uses · idle)
<blank line>
... (3 earlier lines, ctrl+o to expand)
Found five files handling authentication: src/auth/*.ts …
<blank line>
session: /path/to/session.jsonl
```

- The card name is `Agent`, not `agent_spawn`: this message reports the child's completion rather than a tool call. Status uses an icon and word: completed is muted, failed uses the error color, and stopped uses the warning color. Persistent completion adds `idle` to metadata.
- Background color is `customMessageBg`, Pi's injected-message color. Tool backgrounds remain reserved for actual tool cards. A custom renderer owns its styling rather than receiving Pi's default wrapper.
- Rendering data lives in `details`, outside the model context.

### Conversation agent list (belowEditor)

```text
  ⠋ @max  Check CI configuration   42s  bash: npm test
  ✗ @kai  Inspect auth module      failed
  6 idle · 12 done · 2 stopped · /agents
```

- The roster retains running, idle, done, failed, and stopped agents for this conversation. A finished process does not remove its saved-session entry.
- Show up to five running agents in spawn order, with ID, task label, elapsed time and latest activity. Reserve a separate row below them for the most recent failure.
- Count only hidden agents in the hint line: additional running and failed agents (prefixed with `+`), then idle, done and stopped counts. Omit zero counts and keep `/agents` visible when space permits. Without running or failed agents, a nonempty roster takes one line. Folding never affects residency, routing or the full `/agents` selector.
- Clicking a row or invoking `/agents` opens the native agent view. An empty roster hides the list. Resume and reload reconstruct it from the current session branch.
- Layout uses the terminal width supplied to rendering and pi's visible-width helpers, including zero-width budgets. Render invalidation does not unregister an installed widget; disposal removes it.
- The agent view honors configured fullscreen scrolling actions and the actual terminal height. Keep the editor visible in short terminals, allow the body viewport to shrink to zero, and preserve the reading position while scrolled away from the bottom. Following the bottom remains automatic. Child renderer invalidation must update the visible transcript at the same width.

## Implementation decisions

### Architecture

```text
index.ts            — tool registration and routing glue
protocol.ts         — pure JSONL protocol and routing
rpc-client.ts       — subprocess transport, framing, commands, and events
agent-process.ts    — semantic interface to one resident RPC process
event-interpret.ts  — pure RPC-event interpretation
notification.ts     — capped model payload and complete card details
completion-inbox.ts — session-scoped batching and idle wake control
tree-display.ts     — subtree routing to cards, widgets, or ancestors
registry.ts         — child lifecycle, completion policy, and delivery
model.ts            — model resolution
context-window.ts   — child-only native model context-window cap extension
types.ts            — shared event and result types
render.ts           — notification payload rendering and card shell
widget.ts           — conversation agent list
name-gen.ts         — short agent IDs
spawn-session.ts    — foreground/background/persistent lifecycle
nested-fold.ts      — foreground subtree counters
views.ts            — the three tool-card views
preview.ts          — development-only storybook
```

### RPC protocol

- JSONL records are LF-delimited; command IDs correlate replies.
- Subprocesses have independent process groups. Lifecycle control must not leave orphan descendants.
- The thin RPC client does not rely on Pi's private client implementation.
- Parent-to-child messages always use `prompt` with `streamingBehavior: "steer"`, covering both idle and running states without fallback:
  - Idle: start a new model turn.
  - Running: queue after the current response and tool batch.
  - Do not send a bare `steer` command to an idle child: it may acknowledge the command without starting work.

### Child-launch integration

- Immediately before every `AgentProcess` construction, both spawn and saved-session revival, synchronously emit `pi-subagents:child-launch:v1` through `pi.events`. Each emission receives a fresh mutable `{ env: Record<string, string>, extensions: string[], error?: string }`, initially `{ env: {}, extensions: [] }`.
- Listeners finish all mutations synchronously. Do not await promises or accept delayed contributions. Validate the final environment as a plain string record (ordinary or null prototype), and extensions as an array of nonempty string paths. Reject invalid types, invalid environment names, and NUL-containing strings; never coerce injected values.
- Any supplied `error` rejects the launch; malformed error values also fail. Listeners use sanitized generic text without paths or credentials. Report a generic rejection without echoing listener text. Emitter exceptions propagate without being silently ignored.
- Pi's event bus catches/logs listener exceptions internally and its emit returns no listener results. Therefore listeners must catch their own failures and synchronously set `error` for fail-closed behavior. The launcher cannot detect swallowed listener failures or asynchronous work.
- Copy validated launch data, then merge injected environment with `childEnv` identity/depth last: identity always wins. RpcClient still overlays these additions on `process.env`. With no listeners, inherited environment behavior is unchanged. The mechanism neither changes `PI_CODING_AGENT_DIR` itself nor transfers credentials.
- `AgentProcessOptions.extensions?: string[]` adds one `--extension <path>` pair per distinct path, preserving first occurrence order, for both new sessions and `--session` revivals. This supplements normal extension discovery. Relative paths use the child's working directory.
- Launch environment and extension paths are ephemeral construction options, never stored by pi-subagents in transcripts or roster snapshots; obtain fresh contributions on every revival. No footer-specific dependency or account policy belongs here. Listener owners, not pi-subagents, clean up their hook subscriptions.

### Lifecycle

```text
queued → running ──→ completed (notify)
                  ├── failed (API error/crash; notify)
                  └── stopped (limit: notify; agent_stop: no notification)
       persistent: completed → idle (resident, zero model tokens) → stopped
```

- Readiness is established by a prompt preflight that starts or queues a model run. A successful response with `disposition: "handled"` is not a running turn; an initial handled prompt returns a tool error instead of waiting for a settlement that will not happen.
- Settlement snapshots freeze each turn's identity, ownership, status, output, and timing before asynchronous reporting. An older completion may be delivered after another turn starts, but it cannot idle or stop that newer turn.
- Only `agent_settled` finalizes a turn. A later successful low-level run clears an earlier API error, including context-overflow errors recovered by compaction (which need not set `agent_end.willRetry`). An unrecovered error remains failed; process exits and explicit stops retain their own terminal policy.
- In every session that loads this extension, even before any sub-agent is spawned, use Pi's native retry policy for [transient Codex access checks](#pi-upgrade-watch-codex-access-check-retries). Respect Pi's retry settings and cancellation; never relaunch a child or resubmit a prompt for this error.
- Root children are persistent by default; children spawned inside a sub-agent are not. Callers may override this. Residency lasts only for the host session. Background spawning is root-only.
- Idle means a resident RPC process without an active model turn. Notifications mark it idle and the widget includes it in the idle count; it remains addressable until stopped or host exit.
- Stop closes stdin for orderly shutdown and marks the running turn `stoppedByControl` to suppress a new completion notification. Running and idle processes both wait for exit, with process-group SIGTERM and then SIGKILL fallbacks for shutdown that does not finish.
- An idle resident's unexpected process exit releases its registry entry without generating another task result; its saved session remains available for revival.
- A new explicit parent `agent_send` or user-view message also recovers a direct child whose process remains alive in `failed`/`stopped` state. Keep healthy queued/running/completed resident processes in place. Before replacement, release only the exact terminal instance from the registry and wait for it to exit; retain cleanup ownership in the process map until exit. Never open two process writers on one saved session.
- One per-agent revival promise spans terminal-process cleanup and replacement preflight. Concurrent messages share that replacement, each new message is attempted once, and fresh child-launch integration data is obtained only after cleanup. Do not automatically replay the old failed request or retry an ambiguous prompt/preflight failure. Failure on the replacement does not create a restart loop; another attempt requires another explicit message.
- Session-generation and per-agent deliberate-stop fences prevent pending cleanup/preflight from launching or registering a replacement after session shutdown, `agent_stop`, or a view stop. A later explicit message can resume an already-stopped child after any cancelled recovery has settled. Older completion/exit callbacks cannot remove or idle a newer instance. Parent and user-origin result ownership is unchanged: side-chat answers remain private.
- Failures and limit stops produce error tool results, consistent with bash exit/cancellation reporting.
- Reload and session replacement (`/new`, `/resume`, `/fork`) dispatch `session_shutdown` to the old extension runtime before replacing it. The registry closes this runtime's children for every reason: the old session's inbox is closed, so a surviving child could never deliver again. Host crashes also close their stdin. Cleanup is process-local, so multiple Pi instances do not share lifecycle state.

### Message model

- Model-facing IDs are short generated names (`max`, `zoe`, `kai`), not tree paths. A parent owns the references returned by its spawns. Exhausting the short-name pool adds a numeric suffix rather than reusing an existing ID.
- Internal subtree-display keys are scoped at every parent-child connection (for example `max/sam`), so equal local names from different parents remain distinct. These keys are not routing references; nested rows still display their local short names.
- Model-facing references, card titles, and widget rows use `@max`. Input accepts the optional leading `@`; routing strips it once. Sender prefixes such as `[from max]` retain the bare ID.
- `agent_send` addresses only an exact direct-child ID or `@parent`. Unknown targets fail explicitly. There is no automatic forwarding or route discovery.
- When nested communication is enabled, cross-level forwarding is decided by each intermediate parent. The mechanism makes no routing decisions for the model.
- Prompts and sender prefixes disclose the available references. RPC message payloads remain plain text.

### Channels

Reuse existing transport without new endpoints:

```text
parent → child: RPC prompt with streamingBehavior="steer"
child → parent: extension_ui_request / setStatus, key "pi-subagent-msg"
                best-effort, fire-and-forget, no receipt
active message: pi.sendMessage(deliverAs="steer", triggerTurn=true)
automatic result: batched turn_end / agent_before_settle entries;
                  separate idle cards and one steer wake
```

- Messaging uses in-memory event flow, not sockets, file polling, or a query tool.
- A running parent consumes injected messages without preemption; an idle parent may start a model turn.
- Each `AgentProcess` owns a client connection, so the connection identifies the child sending an event.
- `PI_SUBAGENT_AGENT_ID` identifies a child process. Only instances below `maxDepth` register `agent_spawn` and `agent_stop`; every child registers `agent_send`, and one at the limit reaches only `@parent`. Final replies return automatically and carry blocking questions and the final report; `agent_send` to `@parent` carries only non-blocking questions.
- Each `@parent` message is injected with its own `triggerTurn`, outside the completion inbox, so an idle parent spends a model turn on each one. The child prompt therefore rules out progress updates.

### Transport validation (2026-08-10)

| Assumption | Observed result |
|---|---|
| A child extension injects `pi.sendMessage(deliverAs="steer", triggerTurn=true)` into its session | Starts another turn |
| `triggerTurn` wakes an idle agent | Confirmed |
| Child `extension_ui_request` events reach the parent RPC client | Delivered without protocol-level throttling or deduplication |
| Unknown RPC event types | Ignored without failing the client |
| Bare `steer` to an idle session | Acknowledged but does not start work; do not use this path |
| `prompt` with `streamingBehavior="steer"` to an idle session | Starts work |
| `prompt` with `streamingBehavior="steer"` to a running session | Queues without rejecting the prompt |

### Completion notifications

- Ready results first enter a session-scoped inbox. A busy parent receives the whole ready batch after its current response and tool batch, before the next model call: the steering delivery point. `turn_end` appends custom entries and requests at most one continuation; `agent_before_settle` handles the final boundary. Do not interrupt tools or generation, wait for unfinished children, use the follow-up queue, or depend on the global steering consumption mode.
- Idle delivery uses one `setImmediate` to collect ready callbacks. Append the earlier cards without triggering a turn, then let the final card start one run with `deliverAs: "steer", triggerTurn: true`. Card count is not model-call count.
- Model content contains `{kind: "final_reply", completion_id, status, agent_id, result, session_path}` and, for persistent completion, `idle: true`. `kind` tells the parent this is the turn's final reply (a final report or a blocking question), as opposed to a mid-turn `{kind: "non_blocking_question", agent_id, question}` from `agent_send` to `@parent`. A foreground spawn's final reply is the `agent_spawn` tool result itself.
- A completion ID combines a process-instance UUID and accepted-turn sequence. Deduplicate the event, not its text or agent ID. Preserve different turns, including acknowledgements. A deliberate stop neither emits a new completion nor retracts earlier completed results, including snapshots still reading display metadata. Suppression is frozen for the stopped turn, not shared with older turns.
- On abort/error, save results without requesting continuation. Later idle results remain silent until another accepted run. Shutdown/session replacement cancels callbacks; senders from the old session cannot write to the new one.
- Parameter definitions explain parameters. Tool descriptions/snippets explain calls. Coordination rules have one source in [`skills/pi-subagents-workflow/SKILL.md`](skills/pi-subagents-workflow/SKILL.md), not duplicated tool guidelines. `package.json` declares and ships the skill; whole-package discovery advertises its name, description, and path before tool activation, while the body is read on demand. A process that cannot spawn removes the skill from its system prompt in `before_agent_start`. Model-facing guidance uses English.
- The child prompt suffix explains both channels up. The final reply carries the final report and blocking questions: ask and end the reply when blocked on missing information, return the result directly when finished, and do not send a duplicate completion report. `agent_send` to `@parent` carries only non-blocking questions: send and keep working; never blocking questions, progress updates, or results. A foreground spawn adds that the parent reads mid-turn messages only after the reply ends, since it is blocked in its tool call until then, so non-blocking questions go in the reply too. Every child has `agent_send`: the extension adds it to any `tools` allowlist, on spawn and on revive. The skill adds no preset roles, enforced workflow, or default budgets.
- One settlement can contain multiple finished direct replies when queued input continues the loop. Retain every nonempty `stop` reply without tool calls, in wire order, separated by a Markdown horizontal rule in the single completion output; do not deduplicate identical text. Tool commentary, thinking, and failed/truncated attempts are not accumulated as reports. A later terminal failure retains the completed reports and appends its error; a new resident wake starts with an empty reply list. Settlement timing, completion IDs, and parent/user ownership are unchanged.
- Timely delivery prevents follow-up queue delay. It cannot guarantee a report remains current after subsequent code changes. Do not filter result text or overwrite one child's earlier reports.
- Card-only rendering information stays in `details`, outside model context.
- Spawn failure already returns an error tool result and therefore does not also emit a completion notification.
- Persistent follow-up turns return through `onIdle → completionNotification → inbox`, just like the initial turn. Otherwise `agent_send` would report delivery without returning the answer. Deliberate stops remain silent; failed follow-ups report failure.
- An idle resident can also resume internally when an extension triggers a turn (for example, a background-bash completion). Its RPC `agent_start` opens a fresh turn with a new completion ID and wake deadline, inheriting the preceding turn's parent/user ownership. An `agent_start` within an already-running turn (including retries) does not split that turn. Internal continuations of user-only side chats stay private. Both prompted and internal wakes publish a running transition to the conversation roster before activity arrives.
- Idle user input establishes a privacy boundary before RPC dispatch, including extension-handled commands: later autonomous starts stay private until an accepted parent prompt reclaims ownership. Previously frozen completions are unchanged, and user input during active parent-owned work does not cancel that answer. This intentionally prefers privacy when command provenance is ambiguous: RPC `agent_start` has no initiating-command ID, and a handled command can trigger work before or arbitrarily after its response. A handled parent command does not by itself claim a future autonomous run; use an ordinary accepted parent prompt when its answer must return automatically.
- A turn's answer goes to the parent when the parent started that turn or messaged during it, or the user explicitly requested that delivery with `/continue` in the agent view. Ordinary user side-chat input in the same turn does not cancel an owed answer; a user-only side-chat turn stays in the child's session.
- The agent view handles the exact local command `/continue [message]` before RPC dispatch. Without a message it sends `Continue the assigned task and return the result.`; otherwise it sends the supplied message with parent result ownership through the same live-send/revival path as `agent_send`. This explicit opt-in works for running, idle, failed, stopped, and saved direct-child sessions; errors are displayed in the view and accepted turns report through the normal completion inbox exactly once. It does not enable other Pi built-in commands or change ordinary side-chat privacy.
- The user can stop a live child from its agent view (Ctrl+X twice). Unlike `agent_stop`, the parent did not ask for this, so a parent still waiting on the turn receives a `stopped` completion; an idle child stops silently.

### Graceful limits

- No default deadline. The optional `timeoutMs` is the only elapsed-time limit. It bounds each turn: the first one and every wake of a resident agent. A timed-out wake reports `stopped` and the agent closes; `agent_send` resumes it from its session.
- No token limit. `get_session_stats` supplies display-only usage information.

### Child defaults and context window

- `pi-subagents.json` optionally sets `model`, `thinking`, and `contextWindow`. Omitting them preserves model/thinking inheritance and the model's own context window. Explicit `agent_spawn` model/thinking arguments win over config defaults; configured but unavailable models fail before spawning. Existing saved sessions retain their recorded model and thinking on revival.
- The root configuration is passed in reserved child environment fields, alongside depth and identity, so nested children share the same defaults. Every new or revived child with a configured cap explicitly loads `context-window.ts`, even when the parent loaded this package only with `-e`.
- `contextWindow` is a positive safe integer in tokens. The child extension caps active and catalog model objects inside that child process, preserving model identity, provider behavior, and thinking without extra `setModel` calls or model-change entries. Startup, model selection, and run/context hooks reapply the cap; shutdown restores objects only if their capped values have not since changed. No parent model object, settings file, registry, or credentials are modified.
- Pi's native compaction settings, prompting, hooks, and continuation behavior are unchanged. The native threshold remains `contextTokens > effectiveWindow - reserveTokens`. A 500000-token cap with Pi's default 16384-token reserve yields a 483616-token threshold. No `compactAt` setting, `/compact` command, hard per-request truncation, or cumulative usage limit is added.

### Session storage

- Child sessions live outside Pi's standard session tree, keeping `pi -r` uncluttered. Saved sessions are never deleted.
- Spawn passes `--name`, capped at 80 characters. The label affects display, not agent behavior.
- Review a saved session with `pi --session <path>`.

### Nesting

`PI_SUBAGENT_DEPTH` and `PI_SUBAGENT_MAX_DEPTH` propagate the main session's depth limit. At default `maxDepth=1`, a child's only agent tool is `agent_send`, restricted to `@parent`, used only for non-blocking questions, and active from the start: messaging the parent is independent of spawning. Raising the limit allows eligible children to delegate and communicate along parent-child edges. Each parent registry assigns its own children's IDs.

### Single-display rule (2026-08-22)

A subtree has one display destination, determined by its anchor:

- **Foreground**: the subtree fits inside one parent tool call, so descendant counters fold into that tool card (`done n/total · n running · …`) rather than the widget. Nested activity still appears in the card body. Counters cover descendants, not the direct child whose own output occupies the card.
- **Background**: the child's lifetime extends beyond the tool call, so the widget tracks it and its descendants. Individual rows use depth indentation.

All nodes report all spawns, foreground and background. At each incoming child connection, intermediate nodes scope the event ID and parent link by that edge and increment depth when forwarding. The root chooses card folding or widget display. Omitting foreground telemetry previously hid foreground descendants of background children and left escaped background descendants with invalid indentation.

Children can only spawn foreground work, so no detached edge appears inside their subtrees. Root background edges and their descendants remain represented in the widget.

A persistent foreground child may outlive its completed tool card. Once execution settles, `cardClosed` prevents new descendant events from folding into the frozen card; later activity goes to the widget.

**Removing a parent ends its live display subtree.** Process exit ends descendant telemetry, so an add event carries its direct `parent` display key, scoped together with its own key throughout forwarding. `AgentWidget` recursively marks remaining live descendants stopped when their parent is removed, retaining roster entries for review. Previously those descendants could remain as permanent spinners after their processes had exited.

**Shared vocabulary:** `counterParts` supplies foreground subtree counters; `agentTitle` supplies `@id — label`; shared card helpers supply status icons. Consumers choose status tones without duplicating the vocabulary.

### Foreground-only child spawning; persistent residency at every level (2026-08-22)

A child's lifetime is bounded by its parent's foreground wait. Detached descendants would either die when that wait returns or force extra acknowledgement turns that overwrite the actual answer and leave counters inconsistent. Therefore a child schema omits `run_in_background` (`buildSpawnParamsSchema(HAS_PARENT)`), and its description explains foreground delivery. Execution also rejects unexpected background arguments. The earlier mechanism that waited for detached descendants before returning is no longer needed.

Persistent residency means the process remains available after a completed turn, only until its host session ends. Root residents close with their root host; nested residents close with their parent. This supports repeated `agent_send` calls within the parent's lifetime without promising independent survival.

### Pi tool-result error compatibility

- Symptom: an extension returning `{isError: true}` can still receive a successful tool-card background.
- Cause: pi's normal-return path in `executePreparedToolCall` sets `isError: false`; thrown failures follow a different path. This is a host compatibility concern, not a separate agent protocol.
- Workaround: error results carry `details.error`. A `tool_result` hook restores `isError: true` through the supported result override while preserving details. Throwing instead would lose those details.

### Pi upgrade watch: Codex access check retries

- [ ] On Pi upgrades, check whether Pi retries `Codex error: Unable to verify model access right now. Please retry.` **without** `registerCodexAccessRetry`. Pi 1.10.0 recognizes `Please retry your request.` but misses the shorter wording.
- Verify with the scripted Codex tests in `test/completion-inbox-session.test.ts` against the upgraded Pi, omitting the hook from the test setup. The unmodified error should trigger `auto_retry_start` and recover without replaying completed tools.
- Once supported Pi versions pass that check natively, remove `codex-retry.ts` and its registration in `index.ts`. Keep the regression test with the original error text.

## Outside this scope

- Predefined agent types: callers define the agent through parameters.
- Scheduling.
- Worktree isolation.
- A separate fleet-management framework; the native agent view and saved-session attach provide inspection. The view's footer reuses pi's `FooterComponent` with the child's data (session-file usage totals, live rpc model/thinking/context, and the child's own extension statuses), so it matches the main footer; the view's key line comes last.
- Concurrency limits or a worker queue: each background child is a process.
- Result polling/query tools: completion is pushed once.
- Windows support: process and pipe lifecycle assumes POSIX.
- Session deletion: retain child conversations for review.

## Other notes

- Load the extension through the standard extension directory or `pi install`. Nested Pi instances use the same extension, subject to the inherited depth limit.
- In headless mode (`pi -p`), host exit closes child stdin. Background workflows require a long-lived host session.
