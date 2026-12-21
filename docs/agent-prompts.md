# In-app agent approvals and questions

When a connected Codex, Claude Code, or Antigravity session requests permission, its box shows **Attention**. Open its chat to review the requested command, file changes, network access, permissions, or tool input, then choose **Approve** or **Reject**. Questions offer the CLI's choices, multiple selection where supported, and a custom answer when allowed. **Send reply** requires an answer to every question. Nothing is selected or submitted automatically.

The request appears in the requesting agent's chat, including app-managed agents and detected native children. A native child's response goes back to its owning CLI process using the child's original request ID; it does not become an ordinary parent chat message. The normal composer waits until requests are resolved. Stop remains available.

Approvals use the narrowest exposed decision: Codex commands use `accept`, Claude permits the displayed tool call without adding permission rules, and Codex permission profiles are granted for the current turn. A Codex write-root request explicitly displays its requested session scope and labels its button **Approve session write access**. Session-wide command approval and permanent policy amendments are not exposed. Missing operation details, unsupported decision choices, and truncated previews disable approval; rejection remains available.

## Reloads, cancellation, and privacy

Unanswered requests survive closing a chat and browser reload while the same daemon and CLI connection remain alive. The panel loads a current snapshot and receives live updates. Offline response controls are disabled. Once the CLI cancels or resolves a request, the turn finishes, the task stops, the box is removed, or the owning runtime changes, the old prompt can no longer approve anything. Requests time out after at most fifteen minutes and are rejected if their transport is still live. The CLI may impose an earlier deadline.

Daemon restart clears pending requests rather than replaying them. Ask the agent to retry when its interrupted request is no longer available. Repeating the same successful HTTP response is idempotent while its receipt remains in memory; conflicting responses are rejected.

Question drafts stay in component memory. Secret answers use masked inputs; closing the chat discards drafts. Prompt metadata and submitted answer bodies are not added to canvas records, local storage, or the app's chat receipts. The app records only a generic approval/rejection/reply/expiry notice. Answers and tool inputs are sent to the requesting CLI, which may retain them in its own transcript or repeat them in later chat output. HTTP prompt responses use `Cache-Control: no-store`.

## Supported protocols

- Codex app-server: `item/commandExecution/requestApproval`, `item/fileChange/requestApproval`, `item/permissions/requestApproval`, and `item/tool/requestUserInput`. The connection negotiates experimental human approval support and uses `approvalPolicy: on-request`. File previews use the matching preceding item event. Cancellation follows `serverRequest/resolved` and turn lifecycle events.
- Claude stream JSON: `control_request` / `can_use_tool`, including `AskUserQuestion`, with `--permission-prompts host --permission-prompt-tool stdio`. Replies use the native `control_response` envelope. Cancellation follows `control_cancel_request` and task/turn lifecycle events. Existing `acceptEdits` behavior remains: calls already allowed by the CLI's policy do not require another prompt.
- Antigravity ACP v1: `agy acp --sandbox --stdio`, with `session/request_permission` and `session/update`. The runner keeps stdin open, loads or creates its own native session, and applies the chosen model/reasoning settings and `accept-edits` mode through ACP. Approval selects only a reported `allow_once` option; rejection selects `reject_once` or cancels the request. Broad allow-always rules are never selected. Missing/truncated tool details or a missing one-time option disable approval. Scoped child requests are routed to their observed child chat. Stops and disconnected transports expire prompts; late requests cannot grant permission. Legacy headless `agy --input-format stream-json` can auto-deny command permissions and is no longer the default app runner.
- Unsupported methods, including MCP elicitation, authentication, and client-provided filesystem/terminal requests, fail closed. An agent's prose question remains an ordinary chat message.

The REST endpoints are `GET /api/workspaces/:id/boxes/:boxId/prompts` and `POST` to that path plus `/:promptId` with `{action:"approve"}`, `{action:"reject"}`, or `{action:"reply",answers:{questionId:["answer"]}}`. Browser prompt IDs are opaque and scoped to the workspace, box, session, and live runtime. WebSocket `agent.prompt.updated` events contain pending requests or sanitized resolution receipts.

Protocol references: [Codex app-server](https://developers.openai.com/codex/app-server), [Claude user input](https://code.claude.com/docs/en/agent-sdk/user-input), and [Claude SDK permission transport](https://github.com/anthropics/claude-agent-sdk-python/blob/main/src/claude_agent_sdk/_internal/permissions.py).

## Validation

Provider JSONL subprocess fixtures exercise requests held open until a response, exact wire decisions and answer mapping, independent child routing, repeated/conflicting responses, foreign scopes, cancellation, task/parent stops, late requests after termination, removed boxes, timeout rejection, and daemon restart without replay. Adapter tests cover bounded review payloads, malformed questions, turn-scoped grants, and sticky child attention. Browser checks cover both providers' approval cards, choice/custom replies, masked input, child rejection, and pending-request recovery after reload. Installed CLI initialization was verified without model requests; authenticated model turns were not exercised.

Antigravity verification uses ACP JSON-RPC subprocess fixtures for approval/rejection, scoped children, resume/history replay, stop/cancellation, chosen configuration, and project-room error persistence. The installed CLI’s initialization and session configuration were inspected without sending a model prompt. Protocol: [ACP permissions](https://agentclientprotocol.com/protocol/v1/tool-calls#requesting-permission).
