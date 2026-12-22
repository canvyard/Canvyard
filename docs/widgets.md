# Widget preview and approval

Ask an agent to prepare a widget, for example: “Create an interactive task plannerner widget for today.” All local CLI providers receive the widget instructions automatically on every turn.

1. After a successful turn, a live preview opens above the canvas. Try its controls and inspect its layout.
2. Choose **Back to agent** to discuss changes. The pending preview remains accessible through the canvas review button and the source agent's review badge.
3. Choose **Approve & add to canvas** to publish a separate Widget Box beside the source agent. The original agent card and chat remain available.
4. Click the widget card, or focus it and press Enter/Space, to open the live view.

To revise an existing widget, ask an agent to update it by name. Agents receive a catalog of published widgets and their current revisions. The agent targets the existing widget and opens an **Update preview**. Choose **Approve & update widget** to apply it to the same widget; no extra card is created. The original conversation remains available. The default dialog uses 90% of the viewport and includes a fullscreen toggle.

**Discard preview** dismisses an unapproved proposal without removing already published widgets. Closing a preview leaves it pending. Pending and published artifacts survive browser reloads and daemon restarts.

## Optional rendering checks

Agents save their complete proposal in the project before optional browser checks. If a browser executable/module is unavailable or a browser-check permission is rejected, rendering remains unverified: the agent submits the saved artifact for live review instead of retrying drivers, installing tools, or disabling sandbox protections. Project-local commands use an explicit working directory because some CLI tools start in a scratch directory.

Antigravity can end its native prompt when a browser permission is denied. Canvyard allows one completion-only continuation within the same application turn and native session when a blocked browser check left fresh widget source/proposal files without a submission. It tells the agent to use those existing files and file-edit tools, skip further shell/network operations, and submit with the original turn's request ID. The final reply identifies rendering as unverified. Preview staging still precedes completion and user approval remains required.

This fallback does not run after Stop, quota/connection failures, ordinary permission denials, stale files, or an already emitted submission. A required data/logic assertion failure is not classified as an unavailable browser. If the single continuation still cannot submit, the task needs attention rather than reporting success.

## Updating an existing widget

Update proposals add `targetWidgetId` and `baseRevision` to the same turn-scoped protocol:

````text
```agentcanvas-widget
{"requestId":"CURRENT_TURN_REQUEST_ID","targetWidgetId":"EXISTING_WIDGET_ID","baseRevision":1,"title":"Updated tasks","icon":"✅","html":"<main><h1>Updated tasks</h1><input id=\"notes\"></main>"}
```
````

Agents receive a metadata-only catalog with widget IDs, titles, icons, and revisions, plus a read-only local API URL for the latest source. Saved state is not inserted into their prompt. Any active agent in the same project can propose an update; the user must approve it. A target must be a published widget with its original card still on the project canvas.

The preview is separate from the live widget and starts with a temporary copy of its saved UI state. Trying controls, returning to the agent, discarding the preview, or closing it does not change the published widget or its saved values. Backend actions remain disabled in previews. Pending updates survive reload and daemon restart.

**Approve & update widget** replaces the HTML, title/icon, and any explicitly changed scripts on the original artifact, incrementing its revision. It preserves the widget ID, canvas card and geometry, dashboard pin and geometry, cover bytes, fetched data, UI state/revision, original publication time, and action-request receipts. Saved-state edits made while reviewing are kept; approval never copies preview state over live state. Repeating approval returns the existing updated widget without another revision or card.

For update proposals, omitted `actions`, `fetcherScript`, and `refreshIntervalSeconds` preserve their current values. Include `actions: []` to remove backend actions or `fetcherScript: null` to remove a fetcher. A supplied interval requires an effective fetcher. Unchanged schedules and manual pauses are retained. Changed fetchers keep the last successful JSON and existing pause choice; newly added fetchers start automatically. Changed action scripts retain a manual pause within the same project. An approved update can bind scripts to a changed project, while unchanged HTML-only updates do not silently resume valid paused grants. `sampleData` supplies preview data and never replaces an existing widget’s live JSON.

Approval rejects outdated base revisions, removed targets, foreign-project targets, missing proposing agents, and superseded/discarded previews. If two agents propose edits to revision 1, approving one creates revision 2 and rejects the other until it is regenerated from revision 2. Approval waits for an active fetch/action to finish, or for the user to pause it. Queued old fetchers cannot execute after a code swap. Old iframe instances cannot start a new action against the newly approved revision, while receipts for previous requests remain recoverable.

Open inline, expanded, and dashboard views load the approved code when its revision changes. Their saved state store stays attached to the original widget. Routine refreshes and state updates keep the iframe mounted. Keep stable `id` / `data-widget-key` values and `window.widgetState` keys when editing a widget so its new code can read the existing saved values. Changing a control’s identity or an application model’s schema requires the agent to handle compatibility; arbitrary model migrations cannot be inferred. Retired state keys are kept rather than silently deleted.

