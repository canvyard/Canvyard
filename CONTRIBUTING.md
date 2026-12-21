# Contributing to Canvyard

Use the [local setup](README.md#quick-start) to install the workspace and start the web app and daemon. Run the checks from the repository root before opening a pull request.

```sh
pnpm typecheck
pnpm test
pnpm build
pnpm test:release
pnpm release:check
```

Enable the repository's pre-commit privacy check with
`git config core.hooksPath .githooks`. After staging changes, run `pnpm repo:check`.
It scans the actual Git index, including staged versions that differ from the
working tree, and refuses symlinks, private paths and files outside the public
source inventory. CI repeats this check before installing dependencies. Add
intentional new public documentation or assets to `scripts/release-files.mjs`;
never widen the inventory to include local deployment files. The root `AGENTS.md`
is local guidance and is intentionally not published.

In your pull request, describe the user-facing change and how you checked it. For CLI integration changes, name the provider and distinguish checks run with the actual CLI from checks using simulated output. For UI changes, use a throwaway project and synthetic data for screenshots or recordings.

Source publication must use `pnpm release:source`. Both this command and
`pnpm release:check` audit the exact public inventory, including image metadata,
for credentials, personal home paths, tailnet addresses and configured private
deployment identifiers. Findings show inventory positions and categories, never
matched contents. Generic Hermes functionality remains public.

Checkouts containing `.private/` must have a valid ignored
`.private/release-privacy.json` with this format (use your own private values):

```json
{"version":1,"forbiddenLiterals":["ExamplePrivateDeployment"]}
```

The list matches case-insensitive, Unicode-normalized literal substrings in file
contents and names. Keep actual identifiers and this file out of public commits.
Missing or invalid local policies block the release. A clean open-source checkout
uses the generic rules without needing personal configuration. To apply the same
private list in CI, configure repository secret `CANVYARD_RELEASE_PRIVACY_POLICY`
with that JSON. The workflow supplies it to the scanner and checks the source
export; without that secret, CI runs the generic rules. Automated checks supplement
review; they cannot identify every possible secret or text rendered in image pixels.

For bug reports, include the Canvyard revision, OS, Node.js version, any relevant CLI version, and steps to observe the issue. Keep project files, `.env` values, tokens, private chat transcripts, and personal paths out of public issues, logs, screenshots, and fixtures. Follow the [security policy](SECURITY.md) to report a vulnerability privately.
