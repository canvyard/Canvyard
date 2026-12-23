# Project Chat

Open **Project Chat** beside the project selector to coordinate agents in the current project. Its resizable panel keeps the canvas visible. Click **Chat** on Agent cards to open multiple local chats at once, with one popup per agent. Each popup keeps its own history, live replies, draft, and controls. Clicking or focusing a popup brings it to the front; closing it leaves the other chats open. The popup follows the box as you move or zoom the canvas, flips sides when needed, and fits smaller screens. Drag its header to move it, or drag any edge or corner to resize it. Once adjusted, its position and size stay independent of the canvas and are saved for that agent and project on this device across refreshes and app restarts. The header’s grip also supports arrow keys to move, Alt + arrows to resize, and Shift for larger steps. Close it with **X**, **Escape**, or the box’s **Chat** button. Project Chat and multiple local agent chats can stay open together; an agent’s name on a room reply opens its local chat and brings its box into view.

Type `@` to choose an agent. The picker supports arrow keys, Enter/Tab to select, and Escape to dismiss. Handles are derived from box names: **Alice** becomes `@alice`, and **Agent Session 1** becomes `@agent-session-1`. Duplicate handles receive numeric suffixes; `all` is reserved for broadcasts. Picking a mention binds it to the agent’s ID, so a rename before sending does not silently redirect it.

- `@alice review this` addresses Alice.
- `@alice @bob compare approaches` addresses both once.
- `@all give me your status` addresses every main agent currently in this project, including agents waiting for CLI setup. Temporary child agents and settled agents are excluded.
- A follow-up without mentions uses the recipients from your previous send. The **To** preview always shows the actual recipients. The first message needs a mention.

Press Enter or Send to submit; Shift+Enter inserts a newline. Drafts and recipient choices are kept per project in the browser tab’s session storage. Unknown mentions block sending. Mentions in agent replies do not trigger turns. Normal connected-agent actions still require the existing directional arrows.

## Message actions

Each message shows its timestamp underneath in the browser’s locale and local timezone, with action buttons beside it or wrapped onto the next line. Use **Copy** to copy the message text. Timestamps and copying are available in agent chats, Project Chat, and archived transcripts. Text can also be selected and copied using the browser’s native commands.

**New session from here** creates and selects a conversation in the same agent, preserving the transcript up to and including that message. The original conversation remains in the conversation picker. The next prompt starts a fresh CLI session with the copied history; later messages, native resume IDs, and live task ownership are not copied. Stop or finish current work and delegated tasks first. Parent-managed child chats do not offer branching. In Project Chat, replies offer branching while their source conversation is still active and selected; the action opens the agent’s local chat. Shared room history remains intact. Hermes profile history boundaries remain in effect.

## Shared discussion and private chats

Each user message appears once, with separate replies and delivery status for each recipient. All addressed agents receive the same frozen discussion snapshot: up to the preceding 20 room requests, at most 4,000 characters per request/reply, within a 40,000-character total budget. Results that arrive after submission are available to later messages, not retroactively inserted into already queued requests.

Agents use their own CLI/model, current project Markdown, pane rules, requirements, and existing session context. Individual chat transcripts and other agents’ private rules are not automatically copied into the shared room. The selected agent’s native session can still remember its own earlier work. Room history is shared context; addressing one agent does not make that message private from agents addressed in later room requests.

## Delivery and recovery

Messages go directly from you to recipients, without arrows or a selected agent acting as sender. Each recipient processes its persisted inbox in order after finishing current work. Queued work shows whether its inbox is paused or CLI setup is needed. Replies stream independently; every recipient shows Queued, Thinking/Running tools, Needs attention, Completed, or Cancelled.

Cancel queued requests, stop an individual running turn, resume a paused inbox, or explicitly retry a failed delivery. Stop pauses that agent’s incoming inbox, including other queued work. Open the agent chat for permission requests or questions. A live permission request keeps the delivery running with Needs attention; it does not become a failed turn while waiting. Failed deliveries show the provider’s specific bounded error in the room. Individual chats display the original room message with a Project Chat label, while runtime history and the context inspector retain the complete shared-discussion prompt.

Use **Cancel entire conversation** beneath the panel header to stop every participant with pending room work and cancel all queued room requests, including requests on older history pages and their downstream handoffs. Participating inboxes are paused before CLI shutdown so another queued request cannot start during cancellation. Other agents continue working. Completed replies and changes already made are kept. Inboxes stay paused until you explicitly resume them; send a new request to start a fresh conversation. The button shows progress, completion, or a shutdown error that can be retried.

The SQLite room history and completed replies survive browser reloads and daemon restarts, including deletion of an individual session. Queued work is retained on restart. Interrupted running work is marked failed and its inbox paused; it is never automatically replayed. Removing/settling a recipient cancels its pending deliveries. Changing the project folder cancels pending requests. `@all` membership is fixed when sending, so new agents never receive older broadcasts.

There are at most 100 recipients per room message and 50 pending deliveries per agent. A full inbox rejects the whole submission without partially sending to other agents. Retrying a lost HTTP response with the same request ID and payload returns the original request rather than duplicating work.

## Local API

- `GET /api/workspaces/:id/project-chat?before=messageId`: latest 30 requests, recipients, delivery status, saved replies, current streams, eligible agents, and a cursor for older requests.
- `POST /api/workspaces/:id/project-chat`: `{requestId, text, recipients, bindings}`. Explicit mentions override the fallback recipient selection. `bindings` contains `{handle, boxId}` pairs for picker-selected identities. The daemon resolves and validates recipients in the specified workspace.
- `POST /api/workspaces/:id/project-chat/cancel`: cancel all pending room deliveries and downstream handoffs, stop their participating agents, and pause participating inboxes. Completed history is retained.

`project.chat.updated`, `agent.delivery`, and `agent.inbox` refresh saved history and statuses. `chat.stream` includes the originating delivery ID so private turns or unrelated work cannot appear as a room reply. Replies are copied into the durable room log when emitted; deleting a session does not remove them. Room requests and replies are removed when their project is deleted.
