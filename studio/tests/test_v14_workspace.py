"""Workspace checks with 虚构测试资料 only. Never inherit a live binding."""
from contextlib import closing
import json
import os
from pathlib import Path
import sqlite3
import stat
import subprocess
import sys
import tempfile
import time
from types import SimpleNamespace
import unittest
from unittest.mock import patch
from uuid import uuid4
from zipfile import ZipFile

from studio.backend import db

PYTHON = [sys.executable, "-E", "-B", "-X", "utf8", "-u", "-m"]
MODULE = "studio.tests.test_v14_workspace"
CONFIG = "LIFE_ARCHIVE_CONFIG_PATH"
DATA = "LIFE_ARCHIVE_DATA_DIR"


def read(path):
    return json.loads(path.read_bytes())


def historical(path):
    path.parent.mkdir(parents=True, exist_ok=True)
    with closing(sqlite3.connect(path)) as c:
        c.executescript(db.SCHEMA.read_text(encoding="utf8"))
        c.executemany("INSERT INTO sources VALUES(?,'personal',?,NULL,?,1,'t')",
                      [("d", "diary_docx", "0"*64), ("a", "ai_docx", "1"*64)])
        c.execute("""INSERT INTO entries(entry_id,dataset_scope,title_raw,entry_date,source_id,created_at)
                     VALUES('H001','personal','虚构测试资料','2031-01-02','d','t')""")
        c.execute("INSERT INTO paragraphs VALUES('H001-P1','H001',1,1,'虚构测试资料',0,'')")
        c.execute("""INSERT INTO ai_responses VALUES('HR01','personal','虚构测试资料',NULL,
                     'a',NULL,NULL,'[{"type":"paragraph","text":"虚构测试资料"}]','t')""")
        c.execute("INSERT INTO entry_ai_links VALUES('L','H001','HR01','linked',NULL)")
        c.commit()