Migration 019 adds artifact revisions, update-target/base-revision fields, and applied-update receipts. Update proposals are retired after application; only the original published widget appears on the canvas and dashboard. Delayed canvas autosaves preserve current geometry while retaining the approved title/icon.

## Cover images

Open a published widget from either its project canvas or dashboard and choose **Add cover** in the expanded view. Select a PNG, JPEG, or WebP file up to 5 MiB and 20 million pixels. **Change cover** replaces it; **Remove** restores the original appearance. A failed selection or upload keeps the previous cover.

The same cover appears behind the title/icon on compact project cards and as a cropped banner above live content on enlarged project boxes and dashboard widgets. Cropping is centered and adjusts to the box dimensions; the original emoji icon remains visible. Cover updates do not replace the live iframe, move or resize boxes, reset widget state, change pins, or create refresh jobs.

The browser prepares a static PNG locally, resizing to at most 1200 pixels on either edge and reducing it further if needed to fit 2 MiB. Source filenames and metadata are not saved. SVG and other formats are unsupported. The daemon validates PNG chunks/checksums, dimensions, and bounded decompression, and strips ancillary metadata before saving. One cover is stored per widget in the local database, with a content-derived version shared by both views. Covers survive reloads, daemon restarts, unpinning/repinning, and source-card deletion/undo. Removing a cover deletes only its image; deleting its workspace cascades its stored bytes.

## Live inline previews

Select a widget card and drag a resize handle. At **480 × 320 canvas units** or larger, it switches automatically to interactive content inside the box. Both dimensions must meet the threshold; canvas zoom does not change the mode. Shrinking either dimension below the threshold restores the compact card.

Use the header to select or drag a live widget, and its corners to resize it. Inputs, filters, links, and buttons work directly in the content area with the Select tool. Switch to another canvas tool to draw, erase, or pan over the box. **Expand** in the header still opens the 90% viewport/fullscreen view. Compact cards still open that view when clicked or activated with Enter/Space.

Use **Collapse to icon** in either card header to hide the widget behind its emoji icon. Drag the icon to move it; double-click it or press Enter/Space to restore the previous card dimensions and live preview. The icon and remembered size persist across reloads and support undo/redo. Widget data, saved UI state, refresh schedules and dashboard pins stay attached to the same widget. While editing is locked, opening the icon shows the expanded viewer without changing canvas geometry.

Expanded widget cards have a minimum size of 240 × 150 canvas units. Invalid dimensions from older records recover to a usable card, and new canvas writes enforce valid dimensions; only an explicitly collapsed card uses the 56 × 56 icon size.

Inline previews use the same sandbox and original-project data as the expanded view. They include refresh and pause/resume controls and subscribe to the existing daemon job; resizing or opening another view does not start another fetch schedule. Resizing within live mode, moving the box, and incoming data preserve the mounted iframe. Saved dimensions restore live mode after reload, and persistent UI state is shared with the expanded and dashboard views.

### One shared refresh control

For widgets with a `fetcherScript`, Canvyard owns **Refresh now**, the last-success timestamp, loading/errors, and automatic refresh Pause/Resume. Refresh runs the approved fetcher once, persists its JSON, and sends the same data to all open project and dashboard views through `window.widgetData` / `widgetdata`. Manual refresh also works while the automatic schedule is paused; it leaves the schedule paused. A failure retains the shared last successful data and timestamp.

Agents must not add another refresh button, timer, updated timestamp or refresh-only backend action. An explicit request for a Refresh button is fulfilled by the native control. Existing generated refresh buttons are suppressed in fetched-data widgets, including controls identified by `data-widget-refresh`, conventional refresh IDs, or the exact labels Refresh, Refresh now, Refresh data, Refresh weather and Refreshing. Their DOM nodes remain so legacy setup code keeps working. Dynamically rendered replacements are also suppressed. Other controls and widgets without a fetcher are unaffected. Preview refresh becomes available after approval.

## Persistent widget state

Published widgets automatically save text inputs, textareas, selected options, checkbox/radio values, editable text, and button pressed/expanded/disabled attributes. Plain-text button labels are also saved. Give controls stable `id` or `data-widget-key` values; otherwise their DOM position is used as a fallback. Controls inside `data-widget-persist="off"`, plus password, file, and hidden inputs, are excluded. Restored form values trigger input/change events when changed, so ordinary filter handlers can update the display.

State belongs to the widget artifact, so shrinking, reopening, switching between inline/expanded/dashboard views, reloading the app, and restarting the daemon retain the saved values. Multiple open views synchronize without reloading their iframes. Different controls merge independently; concurrent changes to the same key use the last daemon write. Fetch refreshes keep separate data and do not clear saved UI state. Removing and undoing a widget card also preserves it. A newly approved widget starts with its own empty state.

