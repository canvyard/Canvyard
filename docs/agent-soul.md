# Agent SOUL.md

Each Agent card has its own **SOUL.md**. Click the SOUL.md area on the card to define that agent’s identity, behavior, communication style, and working principles in Markdown. Save applies the instructions from the agent’s next message. Reusable role presets remain separate and come before the agent’s SOUL.md in the combined context.

Files live under `workspaces/<workspace-slug>/agents/<stable-agent-id>/SOUL.md` in the [Canvyard data directory](../README.md#local-data-and-security). The editor and context inspector show the full path. Each file belongs to one Agent card ID. Duplicate names, renames, and moving between panes keep each agent’s file separate. Existing expectations and requirements are copied into SOUL.md when first loaded, preserving their text.

The daemon reads the file again for every turn, so edits made on disk apply to the next message too. The editor loads the current file when opened, and reloading the canvas refreshes the card preview. Clearing and saving the file removes that agent’s extra instructions. Project Markdown and pane rules still apply. The context inspector includes the SOUL.md path, content, and changes since the last captured turn.

Delegated agents receive an independent copy of the parent’s current SOUL.md instructions with their assigned task. Settling an agent retains its file for restoration.
