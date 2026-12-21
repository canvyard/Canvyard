"""Install the bundled plugin into a Hermes profile; never restarts a running gateway."""
import os
import shutil
import subprocess
from pathlib import Path

root = Path(__file__).resolve().parent.parent
home = Path(os.environ.get("HERMES_HOME", str(Path.home() / ".hermes"))).expanduser().resolve()
target = home / "plugins" / "canvyard"
source = root / "integrations" / "hermes"
if target.is_symlink():
    raise SystemExit("Refusing to overwrite a symlink at " + str(target))
target.mkdir(parents=True, exist_ok=True)
for name in ("plugin.yaml", "__init__.py", "PLAYBOOK.md"):
    old = target / name
    if old.is_symlink():
        raise SystemExit("Refusing to overwrite a symlink at " + str(old))
    if old.exists() and old.read_bytes() != (source / name).read_bytes():
        shutil.copy2(old, old.with_suffix(old.suffix + ".previous"))
    shutil.copy2(source / name, old)
env = {**os.environ, "HERMES_HOME": str(home)}
for previous_name in ("agentbox", "tileflock"):
    legacy = home / "plugins" / previous_name
    if legacy.exists():
        # Retain files and durable result watches while disabling duplicate watchers.
        subprocess.run(["hermes", "plugins", "disable", previous_name], env=env, check=True)
subprocess.run(["hermes", "config", "set", "plugins.entries.canvyard.allow_gateway_injection", "true"], env=env, check=True)
subprocess.run(["hermes", "plugins", "enable", "canvyard"], env=env, check=True)
print("Installed Canvyard plugin: " + str(target))
print("New conversations load the plugin instructions automatically.")
print("For existing conversations, use: hermes sessions refresh-prompts")
print("When updating an already-enabled plugin, reload its code before refreshing prompts.")
print("If your Hermes version cannot reload plugins, restart it after current work is finished.")
print("Canvyard must be running. Ask Hermes: Discover my Canvyard projects and agents.")
