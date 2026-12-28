"""Photo metadata contracts. 虚构测试资料 only."""
from contextlib import closing
import json
from pathlib import Path
import tempfile
import unittest

from studio.backend import db, server
from studio.tests.test_backend import invoke


class NearbyPhotos(unittest.TestCase):
    def setUp(self):
        checks = db.local(db.DATA / "checks")
        checks.mkdir(parents=True, exist_ok=True)
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory(dir=checks))) / "fixture"
        self.app = server.Application("fixture", self.root)
        self.app.host = "127.0.0.1:12345"

    def get(self, path):
        status, _, raw = invoke(self.app, path)
        self.assertEqual(status, 200, path)
        return json.loads(raw)

    def test_existing_routes(self):
        photos = self.get("photos")
        self.assertEqual(len(photos), 9)
        for photo in photos:
            detail = self.get("photos/" + photo["photo_id"])
            self.assertEqual({**photo, "links": detail["links"]}, detail)
            self.assertIn("taken_date_raw", detail)
            self.assertIn(detail["date_precision"], ("exact", "month", "year", "unknown"))
            self.assertIs(type(photo["has_inner_margin"]), int)
            self.assertNotIn("set_ids", photo)
        self.assertEqual(self.get("photos/FP07")["links"], [])
        self.assertEqual(self.get("photos/FP05")["links"][0]["entry_id"], "F001")

    def test_independent_aggregates(self):
        with closing(db.connect(self.root)) as c, c:
            for i in ("FS03", "FS02"):
                c.execute("INSERT INTO photo_sets(set_id,dataset_scope,created_at) VALUES(?,'fixture','now')", (i,))
                c.execute("INSERT INTO photo_set_items VALUES(?,'FP05',1)", (i,))
            for i, entry in enumerate(("F004", "F003", "F003", "F002", "F006")):
                c.execute("""INSERT INTO entry_photo_links(link_id,entry_id,photo_id,placement,
                             confirmed_by_user,confirmed_at) VALUES(?,?,'FP05','entry_level',?,'now')""",
                          ("extra" + str(i), entry, int(entry != "F006")))
            c.execute("""UPDATE photos SET width=12,height=34,has_inner_margin=1,
                         derived_ops_json='[{"op":"exif_orientation","value":6}]' WHERE photo_id='FP05'""")
            for table, key, value in [("photos", "photo_id", "FP09"), ("entries", "entry_id", "F004"),
                                      ("photo_sets", "set_id", "FS02")]:
                c.execute(f"UPDATE {table} SET deleted_at='now' WHERE {key}=?", (value,))
        before = self.get("photos")
        rows = self.get("photo-summaries")
        self.assertEqual(rows, self.get("photo-summaries"))
        self.assertEqual(before, self.get("photos"))
        self.assertEqual([p["photo_id"] for p in rows], [f"FP0{i}" for i in range(1, 9)])
        expected = dict(photo_id="FP05", width=34, height=12, date_precision="month",
                        taken_date_raw="2026-08", has_inner_margin=True, set_ids=["FS01", "FS03"],
                        confirmed_entry_ids=["F001", "F002", "F003"])
        self.assertEqual(rows[4], expected)
        for p in rows:
            self.assertEqual(p.keys(), expected.keys())
            self.assertIs(type(p["has_inner_margin"]), bool)
        self.assertEqual(rows[6]["confirmed_entry_ids"], [])
        self.assertEqual(rows[6]["set_ids"], [])
