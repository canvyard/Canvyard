# VPS deployment

Run Canvyard alongside an existing Hermes gateway under the same Unix user. Keep its API on loopback; browser access uses an SSH local forward or a private Tailscale Serve endpoint. The deployment does not require public ports or changes to the Hermes service.

## Release layout

Use a Node 24 runtime and the pnpm version pinned in `package.json`. Install user-local tooling if the server's system Node is older. Export source with `node scripts/export-source.mjs --out /tmp/Canvyard-source.tar.gz`; the audited export excludes local project data, credentials, backups and installed dependencies. Verify its SHA-256 after uploading.

Suggested server layout:

```text
~/.local/share/canvyard/
  runtime/node/          Node 24 and pnpm
  releases/<release>/   extracted source and frozen dependencies
  current -> releases/<release>
~/.canvyard/           server-side database and managed workspaces
```

Inside the release, run `pnpm install --frozen-lockfile`, `pnpm typecheck`, and `pnpm build`. The install includes development dependencies because the daemon runs TypeScript using `tsx`. Releases do not contain or migrate project folders from another computer.

## User service

Create `~/.config/systemd/user/canvyard.service`, replacing the absolute paths for your user:

```ini
[Unit]
Description=Canvyard workspace and Hermes dispatch bridge
After=network.target

[Service]
Type=simple
WorkingDirectory=/home/USER/.local/share/canvyard/current/apps/daemon
ExecStart=/home/USER/.local/share/canvyard/runtime/node/bin/node --import tsx src/index.ts
Environment=PATH=/home/USER/.local/share/canvyard/runtime/node/bin:/home/USER/.local/bin:/usr/local/bin:/usr/bin:/bin
Environment=CANVYARD_HOME=/home/USER/.canvyard
Environment=CANVYARD_PORT=4317
Environment=CANVYARD_WEB_DIR=/home/USER/.local/share/canvyard/current/apps/web/dist
Environment=CANVYARD_WEB_ORIGIN=http://127.0.0.1:4317
Restart=on-failure
RestartSec=3
TimeoutStopSec=30
UMask=0077

[Install]
WantedBy=default.target
```

Point `current` at the built release, then run `systemctl --user daemon-reload` and `systemctl --user enable --now canvyard.service`. User lingering must be enabled for the service to remain up after logout; check with `loginctl show-user "$USER" -p Linger`.

## Screenshots and Hermes

Install Chromium or run `apps/daemon/node_modules/.bin/playwright-core install chromium --only-shell`. Set the service's `CANVYARD_CHROMIUM_PATH` to its actual executable. Chromium also requires the distribution's browser libraries and fonts. On a server without administrative access, these can be extracted from distro packages under a private runtime directory and supplied only to the Canvyard service through `LD_LIBRARY_PATH` and a user font directory. Do not replace system libraries.

From the deployed release, run `python3 scripts/install-hermes-bridge.py` with the server Hermes CLI on `PATH`. This enables the plugin and result callbacks in that Hermes profile. Current gateways hot-reload it; start a fresh Discord conversation with `/new` to receive its tools and prompt section. The [bridge guide](hermes-bridge.md) explains dispatch and image forwarding.

## Access and verification

From your computer:

```sh
ssh -N -L 127.0.0.1:5174:127.0.0.1:4317 USER@SERVER
```

Open `http://127.0.0.1:5174`. The web app's same-origin API and WebSocket use that same tunnel. Pick another local port if 5174 is occupied.

For a permanent private HTTPS address, use [Tailscale Serve](https://tailscale.com/docs/features/tailscale-serve). Check `tailscale serve status --json` first and save its configuration. If port 443 already serves another app, use a separate HTTPS listener such as 8443; Canvyard expects to be served at the root path.

Add a systemd user service override with the exact browser origin, using the VPS's actual Tailscale DNS name:

```ini
[Service]
Environment=CANVYARD_ALLOWED_ORIGIN=https://YOUR-VPS.YOUR-TAILNET.ts.net:8443
```

Reload systemd and restart only Canvyard when its agents and permission prompts are idle. Then run the following as a user authorized to change the Tailscale daemon configuration (otherwise an administrator must run it):

```sh
tailscale serve --bg --https=8443 http://127.0.0.1:4317
```

Open `https://YOUR-VPS.YOUR-TAILNET.ts.net:8443/dashboard` with Tailscale connected. Verify browser API reads/writes and a WebSocket handshake with this exact origin. Other origins remain rejected. Keep `CANVYARD_WEB_ORIGIN` on its loopback HTTP address for server-side screenshot capture. Tailnet access policy controls who can reach the app; Canvyard itself is a single-user daemon. Do not use Funnel for this private deployment. To remove only this listener, run `tailscale serve --https=8443 off`, leaving existing listeners intact.

On the VPS, verify `/api/health`, `/api/bridge/discovery`, `/`, and a `/w/<slug>` page. Confirm the daemon listens only on `127.0.0.1:4317`, inspect `systemctl --user status canvyard.service`, and validate the installed Hermes plugin. Use the isolated `scripts/verify-hermes-bridge.mjs` fixture to verify actual browser screenshots and dispatch/result correlation without making model requests or sending Discord messages.

For an update, build a new release, wait for agents and approval prompts to become idle, take a consistent database backup, update the `current` symlink, and restart only `canvyard.service`. Database migrations run at startup; restoring an older binary can also require restoring its matching database backup. Leave Hermes's service running unless its plugin loader explicitly requires a restart.

Managed Linux installations can opt into [updates from the UI](releases-and-updates.md) after the initial manual installation of a release containing the updater. Development checkouts keep installation disabled.
