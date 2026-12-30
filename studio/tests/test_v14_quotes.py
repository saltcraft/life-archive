"""Block 2. Only disposable 虚构测试资料, including the HTTP application."""
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from datetime import datetime, timedelta
from io import BytesIO
from pathlib import Path
from tempfile import TemporaryDirectory
import json
import unittest
from unittest.mock import patch
from zipfile import ZipFile

from studio.backend import db, fixture_seed, importer, server
from studio.tests.test_backend import invoke


class ReaderQuotes(unittest.TestCase):
    def setUp(self):
        checks = db.local(db.DATA / "checks")
        checks.mkdir(exist_ok=True, parents=True)
        self.work = Path(self.enterContext(TemporaryDirectory(dir=checks)))
        self.root = self.work / "fixture"
        fixture_seed.seed(self.root)
        self.app = server.Application("fixture", self.root)
        self.app.host = "127.0.0.1:19089"
        with closing(db.connect(self.root)) as c:
            importer.add_entry(c, dict(title_raw="虚构测试资料", entry_date="2030-01-02",
                                       paragraphs=["🌿纸钟纸钟e\u0301————————回声"]), "F009", "t")

    def write(self, token, a=1, b=3, **changes):
        payload = dict(label=importer.LABEL, kind="quote", entry_id="F009", para_id="F009-P1",
                       char_start=a, char_end=b, status="user_confirmed")
        payload.update(changes)
        status, _, raw = invoke(self.app, "curation", "POST",
                                db.encoded(dict(idempotency_key=token, payload=payload)),
                                HTTP_ORIGIN="http://"+self.app.host, HTTP_X_LA_SESSION_TOKEN=self.app.token)
        self.assertEqual(status, 200)
        return json.loads(raw)["id"]

    def quotes(self):
        return [q for q in json.loads(invoke(self.app, "discovery")[2]) if q.get("entry_id") == "F009"]

    def test_stale_writers_and_equal_text_elsewhere(self):
        with ThreadPoolExecutor(2) as pool:
            first, second = pool.map(self.write, ["left", "right"])
        self.assertEqual(first, second)
        self.assertEqual(self.write("right"), first)
        self.assertNotEqual(self.write("other", 3, 5), first)
        self.assertEqual([(q["char_start"], q["quote_text"]) for q in self.quotes()], [(1,"纸钟"),(3,"纸钟")])
        self.write("remove", kind="archive_quote", quote_id=first)
        self.assertNotEqual(first, self.write("again"))
        self.assertEqual(len(self.quotes()), 2)

    def test_candidate_is_not_a_manual_timestamp_or_a_duplicate(self):
        with patch.object(importer, "now", return_value="2020-02-02T00:00:00Z"):
            candidate = self.write("generate", status="ai_candidate")
        manual = self.write("manual")
        self.assertNotEqual(manual, candidate)
        self.assertEqual(self.write("approve", kind="confirm_quote", quote_id=candidate), manual)
        self.assertEqual(len(self.quotes()), 1)
        other = self.write("generate2", 3, 5, status="ai_candidate")
        with patch.object(importer, "now", return_value="2030-01-03T16:00:00Z"):
            self.write("approve2", kind="confirm_quote", quote_id=other)
        self.assertEqual(self.quotes()[-1]["created_at"], "2030-01-03T16:00:00Z")

    def test_http_discovery_and_readable(self):
        self.write("unicode", 5, 17)
        q, = self.quotes()
        self.assertEqual((q.get("char_start"), q["char_end"], q["quote_text"]), (5,17,"e\u0301————————回声"))
        self.assertEqual((q["title_raw"], q["seq_no"]), ("虚构测试资料", 1))
        first = json.loads(invoke(self.app, "discovery")[2])
        self.assertEqual(first, json.loads(invoke(self.app, "discovery")[2]))
        ids = [row["quote_id"] for row in first if row["kind"] == "quote"]
        self.assertEqual(ids, sorted(ids))
        self.assertEqual(datetime.fromisoformat(q["created_at"]).utcoffset(), timedelta())
        for stamp, suffix in [("2030-02-28T15:59:59.999999+00:00", " · 摘于 2030-02-28"),
                              ("2030-02-28T16:00:00Z", " · 摘于 2030-03-01"),
                              ("2030-03-01T00:00:00+08:00", " · 摘于 2030-03-01"),
                              ("2030-02-30T16:00:00Z", ""), ("2030-02-01T16:00:00", ""), ("", "")]:
            with self.subTest(stamp=stamp):
                with closing(db.connect(self.root)) as c:
                    c.execute("UPDATE quotes SET created_at=? WHERE entry_id='F009'", (stamp,))
                status, _, body = invoke(self.app, "exports/readable", "POST", b"{}",
                                         HTTP_ORIGIN="http://"+self.app.host, HTTP_X_LA_SESSION_TOKEN=self.app.token)
                self.assertEqual(status, 200)
                status, _, package = invoke(self.app, "exports/download/"+json.loads(body)["ticket"])
                self.assertEqual(status, 200)
                with ZipFile(BytesIO(package)) as z:
                    text = z.read(next(n for n in z.namelist() if n.endswith("/quotes.md"))).decode()
                self.assertIn("段"+suffix+"\n\n"+q["quote_text"], text)
