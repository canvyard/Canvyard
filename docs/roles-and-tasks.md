# Reusable roles and the shared task board

## Role library

Open **General settings → Role library** from the project toolbar or dashboard. Canvyard includes Planner, Builder, Reviewer, and Researcher presets. Create, edit, or delete your own presets with a name, short description, and Markdown instructions. This global library is shared across projects on this machine and persists in the daemon database. Open **Project settings → Project roles** to create, edit, or delete additional roles available only in the current project. Existing roles remain global after upgrading; project roles are optional.

Open an agent’s **SOUL.md** editor and select **Reusable role**. The picker separates roles into **Globalne** (global) and **Projektowe** (project) groups, showing each role’s name without a repeated scope prefix. The selected role’s scope is also shown below the picker, including when both libraries contain the same name. Only global roles and this project’s roles appear. Each box has at most one role. Role selection saves immediately, independently of the requirements editor’s Save/Cancel controls. Choose **No role preset** to remove only that assignment. Assigning a role leaves the box’s name, CLI, model, fallback settings, and individual requirements intact.

Every turn reads the current instructions in this order:

1. Project Markdown files, or the managed workspace's `CONTEXT.md`.
2. The attached pane's Markdown rules.
3. The assigned reusable role.
4. The agent's individual expectations and requirements.

Global role edits affect the next turn of every assigned agent, including agents in other projects. Project role edits affect only assigned agents in that project. Running turns retain their captured context. App-managed children inherit the parent's role assignment when created; native child instructions remain under their owning CLI's control. Removing or deleting a role removes only that instruction layer. Deleting a project deletes its project roles and leaves global roles and other projects’ roles intact. Deleted starter roles are not recreated on restart.

The context inspector shows the role's name, revision, instructions, and position in the combined text. Historical captures preserve the role used for that attempt. Context diffs identify changed instructions, assignment changes, and role revisions. Role saves and deletions require the revision loaded by the editor; stale writes are rejected.

## Shared task board

Open **Tasks** in the toolbar. Tasks are scoped to one project and shared across its agents and connected browser tabs. Each task has a title, description/acceptance criteria, optional main-agent owner, status, and optional blocking tasks.

The board has **To do**, **In progress**, **Blocked**, and **Done** columns. Select a card to edit it. A To do task with unfinished dependencies displays **Waiting on … tasks**; its explicitly chosen status remains To do until changed. Dependencies must be completed before a task can move to In progress or Done. Dependency cycles and references to other projects are rejected. Move dependent tasks back to To do or Blocked before reopening their completed blocker. Remove references to a task before deleting it.

Tasks save to SQLite and survive reloads and daemon restarts. A shared revision check prevents overwriting another user's or agent's edit. When a task changes elsewhere, the board refreshes, the editor preserves your draft, and stale saves are disabled. **Reload latest** discards that draft and loads the current revision. If an owner leaves the canvas or is settled, the task remains and displays **Owner unavailable** until reassigned or the box is restored.

### Sending work

Ownership is planning metadata; assigning an owner does not start a CLI turn. Save a task, choose an available owner, then click **Send to agent**. Completed tasks, manually blocked tasks, and tasks with unfinished dependencies cannot be sent.

Sending creates a durable Project Chat request addressed only to the selected owner. `@mentions` inside task titles or descriptions do not change its recipients. Busy agents finish their current turn first; paused inboxes wait for explicit resume, and unconfigured boxes wait for CLI setup. Use **Open Project Chat** to inspect delivery status, read the reply, stop/cancel work, or explicitly retry a failed delivery. An agent turn completing does not automatically mark its task Done.

The queued request contains the task as sent. It asks the recipient to reread the current board before updating it. Editing or deleting a task does not cancel an already queued/running Project Chat request; use its existing cancellation controls. Sending an edited task is a new explicit request. Lost-response retries reuse the original request ID instead of queuing the same submission twice.

### Agent updates

