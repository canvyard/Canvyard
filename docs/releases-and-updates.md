# GitHub releases and updates from the UI

Implemented locally. Publication and live deployment are separate operations.
The install action requires explicit one-time setup on a managed Linux
installation. Existing installations first need a manual deployment containing
this updater; an older daemon cannot update itself to add the updater.

The first version targets the existing Linux deployment: a systemd user service,
versioned release directories and a `current` symlink. Updating requires a user
click. Checking for releases happens automatically. A development checkout shows
version information and release availability; installation is enabled only for
explicitly configured managed deployments.

## Version and publication

Use one application version in the root `package.json`, starting from the existing
`0.1.0`. Keep the three workspace package versions in sync. Read the root version
in the daemon instead of maintaining the current hardcoded `DAEMON_VERSION`.
Inject the same version into the web build. Record the source commit separately,
so two development builds with the same package version remain distinguishable.

Use stable tags `vMAJOR.MINOR.PATCH`, for example `v0.1.1`. A patch fixes existing
behavior, a minor adds functionality, and a major changes compatibility. During
`0.x`, document breaking changes explicitly in the release notes. The first
updater supports stable releases only; drafts and prereleases do not produce an
installable offer. Compare versions numerically, including `0.9.9 < 0.10.0`;
never downgrade automatically or compare tag strings lexicographically.

The local `pnpm version:set 0.1.1` command that validates SemVer and updates all
four manifests. It does not commit, tag or push. The maintainer reviews the diff,
commits the version change, and pushes the matching tag. CI rejects a tag whose
version differs from any manifest. Published tags and assets must not be reused;
fix a bad release by publishing a new version.

The `.github/workflows/release.yml` workflow runs on version tags and rejects
non-stable versions. It performs these steps:

1. Check out the exact tagged commit with credentials persistence disabled.
2. Audit the Git index before installing dependencies. Supply the existing
   privacy policy secret to every publication audit, without logging its value.
3. Use Node 24 and the pnpm version pinned in the tagged manifest; install with
   `--frozen-lockfile`, then run typecheck, application tests, Hermes tests,
   release tests, build, notices validation and release privacy validation.
   Generate notices from the Linux installation before validating them; optional
   platform dependencies can differ from a maintainer's local installation.
4. Create `Canvyard-source.tar.gz` using the existing audited source exporter.
   Do not publish a working-directory archive or use GitHub's automatic source
   archive as updater input. Inspect the exported archive itself before upload.
5. In the publication job, install the same frozen dependencies and regenerate
   and validate the Linux notices before exporting and inspecting the archive.
   Upload the source archive, `SHA256SUMS`, and `canvyard-release.json` to a draft
   GitHub Release, including generated change notes. A maintainer publishes the
   complete draft when ready. An incomplete draft never becomes an update offer.

If preparation fails before a release is created, repair the workflow on a branch
and dispatch **Prepare release** from that branch with the existing stable `tag`
input. Both jobs check out that exact tag; the release manifest records the tagged
commit, rather than the workflow branch's commit. This recovery path preserves
the existing tag and runs all publication checks. Do not reuse published assets
or move the tag. A pre-existing release must be inspected separately before retrying.

Limit `contents: write` to the publication job. Validation jobs need read access.
The workflow and this guide belong to the explicit public source inventory. Keep
the existing private path exclusions and fail closed for an invalid or missing
privacy policy in a private checkout. The repository's private policy must also
be configured as the GitHub Actions secret before publishing from that repository.

The release manifest has a small, versioned schema. Example values below are
illustrative, not a downloadable release:

```json
{
  "schemaVersion": 1,
  "version": "0.1.1",
  "tag": "v0.1.1",
  "commit": "0123456789abcdef0123456789abcdef01234567",
  "asset": "Canvyard-source.tar.gz",
  "sha256": "0000000000000000000000000000000000000000000000000000000000000000",
  "nodeMajor": 24,
  "packageManager": "pnpm@11.25.0",
  "updaterProtocol": 1,
  "bridgeProtocol": 1
}
```

Generate real hashes from the final archive. Validate manifest, tag, package
versions, asset name and checksum together. A hash detects corrupt downloads;
the trust boundary remains the configured GitHub repository, its maintainers
and HTTPS. Prefer immutable releases when enabled in repository settings. Do
not describe a checksum file hosted alongside an archive as an independent
publisher signature.

## Release discovery

