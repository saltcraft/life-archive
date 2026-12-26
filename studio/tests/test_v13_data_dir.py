"""Exercise production entry points with process-local, disposable external data."""
from contextlib import closing, contextmanager
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

from studio.backend import db, workspace

MODULE = "studio.tests.test_v13_data_dir"


@contextmanager
def unchanged_default_data():
    """Watch for writes by any child, without opening files or walking the default data tree."""
    if not db.DEFAULT_DATA.exists():
        yield
        if db.DEFAULT_DATA.exists():
            raise AssertionError("default data directory unexpectedly created")
        return
    if os.name != "nt":
        yield
        return
    import ctypes
    from ctypes import wintypes as w
    from studio.backend.desktop_app import bind
    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    watch = bind(kernel, "FindFirstChangeNotificationW", w.HANDLE, w.LPCWSTR, w.BOOL, w.DWORD)
    wait = bind(kernel, "WaitForSingleObject", w.DWORD, w.HANDLE, w.DWORD)
    close = bind(kernel, "FindCloseChangeNotification", w.BOOL, w.HANDLE)
    # Names, attributes, size, last write, creation. Exclude last-access notifications.
    handle = watch(str(db.DEFAULT_DATA), True, 0x5F)
    if handle == ctypes.c_void_p(-1).value:
        raise ctypes.WinError(ctypes.get_last_error())
    try:
        yield
        if wait(handle, 0) != 258:  # WAIT_TIMEOUT means no change was signalled.
            raise AssertionError("default data directory changed during external session")
    finally:
        close(handle)


class DataDirectoryTests(unittest.TestCase):
    def run_external(self, scenario):
        with tempfile.TemporaryDirectory(prefix="la-data-") as folder, unchanged_default_data():
            env = dict(os.environ, LIFE_ARCHIVE_DATA_DIR=str(Path(folder).resolve()),
                       LIFE_ARCHIVE_CONFIG_PATH=str(Path(folder).resolve().with_suffix(".json")))
            subprocess.run([sys.executable, "-E", "-B", "-X", "utf8", "-m", MODULE, scenario],
                           env=env, cwd=db.PROJECT, check=True, timeout=300)

    def test_external_archive(self):
        self.run_external("archive")

    @unittest.skipUnless(os.name == "nt" and os.environ.get("LA_DESKTOP_GUI_TEST") == "1", "interactive Windows desktop")
    def test_external_windows(self):
        self.run_external("desktop")

    def test_previous_public_layout(self):
        with tempfile.TemporaryDirectory(prefix="la-layout-") as tmp:
            area = Path(tmp).resolve()
            demo, live = area/"demo"/"fixture", area/"fixture"
            with patch.object(db, "DATA", area), patch.object(db, "DEMO", demo), patch.object(db,"LIVE",live):
                self.assertEqual(db.prefs_path(demo), demo.parent/"prefs.json")
                self.assertEqual(db.media_path(demo,"photos_orig/a.png"), demo/"photos_orig/a.png")
                old = area/"photos_orig"/"a.png"
                old.parent.mkdir()
                old.write_bytes(b"fictional")
                self.assertEqual(db.media_path(live,"photos_orig/a.png"), old)
                self.assertEqual(db.media_path(live,"photos_orig/b.png"), live/"photos_orig/b.png")

    def test_invalid_roots(self):
        with tempfile.TemporaryDirectory(prefix="la-path-") as folder:
            base = Path(folder).resolve()
            invalid = ["relative", base / ".." / "other", db.DEFAULT_PERSONAL,
                       db.DEFAULT_PERSONAL / "child", db.DEFAULT_DATA]
            for value in invalid:
                with self.subTest(value=value), patch.dict(os.environ, LIFE_ARCHIVE_DATA_DIR=str(value)):
                    with self.assertRaises(ValueError):
                        db.resolve_data_dir()
            link = base / "link"
            target = base / "target"
            target.mkdir()
            if os.name == "nt":
                subprocess.run(["cmd", "/d", "/c", "mklink", "/J", str(link), str(target)],
                               check=True, capture_output=True)
            else:
                link.symlink_to(target, target_is_directory=True)
            for value in [link, link / "missing"]:
                with self.subTest(value=value), patch.dict(os.environ, LIFE_ARCHIVE_DATA_DIR=str(value)):
                    with self.assertRaises(ValueError):
                        db.resolve_data_dir()


def batch(c, root, files):
    from studio.backend import batch_import
    from studio.tests.test_v13_batch_import import upload
    staging = root / "import_tmp"
    preview = batch_import.preview_batch(c, root, *upload(files), staging)
    token = preview["preview_token"]
    return batch_import.commit_batch(c, root, staging, token, dict(
        preview_token=token, idempotency_key=token, items=[{"id": i["id"]} for i in preview["items"]]))