class WorkspaceTests(unittest.TestCase):
    def setUp(self):
        self.base = Path(self.enterContext(tempfile.TemporaryDirectory(prefix="la14-"))).resolve()
        self.config = self.base / "config.json"
        self.data = self.base / "data"
        self.root = self.data / "personal"
        self.identity = self.root / "archive_identity.json"
        self.sql = self.root / "personal.sqlite"
        self.env = dict(os.environ, LIFE_ARCHIVE_CONFIG_PATH=str(self.config),
                        LA_DESKTOP_ENGINE="webview2", LA_APP_BROWSER="")
        self.env.pop(DATA, None)

    def call(self, *args, env=None, ok=True, module=MODULE):
        r = subprocess.run([*PYTHON, module, *args], env=env or self.env, cwd=db.PROJECT,
                           capture_output=True, encoding="utf8", timeout=20)
        self.assertEqual(r.returncode == 0, ok, (args, r.stdout[:500], r.stderr[-900:]))
        if not ok:
            self.assertNotIn("Traceback", r.stderr)
        return r

    def cli(self, *args, **kw):
        return self.call(*args, module="studio.backend.server", **kw)

    def init(self):
        self.cli("init-archive", self.data)
        return read(self.config)["personal_archive_id"]

    def refused_open(self, *keywords, env=None):
        message = self.call("open", env=env, ok=False).stderr
        for word in (*keywords, "未新建空白库"):
            self.assertIn(word, message)
        return message

    @unittest.skipUnless(os.name == "nt", "Windows SQLite sidecar removal")
    def test_disappearing_sidecar(self):
        db.context()
        original = Path.lstat
        sidecar = self.root / "personal.sqlite-wal"

        def check(*counts):
            states = iter(counts)
            def inspect(path):
                if path != sidecar:
                    return original(path)
                links = next(states)
                if links is None:
                    raise FileNotFoundError
                return SimpleNamespace(st_mode=stat.S_IFREG, st_nlink=links, st_file_attributes=0)
            with patch.object(db, "DATA", self.data), patch.object(Path, "lstat", inspect):
                return db.local(sidecar)

        self.assertEqual(check(0, None), sidecar)
        self.assertEqual(check(0, 0, 1), sidecar)
        for states in ((0, 0, 0, 0), (0, 2), (2,)):
            with self.assertRaisesRegex(ValueError, "linked storage"):
                check(*states)

    def test_require_external_missing(self):
        for mode in ("open", "desktop-personal"):
            if mode == "desktop-personal" and os.name != "nt":
                continue
            with self.subTest(mode=mode):
                result = self.call(mode, "--require-external", ok=False)
                self.assertFalse((self.base / "internal" / "personal").exists())
                self.assertFalse(self.config.exists())
                self.assertIn("未找到已绑定的外置档案配置，已阻止回退至程序内置目录。"
                              "请先用 attach-archive 重新关联或恢复配置文件。未新建空白库。", result.stderr)

    def test_require_external_bound(self):
        self.init()
        for mode in ("open", "desktop-personal"):
            if mode == "desktop-personal" and os.name != "nt":
                continue
            with self.subTest(mode=mode):
                self.assertIn(str(self.data), self.call(mode, "--require-external").stdout)
        self.config.write_bytes(b"{")
        self.assertIn("配置损坏", self.call("open", "--require-external", ok=False).stderr)
        env = self.env | {DATA: str(self.data)}
        self.assertIn(str(self.data), self.call("open", "--require-external", env=env).stdout)

    def test_require_external_conflicts(self):
        for args in (("--demo",), ("--scope", "fixture"), ("show-config",), ("--root", self.base)):
            with self.subTest(args=args):
                result = self.cli("--require-external", *args, ok=False)
                self.assertEqual(result.returncode, 2)
                self.assertIn("error: --require-external", result.stderr)
        result = self.call("--scope", "fixture", "--require-external", "--no-dialog",
                           module="studio.backend.desktop_app", ok=False)
        self.assertEqual(result.returncode, 2)
        self.assertIn("error: --require-external", result.stderr)

    def test_default_first_launch(self):
        from studio.backend import server, workspace
        db.context()

        # Simulate a fresh extraction without touching the installed data tree.
        with patch.multiple(db, DEFAULT_DATA=self.data, DEFAULT_PERSONAL=self.root,
                            DATA=self.data, PERSONAL=self.root, IS_EXTERNAL_DATA=False), \
                patch.object(server, "static_asset"), patch.object(server, "listener"), \
                patch.object(sys, "argv", ["server", "--no-browser"]), \
                patch.dict(os.environ, LIFE_ARCHIVE_DATA_DIR="", LIFE_ARCHIVE_CONFIG_PATH=str(self.config)), \
                patch.object(db, "_context", workspace.Context(self.data, "default")):
            self.assertFalse(self.data.exists())
            self.assertEqual(server.main(), 0)
            self.assertTrue(self.sql.is_file())
            self.assertFalse(self.config.exists())
            self.assertFalse(self.identity.exists())

    def test_01_override(self):
        self.init()
        before = self.config.read_bytes()
        alt = self.base / "alt"
        env = self.env | {DATA:str(alt)}
        self.cli("init-archive", env=env)
        self.assertNotEqual(read(alt/"personal/archive_identity.json"), read(self.identity))
        self.assertIn(str(alt), self.call("open", env=env).stdout)
        self.assertEqual(self.config.read_bytes(), before)
        local = self.base/"local"
        folder = local/("LifeArchive" if os.name == "nt" else "life-archive")
        env = self.env | {DATA:str(folder), "LOCALAPPDATA":str(local), "XDG_CONFIG_HOME":str(local)}
        del env[CONFIG]
        self.assertIn("重叠", self.cli("init-archive", env=env, ok=False).stderr)
        self.assertFalse(local.exists())
        if os.name == "nt":
            del env["LOCALAPPDATA"]
            env[DATA] = str(self.base/"minimal")
            self.cli("init-archive", env=env)
            self.assertTrue((self.base/"minimal/personal/personal.sqlite").exists())

    def test_02_broken_config(self):
        for bad in (b"{", b'{"version": 8}', b"null"):
            with self.subTest(bad=bad):
                self.config.write_bytes(bad)
                self.call("open", ok=False)
                self.assertIn("invalid", self.cli("show-config").stdout)
                self.cli("clear-data-dir")
                self.assertFalse(self.config.exists())
                self.config.write_bytes(bad)
                self.cli("set-data-dir", self.data)
                self.assertFalse(read(self.config)["initialized"])
                self.call("open", ok=False)
                self.assertFalse(self.data.exists())

    def test_03_empty(self):
        env = self.env | {DATA:str(self.data)}
        self.refused_open("外置目录尚未初始化", "init-archive", env=env)
        self.assertFalse(self.data.exists())
        self.data.mkdir()
        self.refused_open("外置目录尚未初始化", "init-archive", env=env)
        if os.name == "nt":
            self.assertEqual(list(self.data.iterdir()), [])
        self.assertFalse(self.root.exists())
        self.root.mkdir()
        self.refused_open("外置目录尚未初始化", "init-archive", env=env)
        self.assertEqual(list(self.root.iterdir()), [])
        (self.root/"sentinel").touch()
        self.refused_open("个人库缺失", env=env)
        self.assertFalse(self.sql.exists())

    def test_04_init(self):
        self.cli("set-data-dir", self.data)
        self.assertFalse(self.data.exists())
        self.cli("init-archive")
        config = read(self.config)
        self.assertTrue(config["initialized"])
        self.assertEqual(config["personal_archive_id"], read(self.identity)["archive_id"])
        self.call("open")
        with closing(sqlite3.connect(self.sql)) as c:
            self.assertEqual(c.execute("pragma user_version").fetchone(), (4,))
            self.assertEqual(c.execute("select count(*) from sources").fetchone(), (0,))
        self.cli("init-archive", self.data, ok=False)

    def test_05_attach_wal(self):
        historical(self.sql)
        self.call("open", env=self.env | {DATA:str(self.data)}, ok=False)
        self.assertFalse(self.identity.exists())
        with closing(sqlite3.connect(self.sql, isolation_level=None)) as c:
            c.execute("PRAGMA wal_autocheckpoint=0")
            c.execute("PRAGMA user_version=3")
            self.cli("attach-archive", self.data, ok=False)
            self.assertEqual(c.execute("pragma user_version").fetchone(), (3,))
            c.execute("PRAGMA user_version=4")
            c.execute("UPDATE entries SET title_raw='虚构测试资料 WAL'")
            wal = self.root / "personal.sqlite-wal"
            before = self.sql.read_bytes(), wal.read_bytes()
            self.cli("attach-archive", self.data)
            self.assertEqual(before, (self.sql.read_bytes(), wal.read_bytes()))
        self.assertFalse((self.root/"migration_backups").exists())
        self.call("open")

    def test_06_move(self):
        key = self.init()
        other = self.data.rename(self.base/"moved")
        self.refused_open("找不到已绑定的档案目录", "检查磁盘", "relocate-archive")
        if os.name == "nt":
            self.call("desktop-personal", ok=False)
        self.assertFalse(self.data.exists())
        self.data.mkdir()
        self.refused_open("找不到已绑定的档案目录", "relocate-archive")
        self.root.mkdir()
        self.refused_open("找不到已绑定的档案目录", "relocate-archive")
        self.assertEqual(list(self.root.iterdir()), [])
        self.cli("relocate-archive", other)
        self.assertEqual(read(self.config)["personal_archive_id"], key)
        self.call("open")

    def test_07_invalid_database(self):
        self.init()
        self.sql.unlink()
        for problem in (None, b"", b"broken", "PRAGMA user_version=3", "DROP TABLE import_jobs",
                        "UPDATE entries SET dataset_scope='fixture'", "DELETE FROM sources"):
            with self.subTest(problem=problem):
                self.sql.unlink(missing_ok=True)
                if isinstance(problem, bytes):
                    self.sql.write_bytes(problem)
                elif problem:
                    historical(self.sql)
                    with closing(sqlite3.connect(self.sql)) as c:
                        c.execute(problem)
                        c.commit()
                before = self.sql.read_bytes() if self.sql.exists() else None
                self.refused_open("个人库缺失" if problem is None else "损坏")
                if os.name == "nt":
                    self.call("desktop-personal", ok=False)
                self.assertFalse((self.data/"app_profile").exists())
                self.assertEqual(before, self.sql.read_bytes() if self.sql.exists() else None)
                self.assertFalse((self.root/"migration_backups").exists())

    def test_08_identity(self):
        self.init()
        self.identity.unlink()
        self.refused_open("历史库", "attach-archive", env=self.env | {DATA:str(self.data)})
        self.assertFalse(self.identity.exists())
        for bad in (None, b"{", db.encoded(dict(version=1, archive_id=uuid4().hex))):
            if bad:
                self.identity.write_bytes(bad)
            if bad is None:
                message = self.refused_open("archive_identity.json", "已绑定身份丢失", "禁止自动重绑")
                self.assertNotIn("attach-archive", message)
            else:
                self.refused_open("archive", "损坏" if bad == b"{" else "身份不一致")
            self.cli("relocate-archive", self.data, ok=False)
            self.assertEqual(self.identity.read_bytes() if self.identity.exists() else None, bad)

    def test_09_interrupted(self):
        self.cli("set-data-dir", self.data)
        self.assertEqual(self.call("crash", ok=False).returncode, 77)
        self.assertFalse(read(self.config)["initialized"])
        before = self.identity.read_bytes(), self.sql.read_bytes()
        self.call("open", ok=False)
        self.cli("init-archive", ok=False)
        self.cli("attach-archive")
        self.assertEqual(before, (self.identity.read_bytes(), self.sql.read_bytes()))
        self.call("open")

    def test_10_paths(self):
        from studio.backend import workspace
        config = self.base/"Profile/AppData/Local/LifeArchive/config.json"
        env = self.env | {CONFIG:str(config)}
        self.cli("set-data-dir", self.data, env=env)
        self.assertEqual(Path(read(config)["data_dir"]), self.data)
        self.cli("clear-data-dir", env=env)
        self.assertFalse(config.exists())
        for name in (self.identity.name, "prefs.json", "instance.json", "backup.SQLITE-wal.tmp"):
            with self.subTest(name=name):
                candidate = self.base/name
                candidate.write_bytes(b"keep")
                self.cli("clear-data-dir", env=self.env | {CONFIG:str(candidate)}, ok=False)
                self.assertEqual(candidate.read_bytes(), b"keep")
                candidate.unlink()
        for marker in (self.sql.name, self.identity.name):
            folder = self.base/("archive-"+marker)
            folder.mkdir()
            (folder/marker).touch()
            candidate = folder/"config.json"
            candidate.write_bytes(b"keep")
            self.cli("clear-data-dir", env=self.env | {CONFIG:str(candidate)}, ok=False)
            self.assertEqual(candidate.read_bytes(), b"keep")
        for path in ("relative", self.base/".."/"up", db.PROJECT, db.DEFAULT_PERSONAL,
                     db.PROJECT.parent, db.PROJECT/"studio", self.base/"con.txt", self.base/"end "):
            with self.subTest(path=path):
                self.cli("set-data-dir", path, ok=False)
                self.cli("clear-data-dir", env=self.env | {CONFIG:str(path)}, ok=False)
        self.init()
        original = Path.lstat
        for target in (self.data, self.root, self.config, self.identity, self.sql):
            for mode, attr, links in [(stat.S_IFLNK, 0, 1), (stat.S_IFDIR, 1024, 1),
                                      (stat.S_IFREG, 0, 2)]:
                def linked(p):
                    if p == target:
                        return SimpleNamespace(st_mode=mode, st_file_attributes=attr, st_nlink=links)
                    return original(p)
                with self.subTest(target=target, mode=mode), patch.object(Path, "lstat", linked):
                    with self.assertRaises(ValueError):
                        workspace.checked(target, file=target not in (self.data, self.root))
        self.cli("set-data-dir", self.base, ok=False)
        self.cli("set-data-dir", self.data/"personal", ok=False)
        self.cli("set-data-dir", self.base/"alt", env=self.env | {CONFIG:str(self.root/"config.json")}, ok=False)
        for member in (self.sql, self.identity):
            before = member.read_bytes()
            self.cli("clear-data-dir", env=self.env | {CONFIG:str(member)}, ok=False)
            self.assertEqual(member.read_bytes(), before)

    def test_11_independent_demo(self):
        self.init()
        self.sql.unlink()
        self.identity.write_bytes(b"{")
        self.call("fixture")
        self.assertFalse(self.sql.exists())
        self.assertEqual(self.identity.read_bytes(), b"{")
        self.assertTrue((self.data/"demo/fixture/fixture.sqlite").exists())

    def test_12_checks(self):
        self.config.write_bytes(b"{")
        self.call("checks", env=self.env | {DATA:"invalid"})
        self.assertEqual(self.config.read_bytes(), b"{")

    def start(self, mode, *, data=None, gate=None):
        ready = self.base / uuid4().hex
        env = self.env | {DATA:str(data or self.data), "B1_READY":str(ready), "B1_GATE":str(gate or "")}
        proc = subprocess.Popen([*PYTHON, MODULE, mode], cwd=db.PROJECT, env=env, stdin=subprocess.PIPE,
                                stdout=subprocess.PIPE, stderr=subprocess.PIPE, encoding="utf8")
        def stop():
            if proc.poll() is None:
                proc.kill()
            proc.communicate(timeout=8)
        self.addCleanup(stop)
        proc.ready = ready
        if not gate:
            self.wait_for_owner(proc)
        return proc

    def wait_for_owner(self, p):
        end = time.monotonic()+10
        while not p.ready.exists():
            if p.poll() is not None:
                self.fail(p.communicate())
            self.assertLess(time.monotonic(), end)
            time.sleep(.03)

    def loser(self, mode):
        r = self.call(mode, env=self.env | {DATA:str(self.data)}, ok=False)
        self.assertIn("占用", r.stderr)

    @unittest.skipUnless(os.name == "nt", "desktop")
    def test_13_focus(self):
        self.start("desktop")
        record = self.data / "app_profile/fixture/instance.json"
        before = record.read_bytes()
        self.assertIn("focused", self.call("desktop", env=self.env | {DATA:str(self.data)}).stdout)
        self.assertEqual(record.read_bytes(), before)

    @unittest.skipUnless(os.name == "nt", "desktop")
    def test_14_desktop_console(self):
        self.start("desktop")
        self.loser("fixture")

    @unittest.skipUnless(os.name == "nt", "desktop")
    def test_15_console_desktop(self):
        self.start("fixture")
        self.loser("desktop")
        profile = self.data/"app_profile/fixture"
        self.assertFalse(profile.parent.exists())
        profile.mkdir(parents=True)
        record = profile/"instance.json"
        record.write_bytes(b"old")
        self.loser("desktop")
        self.assertEqual(record.read_bytes(), b"old")
        self.assertFalse((profile/"launcher.log").exists())

    def test_16_console_console(self):
        self.start("fixture")
        self.loser("fixture")
        self.call("fixture", env=self.env | {DATA:str(self.base/"other")})

    @unittest.skipUnless(os.name == "nt", "desktop")
    def test_17_race(self):
        gate = self.base/"go"
        a, b = [self.start(mode, gate=gate) for mode in ("desktop", "fixture")]
        gate.touch()
        end = time.monotonic()+12
        while a.poll() is None and b.poll() is None and time.monotonic()<end:
            time.sleep(.05)
        self.assertEqual(sum(p.poll() is None for p in (a,b)), 1)
        winner, loser = (a,b) if a.poll() is None else (b,a)
        self.wait_for_owner(winner)
        self.assertIn("占用", loser.communicate()[1])
        self.assertEqual(len(list(self.base.glob("cleaned-*"))), 1)

    def test_18_active_files(self):
        p = self.start("active")
        self.loser("fixture")
        out, err = p.communicate("\n", timeout=10)
        self.assertEqual(p.returncode, 0, (out, err))

    def test_19_distinct_roots(self):
        from studio.backend import workspace
        a = workspace.lock_key(self.data/"demo/fixture", "fixture")
        b = workspace.lock_key(self.data/"DEMO/FIXTURE", "fixture")
        self.assertEqual(a == b, os.name == "nt")
        self.start("fixture")
        self.start("fixture", data=self.base/"other")
        self.start("isolated")
        self.start("second")
        self.loser("isolated")

    def test_20_constructor(self):
        self.call("construct", env=self.env | {DATA:str(self.data)})

    def test_21_abnormal_exit(self):
        p = self.start("active")
        p.kill()
        p.wait(timeout=5)
        self.start("fixture")
        self.assertFalse(list((self.data/"demo/fixture/export_tmp").glob("*.zip")))
        self.assertFalse(list((self.data/"demo/fixture/import_tmp").glob("**/*")))

    def run_history(self, step):
        historical(self.sql)
        self.call(step, env=self.env | {DATA:str(self.data)})

    def test_22_generic(self):
        self.run_history("history")

    def test_23_rollback(self):
        self.run_history("trash")

    def test_24_restore(self):
        self.run_history("restore")

    def test_25_restart(self):
        if os.name == "nt":
            import ctypes
            from ctypes import wintypes as w
            from studio.backend import workspace
            kernel = ctypes.WinDLL("kernel32", use_last_error=True)
            with patch.object(ctypes, "WinDLL", return_value=kernel):
                with workspace.own(self.root, "personal"):
                    for function in (kernel.ReleaseMutex, kernel.CloseHandle):
                        self.assertEqual(function.argtypes, (w.HANDLE,))
                        self.assertIs(function.restype, w.BOOL)
        for _ in range(2):
            proc = self.start("fixture")
            self.loser("fixture")
            out, err = proc.communicate("\n", timeout=10)
            self.assertEqual(proc.returncode, 0, (out, err))

    def test_26_frozen(self):
        self.config.write_bytes(b"{")
        env = self.env | {DATA:"invalid"}
        seed = json.loads(self.call(module="studio.backend.export_portable_seed", env=env).stdout)
        self.assertEqual((len(seed["entries"]), len(seed["photos"])), (8,9))
        self.assertEqual(self.config.read_bytes(), b"{")
        self.cli("clear-data-dir")
        self.init()
        if os.name == "nt":
            self.call("child")



