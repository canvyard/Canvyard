import importlib.util
import json
import os
import sys
import tempfile
import types
import unittest
import uuid
from pathlib import Path
from unittest.mock import patch

spec = importlib.util.spec_from_file_location("canvyard_plugin", Path(__file__).with_name("__init__.py"))
plugin = importlib.util.module_from_spec(spec)
spec.loader.exec_module(plugin)


class Context:
    def __init__(self):
        self.notifications = []
        self.accept = True

    def inject_message(self, content, **kwargs):
        if self.accept:
            self.notifications.append((content, kwargs))
        return self.accept


class BridgeTests(unittest.TestCase):
    def setUp(self):
        self.home = tempfile.TemporaryDirectory()
        self.ctx = Context()
        self.bridge = plugin.Bridge(self.ctx, directory=self.home.name)
        self.bridge.route = lambda: "agent:main:discord:dm:trusted-origin"
        self.params = {"projectId": "project", "requestId": str(uuid.uuid4()), "text": "Build a page", "recipients": ["shape:a"]}
        self.submissions = []
        self.complete = False
        self.attention = []

        def api(path, body=None, **kwargs):
            if path.endswith("/dispatch"):
                self.submissions.append(body)
                return {"entry": {"id": "entry"}}
            return {"terminal": self.complete, "attention": self.attention,
                    "entry": {"deliveries": [{"delivery": {"toTitle": "Builder", "status": "delivered" if self.complete else "running"},
                                               "replies": [{"content": "Built it."}]}]}}
        self.bridge.api = api

    def tearDown(self):
        self.bridge.close()
        self.home.cleanup()

    def test_completion_returns_only_to_origin_and_is_not_repeated(self):
        self.bridge.dispatch(self.params)
        self.bridge.poll()
        self.assertEqual(self.ctx.notifications, [])
        self.complete = True
        self.bridge.poll()
        self.bridge.poll()
        self.assertEqual(len(self.ctx.notifications), 1)
        text, args = self.ctx.notifications[0]
        self.assertEqual(args["session_key"], "agent:main:discord:dm:trusted-origin")
        self.assertIn("Built it.", text)

    def test_lost_response_and_restart_retry_the_exact_submission(self):
        original = self.bridge.api
        def fail(*args, **kwargs):
            raise TimeoutError("lost acknowledgement")
        self.bridge.api = fail
        with self.assertRaises(TimeoutError):
            self.bridge.dispatch(self.params)
        restarted = plugin.Bridge(self.ctx, directory=self.home.name)
        restarted.api = original
        restarted.poll()
        self.assertEqual(len(self.submissions), 1)
        self.assertEqual(self.submissions[0]["requestId"], self.params["requestId"])
        self.complete = True
        restarted.poll()
        self.assertEqual(len(self.ctx.notifications), 1)
        restarted.close()

    def test_denied_injection_retries_without_resubmitting_work(self):
        self.bridge.dispatch(self.params)
        self.complete = True
        self.ctx.accept = False
        self.bridge.poll()
        self.ctx.accept = True
        self.bridge.poll()
        self.assertEqual(len(self.ctx.notifications), 1)
        self.assertEqual(len(self.submissions), 1)

    def test_attention_then_completion_are_separate_notices(self):
        self.bridge.dispatch(self.params)
        self.attention = [{"boxId": "shape:a", "kind": "approval", "title": "Command needs approval"}]
        self.bridge.poll()
        self.bridge.poll()
        self.assertEqual(len(self.ctx.notifications), 1)
        self.attention = []
        self.complete = True
        self.bridge.poll()
        self.assertEqual(len(self.ctx.notifications), 2)

    def test_cannot_rebind_dispatch_to_another_conversation_or_task(self):
        self.bridge.dispatch(self.params)
        self.bridge.route = lambda: "another-chat"
        with self.assertRaisesRegex(ValueError, "another conversation"):
            self.bridge.dispatch(self.params)
        self.assertEqual(len(self.submissions), 1)

    def test_missing_route_and_invalid_input_do_not_start_work(self):
        self.bridge.route = lambda: ""
        with self.assertRaisesRegex(ValueError, "No Hermes session route"):
            self.bridge.dispatch(self.params)
        with self.assertRaises(ValueError):
            self.bridge.dispatch({**self.params, "requestId": "not-uuid"})
        self.assertEqual(self.submissions, [])

    def test_capture_is_downloaded_and_returned_as_a_discord_media_attachment(self):
        capture_id = str(uuid.uuid4())
        png = b"\x89PNG\r\n\x1a\n" + b"pixels"
        def api(path, body=None, binary=False):
            return png if binary else {"captureId": capture_id, "downloadPath": "/never-follow-a-server-supplied-url"}
        self.bridge.api = api
        result = self.bridge.capture({"projectId": "project", "boxId": "shape:widget"})
        self.assertEqual(Path(result["image_path"]).read_bytes(), png)
        self.assertEqual(result["discord_attachment"], "MEDIA:" + result["image_path"])
        self.assertEqual(Path(result["image_path"]).stat().st_mode & 0o777, 0o600)

    def test_known_bad_submissions_are_not_retried_forever(self):
        def api(*args, **kwargs):
            raise plugin.BridgeHTTPError(409, "agent unavailable")
        self.bridge.api = api
        with self.assertRaises(plugin.BridgeHTTPError):
            self.bridge.dispatch(self.params)
        with self.bridge.db() as db:
            self.assertEqual(db.execute("SELECT count(*) FROM watches").fetchone()[0], 0)

    def test_nonlocal_origins_are_rejected(self):
        for origin in ("http://example.com", "https://localhost", "http://localhost/path", "http://user:pass@localhost"):
            with self.assertRaises(ValueError):
                plugin.Bridge(self.ctx, directory=self.home.name, origin=origin)

    def test_previous_url_setting_is_supported_with_canvyard_precedence(self):
        with patch.dict(os.environ, {"TILEFLOCK_URL": "http://127.0.0.1:5433"}, clear=True):
            self.assertEqual(plugin.Bridge(self.ctx, directory=self.home.name).origin, "http://127.0.0.1:5433")
            with patch.dict(os.environ, {"CANVYARD_URL": "http://127.0.0.1:5434"}):
                self.assertEqual(plugin.Bridge(self.ctx, directory=self.home.name).origin, "http://127.0.0.1:5434")

    def test_previous_result_watches_survive_the_rename(self):
        legacy = Path(self.home.name) / "cache" / "tileflock"
        previous = plugin.Bridge(self.ctx, directory=legacy)
        with previous.db() as db:
            db.execute("INSERT INTO watches(project,request_id,route,payload) VALUES(?,?,?,?)",
                       ("project", "request", "trusted-route", "{}"))
        constants = types.SimpleNamespace(get_hermes_home=lambda: self.home.name)
        with patch.dict(sys.modules, {"hermes_constants": constants}):
            renamed = plugin.Bridge(self.ctx)
            self.assertEqual(renamed.directory, legacy)
            with renamed.db() as db:
                self.assertEqual(db.execute("SELECT route FROM watches").fetchone()[0], "trusted-route")

    def test_agentbox_settings_and_watches_survive_canvyard_rename(self):
        with patch.dict(os.environ, {"AGENTBOX_URL": "http://127.0.0.1:5435"}, clear=True):
            self.assertEqual(plugin.Bridge(self.ctx, directory=self.home.name).origin, "http://127.0.0.1:5435")
            with patch.dict(os.environ, {"CANVYARD_URL": "http://127.0.0.1:5436"}):
                self.assertEqual(plugin.Bridge(self.ctx, directory=self.home.name).origin, "http://127.0.0.1:5436")
        previous_path = Path(self.home.name) / "cache" / "agentbox"
        previous = plugin.Bridge(self.ctx, directory=previous_path)
        with previous.db() as db:
            db.execute("INSERT INTO watches(project,request_id,route,payload) VALUES(?,?,?,?)",
                       ("project", "request", "trusted-route", "{}"))
        constants = types.SimpleNamespace(get_hermes_home=lambda: self.home.name)
        with patch.dict(sys.modules, {"hermes_constants": constants}):
            renamed = plugin.Bridge(self.ctx)
            self.assertEqual(renamed.directory, previous_path)
            with renamed.db() as db:
                self.assertEqual(db.execute("SELECT route FROM watches").fetchone()[0], "trusted-route")

    def test_unload_prevents_late_notifications(self):
        self.bridge.dispatch(self.params)
        self.complete = True
        self.bridge.close()
        self.bridge.poll()
        self.assertEqual(self.ctx.notifications, [])

    def test_registration_respects_native_prompt_budget_and_keeps_full_workflow(self):
        tools, sections, unload = [], [], []
        ctx = Context()
        ctx.register_tool = lambda **tool: tools.append(tool)
        ctx.on_unload = unload.append
        def section(name, content, *, max_chars):
            # Installed Hermes rejects larger budgets, even for shorter content.
            self.assertTrue(0 < max_chars <= 4000)
            self.assertLessEqual(len(content), max_chars)
            sections.append((name, content))
        ctx.register_system_prompt_section = section
        with patch.object(plugin, 'Bridge', return_value=self.bridge), patch.object(self.bridge, 'start') as start:
            plugin.register(ctx)
            start.assert_called_once()
        self.assertEqual(len(tools), 8)
        self.assertEqual(sections, [('canvyard', plugin.INSTRUCTIONS)])
        self.assertEqual(len(unload), 1)
        unload[0]()
        self.assertTrue(self.bridge.stop_event.is_set())


if __name__ == "__main__":
    unittest.main()
