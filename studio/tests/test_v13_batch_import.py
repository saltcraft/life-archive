"""Only generated documents, images and databases under the disposable checks root."""
from contextlib import closing
from io import BytesIO
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
import os
from unittest.mock import patch
from zipfile import ZipFile, ZIP_DEFLATED, ZipInfo

from studio.backend import archive_export, batch_import as batch, db, fixture_seed, importer, server, photo_import
from studio.tests.test_backend import invoke
from studio.tests.test_rc2 import form, picture


def zipped(files):
    out=BytesIO()
    with ZipFile(out,"w",ZIP_DEFLATED) as z:
        for name,data in files:z.writestr(name,data)
    return out.getvalue()


def upload(files):
    typ,body=form([name for name,_ in files],[("file",data) for _,data in files])
    return typ,body.replace(b'name="metadata"',b'name="manifest"',1)


def synthetic_heic(container_rotation=True):
    from PIL import Image, ImageCms
    profile = ImageCms.ImageCmsProfile(ImageCms.createProfile("sRGB")).tobytes()
    exif = Image.Exif()
    exif[274] = 6
    stream = BytesIO()
    Image.new("RGB", (36, 20), "green").save(stream, "HEIF", exif=exif.tobytes() if container_rotation else exif, icc_profile=profile)
    return stream.getvalue(), profile


def notion_samples(whole=False, *, heic=False):
    a,b,c,r="aB"*16,"b"*32,"c"*32,"dE"*16
    prefix="纸页 · 日记/" if whole else ""
    diary=f"# 合成纸页\n\n日记日期: @2026年12月5日 23:18\n当年 AI 回应: [评注](https://app.notion.com/p/note-{r.swapcase()})\n\n我：你好\n\n第二句\n\n![](<相片/纸%20页.png> \"纸样\")\n\n![](相片/纸%20页.png)\n\n第三句"
    diary_path=prefix.replace(" ","%20")+"纸页%20"+a+".md"
    analysis=(f"# 合成评注\n\nSoUrCe   EnTrY: https://notion.so/x-{a.swapcase()}\n对应日期范围: 2026-12-05 → 2026-12-06\n天气:\n\n"
              f"[原日记跳页卡](../{diary_path})\n\n[原日记 ID 卡](https://app.notion.com/p/renamed-{a.lower()})\n\n"
              "## [纸张](../paper.md)\n\n**墨色**仍清晰，见[前篇](../other%20note.md)、[包外注](../../lost%20note.md)与[外部页面](https://example.invalid/other.md)。\n\n"
              "> \n> 第一行\n>\n>\n> 第二行\n>\n> [第三行](https://notion.so/quoted)\n>\n\n"
              "| **项** | 值 |\n| --- | --- |\n| [纸](../paper.md) | **折\\|线**<br>第二格 |\n\n"
              "- [纸边](https://app.notion.com/p/edge)\n\nQ1：[颜色呢？](../colour.md)\n\n---")
    entries=[(prefix+"纸页 "+a+".md",diary),(prefix+"相片/纸 页.png",picture("PNG"))]
    replies=[("回应/随记 "+r+".md",analysis)]
    if not whole:return [("diary.zip",zipped(entries)),("reply.zip",zipped(replies))]
    image = "相片/纸.heic" if heic else "相片/纸.png"
    sample = picture("PNG")
    if heic:
        sample = synthetic_heic()[0] if photo_import.HEIF_AVAILABLE else b"fictional"
    entries.extend([(prefix+"截断 "+b+".md","# 第二纸页\n\n当年 AI 回应: 合成评注 (../回应/reply.md)\n\n![]("+image+")\n正文二"),
                    (prefix+"空页.md","# 空页"),(prefix+image,sample),
                    ("主页.md","# 虚构数据库\n\n这里是虚构测试资料。\n\n---\n## 目录\n[日记](Journal.csv)"),("Journal.csv","篇名,日期\n"),
                    ("纸页·日记 "+c+"_all.csv","篇名,创建时间,写作日期\n第二纸页,2001,2026/12/06 21:30\n"),
                    ("回应_all.csv","回应标题,创建日期\n合成评注,2026-12-07\n")])
    replies[0]=("回应/reply.md",analysis)
    replies.append(("评注二.md","# 第二回应\n\n关 联 日 记: https://notion.so/x-"+a+"\n\n虚构第二回应"))
    return [("whole.zip",zipped(entries+replies))]


CONTRACT=json.loads(Path(__file__).with_name("v131_contract.json").read_text(encoding="utf8"))


