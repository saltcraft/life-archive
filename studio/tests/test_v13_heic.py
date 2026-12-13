"""Generated HEIFs in disposable v4 workspaces."""
from contextlib import closing
from io import BytesIO
import json
from pathlib import Path
import stat
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch
from zipfile import ZipFile

from PIL import Image
from studio.backend import archive_export, archive_trash, backup_restore, batch_import, db, importer, photo_import, server
from studio.tests.test_backend import invoke
from studio.tests.test_rc2 import picture
from studio.tests.test_v13_batch_import import synthetic_heic, upload, zipped


@unittest.skipUnless(photo_import.HEIF_AVAILABLE, "optional HEIC codec unavailable")
class HeicTests(unittest.TestCase):
    def setUp(self):
        checks = db.local(db.DATA/"checks")
        checks.mkdir(parents=True, exist_ok=True)
        self.work = Path(self.enterContext(TemporaryDirectory(dir=checks)))
        self.open_empty("fixture")
        self.raw, self.icc = synthetic_heic()
        self.files = [("Notion.zip", zipped([("pages/page.md", "# Fiction\n\nParagraph\n![](assets/p.heic)"),
                                             ("pages/assets/p.heic", self.raw)]))]

    def open_empty(self, name):
        self.root = self.work/name
        self.c = self.enterContext(closing(db.connect(self.root,create=True)))

    def preview(self, files):
        return batch_import.preview_batch(self.c,self.root,*upload(files),self.root/"import_tmp")

    def commit(self, preview):
        token = preview["preview_token"]
        return batch_import.commit_batch(self.c,self.root,self.root/"import_tmp",token,
            dict(preview_token=token,idempotency_key=token,items=[dict(id="0")]))

    def check_pair(self, key):
        row = dict(self.c.execute("""SELECT p.*,s.sha256,s.rel_path FROM photos p
            JOIN sources s ON p.orig_source_id=s.source_id WHERE photo_id=?""",(key,)).fetchone())
        self.assertEqual(row["rel_path"],"photos_orig/"+db.digest(self.raw)+".heic")
        self.assertEqual(row["sha256"],db.digest(self.raw))
        orig, display = (self.root/row[k] for k in ("rel_path","derived_rel_path"))
        self.assertEqual(orig.read_bytes(),self.raw)
        jpeg = display.read_bytes()
        self.assertEqual(display.name,db.digest(jpeg)+".jpg")
        self.assertFalse(any(path.stat().st_mode & stat.S_IWRITE for path in [orig,display]))
        self.assertEqual(json.loads(row["derived_ops_json"]),[dict(op="heic_to_jpeg",quality=92,transposed=True)])
        self.assertEqual((photo_import.for_display(row)["width"],row["height"]),(20,36))
        app = server.Application("fixture", self.root)
        app.host = "127.0.0.1:19844"
        status, headers, body = invoke(app, "images/"+key)
        self.assertEqual((status,headers["Content-Type"],body),(200,"image/jpeg",jpeg))
        with Image.open(BytesIO(jpeg)) as im:
            im.load()
            self.assertEqual((im.format,im.size,im.info["icc_profile"]),("JPEG",(20,36),self.icc))
            self.assertNotIn(274,im.getexif())
        return orig,display

    def test_group_orientation_rollback_and_shared_purge(self):
        files=[("a.heic",self.raw),("b.heic",self.raw),("c.heif",self.raw)]
        meta=dict(key="group",mode="new")
        with patch.object(importer,"add_set",side_effect=ValueError), self.assertRaises(ValueError):
            photo_import.save(self.c,self.root,meta,files)
        self.assertFalse(list(self.root.glob("photos_*/*")))
        ids=photo_import.save(self.c,self.root,meta,files)["photo_ids"]
        orig,jpg=self.check_pair(ids[0])
        for i,key in enumerate(ids):
            item=dict(kind="photo",id=key)
            def trash(action,p):
                return archive_trash.change(self.c,self.root,action,p)
            trash("restore",item|trash("move",item))
            trash("purge",item|trash("move",item)|dict(confirm="purge"))
            self.assertEqual(orig.exists(),i==0)
            self.assertEqual(jpg.exists(),i<2)
        self.assertFalse(list(self.root.glob("photos_*/*")))
        self.assertEqual(photo_import.inspect("x.heic",synthetic_heic(False)[0])[1:3],(20,36))

    def test_batch_backup_and_readable_roundtrip(self):
        preview=self.preview(self.files)
        with patch.object(importer,"photo_link",side_effect=ValueError), self.assertRaises(ValueError):
            self.commit(preview)
        self.assertFalse(list(self.root.glob("photos_*/*")))
        key=self.commit(preview)["photo_ids"][0]
        orig,jpg=self.check_pair(key)
        self.assertEqual(self.c.execute("SELECT anchor_para_id FROM entry_photo_links").fetchone()[0],"F001-P1")
        bundle=self.work/"backup.zip"
        backup_restore.export_backup_zip(self.root,bundle)
        with ZipFile(bundle) as z:
            manifest=json.loads(z.read("manifest.json"))
            for path in (orig,jpg):
                rel=path.relative_to(self.root).as_posix()
                self.assertEqual(manifest["files"][rel],db.digest(z.read(rel)))
        dest=self.work/"restored"
        backup_restore.restore(bundle,dest)
        with backup_restore.running(dest) as get:
            self.assertEqual(get("images/"+key),jpg.read_bytes())
        pack=self.work/"readable.zip"
        archive_export.build_readable_zip(self.root,pack)
        with ZipFile(pack) as z:
            name=next(n for n in z.namelist() if "/originals/" in n)
            self.assertEqual(z.read(name),self.raw)
            index=next(n for n in z.namelist() if n.endswith("photos/index.md"))
            self.assertIn("originals/"+Path(name).name,z.read(index).decode())
            entry=next(n for n in z.namelist() if "/entries/" in n)
            self.assertIn("![](../photos/undated_"+key+".jpg)",z.read(entry).decode())
        self.open_empty("empty")
        key=self.commit(self.preview([("readable.zip",pack.read_bytes())]))["photo_ids"][0]
        self.assertEqual(self.check_pair(key)[1].read_bytes(),jpg.read_bytes())

    def test_interrupted_purge_and_workspace_local_restore(self):
        key=photo_import.save(self.c,self.root,dict(key="one",mode="single"),[("one.heic",self.raw)])["photo_ids"][0]
        orig,jpg=self.check_pair(key)
        bundle=self.work/"backup"
        backup_restore.export_backup(self.root,bundle)
        area=self.work/"legacy"
        live=area/"fixture"
        with patch.object(db,"DATA",self.work), patch.object(db,"LIVE",live):
            backup_restore.restore(bundle,live)
            self.assertEqual(db.media_path(live,"photos_derived/"+jpg.name).read_bytes(),jpg.read_bytes())
            self.assertEqual(db.media_path(live,"photos_orig/"+orig.name).read_bytes(),self.raw)
            self.assertTrue((live/"photos_derived").is_dir())
        item=dict(kind="photo",id=key)
        stamp=archive_trash.change(self.c,self.root,"move",item)
        unlink=Path.unlink
        def interrupted(path,*args,**kwargs):
            if path==jpg:
                raise OSError("simulated interruption after removing original")
            return unlink(path,*args,**kwargs)
        with patch.object(Path,"unlink",interrupted), self.assertRaises(OSError):
            archive_trash.change(self.c,self.root,"purge",item|stamp|dict(confirm="purge"))
        self.assertFalse(orig.exists())
        self.assertTrue(jpg.exists())
        archive_trash.recover(self.c,self.root)
        self.assertFalse(jpg.exists())
        self.assertFalse(self.c.execute("SELECT * FROM photo_purges").fetchone())

    def test_corrupt_and_optional_decoder(self):
        for data in (picture("PNG"),self.raw[:40]):
            with self.assertRaises(ValueError):
                photo_import.inspect("broken.heic",data)
        with patch.object(photo_import,"HEIF_AVAILABLE",False):
            with self.assertRaisesRegex(ValueError,"HEIC/HEIF"):
                photo_import.inspect("p.heic",self.raw)
            self.assertTrue(any("HEIC" in w for w in self.preview(self.files)["items"][0]["warnings"]))
            for fmt in ("JPEG","PNG","WEBP"):
                self.assertIsNone(photo_import.inspect("test."+fmt,picture(fmt))[-1])
