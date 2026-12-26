"""Archive exports use disposable fictional SQLite workspaces only."""
from contextlib import closing
import json
from pathlib import Path
import os
import re
import sqlite3
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch
from urllib.parse import unquote
from zipfile import ZipFile, ZipInfo
from studio.backend import archive_export as export, backup_restore as backup, db, fixture_seed, importer, server
from studio.tests.test_backend import invoke


class ExportTests(unittest.TestCase):
    def setUp(self):
        checks = db.local(db.DATA/"checks")
        checks.mkdir(exist_ok=True,parents=True)
        self.work = Path(self.enterContext(TemporaryDirectory(dir=checks)))
        self.root = self.work/"fixture"
        fixture_seed.seed(self.root)

    def readable(self):
        paragraphs = ["　　虚构测试资料", "", "————————", "  保留缩进  "]
        with closing(db.connect(self.root)) as c:
            importer.add_entry(c,dict(title_raw=None,entry_date="2031-02",date_precision="month",
                                      paragraphs=paragraphs),"F009","t")
            importer.add_response(c,dict(entry_ids=["F002"],title_raw="移出项专属回应",
                                         blocks=[dict(type="paragraph",text="移出项专属虚构原文")]),"REMOVED","t")
            c.execute("UPDATE entries SET deleted_at='t' WHERE entry_id='F002'")
            c.execute("UPDATE photos SET deleted_at='t' WHERE photo_id='FP09'")
            c.execute("UPDATE quotes SET status='archived' WHERE quote_id='F001-Q1'")
            c.execute("UPDATE entries SET backfill_note=? WHERE entry_id='F009'",('说明: "引号"\n---',))
            c.execute("UPDATE ai_responses SET blocks_json=? WHERE response_id='FR01'",
                      (json.dumps([dict(type="table",rows=[["列","值"],["甲","乙"]]),
                                   dict(type="user_followup",followup_id="Q01",text="独立追问内容")]),))
            c.execute("""INSERT INTO entry_photo_links VALUES('v13','F009','FP01','after_paragraph','F009-P4',1,'t')""")
            expected={r[0]:r[1] for r in c.execute("""SELECT photo_id,sha256 FROM photos JOIN sources
                                                   ON sources.source_id=photos.orig_source_id WHERE deleted_at IS NULL""")}
            expected_quotes=[r[0] for r in c.execute("""SELECT quote_text FROM quotes JOIN entries USING(entry_id)
                                                  WHERE deleted_at IS NULL AND status='user_confirmed'""")]
        path = self.work/"readable.zip"
        receipt = export.build_readable_zip(self.root,path)
        self.assertEqual(receipt["sha256"],db.digest(path.read_bytes()))
        with ZipFile(path) as z:
            self.assertIsNone(z.testzip())
            names=z.namelist()
            prefix=names[0].split("/")[0]+"/"
            self.assertRegex(prefix,r"^LifeArchive_Readable_\d{8}/$")
            self.assertTrue(all(p.startswith(prefix) for p in names))
            self.assertFalse(any("_F002_" in p or "_FP09." in p or "REMOVED" in p for p in names))
            self.assertTrue(any("/FO01_" in p for p in names))
            def entry(key):
                return z.read(next(p for p in names if "_"+key+"_" in p)).decode()
            md=entry("F009")
            meta,body=md[4:].split("\n---\n\n",1)
            # Each YAML field uses a JSON flow value (JSON strings protect embedded newlines).
            fields={k:json.loads(v) for k,v in (line.split(": ",1) for line in meta.splitlines())}
            self.assertEqual((fields["title_raw"],fields["date_precision"],fields["backfill_note"]),("","month",'说明: "引号"\n---'))
            self.assertTrue(body.startswith("# 无题\n\n"+"\n".join(paragraphs)+"\n![]("))
            self.assertTrue(entry("F001").split("\n---\n\n",1)[1].startswith("![]("))
            for text in (md,entry("F001")):
                for link in re.findall(r"!\[\]\(\.\./(.*?)\)",text):
                    self.assertIn(prefix+unquote(link),names)
                self.assertNotIn("独立追问内容",text)
            reply=z.read(next(p for p in names if "/FR01_" in p)).decode()
            self.assertIn("| 甲 | 乙 |",reply)
            self.assertIn("本人追问 Q01\n> 独立追问内容",reply)
            for pid,sha in expected.items():
                self.assertEqual(db.digest(z.read(next(p for p in names if "_"+pid+"." in p))),sha)
            qt=z.read(prefix+"quotes.md").decode()
            self.assertEqual(receipt["counts"]["quotes"],len(expected_quotes))
            for quote in expected_quotes:self.assertIn(quote,qt)
            self.assertIn("暂存箱排除 2 项",z.read(prefix+"README.md").decode())

    def roundtrip(self,scope):
        pkg=self.work/"backup.zip"
        with closing(db.connect(self.root)) as c:
            before=backup.snapshot(c)
        r=export.build_backup_zip(self.root,pkg)
        self.assertEqual(r["sha256"],db.digest(pkg.read_bytes()))
        with ZipFile(pkg) as z:
            manifest=json.loads(z.read("manifest.json"))
            self.assertEqual(manifest["database"],scope+".sqlite")
            self.assertNotIn("external_readonly_pointer",manifest)
            self.assertFalse(any(name.endswith(".docx") for name in z.namelist()))
            self.assertEqual(set(manifest["files"]),set(z.namelist())-{"manifest.json"})
            for name,sha in manifest["files"].items():self.assertEqual(db.digest(z.read(name)),sha)
        dst=backup.restore(pkg,self.work/"restored")
        self.assertEqual(backup.inspect_image(dst/(scope+".sqlite")),before)
        backup.exercise(dst)

    def test_empty_readable(self):
        root=self.work/"empty"
        db.connect(root,create=True).close()
        pkg=self.work/"empty.zip"
        receipt=export.build_readable_zip(root,pkg)
        self.assertEqual(set(receipt["counts"].values()),{0})
        with ZipFile(pkg) as z:
            self.assertEqual({p.split("/",1)[1] for p in z.namelist()},
                             {"README.md","entries/","ai_responses/","photos/index.md","quotes.md"})

    def test_fixture(self):
        self.readable()
        self.roundtrip("fixture")

    def test_isolated_personal(self):
        (self.root/"fixture.sqlite").rename(self.root/"personal.sqlite")
        with patch.object(db,"PERSONAL",self.root),closing(db.connect(self.root)) as c:
            for t in ("sources","entries","ai_responses","photos","photo_sets"):
                c.execute(f"UPDATE {t} SET dataset_scope='personal'")
            c.execute("INSERT INTO sources VALUES('external','personal','diary_docx','fictional.docx',?,1,'t')",("0"*64,))
            c.execute("INSERT INTO sources VALUES('external-ai','personal','ai_docx','fictional-reply.docx',?,1,'t')",("1"*64,))
            original_open = Path.open
            def checked_open(path, *args, **kwargs):
                if path.suffix == ".docx":
                    raise AssertionError("external document accessed")
                return original_open(path, *args, **kwargs)
            with patch.object(Path, "open", checked_open):
                self.readable()
                self.roundtrip("personal")

    def test_reject_pending_and_invalid_zip(self):
        with closing(db.connect(self.root)) as c:
            c.execute("INSERT INTO photo_purges VALUES('FP01','t')")
        for build in (export.build_backup_zip,export.build_readable_zip):
            with self.assertRaises(ValueError):build(self.root,self.work/"x.zip")
            self.assertFalse((self.work/"x.zip").exists())
        for name,attr in [("../outside",0),("/outside",0),("extra",0),("manifest.json",0o120777<<16)]:
            pkg=self.work/"invalid.zip"
            with ZipFile(pkg,"w") as z:
                entry=ZipInfo(name)
                entry.external_attr=attr
                z.writestr(entry,b"")
            with self.assertRaises(ValueError):backup.restore(pkg,self.work/"target")
            self.assertFalse((self.work/"target").exists())

    def test_photo_hash_and_interrupted_download(self):
        app=server.Application("fixture",self.root)
        app.host="127.0.0.1:31234"
        expired=db.local(self.root/"export_tmp")
        expired.mkdir()
        leftover=expired/"expired.zip"
        leftover.write_bytes(b"fiction")
        os.utime(leftover,(0,0))
        status,_,body=invoke(app,"exports/readable","POST",b"{}", HTTP_ORIGIN="http://"+app.host,
                             HTTP_X_LA_SESSION_TOKEN=app.token)
        self.assertEqual(status,200)
        self.assertFalse(leftover.exists())
        ticket=json.loads(body)["ticket"]
        stream=app(dict(PATH_INFO=app.prefix+"exports/download/"+ticket,HTTP_HOST=app.host,
                        REQUEST_METHOD="GET"),lambda status,h: self.assertTrue(status.startswith("200")))
        stream.close()  # WSGI can close before asking for the first chunk.
        self.assertEqual(list(expired.iterdir()),[])
        image=db.local(self.root/"assets/FP01.svg")
        image.write_bytes(b"fixture corruption")
        for builder in (export.build_backup_zip,export.build_readable_zip):
            with self.assertRaisesRegex(ValueError,"fingerprint"):builder(self.root,self.work/"x.zip")
            self.assertFalse((self.work/"x.zip").exists())

    def test_export_cleanup_after_expiry_and_restart(self):
        app = server.Application("fixture", self.root)
        app.host = "127.0.0.1:31234"
        headers = dict(HTTP_ORIGIN="http://" + app.host, HTTP_X_LA_SESSION_TOKEN=app.token)

        def issue():
            status, _, body = invoke(app, "exports/readable", "POST", b"{}", **headers)
            self.assertEqual(status, 200)
            return json.loads(body)["ticket"]

        folder = self.root / "export_tmp"
        with patch.object(server.time, "monotonic", return_value=100):
            expired = issue()
        expired_zip = folder / (expired + ".zip")
        self.assertTrue(expired_zip.is_file())
        with patch.object(server.time, "monotonic", return_value=221):
            fresh = issue()
        self.assertNotIn(expired, app.tickets)
        self.assertFalse(expired_zip.exists())
        self.assertEqual(invoke(app, "exports/download/" + expired)[0], 404)
        fresh_zip = folder / (fresh + ".zip")
        self.assertTrue(fresh_zip.is_file())

        keep = folder / "keep.txt"
        keep.touch()
        from studio.backend import workspace
        with workspace.own(self.root, "fixture") as lease:
            restarted = server.Application("fixture", self.root)
            restarted.startup_housekeeping(lease)
        self.assertEqual(restarted.tickets, {})
        self.assertEqual(list(folder.iterdir()), [keep])

    def test_tickets(self):
        app=server.Application("fixture",self.root)
        app.host="127.0.0.1:31234"
        headers=dict(HTTP_ORIGIN="http://"+app.host, HTTP_X_LA_SESSION_TOKEN=app.token)
        def issue(**kwargs):
            return invoke(app,"exports/backup","POST",b"{}",**(headers|kwargs))
        self.assertEqual(issue(HTTP_X_LA_SESSION_TOKEN="")[0],403)
        self.assertEqual(issue(HTTP_ORIGIN="http://invalid")[0],403)
        self.assertEqual(issue(HTTP_HOST="invalid")[0],404)
        for expired in (False,True):
            status,_,body=issue()
            self.assertEqual(status,200)
            receipt=json.loads(body)
            link="exports/download/"+receipt["ticket"]
            if expired:
                with patch.object(server.time,"monotonic",return_value=float("inf")):
                    self.assertEqual(invoke(app,link)[0],404)
            else:
                status,h,data=invoke(app,link)
                self.assertEqual(status,200)
                self.assertEqual(h["Content-Type"],"application/zip")
                self.assertEqual(db.digest(data),receipt["sha256"])
                self.assertEqual(int(h["Content-Length"]),len(data))
                dest=self.work/"download.zip"
                dest.write_bytes(data)
                backup.verify_restore(dest,self.work/"verified")
            self.assertEqual(invoke(app,link)[0],404)
            self.assertEqual(list((self.root/"export_tmp").iterdir()),[])

        status, _, body = issue()
        self.assertEqual(status, 200)
        receipt = json.loads(body)
        link = "exports/download/" + receipt["ticket"]
        temporary = self.root / "export_tmp" / (receipt["ticket"] + ".zip")
        self.assertTrue(temporary.is_file())
        status, headers, data = invoke(app, link, QUERY_STRING="delivery=blob")
        self.assertEqual(status, 200)
        self.assertEqual(headers["Content-Type"], "application/octet-stream")
        self.assertNotIn("Content-Disposition", headers)
        self.assertEqual(db.digest(data), receipt["sha256"])
        self.assertFalse(temporary.exists())
        self.assertEqual(invoke(app, link, QUERY_STRING="delivery=blob")[0], 404)
