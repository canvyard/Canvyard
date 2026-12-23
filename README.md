# Canvyard

<img src="docs/brand/canvyard-logo.png" alt="Canvyard logo" width="96" height="96" />

**Manage your agents on canvas.**

Canvyard is a local-first workspace for working with AI agents on a shared visual canvas. Turn questions, documents and ideas into research, plans, interactive tools and working prototypes. Give each agent its own card and chat, optionally link a folder with project materials, and follow their work in one browser window.

- **Choose your runtime.** Use Codex, Claude Code or Antigravity through their installed CLIs. Hermes is an optional fourth runtime through ACP.
- **Give agents context.** Use project instructions, per-agent `SOUL.md`, reusable roles and context frames.
- **Coordinate work.** Connect agents, send work through Project Chat, follow delegated tasks and answer supported approval requests.
- **Keep useful results.** Preview agent-generated widgets, review their scripts, schedule data refresh and pin widgets to dashboards.

![An agent card and its generated Bitcoin chart widget on the project canvas](docs/images/agentboxes.jpg)

Canvyard uses your existing CLI sign-in. Provider credentials and accounts are not included.

## Use cases

Describe what you want to achieve in plain language. Start with one agent, or give different agents roles such as Researcher, Writer and Reviewer.

| What you want to do | Try asking |
| --- | --- |
| **Make a tool for everyday work** | “Create a weekly planner widget with priorities, checkboxes and space for notes.” Preview it, ask for changes, then approve it and pin it to a dashboard. |
| **Understand documents and compare options** | “Compare these three proposals in the linked folder by cost, effort and limitations. Refer to the source files and flag missing information.” Ask a second agent to challenge the conclusions. |
| **Write and improve content** | “Turn these notes into a newsletter draft. Keep the tone friendly and make a short version for a social post.” Give another agent the draft to check clarity and unsupported claims. |
| **Plan a project or event** | “Break this workshop into preparation tasks, dependencies and next steps. Add the first tasks to the task board.” Review the plan, assign work and send selected tasks to agents. |
| **Explore data and build a dashboard** | “Use the CSV files in this folder to create a summary widget with filters and a chart.” Keep approved widgets from different projects together on a named dashboard. |
| **Unlock Hermes’s potential** | With the optional Discord bridge configured, tell Hermes: “In my Planning project, ask Planner to turn the project notes into a checklist widget and send me a screenshot of the preview.” Hermes delegates to canvas agents and returns results to your conversation. [Set up the bridge](docs/hermes-bridge.md). |
| **Turn an idea into a prototype** | “Build a landing page from this brief, then ask a connected reviewer to check the layout and wording.” Keep research, implementation and review in separate agent conversations. |