def photo_package(work):
    """虚构测试资料，跨端使用同一份真实导出的 ZIP。"""
    source=work/"photo-source"
    with closing(db.connect(source,create=True)) as con:
        files=[("pic.md","# 虚构图页\n\n日记日期: 2031-01-01\n\n纸页\n![](p.png)\n![](q.png)\n![](x.heic)"),
               ("p.png",picture("PNG")),("q.png",picture("PNG")),("x.heic",synthetic_heic()[0])]
        temp=source/"import_tmp"
        token=batch.preview_batch(con,source,*upload([("photos.zip",zipped(files))]),temp)["preview_token"]
        result=batch.commit_batch(con,source,temp,token,dict(preview_token=token,idempotency_key=token,items=[dict(id="0")]))
        with db.transaction(con):
            for key,(raw,precision) in zip(result["photo_ids"],CONTRACT["dates"]):
                con.execute("UPDATE photos SET taken_date_raw=?,date_precision=? WHERE photo_id=?",(raw,precision,key))
    pack=work/"photo-package.zip"
    archive_export.build_readable_zip(source,pack)
    return pack


def synthetic_pair():
    """虚构测试资料. Only the absent-decoder branch may consume this placeholder."""
    jpeg, raw = picture("JPEG"), b"fictional placeholder"
    display = "../photos/view.jpg"
    pair = dict(path="../photos/originals/view.heic", sha256=db.digest(raw),
                display_sha256=db.digest(jpeg))
    dates = dict(zip(["../photos/a.png", "../photos/b.png"],
                     (dict(taken_date_raw=d, date_precision=p) for d,p in CONTRACT["dates"])))
    meta = dict(entry_id="F999", photo_originals={display:pair}, photo_dates=dates)
    text = "---\n"+"".join(k+": "+json.dumps(v)+"\n" for k,v in meta.items())+"---\n\n"
    text += "# 虚构图页\n\n虚构测试资料\n![](../photos/a.png)\n![](../photos/b.png)\n![]("+display+")"
    return zipped([("entries/pic.md",text),("photos/a.png",picture("PNG")),
                   ("photos/b.png",picture("PNG")),("photos/view.jpg",jpeg),
                   ("photos/originals/view.heic",raw)])


