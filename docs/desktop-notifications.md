# Desktop agent notifications

Open **General settings → Notifications** from the project toolbar or main dashboard and choose **Enable desktop notifications**. Allow notifications in the browser's prompt. Choose which alerts you want: approval requests, agent questions, and finished tasks. Turn them off from the same panel. Preferences are saved for this browser and origin and synchronize across its tabs; opening the app never requests permission automatically.

Alerts cover every project while Canvyard is in the background, including app-managed and native child sessions. Clicking an alert focuses the app, opens the source project, selects the agent card, and opens its chat. If the project or box was removed or settled, the app explains that it is no longer available. Notifications never approve a request or send an answer on your behalf.

Approval and question alerts follow supported native in-app requests. Completion alerts follow successful CLI turns and native child completion transitions. Stop, failure, repeated idle statuses, and recovered status snapshots do not produce success alerts. A parent finishing a turn does not imply all its background children have finished; children have their own completion events.

## Delivery and privacy

Keep at least one Canvyard tab open and connected to the daemon. This implementation uses the browser's desktop Notifications API; it does not install a background push service or deliver alerts after every tab closes. Browser/OS permission, Focus/Do Not Disturb, battery saving, tab suspension, and embedded-browser support can affect delivery. Localhost is supported; remote installations require HTTPS. If notifications are denied, enable them in this site's browser settings, then return to the app. A browser without support displays an explanatory disabled control.

The focused Canvyard page suppresses desktop alerts. Tabs coordinate foreground state using a short-lived focus lease, and deduplicate event IDs through a bounded local ledger protected by Web Locks when available. Without Web Locks or local storage, native notification tags and in-memory deduplication provide a fallback; cross-tab suppression is best effort. Preferences and IDs are local to the browser. Closed-app and disconnected-period events are not replayed as a backlog when reconnecting.

Alerts contain agent/project labels and a generic reason. Question bodies, requested commands, file diffs, answers, tool output, and environment values are not copied into notification text. The local deduplication ledger stores event IDs and timestamps only, for up to one day and at most 512 entries. Prompt resolution/cancellation, project deletion, settlement, disabling notifications, and returning to the app close outstanding relevant notifications. Browser/system notification history is controlled by the operating system.

## Implementation and verification

The app has one notification subscription outside the project canvas, so dashboard navigation and project switching do not interrupt delivery. `agent.prompt.updated` provides permission/question events. A separate `agent.task.completed` event carries only an opaque completion ID, source workspace/box/session, agent title, and completion time. Successful owned turns emit once per request; native child completion emits once per running/queued-to-completed transition. Task status snapshots are not notification triggers.

Tests cover opt-in/category/permission/foreground policy, all alert kinds and child click targets, private-content exclusion, duplicate events across tabs/reloads, cancelled/expired/queued requests, deletion, shutdown, blocked storage, and unsupported notification/lock APIs. Daemon tests cover root and child success, repeated statuses, stop/failure, dismissed boxes, and resumed native children. Browser checks verified toolbar/dashboard settings, category persistence after reload, and no console warnings/errors. Notification delivery and click callbacks use injected native-API fixtures in tests; physical OS banners and permission prompts were not exercised.

API references: [Using desktop notifications](https://developer.mozilla.org/en-US/docs/Web/API/Notifications_API/Using_the_Notifications_API) and [Web Locks](https://developer.mozilla.org/en-US/docs/Web/API/Web_Locks_API).
