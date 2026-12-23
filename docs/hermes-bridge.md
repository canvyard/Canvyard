# Hermes / Discord bridge

The bundled `canvyard` Hermes plugin lets your existing Discord-connected Hermes discover projects, inspect agents and context, create projects and agent cards, send work, retrieve results, stop requests, and obtain real Canvyard screenshots. Agents can use Codex, Claude Code, Antigravity, or the optional Hermes ACP runtime. Canvyard also works independently without Hermes.

## Install

Keep Canvyard's web app and daemon running. From this checkout:

```sh
python3 scripts/install-hermes-bridge.py
hermes plugins validate "$HOME/.hermes/plugins/canvyard"
```

The installer copies the plugin and its `PLAYBOOK.md` into the profile selected by `HERMES_HOME` (default `~/.hermes`), enables it through Hermes's native plugin command, and grants `plugins.entries.canvyard.allow_gateway_injection`. It keeps changed previous plugin files as `.previous`. Current Hermes gateways load newly enabled plugins without a restart; an already-enabled plugin needs its code reloaded after an update. The installer does not restart Hermes or modify Discord credentials. If an older Hermes version requires a restart, finish current work before running `hermes gateway restart`.

The plugin has no extra Python dependencies. It uses Hermes's documented `hermes_cli.plugin_session.session_key()` accessor, so it currently requires Hermes's default `plugins.isolation: in_process`. In hosted isolation, dispatch refuses when it cannot obtain a trusted conversation route. It never accepts a model-supplied Discord channel or session key. Older Hermes releases without the documented plugin APIs need updating.

In a fresh Hermes conversation, ask in Discord:

> Discover my Canvyard projects and agents.
>
> In Website, ask Builder to implement a pricing page. Have Reviewer inspect the result afterwards, and send me a screenshot of the live widget.

The tools are registered in the `canvyard` toolset, enabled across platforms by default. If you have customized platform toolsets, enable `canvyard` for Discord using Hermes's tool configuration. Existing Hermes conversations may need `/new` to receive a newly added tool inventory.

## Persistent chart and image instructions

The plugin registers an always-on system-prompt section for new conversations, covering discovery by natural-language name, creating charts through an agent, updating existing widget IDs/revisions, real data/refresh requirements, approval boundaries, and actual PNG forwarding. The full workflow and examples live in `~/.hermes/plugins/canvyard/PLAYBOOK.md` (under the active profile when customized). The user need not repeat tool names, IDs or screenshot instructions.

Continuing Hermes sessions replay their stored prompt, so changing a file or reloading a plugin alone does not replace that prompt. After reloading updated plugin code, use the installed Hermes version's native command:

```sh
hermes sessions refresh-prompts --json
# Or target one existing session:
hermes sessions refresh-prompts --session SESSION_ID --json
```

It schedules a rebuild from current SOUL.md, plugin sections, skills and project context on the next turn. It preserves conversation history and session IDs, and incurs one prompt-cache miss per refreshed session. It does not send Discord messages. Older Hermes versions without this command need a fresh conversation. Keep any personal profile preferences as a small, separately managed section of SOUL.md; the generic installer does not overwrite that file.

## Tools

| Tool | Purpose |
|---|---|
| `canvyard_discover` | List projects, installed providers and reusable roles; with `projectId`, list available global/project roles, agents, execution state, frames, widgets and tasks. |
| `canvyard_create_project` | Create a managed workspace or link an existing absolute project directory, optionally writing project context. |
| `canvyard_create_agent` | Add a configured box with a provider/model, SOUL.md, optional role and existing frame, and optional coordinates. |
| `canvyard_context` | Read a main agent's effective project → pane → role → SOUL.md context. |
| `canvyard_dispatch` | Queue work for explicit box IDs; mentions inside task text never change recipients. |
| `canvyard_request` | Fetch the complete saved result, wait up to 30 seconds for changes, or stop that request. |
| `canvyard_capture` | Capture the canvas, a box card (`boxId`), or the actual live widget (`widgetId`). |
| `canvyard_add_to_dashboard` | When explicitly requested by the user, publish and pin an inspected widget revision to a dashboard. |