The daemon queries the configured repository's latest published stable release,
defaulting to `canvyard/Canvyard`. See GitHub's
[release API](https://docs.github.com/en/rest/releases/releases#get-the-latest-release)
and [asset API](https://docs.github.com/en/rest/releases/assets#get-a-release-asset).
Anonymous reads suffice for the public repository. Private repository support
is outside the first version; no GitHub token is sent to the browser.

Check on the first UI request, then reuse a persisted result for six hours.
Use conditional requests with ETags and collapse concurrent requests into one
in-flight check. A visible UI polls local status, not GitHub. Offer a manual
check with a one-minute server cooldown. Apply network timeouts, response size
limits and rate-limit backoff. An offline check or API error leaves the app
usable and displays the time of the last successful check. A 404 means no stable
release is available; it must not be interpreted as a newer version.

Validate the response and expected assets before offering installation. Recheck
the specific accepted tag before executing the job. A click accepts that exact
version; it does not silently switch to a release published during the update.
Missing assets, a mismatched manifest, a future updater protocol, or an
unsupported Node/package-manager requirement produce a clear unavailable reason.
Runtime upgrades remain an explicit administrator operation in the first version.

## UI

Open **General settings → Version & updates** from the dashboard header or
workspace toolbar. The shared settings panel shows the installed version and update actions:

```text
Canvyard v0.1.0                      [Check for updates]

Version 0.1.1 is available
Published: …                        [Release notes ↗]

The app will restart briefly. Your projects and widgets are retained.
An application database backup will be created before switching versions.

[Later]                             [Update to 0.1.1]
```

Match the existing English UI. The panel shows when a newer stable release is
available; do not interrupt the user with an unsolicited modal. Display busy
reasons before installation, such as a working agent or an unanswered permission
prompt. Keep the dialog responsive during preparation and show these stages:
downloading, verifying, installing dependencies, building, waiting for idle,
backing up, restarting, verifying startup, complete, rolled back, or failed.

After preparation, if work has started, keep the old version running and ask the
user to retry activation when idle. Do not automatically interrupt an agent or
activate hours later without another click. Preparing may be cancelled; the
brief backup/switch/recovery transaction cannot be cancelled from the UI.

During activation, show a maintenance overlay in every connected tab. Poll
status with bounded backoff through a brief connection loss. Reload the page
only after the new version is committed, so the browser receives its matching
assets. If rollback succeeds, show the restored version and a failure message.
If the service stays unreachable, show recovery instructions after a timeout.
Closing the browser does not cancel the external job. A newly opened tab reads
the durable job result. Show a fresh check after reconnection rather than
assuming a disconnected POST failed.

Development installations show “Updates are installed manually for this
installation” with the release link. A managed deployment must explicitly opt
in before the UI exposes an enabled install action.

## API contract

Keep the DTOs in `packages/shared/src/updates.ts`; use a dedicated
`UpdateService` and route module instead of adding update orchestration to chat
or widget services.

| Endpoint | Behavior |
| --- | --- |
| `GET /api/updates` | Cached installed version, available release, last check, enabled flag, blocking reason and current/last job. No network request on every poll. |
| `POST /api/updates/check` | Refresh release metadata subject to cooldown; never installs. |
| `POST /api/updates` | Strict body `{version, requestId}`; accept a validated offered version and create one durable job. Return `202` with job ID. |
| `POST /api/updates/:id/activate` | Explicit retry after preparation was blocked by activity. Version stays pinned. |
| `POST /api/updates/:id/cancel` | Cancel preparation only; return a conflict after activation has begun. |

Enforce single-job exclusion on disk as well as in memory. An idempotency key
maps repeated clicks or retried requests to the same job. A second different
request receives `409`. Return structured errors for busy work (`409`), rate
limits (`429`), maintenance (`503`) and unavailable managed updates. Persist job
state with atomic replacement and restrictive permissions outside the database,
so rollback cannot erase its own history.

Use the daemon's existing origin allowlist. Installation and other update
mutations also require JSON and a dedicated custom header, reject cross-site
browser fetch metadata, and enforce loopback host validation for direct access
while permitting the configured private reverse-proxy origin. Requests cannot
supply repository URLs, download URLs, local paths, commands or service names.
Never expose an update-control endpoint through widget or Hermes tools.

The external worker additionally uses narrowly scoped local control endpoints
for entering maintenance and committing startup. Authenticate these with a
per-job random capability stored with mode `0600`; exclude it from API DTOs,
logs, command-line arguments and browser state. Test these endpoints separately
from the browser-facing routes.

## Installation and external worker

Reuse the [documented release layout](vps-deployment.md#release-layout):

```text
~/.local/share/canvyard/
  runtime/node/
  releases/v0.1.0/
  releases/v0.1.1-<job-id>/
  current -> releases/v0.1.0
~/.canvyard/
  app.db
  workspaces/
  updates/<job-id>/             durable state, private logs, database backup
```

Managed updates require a one-time installer to validate this layout, the
systemd user service, writable storage, disk space and runtime compatibility.
Configure the install root and service unit locally. Existing development trees,
Docker containers and system services remain manual installations for now. Keep
personal deployment configuration and rollout notes in the ignored private
deployment directory.

Launch a separate systemd user worker for each job using a stable unit name and
`Type=exec`. A transient service created by
[`systemd-run --user`](https://www.freedesktop.org/software/systemd/man/latest/systemd-run.html)
survives stopping the application service. Run as the same unprivileged user;
no sudo, shell command interpolation or commands supplied by the UI. Use
argument arrays, absolute executables and an explicitly controlled environment.
Validate the service configuration and refuse unmanaged or ambiguous layouts.

The worker is launched from the currently installed trusted release. Downloaded
scripts must not control the backup or rollback of the running installation.
Keep the current Node and pnpm runtime fixed. New release dependencies and
build scripts execute as application code after release validation, with
installation limited to the separate staging directory.

Activation proceeds as follows:

1. Lock the job across processes. Download only the expected assets from the
   configured repository over HTTPS; validate permitted redirect hosts, limits,
   checksum and manifest. Extract into a fresh staging directory. Reject
   traversal paths, absolute paths, links, device files, duplicate entries and
   excessive expanded size. Require the expected `Canvyard/` root and manifests.
2. In staging, run frozen dependency installation, typecheck and web build with
   timeouts. Any failure leaves the running version and data untouched. Rename
   staging into its final versioned release directory only when preparation
   succeeds; do not overwrite an existing release of the same version.
3. Request an atomic maintenance gate from the daemon. Close admission to new
   mutating HTTP requests and WebSocket commands, and pause background scheduling
   before checking idle state. Drain previously admitted work. Inspect all
   conversations, including unselected conversations, native subagents,
   unanswered prompts, queued/running deliveries, bridge captures, widget
   refreshes and write actions. A busy result resumes scheduling and admission
   and leaves the job prepared for an explicit retry. The gate must be shared
   by every work entry point; a busy check followed by a later lock is unsafe.
4. Persist the activation journal, then stop only the Canvyard user service.
   Confirm it has exited and no app process can write to the database. Create
   a consistent SQLite backup using SQLite's backup API, preserving any WAL
   content; verify the backup before switching. Plain copying a live `app.db`
   is insufficient. Workspaces and external project folders stay in place.
5. Record the previous resolved release path and atomically replace `current`
   using a temporary symlink and rename on the same filesystem. Start Canvyard
   with the durable maintenance gate still set. Startup migrations may run, but
   background jobs, user writes and agent execution must remain paused.
6. Poll health with a deadline and check the exact version, database readiness,
   a web asset, API availability and a WebSocket handshake. Commit the job,
   release maintenance and reload the UI only after these checks pass. Cache
   the HTML entry point with `no-store`; hashed assets may be cached normally.
7. If startup or migrations fail, stop the new service and confirm it is stopped
   before restoring the previous symlink and the matching database backup.
   Remove stale WAL/SHM sidecars only while stopped. Start the previous service
   in maintenance, verify it, record rollback, then reopen admission. A rollback
   failure leaves maintenance in place and preserves all recovery files.

Restoring only the symlink is insufficient after a database migration. Automatic
rollback is limited to this activation transaction, before the new version
accepts writes. Later rollback requires a separate maintenance operation and an
explicit decision about data written since the backup. Application backup does
not undo external writes performed by agents or widget actions.

Persist each irreversible phase before executing it. On a worker crash or host
reboot, the application must honor the journal and stay in maintenance. A
separate recovery invocation under the same lock reconciles the recorded phase,
actual symlink, backup and service state, then completes activation or restores
the previous version. Never clear a stale lock solely because a TTL expired;
confirm the owning worker has stopped. Define and test recovery for each phase
before enabling the install button on a real deployment.

Preserve the previous release, its recovery journal and the database backup.
After success keep at least the current and previous release; prune only older
completed jobs under an explicit retention policy. Never prune an incomplete
job, its backup, or a release referenced by a recovery journal. Keep the private
logs bounded and out of public release artifacts.

The updater must preserve private deployment files and instructions. Do not
replace a personal profile or run the Hermes bridge installer as part of an app
update. Bridge compatibility must be declared in release notes; an incompatible
bridge upgrade blocks the simple update path until a separate reviewed bridge
upgrade is available. If an existing release contains private overlays, migrate
them outside replaceable release directories during the one-time setup and
verify the resulting paths before enabling managed updates.

## Enabling managed updates later

First deploy a release containing this updater using the existing manual
procedure. Confirm the application database, managed workspaces and private
overlays are outside the install root. The current symlink must point to a
direct child of `releases`. The user service must use the documented `current`
working directory, Node executable and web directory, with `KillMode=control-group`
(the systemd default).

From that release's root, as the same Unix user:

```sh
CANVYARD_HOME=/home/USER/.canvyard pnpm updates:setup \
  --root /home/USER/.local/share/canvyard \
  --pnpm /home/USER/.local/share/canvyard/runtime/node/bin/pnpm
```

Optional setup arguments are `--service canvyard.service` and
`--repository OWNER/REPOSITORY`. Setup validates the layout and service and writes
only `updates/config.json` under the application data directory. It does not
change service files or restart anything. Restart Canvyard manually when idle to
load this configuration. Without it, release checks and the version dialog work,
but installation remains disabled. Node 24 and the exact pinned pnpm must already
be installed. Prepare at least 2 GiB free space for dependencies and a web build,
plus sufficient space in the data directory for database backup and restore.

To prepare a future release locally:

```sh
pnpm version:set 0.1.1
pnpm typecheck
pnpm test
pnpm test:hermes
pnpm test:release
pnpm build
pnpm release:check
```

Review and commit the version change separately. Creating/pushing `v0.1.1` starts
the workflow; the workflow uploads to a **draft**. Only publishing the complete
GitHub Release makes it discoverable. No version command creates commits, tags,
releases or network requests by itself. Configure the repository privacy-policy
secret before running publication from a private checkout.

## Recovery and retained data

After a worker crash or host reboot, the durable gate keeps the daemon in
maintenance. Verify that `canvyard-update.service` and the previous worker are no
longer running, then invoke recovery from a known good installed release with
the same Node 24 runtime and user:

```sh
pnpm updates:recover /home/USER/.canvyard
```

Recovery verifies lock ownership, then restores an interrupted activation or
finishes an already verified maintenance commit. It never evicts a live PID or
uses a TTL to decide a worker is dead. An ambiguous/reused PID requires operator
inspection. Interrupted preparation is marked failed; it can be requested again.
A lost commit response must never trigger database restore after writes may
already have been admitted. A failed rollback keeps maintenance and its backup
in place for operator recovery. Recovery is an explicit command; this version
does not install an automatic boot recovery service.

Job journals and database backups have private permissions under `updates/`.
The implementation retains all releases, staging directories and recovery files;
it does not automatically prune them. Reclaim old completed jobs only after
checking they are not needed by any incomplete recovery. Automatic retention and
later downgrades are outside this first version. Cancellation signals a preparing
worker and takes effect between bounded build commands; it does not kill a
running package-manager process. Activation cannot be cancelled.

## Local verification and later deployment test

`pnpm test` covers numeric version comparison, release filtering, ETags, bounded
network responses, missing/mismatched assets, runtime protocol validation,
idempotency, job exclusion, origin and host checks, private capabilities,
maintenance admission across HTTP and existing WebSockets, WAL backups,
preparation/build orchestration, rollback and process-termination checkpoints.
`pnpm test:release` covers version synchronization, manifest generation and
publication privacy. No test publishes a release or accesses a live deployment.

The daemon integration test starts separate temporary processes and databases.
It checks actual HTTP, JavaScript assets, WebSocket startup, forward migrations
and rollback of a migrated database. It substitutes only the systemd start/stop
operations and release download/build with local fixtures. It does not claim to
verify the Linux service manager on a macOS development machine.

An optional browser verification uses a fresh Chromium profile and synthetic
update jobs. Build first, then run:

```sh
CANVYARD_CHROMIUM_PATH=/absolute/path/to/chromium \
  node --import ./apps/daemon/node_modules/tsx/dist/loader.mjs \
  scripts/verify-update-ui.mjs
```

It checks desktop/mobile dialogs, offered versions, preparation, activation,
maintenance, rollback reconnection and General settings from the canvas. The worker
is simulated in that UI check; no service is changed.

Before the later VPS test, inventory actual service paths and overlays read-only
and record the deployment-specific setup privately. Back up the data, enable
managed updates once, and test a patch release through the UI while agents are
idle. Verify project/widget IDs, stored state and private instructions remain
intact. Test `systemd-run --user`, reboot recovery and rollback on isolated
Linux data before relying on them for live deployment. Run a deliberately
failing update only against an isolated copy of the deployment data.
