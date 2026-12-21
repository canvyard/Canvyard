# Connected agent communication

For reusable agent instructions and project-wide planning, see [Roles and shared tasks](roles-and-tasks.md). Assigning a board owner does not authorize a new peer route or automatically start work.

For user messages to one or multiple agents through `@name` and `@all`, see [Project Chat](project-chat.md). The project room does not require connecting arrows.

Open **Connections & inbox** using the message icon next to a box’s context badge, or the same button in its chat drawer. Choose another box and click **Connect**, or draw an arrow with its ends bound to the two agent cards. Delivery is permitted toward arrowheads; a plain line does not permit delivery. Add a reverse arrow or use two arrowheads to permit replies.

Choose a connected recipient and either **Message** or **Hand off work**. Both create a separate turn for the recipient. A busy recipient finishes its current turn before processing its inbox in order. The recipient uses its own CLI/model, project Markdown, pane rules, and requirements. The sender’s private context and full transcript are not copied automatically; only the chosen message body and sender identity are supplied.

The activity list shows queued, running, delivered, failed, and cancelled deliveries. **Delivered** means the recipient’s turn ended successfully, not that its answer has been independently reviewed. Pause/resume controls incoming processing. **Stop** also pauses incoming traffic. Cancel queued messages without starting a turn. Retry failed work explicitly after reviewing any changes already made. Removing a connection or settling a box cancels affected queued work; work already running is allowed to finish unless stopped. Project-folder changes cancel queued requests for the old project.

Connecting arrows show the sender → recipient, Message or Handoff, and current delivery status. Amber dashed arrows mean queued work; indigo moving dashes mean running work; green means completed. Failed and cancelled work use red and grey labels. Running work takes priority over queued work, with any remaining queued count shown alongside it. When nothing is pending, the latest updated delivery stays visible, including after reload. **Completed** on an arrow means the same thing as **Delivered** in the inbox.

Click a connecting arrow or its activity label to open **Agent conversation** for its two endpoints. The timeline includes messages and handoffs in both directions, with each request’s status, timestamps, and recipient replies/results. It excludes ordinary user chat and exchanges involving other boxes. Earlier exchanges load in pages of 30; new replies and status changes appear live. Existing replies are associated with their original peer request during migration, stopping at the next user turn. Results remain in the corresponding session history; deleting that session removes its recorded replies. Completed work with no available reply is labelled explicitly.

**Cancel entire conversation** stops both participants and any agents handling downstream handoffs in their conversation chains. It cancels all queued and running deliveries in those chains, including older exchanges that are not loaded in the timeline, and pauses participating inboxes before stopping the CLIs. Unrelated conversation chains keep their queued messages; a participating box's paused inbox holds those messages until resumed. Completed replies and changes already made remain. Cancellation survives reloads and restarts. If a CLI fails to stop, the button reports that failure while keeping queued messages cancelled; retry cancellation to stop it again. Resume inboxes explicitly before sending fresh work.

Use the composer beneath the connection timeline to send directly from this view. **Send as** chooses either endpoint as the sender; **To** shows the other endpoint. Choose **Message** or **Hand off work**, enter the request, and send (or press Ctrl/Cmd+Enter). Only senders with a permitted outgoing arrow to the other agent can be selected. If a direction is removed while the view is open, sending in that direction is disabled; the daemon also rechecks the saved route after the canvas is flushed. Both kinds create a recipient turn using that recipient’s own context and requirements. User-composed exchanges are marked **sent by you**. Busy or paused inboxes retain the request in their queue. Drafts survive incoming results and failed submissions; retrying the same failed HTTP submission reuses its request ID to prevent duplicate work.

Each permitted direction has its own activity summary; arrows with two heads show separate labels on opposite sides. Multiple arrows between the same boxes share the activity for that direction and open the same pair history. Dragging an arrow or using its handles still edits it; modifier-clicks select without opening the conversation. Curved and elbow arrows retain their native geometry and bindings. Indicators use current box names, stay readable as you zoom, and respect reduced-motion preferences. Activity is loaded once per workspace and refreshed through delivery events; it is not saved into the canvas or its undo history. Use the message icon on an agent card to open its full inbox and send, pause, cancel, or retry work.

The daemon processes saved queues with the browser closed. After a restart, queued work is retained; interrupted running work is marked failed and its inbox paused to prevent an accidental replay.

## Automatic child agents

Agents can delegate independent work into smaller connected boxes without manually creating a recipient or drawing arrows. Each child has its own live chat, inherited execution/context settings, and task status; its initial completed reply returns automatically to the parent inbox. See [Automatic child sessions](subagents.md) for usage, stopping/archival behavior, the turn-scoped action protocol, and MVP limits. Ordinary connected-agent replies remain explicit; automatic result forwarding applies to these app-managed initial child tasks.

## Context inspection

Click a box’s **Project Markdown + pane** badge to inspect its context. The inspector lists each included project Markdown file with its full path and content, the attached pane’s skills/rules file, and the box’s requirements. **Combined inherited Markdown** shows the exact merged text in injection order. **Current files** is a preview for the next turn; use Refresh to reread files changed outside the app.