Creation and dispatch require a UUID `requestId`. Reusing an unchanged request returns the original result. Reusing an ID for different input is rejected. Project creation does not create an arbitrary project directory on disk; omit `projectDir` for Canvyard-managed storage. Agent creation does not start work. Dispatch always uses the recipient's own context when its queued turn starts. Creating frames, editing existing boxes, changing secrets, deleting projects and answering agent permissions are outside this bridge's tool surface.

Dashboard publication requires the current `expectedRevision` from discovery. It validates the destination before publishing and pinning atomically; changed widget content is rejected. Repeating the same successful action does not duplicate its placement. Pending widgets with backend actions or refresh scripts must be reviewed and approved in Canvyard first; the bridge does not enable that code. Use this tool only for an explicit user request to add/publish a widget to a dashboard.

## Results and recovery

Dispatch uses the existing durable Project Chat queue. Work, streams and replies appear in Canvyard as normal Project Chat activity. The plugin saves the originating Hermes conversation route **before** sending work and polls requests every three seconds. Once completed, failed or cancelled, it injects a bounded result notice into that same Hermes conversation; Hermes then replies through its normal Discord delivery path. Approval requests produce a separate attention notice. Open Canvyard to answer them.

The watcher database lives in the Hermes profile's `cache/canvyard/dispatches.sqlite`. Pending watches survive Hermes restarts. A lost Canvyard acknowledgement retries the same dispatch identity. Unavailable Canvyard and refused Hermes injections retain pending watches. Notification acceptance means Hermes queued the notice; it does not prove Discord delivery. A crash between injection and saving the receipt can produce a repeated notice. Keep `canvyard_request` as the source for full results.

Pausing an agent's inbox can leave work queued until you resume it in Canvyard. A successful turn is execution status, not independent review or automatic task-board completion. The plugin does not automatically retry failed agent work.

## Screenshots

Screenshots are rendered by Canvyard using `playwright-core` with an installed Chrome/Chromium. No Playwright browser download is needed. The daemon opens an isolated headless page of the saved project, fits its canvas or selected box, and captures PNG pixels. For `widgetId`, it opens the selected widget and captures its actual sandboxed live iframe, including unpublished previews without approving them. The user's visible browser and viewport are untouched.

The web app must be reachable from the daemon. Defaults:

```sh
# On the Canvyard daemon, when using a non-default web port:
CANVYARD_WEB_ORIGIN=http://127.0.0.1:5173
# Optional explicit Chrome/Chromium binary:
CANVYARD_CHROMIUM_PATH=/path/to/chrome

# In the Hermes gateway environment, when using a non-default daemon port:
CANVYARD_URL=http://127.0.0.1:4317
```

Hermes downloads each PNG into its own `cache/canvyard/` and receives `discord_attachment: MEDIA:/absolute/path.png`. Its final response includes that tag to upload the image through Discord's existing media support. No Discord bot token is stored in Canvyard. Captures expire after one day and are limited to 50 retained files on each side; individual files are limited to 12 MiB. Screenshots reflect the captured render time and persisted canvas state, including live widget data available then.

## Local access

This follows Canvyard's existing single-user, trusted-machine API model. The daemon remains loopback-only; keep its ports off public networks. The plugin accepts only loopback HTTP origins and rejects redirects and proxy environment variables. If Hermes is on another machine, use an SSH local forward to the Canvyard daemon and keep the screenshot web origin local to the Canvyard machine. Configure Hermes's Discord allowed users for the people authorized to control your local agents and project files.

## Validation

```sh
pnpm typecheck
pnpm test
pnpm test:hermes
```

For the optional full bridge/capture check, with Chrome installed:

```sh
cd apps/daemon
node --import tsx ../../scripts/verify-hermes-bridge.mjs
```

It starts isolated local servers, uses a simulated agent and Hermes notification sink, verifies real HTTP dispatch and result correlation, and captures the actual canvas and widget with Chrome. It sends no Discord messages and makes no model requests. Images are written under `.gstack/qa/hermes-bridge/` and excluded from source releases.

