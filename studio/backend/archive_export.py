"""Offline human-readable archives and restorable SQLite snapshots."""
from contextlib import closing
from datetime import datetime, timedelta, timezone
from collections import defaultdict
import json
from pathlib import Path
import re
from urllib.parse import quote

from . import backup_restore as backup, db, notion_import

build_backup_zip = backup.export_backup_zip


def quote_date(value):
    # Require a zoned instant. A bare date or local wall time has no known offset.
    if not isinstance(value, str) or not re.fullmatch(
            r"[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(?:\.[0-9]+)?(?:Z|[+-][0-9]{2}:[0-5][0-9])", value):
        return ""
    try:
        beijing = datetime.fromisoformat(value).astimezone(timezone(timedelta(hours=8)))
    except (ValueError, OverflowError):
        return ""
    return " · 摘于 " + beijing.date().isoformat()


def component(value):
    clean = re.sub(r'[<>:"/\\|?*\x00-\x1f\x7f]', "_", value)
    return clean[:64].rstrip(" .") or "_"


def identifier(value):
    safe = component(value)
    return safe if safe == value else safe + "_" + db.digest(value.encode())[:12]


def front(fields):
    def scalar(v):
        encoded = json.dumps(v,ensure_ascii=False)
        return re.sub(r"[\x7f-\x9f\u2028\u2029\ufeff]",lambda m: f"\\u{ord(m[0]):04x}",encoded)
    return "---\n" + "".join(k+": "+scalar(v)+"\n" for k,v in fields.items()) + "---\n\n"


def block_text(block):
    if not block.get("runs"):
        return block.get("text","")
    return "".join("\n" if kind=="break" else "\t" if kind=="tab" else value for kind,value in block["runs"])


def render_block(b):
    text = "".join("**"+v+"**" if k=="bold" else "\n" if k=="break" else "\t" if k=="tab" else v for k,v in b["runs"]) if b.get("runs") else block_text(b)
    kind = b["type"]
    if kind == "table":
        rows = b.get("rows") or [["<br>".join(map(block_text,cell)) for cell in row] for row in b.get("cells",[])]
        lines = ["| "+" | ".join(cell.replace("|",r"\|").replace("\n","<br>") for cell in row)+" |" for row in rows]
        if rows:
            lines.insert(1,"| "+" | ".join("---" for _ in rows[0])+" |")
        return "\n".join(lines)
    if kind=="user_followup":
        return "> 本人追问 "+b.get("followup_id","")+"\n> "+text.replace("\n","\n> ")
    if kind=="heading":
        return ("### " if b.get("level")==3 else "## ")+text
    if kind=="gap_notice":return "> [!NOTE]\n> "+text.replace("\n","\n> ")
    if kind=="quote":return "> "+text.replace("\n","\n> ")
    if kind=="bullet":
        return "- "+text
    return (text+"\n\n" if text else "")+"---" if kind=="rule" else text