For custom counters, filters, toggles, and application models, read `window.widgetState`, merge JSON keys with `window.setWidgetState(patch)`, and render the initial state plus future `widgetstate` events. Use `data-widget-persist="off"` around controls driven by that model so automatic DOM restoration does not compete with your renderer:

```html
<main data-widget-persist="off">
  <button id="complete">Complete a task</button>
  <p id="count"></p>
</main>
<script>
  function renderState(state) {
    document.getElementById('count').textContent =
      (state.completed ?? 0) + ' completed';
  }
  renderState(window.widgetState);
  addEventListener('widgetstate', event => renderState(event.detail));
  document.getElementById('complete').onclick = () =>
    window.setWidgetState({ completed: (window.widgetState.completed ?? 0) + 1 });
</script>
```

Agent instructions include this API. Existing widgets get automatic control restoration, but arbitrary JavaScript closures, DOM outside supported controls, canvas drawings, and framework state cannot be reconstructed automatically. Custom behavior must use the state API; do not keep the only copy of a counter in a closure. Pending previews use temporary state and do not save preview edits into the published artifact.

State is JSON, limited to 64 KiB and 256 keys per widget, including automatic controls. It is stored locally in the daemon database with a browser cache and an outbox for edits awaiting save. The outbox survives an app reload and retries after a connection failure. Save errors appear beneath the widget content. Browser storage must be available to retain edits across a reload before the daemon acknowledges them. This storage is for UI preferences and notes, not credentials.

## Named dashboards

The home page (`/`, also available at `/dashboard`) shows named dashboards collecting live widgets from any project. Use **New dashboard** to create a board, **Switch dashboard** to choose one, and the pencil button to rename it. Names can contain 1–80 characters after trimming spaces. Project canvases remain at `/w/:slug`; their top bar includes a **Dashboard** button. Existing pins and their saved geometry move into **Default** automatically on upgrade.

Choose **Widget gallery** to browse the current dashboard's widgets one at a time in a fullscreen view. The gallery follows **Filter by project**. **Previous** and **Next** cycle through the widgets, wrapping at either end; the counter shows your position. **Left Arrow** and **Right Arrow** also switch widgets when the gallery surface or its navigation buttons have focus. The gallery takes focus when opened so these shortcuts work immediately. Keys inside widget content, settings, and menus retain their normal behavior; modified arrow keys are left alone. Gallery views expand the widget's outer layout containers to the available width, overriding fixed or maximum widths while preserving padding. Each widget stays interactive and scrollable, with the same saved state, live data, refresh, and action controls as its other views. Other views keep the widget's original layout. Close the gallery with its close button or Escape while focus is outside the widget content. The gallery is available while dashboard editing is locked and is disabled when there are no widgets to show.

Use the trash button beside the dashboard switcher to delete the selected dashboard, then confirm **Delete dashboard**. This removes its pins and saved layouts while keeping the widgets, their data and saved state, refresh jobs, project cards, and pins on other dashboards. The app returns to Default, including in other open windows viewing the deleted board. Default remains available as the home dashboard and cannot be deleted. Deletion is disabled while dashboard editing is locked.

Open a published widget from its project canvas and choose **Pin to…** in the expanded view. Check one or more dashboards in the picker. Each selected dashboard shows a live box with its title, icon, interactive content, source project, and refresh controls. The same widget can appear on multiple dashboards with an independent position and size on each. New pins start at 480 × 420 in the first free slot on their selected board.

Each dashboard tile also has **Collapse to icon** in its header. Double-click the icon or press Enter/Space to restore its previous dimensions. Icons can be moved with the pointer or arrow keys; arranging icons preserves the expanded size. The collapsed state is saved per dashboard and follows layout synchronization, reload recovery and save retries. Other dashboards and the source project card keep their own display state, and widget data, notes, pins and refresh schedules are preserved. Locked dashboards allow opening an icon in the viewer while keeping its placement unchanged. Mobile layouts retain the saved desktop size when restoring a widget.

Drag a box's header to move it and its bottom-right corner to resize it. Movement and resizing snap to eight pixels. Focus either handle and use arrow keys for 24-pixel steps, or Shift+arrow for eight-pixel steps; Escape cancels an active drag. Widgets remain interactive inline at every dashboard size, and moving/resizing leaves their iframes mounted. The canvas scrolls in both directions and scrolls near its edges during dragging. Sizes range from 320 × 320 to 1920 × 1600; positions stay within 20,000 pixels of the top-left origin.

**Arrange all** packs every widget pinned to the current dashboard into rows without overlap using the current viewport width, preserving heights and fitting overly wide boxes. Free placement allows overlap. Filtering by project hides other projects without changing their saved coordinates; **All projects** restores the complete board. Smaller viewports retain saved geometry and allow scrolling; use Arrange all to fit the board explicitly.

