# Live agent activity

Agent and sub-agent cards show their current activity separately from the task's lifecycle:

| Indicator | Meaning |
| --- | --- |
| Thinking · pulsing brain | The provider reported active model work or a turn starting, with no tool call currently open. This does not expose private reasoning text. |
| Running tool · rotating gear | At least one tool call is in flight. Hover for its name. Parallel calls show a count; finishing one does not clear another. |
| Attention · waving hand | The agent requested a reply/review/permission, or its run ended needing attention. Open its chat to review the request or error. |
| Working · spinner | A run is active but this provider/version has not exposed a more specific activity event. |
| Last: Thinking / Last: Working / Last: Tools | The browser's live-update connection is unavailable. The card retains the last reported activity, with a connection icon and paused animation. Agents may continue working in the daemon. |

Idle, Queued, Completed, and Stopped remain lifecycle labels. Native and app-managed children have independent activity; a child running a tool does not change its parent's indicator. The toolbar's **Live updates reconnecting…** refers to the browser connection, not an agent restarting or reconnecting to its provider. Cards and the chat drawer retain the last reported activity with a **Last:** qualifier until a live connection returns. Completed, Stopped, and Status unavailable remain terminal labels. All indicator animations respect the operating system's reduced-motion preference.

## Provider events

Codex app-server adapters track per-thread turn and item lifecycle events. Tool types include shell execution, file changes, web search, MCP/dynamic calls, and delegation. Legacy `exec --json` recognizes its item lifecycle where available; its child state snapshots remain generic Working unless more detail is exposed.

Claude uses assistant tool-use blocks, matching user tool results, active `tool_progress` events, and partial model-message events. Child activity follows the same parent-tool/task aliases used by its chat history. Questions and plan-review calls retain attention until their result; tool progress from another task cannot dismiss them. Explicit permission requests are attributed to the requesting child when its identity is available. Supported native requests can be answered directly in the requesting chat through [in-app approvals and questions](agent-prompts.md); attention remains active until the response or cancellation.

Antigravity response events can indicate active model work; unsupported events retain the generic Working state. No activity is inferred from generated prose. The adapters use [Codex app-server events](https://developers.openai.com/codex/app-server) and Claude's [stream and tool-progress types](https://code.claude.com/docs/en/agent-sdk/typescript).

## Synchronization and recovery

The daemon broadcasts `session.activity` with session, workspace, box, and activity `{phase, updatedAt, tool?, toolCount?, detail?}`. `sessions.synced` and `session.opened` include the current activity. Native child summaries include it as well. The client stores activity outside canvas shape records, so indicator updates do not create autosave traffic or undo entries.

Connection health comes directly from `DaemonSocket` through React's external-store subscription. It is not copied into an app-state atom: recreating that atom during hot reload previously showed Reconnecting while the real socket was still connected. The socket belongs to the page bootstrap and survives component remounts and Vite module replacement. A real daemon shutdown still closes the connection; the client retries automatically, expires stalled upgrades after ten seconds, and ignores events from retired connections. Reconnection requests fresh session/task snapshots.

The tracker deduplicates unchanged events and token/tool heartbeats. Tool IDs distinguish concurrent calls; closed IDs suppress late progress. Success, stop, settlement, failure, and a fresh turn clear stale tool state. Activity is transient: browser reload restores the daemon's current state; daemon restart never restores an old tool spinner. Interrupted native observations without a reported final task state recover as neutral Status unavailable. Old runtime callbacks cannot change a newly opened run.

Activity carries bounded tool names and controlled attention labels only. Commands, arguments, tool output, question bodies, and reasoning content are excluded. Existing chat and task diagnostics remain in their normal panels.

## Validation

Tests exercise concurrent tools, repeated/out-of-order events, attention priority, privacy, snapshots, native and app-managed child isolation, completion/stop, provider JSONL subprocesses, daemon restart, and connection-qualified activity labels. An isolated browser fixture drops only WebSocket updates while the daemon keeps its parent Thinking and four children Working. Cards and the chat drawer retain their last reported activity, animations pause, and the toolbar names the live-update connection. Reconnection restores live labels without stopping or restarting the agents. No model account is used by this fixture.

Transport tests also cover one socket across UI subscriber remounts, buffered sends, backoff reset, stale frames, upgrades that never finish, errors without close events, and explicit shutdown. A live development-tab reproduction confirmed the original hot-reload mismatch (real socket Connected, toolbar Reconnecting); repeating the same state-module replacement after the fix kept the original socket and correct Connected UI.

An isolated browser check held WebSocket upgrades open without completing the handshake. The client retired each attempt after ten seconds and retried. After terminating and restarting that daemon on the same address, the browser reconnected without a reload, received fresh parent/four-child activity snapshots, and processed normal completion and automatic child archival.