def build_readable_zip(root, zip_path):
    root, path = db.local(root), db.local(zip_path)
    stamp = datetime.now(timezone.utc)
    prefix = stamp.strftime("LifeArchive_Readable_%Y%m%d/")
    with closing(db.connect(root)) as lock, db.transaction(lock), backup.snapshot_reader(root,lock.scope) as reader:
        if reader.execute("SELECT 1 FROM photo_purges").fetchone():
            raise ValueError("unfinished photo cleanup")
        s = backup.snapshot(reader)
        active = lambda table: [row for row in s[table] if row["deleted_at"] is None]
        paragraphs_by_entry = defaultdict(list)
        for p in sorted(s["paragraphs"],key=lambda p:p["seq_no"]):
            paragraphs_by_entry[p["entry_id"]].append(p)
        quotes_by_paragraph = defaultdict(list)
        for q in sorted(s["quotes"],key=lambda q:(q["char_start"],q["quote_id"])):
            if q["status"]=="user_confirmed":
                quotes_by_paragraph[q["para_id"]].append(q)
        entries, photos, sets = active("entries"), active("photos"), active("photo_sets")
        sources = {r["source_id"]:r for r in s["sources"]}
        ep = {e["entry_id"]:"entries/"+component(e["entry_date"] or "undated")+"_"+identifier(e["entry_id"])+"_"+
              component(e["title_raw"] or "无题")+".md" for e in entries}
        links = s["entry_ai_links"]
        replies = []
        rp = {}
        for r in s["ai_responses"]:
            rid = r["response_id"]
            original = [l for l in links if l["response_id"]==rid]
            visible = [l for l in original if not l["entry_id"] or l["entry_id"] in ep]
            if original and not visible:
                continue
            rp[rid] = "ai_responses/"+identifier(rid)+"_"+component(r["title_raw"] or "无题")+".md"
            replies.append((r,visible))
        counts = dict(entries=len(entries),photos=len(photos),responses=len(replies),quotes=0)
        with backup.output_zip(path) as archive:
            def put(name,data):
                archive.writestr(prefix+name,data)
            if not entries:
                put("entries/","")
            if not replies:
                put("ai_responses/","")
            originals = {}
            original_info = {}
            pp = {}
            photo_dates = {}
            for photo in photos:
                source = sources[photo["orig_source_id"]]
                rel = source["rel_path"]
                if not (backup.photo_import.SEED.fullmatch(rel) or backup.photo_import.ORIGINAL.fullmatch(rel)):
                    raise ValueError("photo source path")
                _, data = backup.photo_import.read_image(root, rel, source["sha256"])
                if db.digest(data)!=source["sha256"]:
                    raise ValueError("photo fingerprint")
                pid = photo["photo_id"]
                pp[pid] = "photos/"+component(photo["taken_date_raw"] or "undated")+"_"+identifier(pid)+Path(rel).suffix
                display = photo["derived_rel_path"]
                if display != rel:
                    if not backup.photo_import.DERIVED.fullmatch(display):
                        raise ValueError("display path")
                    originals[pid] = "originals/"+pp[pid].split("/",1)[1]
                    put("photos/"+originals[pid],data)
                    pp[pid] = pp[pid].rsplit(".",1)[0]+".jpg"
                    _, data = backup.photo_import.read_image(root, display)
                    original_info["../"+pp[pid]] = dict(path="../photos/"+originals[pid],
                        sha256=source["sha256"], display_sha256=db.digest(data))
                photo_dates["../"+pp[pid]] = {k:photo[k] for k in ("taken_date_raw","date_precision")}
                put(pp[pid],data)
            def original_link(pid):
                return f" · [原件]({quote(originals[pid])})" if pid in originals else ""
            index,grouped = ["# 照片"],set()
            for album in sets:
                index.extend(["## "+(album["title_raw"] or album["set_id"]),album["date_hint"] or "",album["set_note_raw"] or ""])
                for m in sorted(s["photo_set_items"],key=lambda x:x["item_order"]):
                    pid = m["photo_id"]
                    if m["set_id"]==album["set_id"] and pid in pp:
                        grouped.add(pid)
                        index.append(f"- [{pid}]({quote(pp[pid].split('/',1)[1])})"+original_link(pid))
            index.append("## 独立散照")
            for p in photos:
                pid = p["photo_id"]
                if pid not in grouped:
                    index.append(f"- [{pid}]({quote(pp[pid].split('/',1)[1])}) · {p['taken_date_raw'] or '日期未详'} · {p['date_precision']} · {p['caption_raw'] or ''}"+original_link(pid))
            put("photos/index.md","\n\n".join(index))
            for r,visible in replies:
                fields = {k:r[k] for k in ("response_id","title_raw","response_date")}
                fields["links"] = [{k:l[k] for k in ("entry_id","link_status","note")} for l in visible]
                blocks=json.loads(r["blocks_json"])
                markdown="\n\n".join(map(render_block,blocks))
                if notion_import.blocks(markdown.split("\n"))!=blocks:
                    fields["original_blocks"]=blocks
                put(rp[r["response_id"]],front(fields)+"# "+(r["title_raw"] or "无题")+"\n\n"+
                    markdown)
            quotes = ["# 已确认摘句"]
            for e in sorted(entries,key=lambda r:(not r["entry_date"],r["entry_date"],r["entry_id"])):
                eid = e["entry_id"]
                fields = {k:e[k] for k in ("entry_id","title_raw","entry_date","date_precision","created_at","written_time_raw","backfill_note")}
                fields["ai_status"] = [dict(status=l["link_status"],note=l["note"]) for l in links if l["entry_id"]==eid and l["response_id"] is None]
                fields["source_kind"] = sources.get(e["source_id"],{}).get("kind")
                fields["responses"] = [dict(response_id=l["response_id"],path="../"+rp[l["response_id"]]) for l in links
                                       if l["entry_id"]==eid and l["response_id"] in rp]
                placed = [l for l in s["entry_photo_links"] if l["entry_id"]==eid and l["confirmed_by_user"] and l["photo_id"] in pp]
                def pictures(placement,anchor=None):
                    return ["../"+pp[l["photo_id"]] for l in placed if l["placement"]==placement and l["anchor_para_id"]==anchor]
                paired = {"../"+pp[l["photo_id"]] for l in placed}
                if paired:
                    fields["photo_dates"] = {key:photo_dates[key] for key in sorted(paired)}
                if paired.intersection(original_info):
                    fields["photo_originals"] = {key:original_info[key] for key in sorted(paired.intersection(original_info))}
                fields["photos"] = pictures("entry_level")
                image = lambda rel:"![]("+quote(rel)+")"
                heading = [*map(image,pictures("hero_before_text")),"# "+(e["title_raw"] or "无题")]
                body = []
                fields['body_image_lines'] = []
                for p in paragraphs_by_entry[eid]:
                    body.append(p["text_raw"])
                    for rel in pictures("after_paragraph",p["para_id"]):
                        marker=image(rel)
                        fields['body_image_lines'].append([len(body),marker])
                        body.append(marker)
                    for q in quotes_by_paragraph[p["para_id"]]:
                        quotes.append(f"{e['entry_date'] or '日期未详'} · [{eid}]({quote(ep[eid])}) · 第 {p['seq_no']} 段"
                                      + quote_date(q["created_at"]) + "\n\n" + q["quote_text"])
                        counts["quotes"]+=1
                put(ep[eid],front(fields)+"\n\n".join(heading)+"\n\n"+"\n".join(body))
            put("quotes.md","\n\n".join(quotes))
            omitted = sum(len(s[t])-len(active(t)) for t in ("entries","photos","photo_sets"))
            put("README.md",f"# Life Archive 十年可读包\n\n{stamp.isoformat()} · {lock.scope}\n\n"+
                ("虚构测试资料\n\n" if lock.scope=="fixture" else "")+
                "解压后用文本编辑器或 Markdown 阅读器打开日记。原图在 photos，历史回应单独存放。\n\n"+
                f"日记 {counts['entries']}，摘句 {counts['quotes']}，照片 {counts['photos']}，历史回应 {counts['responses']}。暂存箱排除 {omitted} 项。")
    return backup.zip_receipt(path,counts)