Use the **Expand** icon in a box's header for the same 90% viewport live view, with fullscreen, refresh, and pause/resume controls. **Open project** returns to the widget's source canvas. Notes, filters, and supported button/model state stay synchronized between inline and expanded views. The dashboard references the original artifact, data, state, and refresh job; it does not duplicate widgets or use another project's environment.

Positions and dimensions save automatically on drop or keyboard adjustment, independently of project-canvas geometry. The footer shows saving/saved status or a retry action on failure. Saves are serialized per dashboard/widget pair so rapid changes retain the newest placement. Browser cache keys and layout events include the dashboard ID, keeping pending and remote changes scoped to the correct board. Legacy pending browser placements migrate only into Default. A browser outbox retains pending placements across reloads and retries when the dashboard mounts or reconnects; acknowledged layouts live in the daemon database and survive daemon restarts. Other connected dashboards receive layout revisions, and stale responses cannot roll back a newer placement.

Open **Pin to…** on a dashboard box or in its expanded view and uncheck a dashboard to remove that placement. Pins on other dashboards stay intact. Unpinning leaves the original widget, saved geometry for that board, state, and refresh schedule intact; repinning restores its geometry. Pins survive browser reloads and daemon restarts. Deleting the source widget card hides its pin; undoing that deletion restores its saved placement. Settling the source agent preserves published widgets and their pins.

## Automatic refresh

Ask for a data-backed widget and a refresh interval, for example: “Create a task widget that fetches my task list every five minutes using TASKS_URL and TASKS_TOKEN from the project .env.” Add those variables through the top-bar **.env** editor.

The agent can include a Node.js fetch script, a refresh interval, and sample JSON data. The preview uses the sample data; it does not execute the script. Expand **Background fetch script** to review the code. **Approve & add to canvas** also approves the script and starts an immediate fetch followed by scheduled runs. The default interval is five minutes; supported intervals are 30 seconds to 24 hours.

The expanded live view shows the last update, interval, and errors, plus **Refresh now** and **Pause/Resume** controls. Pause cancels an active run. Manual refresh also works while automatic refresh is paused. Fetch failures keep the last successful data visible and retry at the next interval. Live data updates preserve notes, filters, and other in-memory UI state while the view stays open.

Jobs belong to the daemon, so they continue with the browser closed and resume their saved schedules after a daemon restart. They require the daemon and computer to be running. Missed intervals are not replayed. Removing a widget card stops its refreshes. Changing the workspace's project folder cancels and pauses its fetchers; approve a new preview to use credentials from the new project.

## Backend actions

Ask an agent for a widget that performs an operation, for example: “Build a task widget with a Complete button that updates my task service using TASKS_URL and TASKS_TOKEN from the project .env.” The agent receives the action protocol automatically; the original agent session remains available for conversation.

A proposal can include up to 16 named `actions`, each with a `name`, `title`, `description`, and Node.js ESM `script`. Names must be unique, start with a letter, and contain only letters, digits, underscores, or hyphens (64 characters maximum). Titles are limited to 120 characters, descriptions to 1,000, each script to 100,000, and all action scripts together to 500,000.

The preview shows every action’s description and expandable source code. **Approve & add to canvas** authorizes those scripts to run without another agent turn or per-use prompt. Actions cannot execute in a pending preview. Action scripts change only through another approved preview. An in-place update retains the existing widget and its receipts; a proposal without a target creates a separate widget.

In the published widget, call the Promise API from a button or another explicit user interaction:

```html
<main data-widget-persist="off">
  <button id="complete">Complete task</button>
  <p id="status" role="status"></p>
</main>
<script>
  const button = document.getElementById('complete');
  const status = document.getElementById('status');
  button.onclick = async () => {
    button.disabled = true;
    // Save the identity before sending so a reload can recover this operation.
    const requestId = window.widgetState.taskRequestId ?? crypto.randomUUID();
    window.setWidgetState({ taskRequestId: requestId });
    try {
      const result = await window.runWidgetAction('complete_task', { id: 'task-123' }, { requestId });
      status.textContent = result.completed ? 'Task completed' : 'Task unchanged';
    } catch (error) {
      status.textContent = error.message;
    } finally {
      button.disabled = false;
    }
  };
</script>
```

The corresponding action in the proposal’s JSON:

```json
{
  "actions": [{
    "name": "complete_task",
    "title": "Complete task",
    "description": "Marks the selected task complete in the configured task service.",
    "script": "const { input, requestId } = globalThis.widgetAction; if (typeof input?.id !== 'string' || !/^[a-zA-Z0-9-]+$/.test(input.id)) throw new Error('Invalid task ID'); const url = new URL(encodeURIComponent(input.id), process.env.TASKS_URL.replace(/\\/?$/, '/')); const response = await fetch(url, { method: 'PATCH', headers: { Authorization: 'Bearer ' + process.env.TASKS_TOKEN, 'Content-Type': 'application/json', 'Idempotency-Key': requestId }, body: JSON.stringify({ completed: true }) }); if (!response.ok) throw new Error('Task update failed'); console.log(JSON.stringify({ completed: true }));"
  }]
}
```

