"""First paint and preference failure boundaries. 虚构测试资料 only."""
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import MagicMock, patch

from studio.backend import db, desktop_app, native_window, preferences, server, workspace
from studio.tests.test_backend import invoke


class ThemeTests(unittest.TestCase):
    def setUp(self):
        checks = db.local(db.DATA / "checks")
        checks.mkdir(exist_ok=True, parents=True)
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory(dir=checks))) / "fixture"
        self.app = server.Application("fixture", self.root)
        self.app.host = "127.0.0.1:12345"
        self.path = db.prefs_path(self.root)
        self.lease = desktop_app.TabLease(self.app)
        self.lease.prefix = self.app.prefix
        # Standalone backend CI has no bundle.
        template = (db.PROJECT / "studio/frontend/index.html").read_bytes()
        self.asset = self.enterContext(patch.object(server, "static_asset", return_value=("text/html", template)))

    def index(self, pref, app=None):
        status, headers, body = invoke(app or self.app, "")
        self.assertEqual(status, 200)
        self.assertEqual(int(headers["Content-Length"]), len(body))
        self.assertEqual(headers["Content-Security-Policy"],
                         "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; "
                         "connect-src 'self'; font-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'")
        self.asset.assert_called_with("")
        html = body.decode().split("<link", 1)[0] + body.decode().split("</title>", 1)[-1]
        self.assertIn(f'data-theme-pref="{pref}"', html)
        self.assertIn('data-theme="dark"' if pref == "dark" else 'data-theme="light"', html)
        self.assertIn('<meta name="color-scheme" content="light dark">', html)
        self.assertEqual(html.count("desktop-tab.js"), int(app is self.lease))

    def test_first_paint(self):
        self.index("light")
        self.assertFalse(self.path.exists())
        for theme in ("dark", "system", "light"):
            self.path.write_bytes(db.encoded(dict(font=1, resume=True, theme=theme)))
            self.index(theme)
            self.index(theme, self.lease)
        self.assertEqual(invoke(self.lease, "desktop-tab.js")[2], self.lease.script)
        for route in ("desktop-alive", "desktop-left"):
            self.assertEqual(invoke(self.lease, route, QUERY_STRING="tab1")[0], 204)
            self.assertTrue(self.lease.active())
        with patch.object(preferences, "read") as read:
            for app in (self.app, self.lease):
                for route in ("assets/app.js", "assets/app.css"):
                    self.assertEqual(invoke(app, route)[0], 200)
            read.assert_not_called()

    def test_corruption_and_io(self):
        for raw in (b"{", b"[]", b'{"theme":"invalid"}', b'{"theme":"dark"}', b'{"theme":"system","resume":true}', b'{"resume":1}', b'{"extra":2}'):
            self.path.write_bytes(raw)
            self.index("light")
            self.index("light", self.lease)
            self.assertEqual(json.loads(invoke(self.app, "prefs")[2])["code"], "prefs_invalid")
            p = db.encoded(dict(font=0, resume=True, theme="light"))
            self.assertNotEqual(invoke(self.app, "prefs", "POST", p, HTTP_ORIGIN="http://"+self.app.host,
                                       HTTP_X_LA_SESSION_TOKEN=self.app.token)[0], 200)
            self.assertEqual(self.path.read_bytes(), raw)
        self.path.unlink()
        self.path.mkdir()
        self.index("light")
        self.assertEqual(json.loads(invoke(self.app, "prefs")[2])["code"], "prefs_io")

    def test_workspace_failures_are_fatal(self):
        with patch.object(db, "prefs_path", side_effect=workspace.Refused("identity")):
            with self.assertRaises(workspace.Refused):
                server.render_index_html(self.root)
        (self.root / "fixture.sqlite").rename(self.root / "disconnected")
        self.assertNotEqual(invoke(self.app, "session")[0], 200)

    def test_registry_and_tones(self):
        self.assertEqual(set(native_window.TONES), {p+s for p in ("stage","paper","reply") for s in ("","-dark")})
        for color, css in native_window.TONES.values():
            self.assertEqual(int.from_bytes(bytes.fromhex(css[1:]), "little"), color)
        raw = db.encoded(dict(font=2, resume=False, theme="system"))
        self.path.write_bytes(raw)
        reg = MagicMock(REG_DWORD=4)
        with patch.dict(sys.modules, winreg=reg):
            for value, expected in (((0,4),"dark"), ((1,4),"light"), ((0,1),"light"),
                                    ((2,4),"light"), (PermissionError(),"light"), (FileNotFoundError(),"light")):
                reg.QueryValueEx.side_effect = [value]
                self.assertEqual(desktop_app.initial_theme(self.root), expected)
                self.assertEqual(self.path.read_bytes(), raw)
            reg.OpenKey.reset_mock()
            preferences.write(self.root, dict(font=2, resume=True, theme="dark"))
            self.assertEqual(desktop_app.initial_theme(self.root), "dark")
            reg.OpenKey.assert_not_called()