Protocol references: [Hermes plugins](https://hermesagent.com/docs/user-guide/features/plugins), [Discord media attachments](https://hermesagent.com/docs/user-guide/messaging/discord#sending-media-inline-media-tags).

## Hermes as an optional ACP agent

The bridge above lets Hermes control Canvyard. In the other direction, choose **Hermes** in an Agent card’s agent picker to run that box directly through `hermes acp`. No separate Codex or Claude CLI is needed for models already configured in Hermes. Existing Codex, Claude Code and Antigravity integrations work independently; Hermes is not a required package, service, or account.

Install and configure Hermes yourself, enable its ACP support, and verify `hermes acp --check`. Canvyard looks for `hermes` on the daemon’s PATH and in the standard Hermes checkout virtual environments. Set `CANVYARD_HERMES_PATH` to an absolute executable path when the service uses a different PATH. Its subprocess inherits the daemon environment, including `HERMES_HOME` when you use a custom profile. Keep profile settings and credentials in Hermes; Canvyard does not copy them into projects or the browser.

Each conversation within an Agent card gets a separate persisted Hermes ACP session in its project directory. Use **New** and the **Conversation** menu in Chat to create and switch conversations after the current task finishes or stops. Responses, tool activity, context occupancy (when reported), and one-time permission prompts appear in Canvyard. Stop cancels the scoped request and closes its ACP subprocess. Saved conversations load again on the next turn or after a daemon restart; loading history does not duplicate chat replies. Unsupported host requests are refused. Hermes retains its configured approval policy; Canvyard never selects an allow-always rule.

The card is labeled **Hermes**, independently of the underlying model. In its picker, **Project / Hermes default** uses the project’s model override or, when empty, Hermes’s own configuration. Open **Project settings → General** in the top toolbar and edit **Hermes model for this project**. Pick a discovered exact model ID or leave it empty to inherit Hermes configuration. Changes apply on the next turn; running agents must finish or stop before saving a different project model. An explicit per-agent model takes priority over the project setting. Other providers are unaffected. Model changes are scoped to Canvyard’s Hermes session and do not rewrite Hermes `config.yaml` or change Discord conversations. Clearing an override starts a fresh native conversation with the app’s recent history so a saved explicit model cannot override Hermes configuration.

Model discovery is prompt-free and returns only advertised model metadata. ACP does not expose a common subscription-quota API, so the bottom strip identifies **Hermes** without inventing a usage percentage. The model’s account and allowance remain managed by Hermes.

### Existing Hermes profiles

Select **Hermes profile for this project** in Project settings to use an existing Hermes profile by default. In an agent’s **Model & reasoning** picker, **Hermes profile** can override that project choice, including the quota fallback’s profile. Empty means inherit the project or the service’s current Hermes profile. Refresh the list after creating or removing profiles with Hermes’s own profile commands; Canvyard does not create, copy, rename or delete profiles.

The selected profile supplies its own model default, credentials, SOUL.md, skills, memory and tools. Existing model overrides still take priority. Selecting a different profile in the UI clears the model field being edited, so its default comes from that profile. An explicit model on another agent remains explicit. Model discovery and caches are scoped to the selected profile.

Each ACP subprocess receives its own pinned `HERMES_HOME`; the parent environment and Hermes’s global active-profile setting are unchanged. Named profiles are discovered through their identity-file existence, without reading profile instructions, keys, or memory into the UI. Custom `HERMES_HOME` roots and their named profiles are supported. Missing, invalid and deleted selections fail instead of silently switching to another profile.

Changing profile requires the agent to be idle and starts a fresh native conversation. Old native resume IDs and earlier private chat are not transferred across the profile boundary, including after a daemon restart or a later model reset. The visible Canvyard transcript is retained. The project’s shared files, context and explicitly supplied Project Chat discussions remain shared task input. Existing default-profile conversations retain their binding when upgrading. Each runtime context capture records the selected profile ID for inspection.