`window.runWidgetAction(name, input, { requestId })` resolves with the action’s JSON result, or rejects with an error carrying `requestId`. If omitted, input defaults to `null` and the bridge generates a request ID. Input is limited to 64 KiB of UTF-8 JSON. Scripts receive only `{ input, requestId }` through `globalThis.widgetAction`; the host selects the widget and project, and the request never supplies executable code. Validate input, resource IDs, and allowed values before writes. Keep service endpoints in trusted project configuration; do not accept arbitrary target URLs, code, or credentials from the widget or fetched data.

Scripts run locally in the project directory captured at approval, with fresh project `.env` values, Node built-ins and `fetch`, a 30-second timeout, and a 1 MB JSON stdout limit. Third-party packages are not configured. Unrelated daemon credentials and Node startup overrides are not inherited. Stderr and raw exceptions are not forwarded. Output containing a literal credential value is rejected; this is an accidental-echo guard, not a sandbox or information-flow guarantee. Return only intended display data. Scripts have the user’s filesystem and network permissions, just like approved fetchers. Ordinary code and service API calls do not use model tokens unless the script explicitly calls a model.

Action results are separate from `window.widgetData` and saved UI state. Use `window.setWidgetState` for result fields that must remain visible after reopening. The same bridge works in project inline, expanded, and dashboard views; it always uses the source project’s approved script and credentials. It does not expose host storage, `.env`, or unrestricted host APIs to the iframe.

**Pause actions** in the expanded view prevents new executions and stops running scripts. **Enable actions** restores the original grant. Removing the source widget card stops its active actions and prevents new ones; restoring the card permits new requests. Changing the project folder revokes the grant, including if you later switch back; create and approve a new preview to use that project. The daemon must be running to execute an action. Actions are never scheduled or automatically retried.

### Duplicate requests and interrupted operations

Each widget stores a durable receipt per request ID. A repeated ID with the same action and JSON input returns the same result or running operation without another execution, even after restart. Input object key order is ignored. Reusing an ID with different input or an action name is rejected. There is one active action per widget and at most three across the daemon. Separate widgets have separate request IDs and do not deduplicate each other.

Use the same request ID as an external service’s idempotency key when supported. This bridge prevents replay of the same local request; it cannot guarantee exactly-once behavior in an arbitrary external service or across new request IDs.

`await window.getWidgetActionResult(requestId)` returns `{ requestId, name, status, data, error }`. Status is `running`, `succeeded`, `failed`, or `unknown`. A lost response can be recovered with this lookup or by repeating the original call with the **same ID and input**. The bridge waits up to 45 seconds for a response and does not retry automatically. Save request IDs before sending when recovery after reload matters.

On daemon restart, unfinished receipts become `unknown` and are never replayed. Pausing, deleting a card, changing its project, or shutting down during execution also leaves an unknown outcome. A failed/timed-out script may already have changed the external service before failing or returning invalid output. Check that service before explicitly starting a new operation with a new request ID. Cancellation does not roll back external changes.

Action scripts and invocation inputs/results stay out of dashboard, canvas, and WebSocket summaries. Receipts store an input hash rather than input contents, and are retrieved only through the originating widget’s workspace-scoped API. Migration 018 adds action definitions, grants, project bindings, and the `widget_action_runs` receipt table.

## Agent protocol

The CLI-independent output protocol uses a standalone fenced block. `requestId` must match the value supplied in the current turn's widget instructions:

````text
```agentcanvas-widget
{"requestId":"CURRENT_TURN_REQUEST_ID","title":"Today’s tasks","icon":"📚","html":"<main><h1>Today’s tasks</h1><p>09:00 — Review roadmap</p><button onclick=\"this.textContent='Complete'\">Mark complete</button></main>"}
```
````

The daemon accepts one widget per reply, with a title up to 120 characters, an icon up to 32 characters, and HTML up to 500,000 characters. These blocks are hidden from visible chat and streams. A proposal is staged only after the turn succeeds; failed and stopped runs do not stage it. A newer proposal from the same agent supersedes its older unapproved preview. Published code remains unchanged until approval. A proposal without a target creates another widget; a targeted proposal updates the existing artifact in place.

For automatic refresh, include these additional fields in that JSON object:

```json
{
  "fetcherScript": "const response = await fetch(process.env.TASKS_URL, {headers: {Authorization: 'Bearer ' + process.env.TASKS_TOKEN}}); if (!response.ok) throw new Error('Task list request failed'); console.log(JSON.stringify(await response.json()));",
  "refreshIntervalSeconds": 300,
  "sampleData": { "tasks": [{ "title": "Review roadmap" }] }
}
```