def check_archive(t):
    from studio.backend import archive_export, archive_trash, backup_restore as backup, photo_import
    from studio.backend import desktop_app, importer, preferences, server
    from studio.tests.test_backend import PAYLOAD
    from studio.tests.test_v13_batch_import import zipped
    from studio.tests.test_rc2 import picture

    root = db.PERSONAL
    with t.assertRaises(ValueError):
        server.Application("personal")
    t.assertFalse(root.exists())
    workspace.manage("init-archive")
    server.Application("personal")
    t.assertEqual(json.loads(db.prefs_path(root).read_bytes()), preferences.DEFAULTS)
    t.assertTrue((root / "photos_orig").is_dir())
    with closing(db.connect(root)) as c:
        t.assertEqual(c.execute("PRAGMA user_version").fetchone()[0], 4)
        t.assertEqual(c.execute("SELECT count(*) FROM entries").fetchone()[0], 0)
        t.assertEqual(importer.submit(c, "manual", PAYLOAD | {"label": None}), "J001")
        raw = picture("PNG")
        result = batch(c, root, [("test.zip", zipped([
            ("pages/page.md", "# Fiction\n\nText\n![](photo.png)"), ("pages/photo.png", raw)]))])
        photo, = result["photo_ids"]
        rel, = c.execute("SELECT derived_rel_path FROM photos").fetchone()
    display = (root / rel).read_bytes()
    backup_zip = db.DATA / "backup.zip"
    backup.export_backup_zip(root, backup_zip)
    restored = backup.restore(backup_zip, db.DATA / "restored")
    with backup.running(restored) as get:
        t.assertEqual(get("images/" + photo), display)
    readable = db.DATA / "readable.zip"
    archive_export.build_readable_zip(root, readable)
    fresh = db.DATA / "fresh"
    with closing(db.connect(fresh, create=True, scope="personal")) as c:
        batch(c, fresh, [("readable.zip", readable.read_bytes())])
        t.assertEqual((fresh / rel).read_bytes(), display)
        t.assertEqual(c.execute("SELECT count(*) FROM entries").fetchone()[0], 2)
    with closing(db.connect(root)) as c:
        item = dict(kind="photo", id=photo)
        stamp = archive_trash.change(c, root, "move", item)
        archive_trash.change(c, root, "purge", item | stamp | {"confirm": "purge"})
        t.assertFalse((root / rel).exists())
        t.assertFalse(any((root / "photos_orig").iterdir()))
    # Backend-only checkouts do not have a built frontend.
    with patch.object(server, "static_asset"), patch.object(server, "listener") as listen, patch("webbrowser.open") as browser:
        with patch.object(sys, "argv", ["server", "--no-browser"]):
            server.main()
        listen.return_value.run.assert_called_once()
        browser.assert_not_called()
    server.Application("fixture", db.DEMO)
    with closing(db.connect(db.DEMO)) as c:
        for table, expected in (("entries", 8), ("photos", 9)):
            t.assertEqual(c.execute("SELECT COUNT(*) FROM " + table).fetchone()[0], expected)
        imported = photo_import.save(c, db.DEMO, dict(key="one", mode="single"), [("one.png", raw)])
        fixture_photo, = imported["photo_ids"]
    fixture_backup = db.DATA / "fixture.zip"
    backup.export_backup_zip(db.DEMO, fixture_backup)
    backup.restore(fixture_backup, db.LIVE)
    with backup.running(db.LIVE) as get:
        t.assertEqual(get("images/" + fixture_photo), display)
    t.assertEqual((db.LIVE / "photos_orig" / (db.digest(raw) + ".png")).read_bytes(), raw)
    t.assertFalse((db.DATA / "photos_orig").exists())
    t.assertFalse((db.DATA / "photos_derived").exists())
    t.assertEqual(db.prefs_path(db.LIVE), db.LIVE / "prefs.json")
    t.assertEqual(db.media_path(db.LIVE, "photos_orig/test"), db.LIVE / "photos_orig/test")
    key = workspace.lock_key(root, "personal")
    t.assertEqual(key, workspace.lock_key(db.DATA / "personal", "personal"))
    t.assertNotEqual(key, workspace.lock_key(root, "fixture"))
    t.assertNotEqual(key, workspace.lock_key(fresh, "personal"))
    t.assertNotEqual(key, desktop_app.profile_key(db.DATA / "app_profile/personal"))
    for protected in (db.PERSONAL, db.DEFAULT_PERSONAL):
        for operation in (lambda: backup.restore(backup_zip, protected / "copy"),
                          lambda: backup.export_backup(root, protected / "backup"),
                          lambda: backup.export_backup_zip(root, protected / "backup.zip")):
            with t.assertRaises(ValueError):
                operation()
    for protected in (db.PERSONAL, db.DEFAULT_PERSONAL):
        with t.assertRaises(ValueError):
            desktop_app.shortcut(protected / "links", "personal", db.DATA)
    (fresh / "fixture.sqlite").touch()
    with t.assertRaisesRegex(ValueError, "ambiguous workspace"):
        db.connect(fresh)


def check_desktop(t):
    from studio.backend import app_icon
    from studio.tests.test_desktop import DesktopTests
    failures = []
    for native in (False, True):
        case = DesktopTests()
        try:
            try:
                case.setUp()
                case.check_window(native, default_profile=True)
            finally:
                case.doCleanups()
        except Exception as exc:
            failures.append(exc)
    if failures:
        raise ExceptionGroup("external desktop regressions", failures)
    t.assertTrue((db.DATA / "app_profile/fixture").is_dir())
    t.assertTrue((db.DATA / "webview_profile/fixture").is_dir())
    t.assertEqual(app_icon.default_path().read_bytes(), app_icon.ico_bytes())


if __name__ == "__main__":
    scenario, = sys.argv[1:]
    if not db.IS_EXTERNAL_DATA or db.DATA.parent != Path(tempfile.gettempdir()).resolve() or not db.DATA.name.startswith("la-data-"):
        raise ValueError("disposable external directory required")
    {"archive": check_archive, "desktop": check_desktop}[scenario](unittest.TestCase())
