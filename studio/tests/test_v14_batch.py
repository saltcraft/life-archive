"""V1.4 block 3 — 虚构测试资料, only disposable workspaces."""
from contextlib import closing
import json
from pathlib import Path
import time
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from studio.backend import batch_import as batch, db, importer, server
from studio.tests.test_backend import PAYLOAD, invoke
from studio.tests.test_v13_batch_import import upload, zipped


class BatchTests(unittest.TestCase):
    def setUp(self):
        parent = db.local(db.DATA / "checks")
        parent.mkdir(exist_ok=True, parents=True)
        self.root = Path(self.enterContext(TemporaryDirectory(dir=parent))) / "fixture"
        self.c = self.enterContext(closing(db.connect(self.root, create=True)))
        self.app = server.Application("fixture", self.root)
        self.app.host = "127.0.0.1:31888"

    def post(self, endpoint, raw, content="application/json"):
        status, _, body = invoke(self.app, "imports/batch-" + endpoint, "POST", raw,
                                 HTTP_ORIGIN="http://" + self.app.host,
                                 HTTP_X_LA_SESSION_TOKEN=self.app.token, CONTENT_TYPE=content)
        return status, json.loads(body)

    def preview(self, files):
        content, raw = upload(files)
        status, result = self.post("preview", raw, content)
        self.assertEqual(status, 200, result)
        return result

    def commit(self, payload, expected=200, code=None):
        status, result = self.post("commit", db.encoded(payload))
        self.assertEqual(status, expected, result)
        self.assertEqual(result.get("code"), code)
        return result

    def test_memory_and_identity(self):
        csv = b"body\nfiction\nfiction\n"
        def keys(name="Part.zip", data=csv):
            doc = zipped([("a.csv", data)])
            p = self.preview([("O.zip", zipped([(name, doc)]))])
            self.assertFalse(list((self.root/"import_tmp").glob("**/*")))
            return [i["identity"] for i in p["items"]]
        pair = keys()
        self.assertEqual(len(set(pair)), 2)
        self.assertRegex(pair[0], "^[a-f0-9]{64}$")
        self.assertEqual(pair, keys())
        self.assertNotEqual(pair, keys("part.zip"))
        self.assertNotEqual(pair, keys(data=csv+b"other\n")[:2])
        def linked(body):
            p = self.preview([("a.md", b"---\nentry_id: e\n---\n"+body),
                              ("r.md", b'---\nresponse_id: r\nlinks: [{"entry_id":"e"}]\n---\nreply')])
            return p["responses"][0]["identity"]
        self.assertNotEqual(linked(b"a"), linked(b"b"))

    def test_locked_conflicts_and_expired_receipt(self):
        p = self.preview([("a.txt", b"fiction entry"), ("r.md", b"---\nresponse_id: r\n---\nfiction reply")])
        request = dict(preview_token=p["preview_token"], items=[dict(id="0")],
                       responses=[dict(id="r0")], idempotency_key="one")
        def insert(n):
            eid = importer.submit(self.c, "diary"+n, dict(PAYLOAD, paragraphs=["fiction entry"]))
            rid = importer.submit(self.c, "reply"+n, dict(kind="response", label=importer.LABEL,
                title_raw="test", blocks=[dict(type="paragraph", text="fiction reply")], entry_ids=[eid]))
            return eid, rid
        def blocked(targets):
            before = list(self.c.iterdump())
            # Even a write rolled back later would be a contract violation.
            statements = []
            connect = db.connect
            def trace(*args, **kwargs):
                c = connect(*args, **kwargs)
                c.set_trace_callback(lambda sql: statements.append(" ".join(sql.upper().split()[:2])))
                return c
            with patch.object(db, "connect", trace):
                result = self.commit(request, 409, "duplicate_changed")
            self.assertIn("BEGIN IMMEDIATE", statements)
            self.assertFalse(any(s.startswith(("INSERT", "UPDATE", "DELETE", "REPLACE")) for s in statements))
            self.assertEqual(before, list(self.c.iterdump()))
            self.assertNotIn("fiction", str(result))
            self.assertEqual({r["id"]: r["target_ids"] for r in result["conflicts"]}, targets)
            return result["conflict_token"]
        a, b = insert("1")
        first = blocked({"0":[a], "r0":[b]})
        request.update(conflict_token=first, idempotency_key="two")
        c, d = insert("2")
        second = blocked({"0":[a,c], "r0":[b,d]})
        self.assertNotEqual(first, second)
        request.update(conflict_token=second, idempotency_key="three")
        saved = self.commit(request)
        self.assertEqual((saved["imported_entries"], saved["imported_responses"]), (1,1))
        before = list(self.c.iterdump())
        with patch.object(batch, "TTL", 0):
            self.assertEqual(self.commit(request), saved)
            self.commit(dict(request, responses=[]), 409, "idempotency_conflict")
            self.commit(dict(request, idempotency_key="four"), 410, "preview_expired")
        self.assertEqual(before, list(self.c.iterdump()))

    def test_preview_clock_and_cancel(self):
        # IEEE-754 boundary where (now + 900) - now rounds down below 900.
        now = 227.56014387059315
        def job():
            p = self.preview([("a.txt", b"fiction")])
            return dict(preview_token=p["preview_token"], items=[dict(id="0")], idempotency_key=p["preview_token"])
        with patch.object(batch.time, "monotonic", return_value=now):
            live, expired, cancelled = job(), job(), job()
        self.assertEqual(self.post("cancel", db.encoded({"preview_token": cancelled["preview_token"]}))[0], 200)
        self.commit(cancelled, 410, "preview_expired")
        with patch.object(batch.time, "monotonic", return_value=now+899):
            original = self.commit(live)
        with patch.object(batch.time, "monotonic", return_value=now+900):
            self.commit(expired, 410, "preview_expired")
            self.assertEqual(self.commit(live), original)

    def test_semantic_dependencies(self):
        def identity(image, day):
            files = [("Leaf.md", b"# Leaf\n\nfiction\n![](image.png)"), ("image.png", image),
                     ("meta.csv", b"title,date\nLeaf,"+day)]
            return self.preview(files)["items"][0]["identity"]
        self.assertNotEqual(identity(b"bad", b"2030"), identity(b"changed", b"2030"))
        self.assertNotEqual(identity(b"bad", b"2030"), identity(b"bad", b"2031"))

    def test_request_limits(self):
        p = self.preview([("a.txt", b"fiction")])
        req = dict(preview_token=p["preview_token"], items=[dict(id="0")], idempotency_key="k")
        self.commit(dict(req, items=[dict(id="0", backfill_note="纸"*90000)]), 413, "payload_too_large")
        self.commit(dict(req, items=[dict(id="0", paragraphs=["replace"])]), 400, "invalid_confirmation")
        self.commit(dict(req, conflict_token=True), 400, "invalid_confirmation")
        self.commit(dict(req, items=[]), 400, "invalid_confirmation")
        with patch.object(batch, "TTL", 0):
            self.commit(req, 410, "preview_expired")