The fetcher is JavaScript ESM source, at most 100,000 characters. It runs with the application's Node executable, built-in modules, and global `fetch`; third-party package imports are not configured. Its working directory is the project folder captured at approval. Print exactly one JSON value to stdout, up to 1 MB. Each run has a 30-second timeout, and the daemon permits three simultaneous fetchers, with no overlapping runs for one widget.

Render the supplied JSON using `window.widgetData` for the first frame and the `widgetdata` event for future updates:

```html
<main><h1>Tasks</h1><p id="tasks"></p></main>
<script>
  function render(data) {
    document.getElementById('tasks').textContent =
      (data?.tasks ?? []).map(task => task.title).join(', ');
  }
  render(window.widgetData);
  addEventListener('widgetdata', event => render(event.detail));
</script>
```

Use `textContent` for untrusted strings from APIs. The app escapes JSON before embedding initial data and only accepts live-data messages from the iframe's parent. Updates do not reload the iframe.

Approval is a UI action, separate from the agent output protocol. It atomically persists the publication and the canvas shape. Repeated approval of the same proposal returns the existing shape. Superseded, discarded, missing-source, and cross-workspace approvals are rejected. Deleting a published card does not cause it to reappear on reload or approval retry. Settling the source agent preserves its published widgets.

## Rendering and data

Widgets run in a sandboxed iframe with inline scripts and styles enabled. The iframe has no same-origin access to the app, and its content security policy blocks network requests, external scripts/styles/fonts, nested frames, and form submissions. Images must use data URLs. Popup links are supported. The state bridge exposes only this widget's UI state; host APIs, app storage, and project environment values remain inaccessible.

Approved fetch scripts receive the current project `.env` on every run, parsed using Node's dotenv syntax without shell evaluation. Their environment includes basic OS paths/locale and the project variables; unrelated daemon credentials are not inherited. `NODE_OPTIONS` and `NODE_PATH` are excluded from process startup. Fetchers run locally with the user's filesystem and network permissions, so script approval is distinct from merely previewing HTML.

Return only intended display data, never credentials. Script stderr is drained without being retained or forwarded, and errors shown by the app use fixed messages. Output containing a literal value from a credential-named variable (such as TOKEN, PASSWORD, SECRET, or API_KEY) is rejected. This is a guard against accidental echoes, not a sandbox for fetch scripts or a general information-flow guarantee. The renderer never receives the environment object.

## API and storage

- `POST /api/workspaces/:id/widgets/:widgetId/actions`: accepts `{ "name": "complete_task", "input": { "id": "task-123" }, "requestId": "unique-operation-id" }`; executes/coalesces an approved action and returns its receipt.
- `GET /api/workspaces/:id/widgets/:widgetId/actions/:requestId`: returns a workspace-scoped invocation receipt without re-executing.
- `PATCH /api/workspaces/:id/widgets/:widgetId/actions`: accepts `{ "enabled": false }` or `{ "enabled": true }` to pause/enable approved actions.
- `GET /api/workspaces/:id/widgets`: summaries plus existing published canvas records, for workspace load and reconnect.
- `GET /api/dashboards`: named dashboards as `{ "dashboards": [{ "id": "default", "name": "Default", "createdAt": 0 }] }`.
- `POST /api/dashboards`: accepts `{ "name": "Financials" }`; returns `{ "dashboard": {...} }` with status 201.
- `PATCH /api/dashboards/:dashboardId`: accepts `{ "name": "Family finances" }` and renames a dashboard.
- `DELETE /api/dashboards/:dashboardId`: deletes the dashboard and its placements and returns 204. Widgets remain in their projects; their aggregate pin status is recomputed from other boards. Default returns 409 and a missing dashboard returns 404. `dashboard.deleted` broadcasts the removed ID so clients discard pending layout saves and return to Default.
- `GET /api/dashboard/widgets?dashboardId=ID`: pinned published-widget summaries with dashboard ID, source project ID, name, slug, and the board-specific layout/revision; excludes HTML, fetch scripts, and fetched JSON. Omitting the dashboard ID selects Default.
- `GET /api/workspaces/:id/widgets/:widgetId/dashboards`: active membership as `{ "dashboardIds": [...] }`.
- `PATCH /api/workspaces/:id/widgets/:widgetId/pin`: accepts `{ "pinned": true, "dashboardId": "ID" }` or `{ "pinned": false, "dashboardId": "ID" }`; returns `{ "widget": {...}, "dashboardIds": [...] }`. Omitting `dashboardId` selects Default. Pinning requires a published widget with its original canvas card present. The summary’s `pinnedAt` indicates whether the widget is pinned to any dashboard.
- `PUT /api/workspaces/:id/widgets/:widgetId/dashboard-layout`: accepts `{ "dashboardId": "ID", "layout": { "x": 0, "y": 0, "w": 480, "h": 420 } }` (omitting `dashboardId` selects Default); returns `{ "layout": {...}, "revision": 1 }`. Requires a published widget pinned to that dashboard with its original card present. Repeated identical placements preserve the revision.
- `GET /api/workspaces/:id/widgets/:widgetId`: artifact and current status.
- `PUT /api/workspaces/:id/widgets/:widgetId/cover`: accepts `{ "pngBase64": "..." }` from the cover picker, containing a normalized PNG up to 2 MiB and 1200 × 1200. Requires a published widget; returns its updated summary with `cover: { "version": "...", "width": 1200, "height": 600 }`.
- `GET /api/workspaces/:id/widgets/:widgetId/cover?v=VERSION`: returns the scoped PNG bytes with no-store, nosniff, and a restrictive document policy. Missing, removed, foreign-workspace, and outdated versions return 404.
- `DELETE /api/workspaces/:id/widgets/:widgetId/cover`: removes the cover and returns the summary with `cover: null`; repeated removal is safe.
- `GET /api/workspaces/:id/widgets/:widgetId/state`: `{ "values": {...}, "revision": 0 }`, with `Cache-Control: no-store`.
- `PATCH /api/workspaces/:id/widgets/:widgetId/state`: accepts `{ "patch": {...} }`, transactionally merges JSON keys for a published widget, and returns the new state/revision. Custom keys use the `custom:` prefix; automatic controls use `control:`. Other workspace IDs cannot read or modify the state.
- `POST /api/workspaces/:id/widgets/:widgetId/approve`: accepts `{ "schema": ... }` from the current canvas store and returns the published artifact and shape.
- `POST /api/workspaces/:id/widgets/:widgetId/dismiss`: dismisses a pending preview.
- `POST /api/workspaces/:id/widgets/:widgetId/refresh`: runs/coalesces an immediate refresh and returns its resulting summary.
- `PATCH /api/workspaces/:id/widgets/:widgetId/refresh`: accepts `{ "enabled": true }` or `{ "enabled": false }` to resume/pause automatic refresh.