class BatchImportTests(unittest.TestCase):
    def setUp(self):
        checks=db.local(db.DATA/"checks")
        checks.mkdir(exist_ok=True,parents=True)
        self.work=Path(self.enterContext(TemporaryDirectory(dir=checks)))
        self.root=self.work/"fixture"
        self.c=self.enterContext(closing(db.connect(self.root,create=True)))
        self.tmp=self.root/"import_tmp"

    def preview(self,files):
        return batch.preview_batch(self.c,self.root,*upload(files),self.tmp)

    def payload(self,p):
        return dict(preview_token=p["preview_token"],idempotency_key="test-"+p["preview_token"],
                    items=[{"id":r["id"]} for r in p["items"] if r["selected_default"]])

    def commit(self,p):
        return batch.commit_batch(self.c,self.root,self.tmp,p["preview_token"],p)

    @patch("socket.socket.connect", side_effect=AssertionError("unexpected network connection"))
    def test_documents_dates_and_verbatim_text(self, connect):
        p=self.preview([("2026-06-02_.txt","  一段\n\n————\n".encode()),
                        ("x.md","---\ntitle_raw: ''\ndate: 2025年5月\n---\n# 展示题\n\n  二段".encode()),
                        ("table.csv",'标题,日期,内容\n表格,2026/2/28,"三段\n  四段"\n'.encode()),
                        ("unknown.md","# 候选\n\n五段\n![外链](https://example.invalid/photo.png)".encode())])
        self.assertFalse(self.c.execute("SELECT 1 FROM entries").fetchone())
        by={r["path"]:r for r in p["items"]}
        self.assertEqual((by["x.md"]["title_raw"],by["x.md"]["entry_date"]),("","2025-05"))
        self.assertEqual(by["2026-06-02_.txt"]["title_raw"],"")
        self.assertEqual(by["unknown.md"]["title_raw"],"候选")
        self.assertEqual(len(by["unknown.md"]["warnings"]),2)
        malformed=self.preview([("bad.md",b"---\nentry_date: 2026-02-30\ndate_precision: exact\n---\nfiction")])["items"][0]
        self.assertEqual((malformed["entry_date"],malformed["date_precision"]),("","unknown"))
        self.assertTrue(malformed["warnings"])
        result=self.commit(self.payload(p))
        self.assertEqual((result["imported_entries"],result["imported_photos"]),(4,0))
        self.assertEqual([r[0] for r in self.c.execute("SELECT text_raw FROM paragraphs WHERE entry_id=(SELECT entry_id FROM entries WHERE entry_date='2026-06-02') ORDER BY seq_no")],["  一段","","————"])
        self.assertEqual({r[0] for r in self.c.execute("SELECT kind FROM sources")},{"markdown_import"})
        connect.assert_not_called()

    def test_notion_nested_idempotency_and_rollback(self):
        png=picture("PNG")
        part=zipped([("Journal/Leaf "+"a"*32+".md","![封面](my%20photo.png)\n第一段\n![细节](my%20photo.png)"),
                     ("Journal/my photo.png",png),("Journal.csv",'Name,Date\nLeaf,"June 2, 2026"\n'),
                     ("Other.md","# Other\n\nDate: 2026.6.3 → 2026.6.5\n\n  第二篇")])
        files=[("Export.zip",zipped([("Part-1.zip",part)]))]
        p=self.preview(files)
        self.assertEqual([(r["title_raw"],r["entry_date"]) for r in p["items"]],[("Leaf","2026-06-02"),("Other","2026-06-03")])
        self.assertTrue(p["skipped"]);self.assertTrue(p["items"][1]["warnings"])
        payload=self.payload(p)
        with patch.object(importer,"photo_link",side_effect=ValueError("injected")),self.assertRaises(ValueError):
            self.commit(payload)
        self.assertEqual(list((self.root/"photos_orig").iterdir()),[])
        for table in ("entries","photos","sources","import_jobs"):
            self.assertEqual(self.c.execute("SELECT count(*) FROM "+table).fetchone()[0],0)
        bad={**payload,"items":[{"id":"0"},{"id":"1","entry_date":"2026-02-30","date_precision":"exact"}]}
        with self.assertRaises(ValueError):self.commit(bad)
        result=self.commit(payload)
        self.assertEqual(self.commit(payload),result)
        self.assertFalse((self.tmp/p["preview_token"]).exists())
        with self.assertRaises(ValueError):self.commit(bad)
        self.assertEqual([tuple(r) for r in self.c.execute("SELECT placement,anchor_para_id,confirmed_by_user FROM entry_photo_links ORDER BY link_id")],
                         [("hero_before_text",None,1),("after_paragraph","F001-P1",1)])
        self.assertEqual(self.c.execute("SELECT written_time_raw FROM entries WHERE title_raw='Other'").fetchone()[0],"2026.6.3 → 2026.6.5")
        self.assertEqual(self.preview(files)["summary"]["duplicates"],2)
        same=self.preview([("1.txt",b"same"),("2.txt",b" same ")])
        self.assertEqual(same["items"][1]["duplicate_of"],"batch")
        version=self.preview([("2026-06-02_Leaf.txt",b"revised text")])["items"][0]
        self.assertEqual(version["duplicate_of"],"F001")
        self.assertFalse(version["selected_default"])

    def test_contract_identity(self):
        files=[(name,text) for name,(text,_) in CONTRACT["titles"].items()]
        p=self.preview([("fixture.zip",zipped(files+[("conflict.md",CONTRACT["conflict"])]))])
        expected={name:title for name,(_,title) in CONTRACT["titles"].items()}
        with self.subTest("classification"):
            self.assertEqual([r["path"] for r in p["responses"]],[])
        with self.subTest("conflict"):
            self.assertIn("身份冲突",str(p["skipped"]))
        with self.subTest("preview"):
            self.assertEqual({r["path"]:r["title_raw"] for r in p["items"]},expected)
        self.commit(self.payload(p))
        pack=self.work/"readable.zip"
        archive_export.build_readable_zip(self.root,pack)
        again=self.preview([("archive.zip",pack.read_bytes())])
        self.assertCountEqual([i["title_raw"] for i in again["items"]],expected.values())

    def test_contract_matches(self):
        def preview(key):
            return self.preview([(name,text.encode()) for name,text in CONTRACT[key].items()])
        seed=preview("seed")
        saved=self.commit(dict(self.payload(seed),items=[{"id":i["id"]} for i in seed["items"]],
                               responses=[{"id":r["id"]} for r in seed["responses"]]))
        first,_,unique=saved["entry_ids"]
        p=preview("review")
        rows,replies=p["items"],p["responses"]
        self.assertEqual([i["duplicate_reason"] for i in rows],CONTRACT["reasons"])
        self.assertEqual([i["duplicate_of"] for i in rows],[first,first,unique])
        with self.subTest("response"):
            self.assertEqual([bool(r["duplicate_of"]) for r in replies],CONTRACT["replyDuplicate"])
            self.assertEqual(replies[3]["duplicate_of"],saved["response_ids"][0])
        with self.subTest("preview"):
            self.assertEqual([bool(r["targets"][0]["entry_id"]) for r in replies[:3]],CONTRACT["autolink"])
            self.assertTrue(all("歧义" in str(i["warnings"]) for i in rows[:2]))
        result=self.commit(dict(self.payload(p),responses=[{"id":r["id"]} for r in replies[:3]]))
        links=[self.c.execute("SELECT entry_id FROM entry_ai_links WHERE response_id=?",(k,)).fetchone()[0]
               for k in result["response_ids"]]
        self.assertEqual(links,[None,None,unique])
        again=preview("review")
        new=self.commit(dict(self.payload(again),items=[{"id":"0"}],responses=[{"id":"r0"}]))
        self.assertEqual(self.c.execute("SELECT entry_id FROM entry_ai_links WHERE response_id=?",
                                        new["response_ids"]).fetchone()[0],new["entry_ids"][0])

    def test_contract_photos(self):
        files=[*CONTRACT["photos"].items(),("p.png",picture("PNG"))]
        result=self.commit(self.payload(self.preview([("old.zip",zipped(files))])))
        def dates(ids):
            return [list(self.c.execute("SELECT taken_date_raw,date_precision FROM photos WHERE photo_id=?",(pid,)).fetchone())
                    for pid in ids]
        with self.subTest("external and legacy"):
            self.assertEqual(dates(result["photo_ids"]),[CONTRACT["dates"][1]]*2)

    def check_missing_decoder(self, data):
        self.assertFalse(photo_import.HEIF_AVAILABLE)
        p=self.preview([("readable.zip",data)])
        self.assertRegex(str(p["items"][0]["warnings"]),"HEIC.*无法保留.*JPEG.*补挂")
        payload=self.payload(p)
        result=self.commit(payload)
        self.assertEqual(self.commit(payload),result)
        self.assertEqual((result["imported_entries"],result["imported_photos"]),(1,2))
        self.assertEqual(self.c.execute("SELECT count(*) FROM entry_photo_links").fetchone()[0],2)
        self.assertEqual([list(row) for row in self.c.execute(
            "SELECT taken_date_raw,date_precision FROM photos ORDER BY photo_id")], CONTRACT["dates"])
        self.assertEqual({p.suffix for p in (self.root/"photos_orig").iterdir()},{".png"})
        self.assertEqual(list(self.root.rglob("*.jpg")),[])

    def test_no_jpeg_substitution(self):
        with patch.object(photo_import,"HEIF_AVAILABLE",False):
            self.check_missing_decoder(synthetic_pair())

    def test_real_zip_when_supplied(self):
        path = os.environ.get("LA_HEIC_SAMPLE")
        if path:
            data = Path(path).read_bytes()
            with ZipFile(BytesIO(data)) as z:
                member, = [n for n in z.namelist() if n.endswith(".heic")]
                self.assertEqual(z.read(member)[4:8],b"ftyp")
                self.assertTrue(any(n.endswith(".jpg") for n in z.namelist()))
            self.check_missing_decoder(data)
        else:
            self.skipTest("cross-environment sample not supplied")

    def test_raw_heic_without_decoder(self):
        with patch.object(photo_import,"HEIF_AVAILABLE",False):
            with self.assertRaisesRegex(ValueError,"HEIC/HEIF"):
                photo_import.inspect("sample.heic",b"fictional")
            p=self.preview([("raw.zip",zipped([("page.md","# Fiction\n\nText\n![](p.heic)"),
                                               ("p.heic",b"fictional")]))])
            self.assertIn("HEIC",str(p["items"][0]["warnings"]))
            self.assertEqual(self.commit(self.payload(p))["imported_photos"],0)

    def test_optional_decoder_native_failure(self):
        import builtins
        import runpy
        original=builtins.__import__
        def native(name,*args,**kwargs):
            if name=="pillow_heif":
                raise failure("fictional loader error")
            return original(name,*args,**kwargs)
        for failure in (ImportError,OSError):
            with self.subTest(failure=failure), patch("builtins.__import__",native):
                env=runpy.run_path(photo_import.__file__,run_name="studio.backend.optional_photo")
                self.assertFalse(env["HEIF_AVAILABLE"])

    def test_duplicate_added_after_preview(self):
        diary=("unique.md",CONTRACT["review"]["unique.md"].encode())
        self.commit(self.payload(self.preview([diary])))
        pending=self.preview([diary,("u.md",CONTRACT["review"]["u.md"].encode())])
        self.assertTrue(pending["responses"][0]["targets"][0]["entry_id"])
        self.commit(dict(self.payload(self.preview([diary])),items=[{"id":"0"}]))
        confirmation=dict(self.payload(pending),responses=[{"id":"r0"}])
        with self.assertRaises(batch.BatchError) as caught:
            self.commit(confirmation)
        self.assertEqual(caught.exception.detail["code"],"duplicate_changed")
        self.assertEqual(caught.exception.detail["conflicts"][0]["links"][0]["target_ids"],["F001","F002"])
        result=self.commit(dict(confirmation,conflict_token=caught.exception.detail["conflict_token"],idempotency_key="reviewed"))
        self.assertIsNone(self.c.execute("SELECT entry_id FROM entry_ai_links WHERE response_id=?",
                                         result["response_ids"]).fetchone()[0])

    def test_readable_round_trip(self):
        source=self.work/"export-source"
        fixture_seed.seed(source)
        png=picture("PNG")
        with closing(db.connect(source)) as c:
            photo=photo_import.save(c,source,dict(key="picture",mode="single"),[("test.png",png)])["photo_ids"][0]
            with db.transaction(c):
                c.execute("UPDATE entries SET title_raw='',entry_date='2020-03',date_precision='month' WHERE entry_id='F001'")
                c.execute("UPDATE paragraphs SET text_raw='    ————————' WHERE para_id='F001-P1'")
                c.execute("UPDATE paragraphs SET text_raw='Date: June 2, 2026' WHERE para_id='F002-P1'")
                c.execute("UPDATE paragraphs SET text_raw='![正文中的标记](missing.png)' WHERE para_id='F003-P1'")
                c.execute("UPDATE paragraphs SET text_raw='' WHERE para_id=(SELECT para_id FROM paragraphs WHERE entry_id='F004' ORDER BY seq_no DESC LIMIT 1)")
                for where,anchor in [("hero_before_text",None),("after_paragraph","F001-P1"),("entry_level",None)]:
                    importer.photo_link(c,dict(entry_id="F001",photo_id=photo,placement=where,anchor_para_id=anchor,confirmed_by_user=True),importer.next_id(c,"photo_link"),db.now())
            def records(con):
                return sorted((r["title_raw"],r["entry_date"],r["date_precision"],[p[0] for p in con.execute(
                    "SELECT text_raw FROM paragraphs WHERE entry_id=? ORDER BY seq_no",(r["entry_id"],))]) for r in con.execute("SELECT * FROM entries"))
            def relations(con):
                return sorted(tuple(r) for r in con.execute("""SELECT coalesce(e.title_raw,''),coalesce(a.title_raw,''),l.link_status,coalesce(l.note,'')
                    FROM entry_ai_links l LEFT JOIN entries e USING(entry_id) LEFT JOIN ai_responses a USING(response_id)"""))
            def replies(con):
                return {r[0]:json.loads(r[1]) for r in con.execute("SELECT title_raw,blocks_json FROM ai_responses")}
            expected_links,expected_replies=relations(c),replies(c)
            expected=records(c)
        pack=self.work/"readable.zip"
        archive_export.build_readable_zip(source,pack)
        p=self.preview([("archive.zip",pack.read_bytes())])
        self.assertEqual(len(p["items"]),8)
        for name in ("README.md","quotes.md","photos/index.md"):
            self.assertTrue(any(name in r["path"] for r in p["skipped"]))
        self.assertTrue(any(".svg" in w for r in p["items"] for w in r["warnings"]))
        payload=self.payload(p)
        payload["responses"]=[{"id":r["id"]} for r in p["responses"]]
        result=self.commit(payload)
        self.assertEqual(result["imported_responses"],3)
        self.assertEqual(relations(self.c),expected_links)
        actual=replies(self.c)
        self.assertEqual(actual,expected_replies)
        self.assertEqual(records(self.c),expected)
        self.assertEqual(result["imported_photos"],3)
        self.assertEqual(next((self.root/"photos_orig").iterdir()).read_bytes(),png)
        self.assertEqual({r[0] for r in self.c.execute("SELECT placement FROM entry_photo_links")},{"hero_before_text","after_paragraph","entry_level"})

    def test_pair_and_whole_notion_archives(self):
        pair=self.preview(notion_samples())
        self.assertEqual(len(pair["items"]),1)
        self.assertEqual(pair["responses"][0]["targets"][0]["title_raw"],"合成纸页")
        p=self.preview(notion_samples(True))
        self.assertEqual((len(p["items"]),len(p["responses"])),(2,2))
        one,two=p["items"]
        self.assertEqual((one["entry_date"],one["written_time_raw"]),("2026-12-05","@2026年12月5日 23:18"))
        self.assertEqual(one["excerpt"],"我：你好\n第二句\n第三句")
        self.assertEqual(one["stripped_properties"],["日记日期","当年 AI 回应"])
        self.assertEqual(two["entry_date"],"2026-12-06")
        self.assertEqual(two["photo_count"],1)
        self.assertIn({"path":"主页.md","reason":"Notion 导航主页，已跳过"},p["skipped"])
        self.assertTrue(any(s["reason"]=="没有正文" for s in p["skipped"]))
        self.assertEqual([t["title_raw"] for t in p["responses"][0]["targets"]],["合成纸页","第二纸页"])
        payload=self.payload(p)
        payload["responses"]=[{"id":r["id"]} for r in p["responses"]]
        result=self.commit(payload)
        self.assertEqual((result["imported_entries"],result["imported_photos"],result["imported_responses"]),(2,3,2))
        self.assertEqual(self.commit(payload),result)
        self.assertEqual([r[0] for r in self.c.execute("SELECT anchor_para_id FROM entry_photo_links")],["F001-P2"]*2+[None])
        links=self.c.execute("SELECT entry_id,response_id FROM entry_ai_links ORDER BY entry_id,response_id").fetchall()
        a,b=result["entry_ids"]
        first,second=result["response_ids"]
        self.assertEqual([tuple(l) for l in links],sorted([(a,first),(a,second),(b,first)]))
        response=json.loads(self.c.execute("SELECT blocks_json FROM ai_responses WHERE response_id=?",(first,)).fetchone()[0])
        self.assertEqual(response[0],{"type":"heading","level":2,"text":"纸张"})
        self.assertEqual(response[1]["runs"],[["bold","墨色"],["text","仍清晰，见前篇、包外注与[外部页面](https://example.invalid/other.md)。"]])
        quote=next(b for b in response if b["type"]=="quote")
        self.assertEqual(archive_export.block_text(quote),"第一行\n\n第二行\n第三行")
        self.assertEqual(next(b["rows"] for b in response if b["type"]=="table"),[["**项**","值"],["纸","**折|线**\n第二格"]])
        self.assertIn({"type":"bullet","text":"纸边"},response)
        self.assertIn({"type":"user_followup","followup_id":"Q1","text":"颜色呢？"},response)
        again=self.preview(notion_samples(True))
        self.assertTrue(all(not r["selected_default"] for r in again["items"]+again["responses"]))
        self.assertEqual([t["entry_id"] for t in again["responses"][0]["targets"]],["F001","F002"])
        self.assertTrue(all(r[0]=="markdown_import" for r in self.c.execute("SELECT kind FROM sources JOIN ai_responses USING(source_id)")))

    def test_navigation_keeps_diary_content(self):
        link="[日记](Journal.csv)"
        accepted="# 导航\n\n---\n***\n___\n## 目录\n"+link+"\n[同批篇目](dated.md)\n甲\n乙\n"+"纸"*198
        documents=[
            ("navigation.md",accepted),
            ("long.md",accepted+"纸"),
            ("four.md","# 四行\n\n"+link+"\n甲\n乙\n丙\n丁"),
            ("missing.md","# 缺页\n\n"+link+"\n[缺页](absent.md)"),
            ("text-link.md","# 文本\n\n"+link+"\n[正文](plain.txt)"),
            ("dated.md","# 有日期\n\n日记日期: 2026-12-05\n\n"+link),
            ("frontmatter.md","---\n---\n\n# 虚构记录\n\n"+link),
        ]
        files=[("Journal.csv","篇名,日期\n"),("plain.txt","虚构测试资料"),*documents]
        preview=self.preview([(name,body.encode()) for name,body in files])
        self.assertEqual({row["path"] for row in preview["items"]},{name for name,_ in files[1:] if name!="navigation.md"})
        self.assertIn({"path":"navigation.md","reason":"Notion 导航主页，已跳过"},preview["skipped"])

    def test_relative_forward_links_and_eight_entries(self):
        ids=[f"{i:032x}" for i in range(8)]
        files=[(f"notes/{i}.md",f"# 页{i}\n\n记录日期: 2026-12-05\n当年 AI 回应: [纸评](../reply%20one.md)\n\n虚构正文 {i}".encode()) for i in ids]
        files.append(("reply one.md",b"# Reply\n\nbody"))
        p=self.preview(files)
        self.assertEqual((len(p["items"]),len(p["responses"])),(8,1))
        self.assertEqual(len(p["responses"][0]["targets"]),8)
        receipts=self.commit(self.payload(p))
        self.assertEqual(receipts["imported_responses"],0)
        again=self.preview(files)
        self.assertEqual(len({t["entry_id"] for t in again["responses"][0]["targets"]}),8)
        follow=self.payload(again)
        follow["responses"]=[{"id":"r0","response_date":"2026-12-05"}]
        self.assertEqual(self.commit(follow)["imported_entries"],0)
        self.assertEqual(self.c.execute("SELECT count(*) FROM entry_ai_links WHERE link_status='linked'").fetchone()[0],8)

    def test_response_only_and_date_suffixes(self):
        p=self.preview(notion_samples()[1:])
        self.assertEqual((p["summary"],len(p["responses"])),({"entries":0,"duplicates":0},1))
        self.assertTrue(p["responses"][0]["selected_default"])
        self.assertEqual(p["responses"][0]["targets"],[])
        payload=self.payload(p)
        payload.update(items=[],responses=[dict(id=p["responses"][0]["id"],response_date="2030")])
        result=self.commit(payload)
        self.assertEqual(result["imported_entries"],0)
        self.assertEqual(tuple(self.c.execute("SELECT entry_id,link_status FROM entry_ai_links").fetchone()),(None,"orphan_missing_input"))
        text=self.c.execute("SELECT blocks_json FROM ai_responses").fetchone()[0]
        self.assertNotIn("原日记跳页卡",text)
        self.assertNotIn("原日记 ID 卡",text)
        for raw in ("2026年12月5日 下午11:18","2026-12-05 23:18","2026/12/05 21:30","2026年12月5日 星期六",*["2026-12-05"+sep+"2026-12-06" for sep in ("→","->","–","—","~")]):
            self.assertEqual(batch.parsed_date(raw),("2026-12-05","exact",raw))

    def test_reply_cards_and_readable_quote_round_trip(self):
        files=[("note.md","# 虚构日记\n\n当年 AI 回应: [评注](Reply.md)\n\n虚构正文"),
               ("Reply.md","# 虚构评注\n\n[已配对卡片](note.md)\n\n[未配对卡片](other.md)\n\n"
                "[外链卡片](https://example.invalid/note.md)\n\n[非 Notion 主机](https://notion.so.example.invalid/p/leaf.md)\n\n"
                "> 甲\n>\n>\n>\n> 乙")]
        p=self.preview([(name,body.encode()) for name,body in files])
        payload=self.payload(p)
        payload["responses"]=[{"id":p["responses"][0]["id"]}]
        self.commit(payload)
        raw=self.c.execute("SELECT blocks_json FROM ai_responses").fetchone()[0]
        blocks=json.loads(raw)
        self.assertEqual([archive_export.block_text(b) for b in blocks],[
            "未配对卡片","[外链卡片](https://example.invalid/note.md)",
            "[非 Notion 主机](https://notion.so.example.invalid/p/leaf.md)","甲\n\n\n乙"])

        preserved=[
            {"type":"paragraph","text":"[虚构日记](note.md)"},
            {"type":"quote","runs":[["break",""],["text","甲"],["break",""],["break",""],["text","乙"],["break",""]]},
        ]
        for include_original in (False,True):
            with self.subTest(include_original=include_original):
                blocks=[*preserved,{"type":"table","cells":[[[{"type":"paragraph","text":"虚构格"}]]]}] if include_original else preserved
                with db.transaction(self.c):
                    self.c.execute("UPDATE ai_responses SET blocks_json=?",(json.dumps(blocks,ensure_ascii=False),))
                pack=self.work/("with-original.zip" if include_original else "from-markdown.zip")
                archive_export.build_readable_zip(self.root,pack)
                with ZipFile(pack) as z:
                    reply=next(name for name in z.namelist() if "/ai_responses/" in name)
                    self.assertEqual("original_blocks:" in z.read(reply).decode(),include_original)
                fresh=self.work/("with-original" if include_original else "from-markdown")
                with closing(db.connect(fresh,create=True)) as c:
                    stage=fresh/"import_tmp"
                    preview=batch.preview_batch(c,fresh,*upload([("readable.zip",pack.read_bytes())]),stage)
                    payload=self.payload(preview)
                    payload["responses"]=[{"id":preview["responses"][0]["id"]}]
                    batch.commit_batch(c,fresh,stage,preview["preview_token"],payload)
                    self.assertEqual(json.loads(c.execute("SELECT blocks_json FROM ai_responses").fetchone()[0]),blocks)

    def test_archive_limits(self):
        link=ZipInfo("link");link.external_attr=0o120777<<16
        for name in ("../outside","/absolute","C:/absolute",link):
            with self.assertRaises(ValueError):self.preview([("a.zip",zipped([(name,b"x")]))])
        with self.assertRaises(ValueError):self.preview([("a.zip",zipped([("b.zip",zipped([("c.zip",b"")]))]))])
        with patch.object(batch,"EXPANDED",20),self.assertRaises(ValueError):
            self.preview([("a.zip",zipped([("small.txt",b"x"*21)]))])
        with patch.object(batch,"MAX_FILES",1),self.assertRaises(ValueError):
            self.preview([("a.zip",zipped([("a.txt",b"x"),("b.txt",b"x")]))])

    def test_notion_property_block_and_csv_heading_fallback(self):
        preview = self.preview([
            ("Other_all.csv", b"Name,Date\nFull exported title,2020-01-01\n"),
            ("Journal_all.csv", b"Name,Date\nFull exported title,2026-06-03\n"),
            ("Journal/Full ex.md", "# Full exported title\n\n  完整标题匹配目录索引".encode()),
            ("props.md", "# 属性页\n\nCategory: 日常\nCreated: May 1, 2026\nDate: June 2, 2026\nTags: 苏州\n\n  原文保留".encode()),
            ("prose.md", "# 正文\n\n想法：留一张纸\n备注: 明天再读".encode()),
            ("mixed.md", "# 混合正文\n\nDate: June 5, 2026\n这行没有冒号\n\n余下正文".encode()),
        ])
        rows = {row["path"]: row for row in preview["items"]}
        self.assertEqual(rows["Journal/Full ex.md"]["entry_date"], "2026-06-03")
        self.assertEqual(rows["props.md"]["entry_date"], "2026-06-02")
        self.assertEqual(rows["props.md"]["excerpt"], "  原文保留")
        self.assertEqual(rows["prose.md"]["excerpt"], "想法：留一张纸\n备注: 明天再读")
        self.assertEqual(rows["mixed.md"]["date_precision"], "unknown")
        self.assertTrue(rows["mixed.md"]["excerpt"].startswith("Date: June 5, 2026\n这行没有冒号"))

    def test_skips_non_utf8_and_stores_blank_note_as_null(self):
        preview = self.preview([
            ("wrong.txt", "中文".encode("gbk")),
            ("wrong.md", b"\xff"),
            ("wrong.csv", b"\xff"),
            ("2026-06-02_OK.txt", b"First fixture diary"),
            ("2026-06-03_OK.txt", b"Second fixture diary"),
            ("2026-06-04_OK.txt", b"Third fixture diary"),
        ])
        self.assertEqual(len(preview["items"]), 3)
        self.assertEqual({item["path"] for item in preview["skipped"]}, {"wrong.txt", "wrong.md", "wrong.csv"})
        self.assertEqual({item["reason"] for item in preview["skipped"]}, {"非 UTF-8 编码，已跳过"})
        payload = self.payload(preview)
        for choice, note in zip(payload["items"], ("", " \t ", "  保留原注  ")):
            choice["backfill_note"] = note
        self.commit(payload)
        notes = [row[0] for row in self.c.execute("SELECT backfill_note FROM entries ORDER BY entry_date")]
        self.assertEqual(notes, [None, None, "  保留原注  "])

    def test_zip_cap_measures_bytes_despite_underreported_header(self):
        raw = bytearray(zipped([("small.txt", b"x" * 24)]))
        # This generated member declares one byte in its central directory.
        size = raw.index(b"PK\x01\x02") + 24
        raw[size:size+4] = (1).to_bytes(4, "little")
        with ZipFile(BytesIO(raw)) as archive:
            self.assertEqual(archive.infolist()[0].file_size, 1)
        with patch.object(batch, "EXPANDED", 20), self.assertRaisesRegex(ValueError, "^ZIP size limit$"):
            self.preview([("a.zip", bytes(raw))])

    def test_preview_permissions_expiry_and_restart(self):
        app=server.Application("fixture",self.root);app.host="127.0.0.1:31888"
        typ,body=upload([("demo.txt",b"fixture")])
        headers=dict(HTTP_ORIGIN="http://"+app.host,HTTP_X_LA_SESSION_TOKEN=app.token,CONTENT_TYPE=typ)
        status,_,error=invoke(app,"imports/batch-preview","POST",body,**headers,CONTENT_LENGTH=str(batch.BODY_LIMIT+1))
        self.assertEqual((status,json.loads(error)["error"]),(413,"批量上传上限为 256 MiB"))
        for endpoint,data,ctype in [("batch-preview",body,typ),("batch-commit",b"{}","application/json")]:
            def post(**kw):
                return invoke(app,"imports/"+endpoint,"POST",data,**(headers|{"CONTENT_TYPE":ctype}|kw))[0]
            self.assertEqual(post(HTTP_X_LA_SESSION_TOKEN=""),403)
            self.assertEqual(post(HTTP_ORIGIN="http://invalid"),403)
            self.assertEqual(post(HTTP_HOST="invalid"),404)
        p=self.preview([("demo.txt",b"fixture")])
        with patch.object(batch,"TTL",0):
            with self.assertRaises(ValueError):self.commit(self.payload(p))
            batch.cleanup(self.tmp)
        q=self.preview([("demo.txt",b"fixture")])
        self.assertFalse((self.tmp/p["preview_token"]).exists())
        self.assertFalse((self.tmp/q["preview_token"]).exists())
        with self.assertRaisesRegex(batch.BatchError,"过期"):
            self.commit(self.payload(p))
        # Legacy orphan cleanup must still work after moving previews to RAM.
        (self.tmp/("a"*32)).mkdir(parents=True)
        from studio.backend import workspace
        with workspace.own(self.root, "fixture") as lease:
            server.Application("fixture",self.root).startup_housekeeping(lease)
        self.assertEqual(list(self.tmp.iterdir()),[])
        with self.assertRaisesRegex(batch.BatchError,"过期"):
            self.commit(self.payload(q))