def active_files(t, app):
    from studio.backend import batch_import, importer
    from studio.tests.test_backend import PAYLOAD
    from studio.tests.test_v13_batch_import import upload
    staging = app.root/"import_tmp"
    with closing(db.connect(app.root)) as c:
        key = importer.submit(c, "receipt", PAYLOAD)
        preview = batch_import.preview_batch(c, app.root, *upload([("test.txt", b"fiction")]), staging)
    token = preview["preview_token"]
    ticket = app.export("readable")["ticket"]
    archive = app.tickets[ticket][1]
    before = archive.read_bytes()
    yield
    t.assertEqual(archive.read_bytes(), before)
    t.assertEqual(app.tickets[ticket][1], archive)
    with closing(db.connect(app.root)) as c:
        t.assertEqual(importer.submit(c, "receipt", PAYLOAD), key)
        answer = batch_import.commit_batch(c, app.root, staging, token, dict(
            preview_token=token, idempotency_key=token, items=[dict(id="0")]))
        t.assertTrue(answer["entry_ids"])


def history(t, mode):
    # The public runtime must round-trip historical source records on its own.
    from studio.backend import archive_export, archive_trash, backup_restore as backup, importer, photo_import, server
    from studio.backend import workspace
    from io import BytesIO
    from PIL import Image

    def picture(fmt):
        buf = BytesIO()
        Image.new("RGB", (36, 20), "green").save(buf, fmt)
        return buf.getvalue()

    def invoke(app, url, **kw):
        result = []
        env = dict(PATH_INFO=app.prefix+url, HTTP_HOST=app.host, REQUEST_METHOD="GET", QUERY_STRING="")
        body = b"".join(app(env | kw, lambda status, headers: result.extend([int(status[:3]), dict(headers)])))
        return *result, body

    config = Path(os.environ[CONFIG])
    data = Path(os.environ.pop(DATA))
    workspace.manage("attach-archive", data)
    original = config.read_bytes()
    context = workspace.resolve()
    db.freeze(context)
    root = db.PERSONAL
    with workspace.own(root, "personal") as lease:
        context.verify()
        app = server.Application("personal")
        app.startup_housekeeping(lease)
        app.host = "127.0.0.1:31234"
        def get(url, **kw):
            status, _, body = invoke(app, url, **kw)
            t.assertEqual(status, 200)
            return json.loads(body)
        with closing(db.connect(root)) as c:
            t.assertEqual(c.execute("PRAGMA user_version").fetchone()[0], 4)
            t.assertEqual({r[0] for r in c.execute("SELECT kind FROM sources")}, {"diary_docx", "ai_docx"})
        t.assertEqual(get("entries")[0]["entry_id"], "H001")
        t.assertEqual(get("search", QUERY_STRING="q=虚构")[0]["entry_id"], "H001")
        t.assertEqual(get("entries/H001")["links"][0]["response_id"], "HR01")
        t.assertEqual(get("responses/HR01")["title_raw"], "虚构测试资料")
        with closing(db.connect(root)) as c:
            entry = importer.submit(c, "entry", dict(kind="entry", title_raw="虚构测试资料",
                                                      entry_date="2031-01-03", paragraphs=["虚构测试资料"]))
            importer.submit(c, "q", dict(kind="quote", entry_id="H001", para_id="H001-P1",
                                          char_start=0, char_end=2, status="user_confirmed"))
            if mode == "trash":
                item = dict(kind="entry", id="H001")
                stamp = archive_trash.change(c, root, "move", item)
                with t.assertRaisesRegex(ValueError, "historical"):
                    archive_trash.change(c, root, "purge", item | stamp | {"confirm":"purge"})
                archive_trash.change(c, root, "move", dict(kind="entry", id=entry))
                t.assertEqual(archive_trash.contents(c)[0]["id"], entry)
                before = backup.snapshot(c)
                with t.assertRaisesRegex(ValueError, "historical"):
                    archive_trash.batch(c, root, "purge-all", {"confirm":"purge-all"})
                t.assertEqual(backup.snapshot(c), before)
                return
            photos = [("pic.png", picture("PNG"))]
            if photo_import.HEIF_AVAILABLE:
                photos.append(("pic.heic", picture("HEIF")))
            for i, (name, raw) in enumerate(photos):
                pid, = photo_import.save(c, root, dict(key="img"+str(i), mode="single"), [(name,raw)])["photo_ids"]
                importer.submit(c, "link"+str(i), dict(kind="photo_link", photo_id=pid, entry_id="H001",
                                                       placement="entry_level", confirmed_by_user=True))
                status, headers, body = invoke(app, "images/"+pid)
                t.assertEqual(status, 200)
                rel, = c.execute("SELECT derived_rel_path FROM photos WHERE photo_id=?", (pid,)).fetchone()
                t.assertEqual(body, (root/rel).read_bytes())
                t.assertEqual(headers["Content-Type"], "image/jpeg" if name.endswith(".heic") else "image/png")
            before = backup.snapshot(c)
        archive_export.build_readable_zip(root, data/"readable.zip")
        with ZipFile(data/"readable.zip") as z:
            t.assertIsNone(z.testzip())
            for name in ("/entries/", "/ai_responses/", "/quotes.md", ".heic" if photo_import.HEIF_AVAILABLE else ".png"):
                t.assertTrue(any(name in n for n in z.namelist()), name)
        if mode == "restore":
            bundle = data/"backup.zip"
            backup.export_backup_zip(root, bundle)
            with ZipFile(bundle) as z:
                t.assertFalse(any("archive_identity" in n for n in z.namelist()))
            other = data/"recovered"
            copy = backup.restore(bundle, other/"personal")
            t.assertFalse((copy/"archive_identity.json").exists())
            with closing(db.connect(copy)) as c:
                t.assertEqual(backup.snapshot(c), before)
            for rel in backup.asset_paths(before):
                t.assertEqual((root/rel).read_bytes(), (copy/rel).read_bytes())
            t.assertEqual(config.read_bytes(), original)
            with patch.dict(os.environ, LIFE_ARCHIVE_DATA_DIR=str(other)):
                with t.assertRaises(ValueError):
                    workspace.resolve().verify()
                workspace.manage("attach-archive")
            t.assertNotEqual(read(copy/"archive_identity.json"), read(root/"archive_identity.json"))
            t.assertEqual(config.read_bytes(), original)


