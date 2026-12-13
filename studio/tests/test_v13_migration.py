"""Disposable migration and diary metadata checks."""
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from pathlib import Path
import sqlite3
from tempfile import TemporaryDirectory
from threading import Barrier
import unittest
from unittest.mock import patch

from studio.backend import backup_restore as backup, db, importer, server


class MigrationTests(unittest.TestCase):
    def setUp(self):
        checks = db.local(db.DATA / "checks")
        checks.mkdir(parents=True, exist_ok=True)
        self.work = Path(self.enterContext(TemporaryDirectory(dir=checks)))
        self.root = self.work / "fixture"
        self.root.mkdir()
        self.path = self.root / "fixture.sqlite"

    def legacy(self, version):
        schema = db.SCHEMA.read_text(encoding="utf-8")
        schema = schema.replace(",\n date_precision TEXT NOT NULL DEFAULT 'exact' CHECK(date_precision IN ('exact','month','year','unknown'))", "")
        schema = schema.replace(",'markdown_import'", "").replace("user_version = 4", f"user_version = {version}")
        if version < 3:
            schema = schema.replace(",'personal'", "")
        with closing(sqlite3.connect(self.path)) as c:
            c.executescript(schema)
            if version == 1:
                c.execute("DROP TABLE entity_sequences")
                c.execute("DROP TABLE photo_purges")
                for table in ("entries", "photos", "photo_sets"):
                    c.execute(f"ALTER TABLE {table} DROP COLUMN deleted_at")
            self.assertNotIn("date_precision", {r[1] for r in c.execute("PRAGMA table_info(entries)")})
            c.execute("INSERT INTO sources VALUES('s','fixture','manual_entry',NULL,?,1,'t')", ("0"*64,))
            c.execute("""INSERT INTO entries(entry_id,dataset_scope,title_raw,entry_date,backfill_note,source_id,created_at)
                      VALUES('F001','fixture',' 虚构测试资料 ','2026-06-02','原注','s','t')""")
            c.execute("INSERT INTO paragraphs VALUES('p','F001',1,NULL,'  虚构原段',0,'  ')")
            c.commit()
            return self.snapshot(c)

    def snapshot(self, c):
        c.row_factory = sqlite3.Row
        return backup.snapshot(c)

    def check_copy(self, version, original, root=None):
        files = list(((root or self.root) / "migration_backups").iterdir())
        self.assertEqual(len(files), 1)
        self.assertRegex(files[0].name, rf"^fixture\.v{version}-to-v4\.\d{{8}}T\d{{6}}Z\.[0-9a-f]{{8}}\.sqlite$")
        with closing(backup.readonly(files[0])) as c:
            self.assertEqual(c.execute("PRAGMA journal_mode").fetchone()[0], "delete")
            self.assertEqual(c.execute("PRAGMA user_version").fetchone()[0], version)
            self.assertEqual(c.execute("PRAGMA integrity_check").fetchone()[0], "ok")
            self.assertEqual(self.snapshot(c), original)

    def check_upgrade(self, version):
        original = self.legacy(version)
        with closing(db.connect(self.root)) as c:
            self.assertEqual(c.execute("PRAGMA user_version").fetchone()[0], 4)
            self.assertFalse(c.execute("PRAGMA foreign_key_check").fetchall())
            self.assertEqual(c.execute("PRAGMA foreign_keys").fetchone()[0], 1)
            self.assertEqual(c.execute("SELECT date_precision FROM entries").fetchone()[0], "exact")
            after = backup.snapshot(c)
            for table, rows in original.items():
                self.assertEqual([{k:r[k] for k in old} for r,old in zip(after[table],rows,strict=True)], rows)
        self.check_copy(version, original)

    def test_v1(self):
        self.check_upgrade(1)

    def test_v2(self):
        self.check_upgrade(2)

    def test_v3(self):
        self.check_upgrade(3)

    def test_four_writers(self):
        original = self.legacy(3)
        barrier = Barrier(4)
        def open_one(_):
            barrier.wait(timeout=10)
            with closing(db.connect(self.root)) as c:
                return c.execute("PRAGMA user_version").fetchone()[0]
        with ThreadPoolExecutor(4) as pool:
            self.assertEqual(list(pool.map(open_one, range(4))), [4]*4)
        self.check_copy(3, original)

    def assert_legacy(self, original):
        with closing(sqlite3.connect(self.path)) as c:
            self.assertEqual(c.execute("PRAGMA integrity_check").fetchone()[0], "ok")
            self.assertEqual(c.execute("PRAGMA user_version").fetchone()[0], 3)
            self.assertEqual(self.snapshot(c), original)

    def test_failure_after_ddl(self):
        original = self.legacy(3)
        with closing(sqlite3.connect(self.path, isolation_level=None)) as c:
            c.set_authorizer(lambda op,*args: sqlite3.SQLITE_DENY if op==sqlite3.SQLITE_DROP_TABLE else sqlite3.SQLITE_OK)
            with self.assertRaises(sqlite3.DatabaseError):
                db.migrate(c, self.path)
            self.assertEqual(c.execute("PRAGMA foreign_keys").fetchone()[0], 1)
            self.assertFalse(c.execute("SELECT 1 FROM sqlite_master WHERE name='new_sources'").fetchone())
        self.assert_legacy(original)
        self.check_copy(3, original)

    def test_failed_backup_aborts(self):
        original = self.legacy(3)
        source_hash = db.digest(self.path.read_bytes())
        with patch.object(db.os, "fsync", side_effect=OSError("simulated disk failure")):
            with self.assertRaisesRegex(RuntimeError, "pre-migration backup failed"):
                db.connect(self.root)
        self.assert_legacy(original)
        self.assertEqual(db.digest(self.path.read_bytes()), source_hash)
        self.assertEqual(list((self.root/"migration_backups").iterdir()), [])

    def check_restore(self, version):
        original = self.legacy(version)
        bundle = self.work/"bundle"
        bundle.mkdir()
        with closing(sqlite3.connect(self.path)) as src, closing(sqlite3.connect(bundle/"fixture.sqlite")) as dst:
            src.backup(dst)
            dst.execute("PRAGMA journal_mode=DELETE")
        backup.json_file(bundle/"snapshot.json", original)
        files = {n:db.digest((bundle/n).read_bytes()) for n in ("fixture.sqlite","snapshot.json")}
        manifest=dict(scope="fixture",format_version=1,schema_version=version,files=files)
        for legacy in (False,True):
            with self.subTest(legacy_pointer=legacy):
                if legacy:
                    manifest["external_readonly_pointer"]=[dict(rel_path="fiction-only.docx",sha256="ac"*32)]
                backup.json_file(bundle/"manifest.json",manifest)
                restored=backup.restore(bundle,self.work/f"restored-{legacy}")
                self.check_copy(version, original, restored)
                with closing(db.connect(restored)) as c:
                    self.assertEqual(c.execute("SELECT date_precision FROM entries").fetchone()[0],"exact")

    def test_restore_v1_bundle(self):
        self.check_restore(1)

    def test_restore_v2_bundle(self):
        self.check_restore(2)

    def test_restore_v3_bundle(self):
        self.check_restore(3)

    def test_entry_metadata(self):
        with closing(db.connect(self.root,create=True)) as c:
            for i,(day,precision,title) in enumerate([(None,"unknown",None),("2024","year","  "),
                        ("2024-02","month","  虚构  "),("2024-02-29","exact","")]):
                p = dict(entry_date=day,date_precision=precision,title_raw=title,paragraphs=["虚构测试资料"])
                importer.add_entry(c,p,str(i),"t",source_kind="markdown_import" if i==2 else "manual_entry")
            for route in ("entries","catalog","curation"):
                rows=server.fixture_get(c,route,{},self.root)
                if route=="curation":rows=rows["entries"]
                self.assertEqual([r["entry_id"] for r in rows],["1","2","3","0"])
                self.assertEqual([r["date_precision"] for r in rows],["year","month","exact","unknown"])
            self.assertEqual([tuple(r) for r in c.execute("SELECT title_raw,entry_date FROM entries ORDER BY entry_id")],
                             [("",""),("","2024"),("  虚构  ","2024-02"),("","2024-02-29")])
            self.assertEqual(c.execute("SELECT kind FROM sources WHERE source_id='2-source'").fetchone()[0],"markdown_import")
            for day,precision in [("2023-02-29","exact"),("20240101","exact"),("2024-13","month"),
                                  ("2024","month"),("24","year"),("2024","unknown"),("",None)]:
                with self.subTest(day=day,precision=precision), self.assertRaises(ValueError):
                    importer.add_entry(c,dict(p,entry_date=day,date_precision=precision),"bad","t")
            for title in (1," "*2001):
                with self.assertRaises(ValueError):
                    importer.add_entry(c,dict(p,title_raw=title),"bad","t")
            with self.assertRaises(ValueError):
                importer.add_entry(c,p,"bad","t",source_kind="diary_docx")
            # The HTTP import handler never grants a source kind supplied in the payload.
            payload = dict(kind="entry", label=importer.LABEL, entry_date="2024-01-01",
                           paragraphs=["虚构测试资料"], source_kind="markdown_import")
            key = importer.submit(c, "manual-http", payload)
            row = c.execute("""SELECT kind, date_precision, title_raw FROM entries JOIN sources USING(source_id)
                               WHERE entry_id=?""", (key,)).fetchone()
            self.assertEqual(tuple(row), ("manual_entry", "exact", ""))