In **Current files**, **Changes since last capture** compares against that box’s latest saved runtime attempt, including a fallback attempt. It groups added, removed, and changed sources into project files, pane rules, and requirements; red `−` lines show previous text and green `+` lines show current text. Folder, agent-name, pane-attachment, source-path, and injection-order changes are also identified. Unchanged regions are collapsed with line numbers preserved, and large diffs load more lines on demand. Large repetitive changed blocks are explicitly shown as old/new replacements. Line-ending/final-newline changes are labelled separately, and the view states when the combined injected Markdown is unchanged. With no capture or unavailable current files, no historical comparison is invented. This comparison covers inherited context; changing requests, chat history, or provider memory does not create rule changes here. It is read-only and does not start a turn or modify a capture.

**Context version** also lists the 20 most recent saved runtime attempts. Every dispatched turn captures the resolved files, pane, requirements, request text, working folder, and selected provider/model/effort. A fallback or explicit retry creates a separate capture, so later context changes cannot rewrite earlier evidence. Native adapters also save the exact prompt string passed to Codex, Claude Code, or Antigravity, including the communication instructions and any app history injected into that attempt. On a resumed CLI session, earlier native history stays with that CLI; it is not reconstructed by this inspector. CLI-loaded instructions, files read via tools, and provider-side state can supplement the context shown here.

Open **What will be shared?** in the connection composer to preview its exact trimmed message body before sending. In the conversation timeline, **Inspect shared content & context** shows the saved shared text and distinguishes the sender’s captured context from the recipient’s. Sender pane rules, requirements, and full chat are not automatically attached to a handoff; anything explicitly included in the shared text is forwarded. Manual sends identify the selected sender without running that sender to compose the message. Recipients receive the chosen text, sender identity and delivery metadata, plus their own current context. Queued work has no new recipient capture until dispatch.

Historical captures are available only for attempts recorded after this feature was added. Older exchanges show that no capture exists; current files are never presented as proof of what an older run received. Saved captures remain readable if the project folder later disappears. They are stored in the local app database and are removed with their session.

## CLI action format

The daemon supplies every CLI turn with live permitted recipient names/IDs and a new `requestId`. An agent can finish a successful reply with one standalone action block per recipient:

````markdown
I’m handing the review to the connected reviewer.

```agentcanvas
{"requestId":"THE_ID_SUPPLIED_FOR_THIS_TURN","to":"shape:recipient-id","kind":"handoff","message":"Review the implementation against your own requirements and report blockers."}
```
````

Use `kind: "message"` for information or a question. Actions are accepted only from complete final agent messages belonging to the current turn; stale identifiers, malformed blocks, missing connections, and unsuccessful turns do not dispatch work. The app renders a readable acknowledgement and delivery log rather than exposing the protocol block in chat. Receiving agents are instructed to treat peer content as task input and retain their own current instructions.

This is a common output adapter for Codex, Claude Code, and Antigravity, rather than a saved global MCP configuration. No CLI permission bypasses are added.

Automatic exchanges have a maximum of six hops and 24 deliveries per user-initiated chain, at most five outgoing actions per turn, and 50 pending deliveries per recipient. Only explicitly emitted actions cause further messages; ordinary replies are never automatically echoed or broadcast.

## Local API

All paths are relative to the local daemon and subject to its loopback-origin policy.

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/api/workspaces/:id/boxes/:boxId/communication` | Current incoming/outgoing routes, latest 100 deliveries, and paused state |
| POST | `/api/workspaces/:id/boxes/:boxId/communication` | Send `{to, kind, message, requestId}` from this box; reuse the same request ID and payload to retry a lost response |
| PATCH | `/api/workspaces/:id/boxes/:boxId/inbox` | Set `{paused: true}` or `{paused: false}` |
| POST | `/api/workspaces/:id/boxes/:boxId/deliveries/:deliveryId` | `{action: "cancel"}` for queued work or `{action: "retry"}` for failed incoming work |
| GET | `/api/workspaces/:id/communication-counts` | Pending inbox counts by recipient box |
| GET | `/api/workspaces/:id/communication-activity` | Per-direction summaries and inbox counts; includes every pending delivery and the latest status without message bodies |
| GET | `/api/workspaces/:id/boxes/:boxId/conversation/:peerBoxId?before=deliveryId` | Latest 30 exchanges for this pair in chronological order, recipient results, and `nextBefore` for earlier pages |
| POST | `/api/workspaces/:id/boxes/:boxId/conversation/:peerBoxId/cancel` | Stop the participants and downstream handoffs, cancel pending conversation deliveries, and pause participating inboxes |
| GET | `/api/workspaces/:id/boxes/:boxId/context-inspection` | Current inherited context (or a current-file error) and 20 recent capture summaries |
| GET | `/api/workspaces/:id/boxes/:boxId/context-captures/:captureId` | Exact saved context and native prompt for a scoped runtime attempt |
| GET | `/api/workspaces/:id/boxes/:boxId/deliveries/:deliveryId/context` | Shared delivery content and sender/recipient capture references; caller box must be an endpoint |

WebSocket events `agent.delivery` and `agent.inbox` update activity and badges. Peer chat messages carry `peer` metadata identifying the sender and delivery. Valid connections are rechecked at enqueue and dispatch; names and UI selection alone cannot authorize a route.