def probe(mode):
    t = unittest.TestCase()
    base = Path(os.environ[CONFIG]).parent
    if base.parent != Path(tempfile.gettempdir()).resolve() or not base.name.startswith("la14-"):
        raise ValueError("disposable directory required")
    if mode in ("history", "trash", "restore"):
        return history(t, mode)
    from studio.backend import desktop_app as desktop, server
    # The backend CI job has no built assets. Exercise startup through the listener.
    server.static_asset = lambda route: ("text/html", b"")
    if "--require-external" in sys.argv:
        # A regression must only create a disposable default archive.
        db.DEFAULT_DATA = base / "internal"
        db.DEFAULT_PERSONAL = db.DEFAULT_DATA / "personal"
    # Fail closed even against a baseline that ignores the new config.
    original = db.local
    def guard(path):
        if Path(path).is_relative_to(db.DEFAULT_PERSONAL):
            raise AssertionError("unexpected default path")
        return original(path)
    db.local = guard
    if mode == "crash":
        from studio.backend import workspace
        with patch.object(workspace, "save_config", side_effect=OSError("simulated crash")):
            with t.assertRaises(OSError):
                workspace.manage("init-archive")
        sys.exit(77)
    if mode == "child":
        from studio.backend import workspace
        db.freeze(workspace.resolve())
        path = db.DATA
        Path(os.environ[CONFIG]).write_bytes(b"{")
        os.environ[DATA] = "invalid"
        t.assertEqual(path, db.DATA)
        with patch("importlib.util.find_spec", return_value=True), patch.object(desktop, "serving"), patch.object(subprocess, "Popen") as popen:
            popen.return_value.__enter__.return_value.poll.return_value = 0
            desktop.native_session(SimpleNamespace(host="127.0.0.1:1",prefix="/",root=db.DEMO), "fixture",
                                   path/"profile", path/"icon", path/"record", desktop.Windows())
            child = json.loads(popen.return_value.__enter__.return_value.stdin.write.call_args.args[0])
        t.assertEqual(Path(child["data_dir"]), path)
        return
    if mode == "construct":
        from studio.backend import workspace
        app = server.Application("fixture", db.DEMO)
        files = active_files(t, app)
        next(files)
        with patch.object(server.archive_trash, "recover") as recover:
            server.Application("fixture", db.DEMO)
            recover.assert_not_called()
        with workspace.own(db.LIVE, "fixture") as unrelated:
            with t.assertRaises(ValueError):
                app.startup_housekeeping(unrelated)
        with workspace.own(db.DEMO, "fixture") as expired:
            pass
        with t.assertRaises(ValueError):
            app.startup_housekeeping(expired)
        next(files, None)
        return
    ready = os.environ.get("B1_READY")
    gate = os.environ.get("B1_GATE")
    if gate:
        while not Path(gate).exists():
            time.sleep(.01)
    def wait(site):
        print(db.DATA)
        if ready:
            files = active_files(t, site) if mode == "active" else iter(())
            next(files, None)
            Path(ready).touch()
            sys.stdin.readline()
            next(files, None)
    def native(site, scope, profile, icon, record, win):
        record.write_bytes(b"owned")
        wait(site)
        return True
    def recover(*args):
        (base/("cleaned-"+str(os.getpid()))).touch()
    server.archive_trash.recover = recover
    extra_args = sys.argv[2:]
    if mode.startswith("desktop"):
        desktop.native_session = native
        desktop.focus_existing = lambda *args: print("focused") or True
        sys.argv = ["desktop", "--no-dialog", "--scope", "personal" if mode=="desktop-personal" else "fixture"]
        sys.argv.extend(extra_args)
        sys.exit(desktop.main())
    sys.argv = ["server", "--scope", "personal" if mode=="open" else "fixture", "--no-browser"]
    sys.argv.extend(extra_args)
    if mode in ("checks","isolated","second"):
        checks = db.DEFAULT_DATA/"checks" if mode == "checks" else Path(os.environ[DATA])/"checks"
        path = checks/mode
        if mode == "checks":
            checks.mkdir(parents=True, exist_ok=True)
            with tempfile.TemporaryDirectory(dir=checks) as tmp:
                sys.argv.extend(["--root", tmp])
                run_service(server, wait)
                t.assertTrue((Path(tmp)/"fixture.sqlite").exists())
                return
        sys.argv.extend(["--root", str(path)])
    run_service(server, wait)


def run_service(server, wait):
    # Use the real startup sequence and OS mutex, replace the blocking network loop only.
    def listen(site):
        return SimpleNamespace(run=lambda:wait(site), close=lambda:None, active_channels={},
                               task_dispatcher=SimpleNamespace(shutdown=lambda:None))
    server.listener = listen
    sys.exit(server.main() or 0)


if __name__ == "__main__":
    probe(sys.argv[1])