Migration 008 adds the `widgets` table; migration 009 adds approved fetch scripts, project bindings, schedules, refresh status, and last successful JSON; migration 010 adds the pin timestamp; migration 011 adds separate UI state JSON and its revision; migration 012 adds dashboard layout JSON/revisions and positions existing pins; migration 013 adds cover metadata and a separate `widget_covers` table for PNG bytes. Widget/dashboard summaries and `widget.updated` events carry only cover version/dimensions; bytes load through the cover endpoint. Migration 024 adds `dashboards` and `dashboard_widgets`, copying legacy pins, timestamps, layouts, revisions, and remembered unpinned layouts into Default. Each dashboard/widget pair owns its pin and placement; the old widget pin timestamp remains an aggregate for summaries. Dashboard responses include dashboardId, layout and layoutRevision; `dashboard.layout.updated` broadcasts the dashboard ID, geometry and a revision. HTML, fetched data, UI state, and cover bytes stay out of canvas records. Cards contain only the widget ID, title, icon, and dimensions. Project inline mode derives from these dimensions without a canvas schema migration. `widget.updated` WebSocket events carry summaries and, on publication, the new canvas shape. `widget.state.updated` carries only workspace/widget IDs and the revision; clients fetch the state separately and reject stale responses. Neither state contents, scripts, nor fetched JSON are broadcast in summaries. The host accepts state patches only from the exact iframe window bound to that widget and validates their JSON shape and size. `dashboard.changed` notifies clients when widget cards are removed or restored. Live views share an artifact loader that fetches through REST when mounted, on refresh events, and after reconnect; stale responses are ignored and load failures retain an already rendered view. Temporary `.mjs` files contain code only and are removed after each run; environment values are passed to the subprocess without being written into those files.

## Verification

The test suite covers turn-scoped action parsing, hidden protocol blocks, renderer policy, user approval, stale and repeated approvals, discard, failure/stop handling, workspace isolation, daemon restart, source settlement/deletion, and widget placement through rotated groups.

An isolated browser check exercised the complete path using a simulated Codex subprocess through `LocalCliRuntime`: request → preview → interaction → approval → separate card → expansion → fullscreen → reload. Pointer and keyboard activation, dragging without expansion, pending-preview recovery, returning to the agent, and discard also passed. The sample widget confirmed that reading the host DOM was blocked. This check did not contact a model to generate the HTML.

Refresh integration tests use a real authenticated local HTTP endpoint and actual Node subprocesses. They cover fresh `.env` reads, limited inherited environment, automatic intervals, coalescing, concurrency, pause/resume, failure retention, timeout/output limits, credential echoes, project changes, deletion, restart recovery, and unavailable/linked environment files. A separate browser check observed a scheduled revision update while preserving a note and completion counter, manual refresh while paused, an authentication failure after editing `.env`, and successful recovery after correcting `.env`.

