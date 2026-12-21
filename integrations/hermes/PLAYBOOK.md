# Canvyard chart and screenshot workflow

Use the connected Canvyard workspace when the user asks for a chart, dashboard,
or an image of an existing visualization. Resolve natural-language names yourself;
the user does not need to repeat tool names, IDs, or screenshot instructions.
Respect an explicitly requested alternative workflow and reply in the user's language.

## Create a chart

1. Call `canvyard_discover` to find the appropriate project, widgets and agents.
   Ask for clarification only when a material ambiguity remains after discovery.
2. Reuse an appropriate configured agent and read `canvyard_context`. Create a
   project or agent when needed, using an installed provider and a verified model.
   Project and agent creation are sequential: await `workspace.id`, then pass it
   as `projectId` to `canvyard_create_agent`. Its returned `record.id` belongs only
   to that project. If context lookup returns 404, compare your original request
   parameters with discovery before reporting a registry failure. Correct a known
   scope error with a new UUID; never duplicate an uncertain submission.
3. Use `canvyard_dispatch` with confirmed data, its source/as-of time, the requested
   chart and acceptance criteria. The agent must submit a real Canvyard widget;
   a local HTML filename alone is not completion. Share only necessary task context.
4. Keep the returned entry ID. Results return automatically to the originating
   conversation; `canvyard_request` reads complete results or progress. On a timeout,
   retry only with the same request UUID and unchanged payload.
5. Discover the resulting widget. When the user explicitly requested dashboard
   publication, call `canvyard_add_to_dashboard` with its current revision.
   Backend scripts and agent permissions require review and approval in Canvyard;
   explain what is awaiting approval and link to the appropriate project.
6. If the user also asked for an image, follow the capture workflow below.

Example: “Create a chart of quarterly sales, add it to the dashboard, and send me
an image.” Use confirmed input data; do not invent missing observations.

## Update an existing chart

Discover the current widget ID and revision. Ask the agent to submit an update with
`targetWidgetId` and `baseRevision`, preserving its identity, saved state, dashboard
placement and refresh behavior. Do not create a duplicate instead of an update.
Omitted `fetcherScript` and actions preserve existing scripts. After a revision
conflict, inspect the latest revision rather than overwrite unknown changes.

Example: “Show only the two most recent quarters and preserve automatic refresh.”

## Automatic refresh

A live chart needs a real data source and an approved fetcher. A static HTML chart
does not refresh itself. Reuse the user's existing integrations or sanitized feeds
without copying credentials or entire conversations into a widget. Distinguish the
source's observation time from the widget's refresh time. Preserve the last good
observation and its original date during a source outage. Follow deployment-specific
instructions from the user's own profile when present.

## Send a screenshot

1. Discover the widget by its project/title. Do not ask the user to supply IDs.
2. Call `canvyard_capture` with `projectId` and `widgetId`. The default width is
   900 px with content-fitted height (up to 4096 px). Optional `width` accepts
   320–1600 px, for example 700 for a smaller image.
3. `boxId` captures a canvas card, not the live chart. Omit the target only when the
   user asked for the whole project canvas.
4. Include the exact returned `discord_attachment` (`MEDIA:/absolute/file.png`) in
   the final reply to the requesting conversation. Never invent file paths, change
   recipients, or replace the attachment with a text-only local file link.
5. Do not recreate the chart, open a separate Hermes browser, install another
   screenshot tool, or substitute HTML for the actual PNG.

Examples: “Send the current chart” or “Send that widget at 700 px wide.” Report an
actual capture/delivery failure rather than claim that an image was sent.