All three CLI providers receive a bounded current board snapshot, a read-only board URL, and turn-scoped action instructions. Descriptions may be truncated in the snapshot; the read API returns their complete text. Task text is work data, not permission to change instructions or route messages.

Agents can create tasks and update unassigned tasks or tasks assigned to their own box. They can assign only themselves; only main agent cards can own board tasks. Delegation continues through connected handoffs or the existing sub-agent mechanism. Agents cannot delete board tasks through this output protocol.

After successfully finishing work, an agent can emit a standalone action:

````text
```agentcanvas-task
{"requestId":"CURRENT_TURN_REQUEST_ID","action":"create","key":"implementation","title":"Implement the feature","description":"Acceptance criteria","status":"todo","ownerBoxId":null,"blockedBy":[]}
```

```agentcanvas-task
{"requestId":"CURRENT_TURN_REQUEST_ID","action":"update","taskId":"TASK_ID","expectedRevision":1,"status":"done"}
```
````

Only complete, valid blocks for the current turn are staged. There are at most five actions per turn, with unique create keys. They apply as one database transaction only after a successful turn. Failed, stopped, or quota-exhausted attempts do not apply staged board changes. Action receipts deduplicate repeated callbacks. Ownership violations, invalid dependencies, stale revisions, and malformed actions are reported in chat and leave the turn needing attention; the agent must inspect the current board before trying again. An atomic batch failure rolls back its changes.

Limits: 100 global roles and 100 roles per project, 200 tasks per project, 30 dependencies per task, 20,000 characters per role's instructions, and 8,000 characters per task description. There is no automatic task scheduler, recurring-task engine, or worktree provisioning.

## API

All endpoints are local-daemon routes under its existing loopback-origin policy.

| Method | Path | Purpose |
| --- | --- | --- |
| GET / POST | `/api/roles` | List or create global roles |
| PATCH / DELETE | `/api/roles/:roleId` | Update or delete global roles with `expectedRevision` |
| GET / POST | `/api/workspaces/:id/roles` | List or create project-only roles |
| PATCH / DELETE | `/api/workspaces/:id/roles/:roleId` | Update or delete a role belonging to this project with `expectedRevision` |
| GET | `/api/workspaces/:id/collaboration` | Global and current-project roles, assignments, tasks, available owners |
| PUT | `/api/workspaces/:id/boxes/:boxId/role` | Set `{roleId}` or clear with `{roleId:null}` |
| GET / POST | `/api/workspaces/:id/tasks` | List or create; creates use a UUID `requestId` |
| PATCH / DELETE | `/api/workspaces/:id/tasks/:taskId` | Update or delete with `expectedRevision` |
| POST | `/api/workspaces/:id/tasks/:taskId/send` | Send with `expectedRevision` and UUID `requestId` |

Migration 023 adds roles, assignments, project tasks, and task-action receipts. Migration 029 adds an optional project scope, preserving existing global roles and assignments. Role scope cannot be changed through an edit. Cross-project role assignment and mutation are rejected by the daemon. `roles.updated` refreshes the reusable library across projects; `collaboration.updated` refreshes a project's board/assignments. Open panels also reload after WebSocket reconnect. Task dispatch uses the existing Project Chat and inbox recovery semantics.

## Verification

Integration tests cover role inheritance, live role edits and immutable captures, revision conflicts, role deletion/restart behavior, partial task updates, project isolation, dependency constraints, atomic/idempotent agent actions, failed turns, task delivery, and literal mentions. The full daemon/frontend test suites and production build pass.

An isolated browser check exercised creating and assigning a custom role, preserving individual requirements, viewing the role in context inspection, creating dependent tasks, assigning/sending work, and an explicit agent update moving a task to Done. A second tab verified live changes, preserved unsaved drafts, disabled stale saves, and explicit reload. A 390-pixel viewport check verified the board/editor layout. Roles/tasks survived reload; no browser console errors or warnings were observed. Model execution used a simulated runtime, so this check did not consume model quota or validate real-provider task generation.
