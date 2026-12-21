# Canvyard

<img src="docs/brand/canvyard-logo.png" alt="Canvyard logo" width="96" height="96" />

**Manage your agents on canvas.**

Canvyard is a local-first workspace for running AI coding agents on a shared visual canvas. Link a project folder, give each agent its own card and chat, and follow their work in one browser window.

- **Choose your runtime.** Use Codex, Claude Code or Antigravity through their installed CLIs. Hermes is an optional fourth runtime through ACP.
- **Give agents context.** Use project instructions, per-agent `SOUL.md`, reusable roles and context frames.
- **Coordinate work.** Connect agents, send work through Project Chat, follow delegated tasks and answer supported approval requests.
- **Keep useful results.** Preview agent-generated widgets, review their scripts, schedule data refresh and pin widgets to dashboards.

Canvyard uses your existing CLI sign-in. Provider credentials and accounts are not included.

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

To run agent tasks, install and authenticate a supported CLI yourself and make it available on your `PATH`: `codex`, `claude` or `agy`. Optional Hermes agents use `hermes acp`, with Hermes's own profiles, models and sign-in; see [Hermes ACP setup](docs/hermes-bridge.md#hermes-as-an-optional-acp-agent). Hermes is not required to use Canvyard.

The SQLite dependency uses a prebuilt native module when available. Python and your platform's C/C++ build tools may be needed if it must compile locally.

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