Dashboard integration tests cover cross-project aggregation, summary-only responses, ownership/publication validation, idempotent pinning, restart persistence, current project names, deletion/undo, source settlement, and original-project refresh bindings. An isolated browser check pinned widgets from two projects, filtered by project, expanded/refreshed a pinned widget without losing typed state, toggled fullscreen, reloaded, navigated back/forward, and unpinned without deleting the original widget. No console warnings or errors were observed.

An isolated browser check resized a compact card into a live inline view, typed notes and used its completion button, refreshed authenticated data without losing that state, moved the box by its header, and resized it again without resetting the iframe. The header's Expand button opened the dialog; closing it preserved inline state. Reload restored live mode and the latest data. Shrinking below the width threshold restored the compact card and its click-to-expand behavior. No console warnings or errors were observed.

State tests cover restart persistence, removal/undo, isolation, pending-preview rejection, JSON/size limits, exclusion from summaries, queued edits during in-flight saves, stale responses, browser outbox recovery, failed-save retries, script escaping, and parent-message validation. An isolated browser check preserved notes, a selected filter, a saved button label/pressed state, and an API-backed completion counter across inline/expanded views, shrinking, reload, and dashboard navigation. The counter continued incrementing after restoration; background refresh kept the saved state. A dummy password was excluded from restoration. No console warnings or errors were observed.

Dashboard layout tests cover geometry persistence through restart, repinning, and source deletion/undo; independence from project geometry and UI state; migration of existing pins; placement around resized widgets; ownership/publication/card validation; bounds and narrow-board packing; rapid save ordering; stale revisions; pending-browser recovery; and failed-save retry. An isolated two-project browser check exercised inline interaction, pointer dragging/resizing, reload with identical geometry and UI state, keyboard handles, Arrange all, project filtering, expansion, and refresh. No console warnings or errors were observed.

Cover tests cover shared metadata, binary response headers, restart persistence, atomic replacement, stale URLs, idempotent removal, source deletion/undo, workspace isolation, pending-preview rejection, corrupted/truncated/unsupported/oversized images, metadata stripping, decompression bounds, and cascading cleanup. Browser checks uploaded PNG and JPEG files, observed resized pixels, replaced a cover, rejected a disguised SVG while retaining the existing image, and removed the cover from both views. Compact and enlarged project boxes and live dashboard boxes rendered the shared cover; reload retained it, and notes, filter selection, and counter state stayed intact. No application console warnings or errors were observed. The first in-app upload completed despite an automation timeout; subsequent in-app uploads worked normally. Chrome's file-URL extension permission prevented automated file selection there, so upload verification used the in-app browser.

Backend-action integration tests exercise the sandbox Promise API through the host bridge, REST, real Node subprocesses, and an authenticated local HTTP service. They cover preview blocking, fresh environments, credential/error redaction, input and execution limits, exact-frame binding, cross-workspace isolation, immutable action selection, deduplication (including concurrent requests and restart), request-payload conflicts, pause/resume, project revocation, card deletion, shutdown/crash recovery, and independent/global concurrency limits.

An isolated browser check exercised action-source review, blocked preview execution, publication, an authenticated update from the expanded view, dashboard pinning, another update directly in the dashboard, pause/resume, state recovery after reload, and repeating a saved request ID without another external update. The synthetic service recorded exactly three distinct updates. No browser warnings or errors were observed during the completed flow. The initial preview encountered a missing dependency while concurrent workspace changes were installing it; reloading after installation resolved it. No model or real external account was used.

In-place-update browser verification used two open views of an isolated project and dashboard. A revision-1 widget saved a task ID and successful action receipt, was pinned and moved, then received a targeted preview. Temporary preview edits left the live view unchanged. Approval replaced the code/title in the already-open dashboard while retaining the same widget ID, saved input/result/request ID, state revision, pin, and geometry. Reload retained revision 2; reusing the original operation returned its receipt, with exactly one external test update recorded. No application warnings or errors were observed in the completed flow. No real model or external account was used.

Named-dashboard regression tests cover name validation, create/rename, Default migration with existing layout revisions and state, many-to-many pinning, independent layouts and browser caches, dashboard-scoped remote events, legacy pending-browser recovery, board-specific unpin/repin, foreign/missing IDs, and restart/source deletion/undo. An isolated browser check created and renamed boards, pinned one live widget to three boards, moved/resized it independently, removed only one placement, repinned it, and verified saved geometry after reload. No browser warnings or errors were observed.

Dashboard deletion tests verify preservation of widget artifacts, fetched data, refresh settings, saved UI state, project cards and other boards’ layouts; cleanup of active and remembered placements; restart persistence; Default protection after renaming; rejection of delayed pin/layout writes; and cancellation of pending browser saves without recreating removed cache entries.

An isolated deletion UI check verified the confirmation text, initial focus on Cancel, cancellation without removing the board, automatic return to Default after an API deletion, and removal from the switcher and pin picker. The generated widget and its Default pin remained unchanged, with no browser warnings or errors.
