# Chat commands

In an owning Agent card chat, type `/` to browse commands or `$` to browse skills. The list comes from the selected CLI in the project's working directory. Use Up/Down to select, Enter or Tab to insert, then add any arguments and send. Escape dismisses the menu; Shift+Enter adds a line.

Commands must start the message. Paths such as `/tmp/file.ts` and shell expressions such as `$(pwd)` remain ordinary text.

| Agent | Supported commands |
| --- | --- |
| All owning chats | `/help` lists available commands; `/skills` lists skills. These do not start a model turn. |
| Codex | `/compact` uses native conversation compaction; `/review [instructions]` uses native review, defaulting to current uncommitted changes. Skills discovered by `skills/list` use native skill inputs. |
| Claude | `/compact` and the commands advertised by the installed Claude CLI. Skills are expanded by Claude's native slash-command handler. |
| Antigravity | Commands advertised by the current ACP session. Their slash prefix and arguments reach the native handler unchanged. |

Codex and Claude skills accept either prefix: `$team:fix repair the button` and `/team:fix repair the button`. When a skill shares a name with a built-in command, `/review` selects the built-in and `$review` selects the skill. Inherited project Markdown, pane rules, agent requirements, and turn-specific communication/widget instructions accompany Codex and Claude skill requests.

Unknown commands fail explicitly without starting inference. Only commands exposed by these integrations appear: terminal-only interfaces such as interactive CLI settings screens are not automatically available. Use Canvyard's model picker to change models. Command requests stay with the current provider and do not automatically switch to a quota fallback, where the command could have a different meaning.

The picker refreshes when reopened. Claude advertises its catalog when its native connection initializes, so newly installed Claude skills may require stopping and reconnecting the agent. Native child task chats currently accept message follow-ups; run commands in the owning agent's chat.

Command discovery does not send a user prompt. Native skill paths stay in the daemon and are resolved from the CLI's catalog, rather than accepted from the browser.