Hermes can also be one of the agents on your canvas: use its existing profiles, models, skills and tools through [the optional ACP runtime](docs/hermes-bridge.md#hermes-as-an-optional-acp-agent).

For data that changes over time, ask for a widget with a refresh interval and provide a data source the agent can access. Review and approve its fetch script before it runs; any required service access and credentials are configured by you. See [widgets and dashboards](docs/widgets.md).

![A dashboard with Bitcoin closing prices and Warsaw temperature widgets](docs/images/dashboard.jpg)

### Example: from notes to a reviewed brief

1. Create a project, link the folder containing your notes and add agents named **Writer** and **Reviewer**.
2. In **Project Chat**, send `@writer Turn the notes in the linked folder into a one-page brief with a goal, audience and next steps.`
3. After the reply, send `@reviewer Review the brief above against the source notes. List unclear points, missing details and unsupported claims.`
4. Send `@writer Revise the brief using the review above, and save it as brief.md in the project folder.`

Project Chat gives addressed agents the recent shared discussion, while each keeps its own conversation and instructions. For automatic handoffs, [connect agents with directional arrows](docs/agent-communication.md). Use [roles and the task board](docs/roles-and-tasks.md) to reuse instructions and track larger pieces of work.

## Quick start

You need **Node.js 24.11 or later in the 24.x line** and **pnpm 11.25.0**, as pinned in `package.json`. If pnpm is not installed:

```sh
npm install --global pnpm@11.25.0
```

Clone the repository and install the workspace:

```sh
git clone https://github.com/canvyard/Canvyard.git
cd Canvyard
pnpm install --frozen-lockfile
pnpm dev
```

Open [http://127.0.0.1:5173](http://127.0.0.1:5173).

1. Create a project and optionally link it to an existing local folder.
2. Add an **Agent card** from the canvas toolbar and choose an installed provider.
3. Open **Chat** to give it a task, or use **Project Chat** to coordinate agents.

Each AgentBox can keep multiple conversations. In **Chat**, use **New** to start a fresh history and the **Conversation** menu to return to an earlier one. Click the pencil beside the menu to rename the selected conversation; Enter saves and Escape cancels. Custom names remain after new messages, reloads and archival. Conversations share the box's SOUL.md, provider settings and connected project context, while retaining separate transcripts and native resume IDs. Wait for the current task to finish, or stop it, before creating or switching conversations. Project Chat and incoming handoffs use the selected conversation. **Settle** archives that conversation under **Settled agents** → its agent → **Settled sessions**. The outer badge counts agents; each agent expands to show its archived sessions. Agents with archived sessions appear here even while their box remains on the canvas. The box stays on the canvas until its last active conversation is settled. Restoring a session selects it in the existing box, or brings the box back if needed.

To run agent tasks, install and authenticate a supported CLI yourself and make it available on your `PATH`: `codex`, `claude` or `agy`. Optional Hermes agents use `hermes acp`, with Hermes's own profiles, models and sign-in; see [Hermes ACP setup](docs/hermes-bridge.md#hermes-as-an-optional-acp-agent). Hermes is not required to use Canvyard.

The SQLite dependency uses a prebuilt native module when available. Python and your platform's C/C++ build tools may be needed if it must compile locally.

## Canvas and project files

Choose Text (**T**) and click, or double-click empty space with Select, to start typing. Click selected text or double-click it to edit in place. New text grows to fit its content; drag its right handle to wrap at a fixed width, or restore Auto width in the style panel. Canvas annotations use the locally bundled Shantell Sans font; the panel also offers Sans, Serif and Mono. Enter adds a line; Escape, Ctrl/⌘ Enter or a click outside finishes editing. While typing, only the text and caret are shown, without selection borders or handles. Finishing leaves the text unselected; select it afterwards to show its outline and width handle. Changes save while typing, and empty text drafts disappear when finished. Select an item and press Delete or Backspace to review and confirm its removal. Undo restores removed items.

Scroll the mouse wheel or use two-finger scrolling to pan; Shift + scroll pans horizontally. Hold Ctrl while scrolling to zoom, or pinch on a trackpad. Hold Ctrl and drag to pan, or use the Hand tool or hold Space temporarily. Releasing Space restores your previous tool. Draw freehand with **D**, straight lines with **L**, highlights with **P**, and arrows with **A**. Drag arrows from an item or empty space to their destination; clicking the two endpoints also works. The style panel stays available while drawing: choose a color, opacity and stroke width before the next stroke. The toolbar lock keeps drawing tools active for repeated arrows and strokes; switch it off for a return to Select after each item, or press Escape / V. Hold Shift while drawing a line to keep it horizontal or vertical. Selected lines show endpoint handles and a midpoint instead of a bounding rectangle: move an endpoint, drag the midpoint to bend the line, or drag the stroke to move the whole line. Selected arrows also have a draggable midpoint to bend their curve while preserving endpoint connections. Right-click for canvas actions. Moving items snap to nearby edges and centers with guide lines; hold Alt to move freely.

**Project settings** opens a large dialog with a section tree on the left and editors on the right: project folder and agent defaults, project-only role library, Markdown context, environment variables, and canvas appearance/editing lock. **General settings**, available from the dashboard and project toolbar, contains the shared role library, notifications, and application version/updates. The folder opens **Files** for the selected project, including managed project folders. Browse subfolders, upload new files up to 25 MB each, download files, and preview text/code, images or PDF. Existing files are never overwritten. Hidden files and symbolic links are excluded. Text previews are limited to 1 MB; larger or unsupported files can be downloaded.

## Local data and security

The development app runs on `127.0.0.1:5173`; its daemon runs on `127.0.0.1:4317`. The web server proxies API and WebSocket traffic to the daemon. Agent sessions can keep running after you close the browser tab.

New installations store their database, managed project folders and chat history in `~/.canvyard`. Use `CANVYARD_HOME` to choose another data directory or `CANVYARD_PORT` to change the daemon port:

```sh
CANVYARD_HOME=/path/to/canvyard-data pnpm dev
```

Canvyard is a single-user application for a trusted machine. Keep its API private. Provider CLIs act with their configured permissions; review widget scripts and agent approvals before allowing execution. See the [security policy](SECURITY.md).

<details>
<summary>Compatibility with earlier installations</summary>

Existing installs reuse `~/.agentbox`, then `~/.tileflock` and `~/.agent-canvas`, when `~/.canvyard` is absent and no explicit data directory is set. Older `AGENTBOX_*`, `TILEFLOCK_*`, `AGENT_CANVAS_HOME` and `AGENT_CANVAS_PORT` settings remain supported; `CANVYARD_*` takes precedence.

Saved canvases, widgets, preferences and clipboard contents retain their existing formats. Internal `agentcanvas` fenced actions, widget iframe messages, notification locks and browser storage keys remain unchanged. Agent cards keep the `agent-box` shape type and the `agentBoxCollapsed` / `agentBoxExpandedSize` metadata fields.

</details>

## Documentation

- [Project and agent context](docs/agent-soul.md), [chat commands](docs/chat-commands.md) and [Project Chat](docs/project-chat.md).
- [Roles and tasks](docs/roles-and-tasks.md), [agent communication](docs/agent-communication.md) and [sub-agents](docs/subagents.md).
- [Widgets and dashboards](docs/widgets.md) and [desktop notifications](docs/desktop-notifications.md).
- [Optional Hermes integration](docs/hermes-bridge.md), including orchestration from a Discord-connected Hermes.
- [Generic VPS deployment](docs/vps-deployment.md) using private access.
- [GitHub releases and UI updates](docs/releases-and-updates.md), including optional managed Linux updates.

For a single production process, run `pnpm build`, set `CANVYARD_WEB_DIR` to the absolute `apps/web/dist` directory and start the daemon. Set `CANVYARD_WEB_ORIGIN` to that daemon's loopback origin for screenshot capture. The deployment guide provides a complete service template.

## Development

```sh
pnpm typecheck
pnpm test
pnpm test:hermes
pnpm test:release
pnpm build
```

`pnpm build` creates `apps/web/dist`. The daemon runs from TypeScript with the full workspace install. Python 3 is needed for Hermes bridge tests. See [Contributing](CONTRIBUTING.md) for the development and publication rules.

## Preparing a public commit or source release

Git commits and source exports share an explicit public-file inventory. Local deployment configuration, private profiles, runtime databases, `.env` files, backups and QA captures are excluded.

Enable the local pre-commit check in a Git checkout:

```sh
git config core.hooksPath .githooks
```

After staging the intended public changes, verify the **actual Git index**:

```sh
pnpm repo:check
```

This inspects staged contents, not just the current working tree, and refuses files outside the public inventory. The hook runs the same check directly with Node, without requiring installed dependencies. CI repeats it before dependency installation.

To create an audited source archive:

```sh
pnpm notices
pnpm test:release
pnpm release:check
pnpm release:source
```

The export is `.release/Canvyard-source.tar.gz`. It does not overwrite existing archives; use `--out /path/to/a-new-export.tar.gz` when needed. Publish this export rather than a ZIP of the whole working directory. Generic deployment examples are public; actual personal deployment settings stay local. Automated checks supplement review and cannot identify every possible secret or text inside image pixels.

## License

Canvyard is released under the [MIT License](LICENSE). See [third-party notices](THIRD_PARTY_NOTICES.md) for bundled dependencies.
