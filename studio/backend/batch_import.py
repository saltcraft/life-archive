"""Stage user-selected local documents and commit their confirmed contents together."""
import csv
from binascii import crc32
from collections import defaultdict
from copy import copy
from email import policy
from email.parser import BytesParser
from io import BytesIO, StringIO
import json
from pathlib import PurePosixPath
import posixpath
import re
import secrets
import stat
import time
from threading import Lock, Timer
from urllib.parse import unquote
import zipfile

from PIL import Image

from . import archive_export, db, importer, photo_import, notion_import as notion

UPLOAD = 256 * 1024**2
BODY_LIMIT = UPLOAD + 256 * 1024
EXPANDED = 512 * 1024**2
csv.field_size_limit(UPLOAD)
MAX_FILES = 2000
TTL = 900
TOKEN = re.compile(r"[0-9a-f]{32}")
IMAGE = notion.IMAGE
DATE = re.compile(r"(?<!\d)(\d{4})(?:[-/.年](\d{1,2})(?:[-/.月](\d{1,2})日?|月)?|年)?(?!\d)")
MONTHS = "January February March April May June July August September October November December".split()
TITLE_KEYS = ("title","name","标题","名称","原题","篇名","日记标题","回应标题")
BODY_KEYS = ("content","body","正文","内容","text")


def safe_name(name):
    if not isinstance(name,str) or re.search(r"[\\:\x00-\x1f]",name) or any(
            p in ("",".","..") for p in name.split("/")):
        raise ValueError("invalid relative path")
    return name


def unpack(content_type, body, chains):
    if len(body)>BODY_LIMIT or re.search(r"[\r\n]",content_type):
        raise ValueError("upload limit")
    msg = BytesParser(policy=policy.default).parsebytes(b"Content-Type: "+content_type.encode("ascii")+b"\r\n\r\n"+body)
    files, paths = [], None
    for part in msg.iter_parts():
        if part.is_multipart() or part.get_content_disposition()!="form-data" or part.defects:
            raise ValueError("multipart")
        field = part.get_param("name",header="content-disposition")
        raw = part.get_payload(decode=True)
        if field=="files":
            if len(files)>=MAX_FILES:raise ValueError("ZIP member limit")
            files.append((part.get_filename(),raw))
        elif field=="manifest" and paths is None:
            paths=json.loads(raw)
            if not isinstance(paths,list):
                raise ValueError("manifest")
        else:
            raise ValueError("multipart field")
    if sum(len(data) for _,data in files)>UPLOAD:raise ValueError("upload limit")
    if not files or paths is not None and len(paths)!=len(files):
        raise ValueError("upload limit or manifest")
    output={}
    count=total=0

    def expand(name,data,chain):
        nonlocal count,total
        safe_name(name)
        if name.lower().endswith(".zip"):
            if len(chain)>2:
                raise ValueError("ZIP nesting")
            with zipfile.ZipFile(BytesIO(data)) as archive:
                count+=len(archive.infolist())
                if count>MAX_FILES:
                    raise ValueError("ZIP member limit")
                for member in archive.infolist():
                    safe_name(member.orig_filename.rstrip("/"))
                    if stat.S_ISLNK(member.external_attr>>16):
                        raise ValueError("ZIP link")
                    remaining = EXPANDED - total
                    if member.file_size > remaining:
                        raise ValueError("ZIP size limit")
                    if member.is_dir():
                        continue
                    if member.compress_type not in (zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED):
                        raise ValueError("unsupported ZIP compression")
                    # ZipExtFile normally stops at the declared size. Give it the
                    # actual budget and check the declaration and CRC ourselves.
                    bounded = copy(member)
                    bounded.file_size = remaining + 1
                    bounded.CRC = None
                    with archive.open(bounded) as src:
                        chunk = src.read(remaining + 1)
                    if len(chunk) > remaining:
                        raise ValueError("ZIP size limit")
                    if len(chunk) != member.file_size or crc32(chunk) != member.CRC:
                        raise ValueError("invalid ZIP member size or CRC")
                    total += len(chunk)
                    expand(posixpath.join(posixpath.dirname(name), member.filename), chunk, [*chain, member.filename])
        elif name in output:
            raise ValueError("duplicate path")
        else:
            output[name]=data
            chains[name]=chain
    for i,(name,data) in enumerate(files):
        name=safe_name(paths[i] if paths is not None else name)
        if not name.lower().endswith(".zip"):
            count+=1
            total+=len(data)
        expand(name,data,[name])
    if count>MAX_FILES:raise ValueError("ZIP member limit")
    if total>EXPANDED:raise ValueError("ZIP size limit")
    return output


def parsed_date(raw):
    raw=str(raw or "").strip()
    start=re.split(notion.RANGE,raw.lstrip("@").strip())[0].strip()
    tail=re.search(r"\s*(?:(?:上午|下午|晚上|早上)?\s*\d{1,2}:\d{2}(?::\d{2})?|(?:星期|周)[一二三四五六日天])(?:\s+(?:星期|周)[一二三四五六日天])?$",start)
    if tail:start=start[:tail.start()].strip()
    en=re.fullmatch(r"([A-Za-z]+) (\d{1,2}), (\d{4})(?:\s+(.+))?",start)
    if en and en[1].title() in MONTHS:
        start=f"{en[3]}-{MONTHS.index(en[1].title())+1:02}-{int(en[2]):02}"
    match=DATE.fullmatch(start)
    if not match:
        return None
    year,month,day=match.groups()
    precision="exact" if day else "month" if month else "year"
    value="-".join([year]+[str(int(v)).zfill(2) for v in (month,day) if v])
    try:
        importer.entry_date(value,precision)
    except ValueError:
        return None
    return value,precision,raw if re.search(notion.RANGE,raw) or tail or en and en[4] else None


def explicit_date(meta):
    if "entry_date" in meta and "date_precision" in meta:
        raw=meta["entry_date"]
        try:
            return importer.entry_date(str(raw) if raw is not None else None,meta["date_precision"]),meta["date_precision"]
        except ValueError:
            pass
    return None


def fingerprint(lines):
    return db.digest(" ".join(" ".join(lines).split()).encode())


def body_matches(c):
    paragraphs = defaultdict(list)
    for eid, text in c.execute("SELECT entry_id,text_raw FROM paragraphs JOIN entries USING(entry_id) WHERE deleted_at IS NULL ORDER BY entry_id,seq_no"):
        paragraphs[eid].append(text)
    matches = defaultdict(list)
    for eid, lines in paragraphs.items():
        matches[fingerprint(lines)].append(eid)
    return matches


def reply_matches(c):
    matches, dated = defaultdict(list), {}
    for rid, title, day, raw in c.execute("SELECT response_id,title_raw,response_date,blocks_json FROM ai_responses ORDER BY response_id"):
        matches[db.digest(db.encoded(json.loads(raw)))].append(rid)
        if day:
            dated.setdefault((day, title), rid)
    return matches, dated


def identify(items, replies, chains, files, pictures):
    # Keep graph nodes independent of parse order, generated IDs and archive matches.
    hashes = {}
    def source(path):
        if path not in hashes:
            hashes[path] = db.digest(files[path])
        return [chains[path], hashes[path]]

    nodes, links = {}, defaultdict(list)
    for row in items + replies:
        path = row["path"]
        locator = "file"
        if path not in files:
            path, _, number = path.rpartition("#")
            locator = "csv:" + number
        chain, sha = source(path)
        reply = "blocks" in row
        semantic = dict(body=row["blocks"] if reply else row["paragraphs"],
                        date=row["response_date"] if reply else row["entry_date"] or "",
                        precision=row.get("date_precision"), properties=row["stripped_properties"],
                        images=[source(key) for key in pictures[path]])
        nodes[row["id"]] = dict(kind="response" if reply else "entry", source_chain=chain,
                                record_locator=locator, content_sha256=sha, semantic_digest=db.digest(db.encoded(semantic)))
    for reply in replies:
        for target in reply["targets"]:
            a, b = reply["id"], target["id"]
            links[a].append(nodes[b])
            links[b].append(nodes[a])
    for row in items + replies:
        key = row["id"]
        node = nodes[key]
        digest = db.digest(db.encoded([node["semantic_digest"], sorted(links[key], key=db.encoded)]))
        row["identity"] = db.digest(db.encoded(dict(node, semantic_digest=digest)))


def scalar(raw):
    # Quoted hashes are part of the value. Only whitespace-delimited hashes
    # following a complete scalar introduce YAML comments.
    if raw.startswith(('"', "[", "{")):
        try:
            value,end=json.JSONDecoder().raw_decode(raw)
            if not raw[end:].strip() or raw[end:].lstrip().startswith("#"):
                return value
        except ValueError:
            pass
    quoted=re.fullmatch(r"'((?:[^']|'')*)'(?:\s+#.*)?",raw)
    if quoted:
        return quoted[1].replace("''","'")
    raw=re.split(r"\s+#",raw,maxsplit=1)[0].strip()
    if raw=="~":
        return None
    try:
        return json.loads(raw)
    except ValueError:
        return raw[1:-1].replace("''","'") if raw.startswith("'") and raw.endswith("'") else raw


def clean_stem(path):
    return re.sub(r" [0-9a-f]{32}$","",PurePosixPath(path).stem,flags=re.I)


def preview_batch(c, root, content_type, body, staging_root):
    folder=db.local(root/"import_tmp")
    if db.local(staging_root)!=folder:
        raise ValueError("staging root")
    cleanup(folder)
    try:
        chains, pictures = {}, defaultdict(list)
        files=unpack(content_type,body,chains)
    except (zipfile.BadZipFile, RuntimeError, OSError, EOFError) as err:
        raise ValueError("invalid ZIP") from err
    entry_hits = body_matches(c)
    seen = {sig: ids[0] for sig, ids in entry_hits.items()}
    ambiguous = {sig for sig, ids in entry_hits.items() if len(ids)>1}
    titles={}
    for key,day,title in c.execute("SELECT entry_id,entry_date,title_raw FROM entries WHERE deleted_at IS NULL ORDER BY entry_id"):
        if day and title.strip():
            titles.setdefault((day,title.strip()),key)
    unique_targets={}
    items,skipped,images,index=[],[],{},{}
    inspected={}
    docs=[]
    responses=[]
    def skip(path,reason):
        skipped.append(dict(path=path,reason=reason))
    def decode(path, data):
        try:
            return data.decode("utf-8-sig")
        except UnicodeDecodeError:
            skip(path, "非 UTF-8 编码，已跳过")
            return None
    def add(path,lines,meta,raw_dates,anchors,warnings):
        if path.lower().endswith(".md") and "entry_id" not in meta:
            while lines and not lines[-1].strip():lines.pop()
        if not any(s.strip() for s in lines):
            skip(path,"没有正文")
            return
        day,precision,extra="","unknown",None
        declared=explicit_date(meta)
        if declared is not None:
            day,precision=declared
        else:
            if "entry_date" in meta and "date_precision" in meta:
                warnings.append("原日期与精度不符，请核对预览日期")
                raw_dates=raw_dates[1:]
            for raw in raw_dates:
                parsed=parsed_date(raw)
                if parsed:
                    day,precision,extra=parsed
                    break
        if precision=="unknown":
            warnings.append("未识别日期，已暂标日期未详")
        if extra and re.search(notion.RANGE,extra):
            warnings.append("已采用区间起始日期，原区间保留于时间附注")
        sig=fingerprint(lines)
        duplicate=seen.get(sig)
        reason="body" if duplicate else None
        title=str(meta.get("title_raw") or "")
        title_key=(day,title.strip())
        if all(title_key):
            if duplicate is None and title_key in titles:
                duplicate=titles[title_key]
                reason="title_date"
                warnings.append("同日同题但正文不同，存在歧义，未自动关联旧篇。勾选本篇可关联新篇")
            titles.setdefault(title_key,"batch")
        if sig in ambiguous:
            warnings.append("库内多篇正文相同，存在歧义，未自动关联旧篇。勾选本篇可关联新篇")
        elif reason=="body" and duplicate!="batch":
            unique_targets[str(len(items))]=duplicate
        seen.setdefault(sig,"batch")
        items.append(dict(match_ids=entry_hits.get(sig, []),id=str(len(items)),path=path,title_raw=title,entry_date=day,date_precision=precision,
                          written_time_raw=extra or meta.get("written_time_raw"),backfill_note=meta.get("backfill_note") or "",
                          ai_status=meta.get("ai_status"),stripped_properties=list(meta.get("_props",{})),paragraphs=lines,images=anchors,warnings=warnings,duplicate_of=duplicate,duplicate_reason=reason,selected_default=not duplicate))
    for path,data in files.items():
        if not path.lower().endswith(".csv"):
            continue
        text = decode(path, data)
        if text is None:
            continue
        table=csv.DictReader(StringIO(text,newline=""))
        directory = notion.directory_key(posixpath.splitext(path)[0])
        cols={k.strip().lower():k for k in table.fieldnames or []}
        def column(names):
            return next((cols[k] for k in names if k in cols),None)
        body_col,title_col=map(column,(BODY_KEYS,TITLE_KEYS))
        for n,row in enumerate(table,2):
            title=row.get(title_col) or ""
            raw=notion.date_value(row,parsed_date)
            if body_col:
                add(f"{path}#{n}",(row.get(body_col) or "").replace("\r\n","\n").replace("\r","\n").split("\n"),dict(title_raw=title),[raw],[],[])
            elif title and parsed_date(raw):
                index[posixpath.join(directory,title)]=raw
                index.setdefault(title,raw)
        if not body_col:
            skip(path,"CSV 元数据索引，无正文列")
    for path,data in files.items():
        ext=PurePosixPath(path).suffix.lower()
        if ext not in (".md",".txt"):
            continue
        if PurePosixPath(path).name.lower() in ("readme.md","quotes.md") or path.lower().endswith("photos/index.md"):
            skip(path,"可读包辅助文件")
            continue
        stem=clean_stem(path)
        text = decode(path, data)
        if text is None:
            continue
        lines=text.replace("\r\n","\n").replace("\r","\n").split("\n")
        meta={}
        has_frontmatter=ext==".md" and lines[0]=="---" and "---" in lines[1:]
        if has_frontmatter:
            end=lines.index("---",1)
            for line in lines[1:end]:
                k,sep,v=line.partition(":")
                if sep:
                    meta[k.strip()]=scalar(v.strip())
            lines=lines[end+1:]
            if lines and not lines[0]:lines.pop(0)
        if "entry_id" in meta and "response_id" in meta:
            skip(path,"日记与历史回应身份冲突，同时声明了 entry_id 和 response_id")
            continue
        if "entry_id" not in meta and lines and lines[-1]=="":lines.pop()
        head=0
        while head<len(lines) and (not lines[head].strip() or IMAGE.fullmatch(lines[head].strip())):
            head+=1
        body_start=0
        heading=None
        property_date=None
        props={}
        if ext==".md" and head<len(lines) and lines[head].startswith("# "):
            heading=lines[head][2:]
            declared=meta.get("title_raw",meta.get("title"))
            keep_heading=declared is not None and heading!=(declared or "无题") and "entry_id" not in meta
            if not keep_heading:
                lines.pop(head)
                if head<len(lines) and (lines[head]=="" or ("entry_id" not in meta and not lines[head].strip())):lines.pop(head)
            attr=head+1 if keep_heading else head
            if keep_heading and attr<len(lines) and not lines[attr].strip():attr+=1
            if "entry_id" not in meta and "response_id" not in meta:
                props=notion.header(lines,attr,path,parsed_date)
                property_date=notion.date_value(props,parsed_date)
            if "entry_id" in meta:
                heroes=[s for s in lines[:head] if s.strip()]
                lines[:head]=heroes
                body_start=len(heroes)
        filename_date=DATE.search(stem)
        title=re.sub(r"^(?:undated|\d{4}(?:-\d\d){0,2})(?:[_ ]+|$)(?:[FJ]\d+_)?","",stem)
        meta["title_raw"]=meta.get("title_raw",meta.get("title",heading if heading is not None else title))
        diary_date=notion.date_value({k:v for k,v in props.items() if k.lower() not in notion.CREATED},parsed_date)
        if ext==".md" and not has_frontmatter and not diary_date and notion.navigation(path,lines,files):
            skip(path,"Notion 导航主页，已跳过")
            continue
        names=[name for name in (heading,stem) if name]
        csv_dates=[index.get(posixpath.join(notion.directory_key(posixpath.dirname(path)),name)) for name in names]+[index.get(name) for name in names]
        dates=[meta.get("entry_date"),meta.get("date"),property_date,*csv_dates,filename_date and filename_date[0]]
        docs.append(dict(path=path,meta=meta,props=props,lines=lines,dates=dates,diary_date=diary_date,body_start=body_start))
    entries_by_reply={}
    for entry,reply in notion.pair_documents(docs):
        entries_by_reply.setdefault(reply,set()).add(entry)
    reply_hits, dated_replies = reply_matches(c)
    existing_replies = {sig: ids[0] for sig, ids in reply_hits.items()}
    for doc in docs:
        path,meta,props,lines,dates=(doc[k] for k in ("path","meta","props","lines","dates"))
        ext=PurePosixPath(path).suffix.lower()
        reply="entry_id" not in meta and ("response_id" in meta or "ai_responses" in path.lower().split("/") or path in entries_by_reply or
               any(notion.field(k) in notion.TO_ENTRY for k in props) or
               (not doc["diary_date"] and re.search(r"ai\s*(?:回应|分析)|ai_responses",path,re.I)))
        if reply:
            original=meta.get("original_blocks")
            if "response_id" in meta:
                if (isinstance(original,list) and all(notion.valid_block(b) for b in original)
                        and "\n\n".join(map(archive_export.render_block,original))=="\n".join(lines)):
                    blocks=original
                else:
                    blocks=notion.blocks(lines)
            else:
                blocks=notion.notion_reply_blocks(path,lines,entries_by_reply.get(path,()),props)
            if not blocks:
                skip(path,"没有正文")
                continue
            raw_date=props.get("对应日期范围") or meta.get("response_date") or notion.date_value(props,parsed_date) or next(filter(None,dates),None)
            day=str(raw_date or "")
            title=str(meta["title_raw"] or "")
            sig=db.digest(db.encoded(blocks))
            dup=existing_replies.get(sig) or dated_replies.get((day,title))
            responses.append(dict(match_ids=reply_hits.get(sig, []),id="r"+str(len(responses)),path=path,title_raw=title,response_date=day,blocks=blocks,block_count=len(blocks),
                                  stripped_properties=list(props),selected_default=not dup,duplicate_of=dup,targets=[],link_notes={l.get("entry_id"):l.get("note") for l in meta.get("links") or [] if isinstance(l,dict)}))
            existing_replies.setdefault(sig,"batch")
            if day:dated_replies.setdefault((day,title),"batch")
            continue
        meta["_props"]=props
        if ext==".md" and "entry_id" not in meta:lines=notion.layout(lines)
        anchors,warnings,body_lines=[],[],[]
        def image_link(target,placement,seq):
            target=unquote(target.strip("<>"))
            resolved=posixpath.normpath(posixpath.join(posixpath.dirname(path),target))
            try:
                if re.match(r"^(?:[a-z]+:|[/\\])",target,re.I):
                    warnings.append("跳过外链图片："+target)
                    return
                if resolved not in files:
                    warnings.append("同批缺少图片："+target)
                    return
                pictures[path].append(resolved)
                if not photo_import.HEIF_AVAILABLE and resolved.lower().endswith((".heic",".heif")):
                    warnings.append("跳过暂不支持的 HEIC 图片："+target+"（浏览器无法直接显示，可转为 JPG/PNG 后在「按篇整理」补挂）")
                    return
                # Readable packages keep their Markdown JPEG and a fingerprinted HEIF original.
                original_map = meta.get("photo_originals")
                pair = original_map.get(target) if isinstance(original_map, dict) and "entry_id" in meta else None
                display_bytes = None
                if pair and not photo_import.HEIF_AVAILABLE:
                    warnings.append("原件为 HEIC/HEIF，当前环境无法保留原件，已跳过，未用 JPEG 替换。可在本机版安装可选 HEIC 组件，或自行转换后补挂："+target)
                    return
                if pair:
                    if not isinstance(pair,dict) or not isinstance(pair.get("path"),str):
                        raise ValueError("original link")
                    sibling = posixpath.normpath(posixpath.join(posixpath.dirname(path),pair["path"]))
                    if (posixpath.dirname(sibling)!=posixpath.join(posixpath.dirname(resolved),"originals")
                            or not sibling.lower().endswith((".heic",".heif"))
                            or sibling not in files or db.digest(files[sibling])!=pair.get("sha256")
                            or db.digest(files[resolved])!=pair.get("display_sha256")):
                        raise ValueError("original fingerprint")
                    display_bytes = files[resolved]
                    pictures[path].append(sibling)
                    resolved = sibling
                raw=files[resolved]
                if len(raw)>photo_import.FILE_LIMIT:
                    warnings.append("图片体积超限："+target)
                    return
                if resolved not in inspected:
                    inspected[resolved]=(*photo_import.inspect(resolved,raw),db.digest(raw))
                suffix,w,h,ops,derived,sha=inspected[resolved]
                if display_bytes is not None:
                    with Image.open(BytesIO(display_bytes),formats=("JPEG",)) as jpg:
                        if jpg.size != (w,h) or jpg.getexif().get(274,1)!=1:
                            raise ValueError("display geometry")
                        jpg.load()
                    derived = display_bytes
                images[sha]=raw
                derived_sha = db.digest(derived) if derived is not None else None
                rel = f"photos_orig/{sha}.{suffix}"
                display = rel
                if derived_sha:
                    images[derived_sha] = derived
                    display = f"photos_derived/{derived_sha}.jpg"
                dates=meta.get("photo_dates")
                info=dates.get(target) if "entry_id" in meta and isinstance(dates,dict) else None
                taken,precision=None,"unknown"
                if isinstance(info,dict):
                    try:
                        taken,precision=photo_import.date_value(dict(date=info.get("taken_date_raw"),precision=info.get("date_precision")))
                    except (ValueError,TypeError):
                        warnings.append("拍摄日期与精度不符，已按日期未详收纳："+target)
                anchors.append(dict(taken_date_raw=taken,date_precision=precision,original_rel_path=rel,derived_rel_path=display,derived_sha=derived_sha,sha=sha,ext=suffix,width=w,height=h,ops=ops,placement=placement,seq=seq))
            except (ValueError,OSError):
                warnings.append("图片格式不支持或文件损坏："+target)
        markers=meta.get("body_image_lines") if "entry_id" in meta else None
        offsets={tuple(row) for row in markers if isinstance(row,list) and len(row)==2 and type(row[0]) is int and isinstance(row[1],str)} if isinstance(markers,list) else None
        for offset,line in enumerate(lines,-doc["body_start"]):
            picture=IMAGE.fullmatch(line.strip()) if ext==".md" else None
            if picture and (offset<0 or offsets is None or (offset,line) in offsets):
                seq=len(body_lines) if offsets is not None and offset>=0 else next((i for i in range(len(body_lines),0,-1) if body_lines[i-1].strip()),0)
                image_link(picture[1],"after_paragraph" if seq else "hero_before_text",seq)
            else:
                body_lines.append(line)
        for target in meta["photos"] if isinstance(meta.get("photos"),list) else []:
            if isinstance(target,str):image_link(target,"entry_level",0)
        add(path,body_lines,meta,dates,anchors,warnings)
    by_path={d["path"]:d["meta"].get("entry_id") for d in docs}
    for reply in responses:
        linked_entries=entries_by_reply.get(reply["path"],())
        reply["targets"]=[dict(id=i["id"],title_raw=i["title_raw"],entry_id=unique_targets.get(i["id"]))
                          for i in items if i["path"] in linked_entries]
        for t in reply["targets"]:
            t["note"]=reply["link_notes"].get(by_path.get(items[int(t["id"])]["path"]))
        reply["orphan_note"]=reply.pop("link_notes").get(None)
    identify(items, responses, chains, files, pictures)
    token = secrets.token_hex(16)
    remember(folder, token, dict(items=items, responses=responses, images=images))
    rows=[{**{k:v for k,v in item.items() if k not in ("paragraphs","images")}, "paragraph_count":len(item["paragraphs"]),
           "photo_count":len(item["images"]),"excerpt":"\n".join(item["paragraphs"])[:80]} for item in items]
    return dict(preview_token=token,items=rows,responses=[{k:v for k,v in r.items() if k!='blocks'} for r in responses],skipped=skipped,summary=dict(entries=len(rows),duplicates=sum(bool(r["duplicate_of"]) for r in rows)))


# Private contents never leave process memory before confirmation. Timers only
# retain the workspace/token pair, so a discard releases even large image batches.
_previews = {}
_guard = Lock()


def cancel(folder, token):
    with _guard:
        stage = _previews.pop((folder, token), None)
        if stage:
            stage["timer"].cancel()


def remember(folder, token, stage):
    timer = Timer(TTL, cancel, (folder, token))
    timer.daemon = True
    with _guard:
        stage.update(created=time.monotonic(), timer=timer)
        _previews[folder, token] = stage
    timer.start()


def cleanup(folder, *, startup=False):
    folder = db.local(folder)
    with _guard:
        stale = [token for (path, token), stage in _previews.items() if path == folder
                 and (startup or time.monotonic() >= stage["created"] + TTL)]
    for token in stale:
        cancel(folder, token)
    if startup:
        # Pre-V1.4 remnants, only under the workspace owner's existing cleanup.
        for stage in folder.glob("*"):
            if TOKEN.fullmatch(stage.name) and db.local(stage).is_dir():
                for file in stage.iterdir():
                    db.local(file).unlink()
                stage.rmdir()


class BatchError(ValueError):
    def __init__(self, status, code, message, **detail):
        super().__init__(message)
        self.status = status
        self.detail = dict(code=code, error=message, **detail)


def validate(payload, token):
    if not isinstance(payload, dict) or set(payload) - {"preview_token","items","responses","idempotency_key","conflict_token"}:
        raise ValueError("confirmation")
    if len(db.encoded(payload)) > 256 * 1024:
        raise BatchError(413, "payload_too_large", "确认数据超过 256 KiB，请减少修改或分批勾选")
    key = payload.get("idempotency_key")
    if not isinstance(key,str) or not key.strip() or len(key)>200 or not isinstance(token,str) or not TOKEN.fullmatch(token) or payload.get("preview_token") != token:
        raise ValueError("batch key")
    if "conflict_token" in payload and (not isinstance(payload["conflict_token"], str) or not re.fullmatch("[0-9a-f]{64}", payload["conflict_token"])):
        raise ValueError("conflict token")
    for name, allowed, pattern in (("items", {"id","title_raw","entry_date","date_precision","backfill_note"}, r"0|[1-9][0-9]*"),
                                   ("responses", {"id","response_date"}, r"r(?:0|[1-9][0-9]*)")):
        choices = payload.get(name, [])
        if not isinstance(choices, list):
            raise ValueError("selection")
        ids = set()
        for choice in choices:
            if (not isinstance(choice, dict) or set(choice)-allowed or not all(isinstance(v,str) for v in choice.values())
                    or not re.fullmatch(pattern, choice.get("id","")) or choice["id"] in ids):
                raise ValueError("selection")
            if (len(choice.get("title_raw", "")) > 2000 or len(choice.get("response_date", "")) > 200
                    or choice.get("date_precision", "unknown") not in ("exact","month","year","unknown")):
                raise ValueError("confirmation fields")
            ids.add(choice["id"])
    if "items" not in payload or not (payload["items"] or payload.get("responses")):
        raise ValueError("selection")


def recheck(c, rows, replies, payload):
    entries = body_matches(c)
    responses, _ = reply_matches(c)
    selected = {choice["id"] for choice in payload["items"]}
    conflicts = []
    def check(row, hits, links=None):
        if set(hits) - set(row["match_ids"]) or links:
            conflicts.append(dict(id=row["id"], target_ids=hits, links=links or []))

    for key in sorted(selected):
        row = rows[key]
        check(row, entries[fingerprint(row["paragraphs"])])
    for choice in payload.get("responses", []):
        reply = replies[choice["id"]]
        links = []
        for target in reply["targets"]:
            key = target["id"]
            if key in selected:
                continue
            row = rows[key]
            hits = entries[fingerprint(row["paragraphs"])]
            if hits != row["match_ids"]:
                links.append(dict(id=key, target_ids=hits))
        check(reply, responses[db.digest(db.encoded(reply["blocks"]))], links)
    if conflicts:
        binding = {k:v for k,v in payload.items() if k not in ("idempotency_key","conflict_token")}
        digest = db.digest(db.encoded([binding, conflicts]))
        if payload.get("conflict_token") != digest:
            raise BatchError(409, "duplicate_changed", "预览后同文记录或关联发生变化，请核对",
                             conflicts=conflicts, conflict_token=digest)
    elif "conflict_token" in payload:
        raise ValueError("stale confirmation")


def commit_batch(c,root,staging_root,token,payload):
    validate(payload, token)
    key = payload["idempotency_key"]
    folder = db.local(root/"import_tmp")
    if db.local(staging_root) != folder:
        raise ValueError("preview token")
    sig=db.digest(db.encoded(payload))
    created=[]
    with db.transaction(c, on_rollback=lambda: photo_import.remove_copies(created)):
        prior=c.execute("SELECT payload_sha256,result_entity_id,status FROM import_jobs WHERE idempotency_key=?",(key,)).fetchone()
        if prior:
            if prior[0]!=sig or prior[2]!="committed":raise BatchError(409, "idempotency_conflict", "提交编号已用于另一份确认，请重新核对")
            return json.loads(prior[1])
        with _guard:
            saved = _previews.get((folder, token))
        if not saved or time.monotonic() >= saved["created"] + TTL:
            raise BatchError(410, "preview_expired", "预览已过期，请重新校验原批次")
        rows={r["id"]:r for r in saved["items"]}
        replies={r["id"]:r for r in saved["responses"]}
        selected_replies=payload.get("responses",[])
        mapped={}
        selected=payload["items"]
        for choice in selected:
            row = rows[choice["id"]]
            importer.entry_date(choice.get("entry_date",row["entry_date"]), choice.get("date_precision",row["date_precision"]))
        recheck(c, rows, replies, payload)
        entries,photos=[],[]
        stamp=db.now()
        for choice in selected:
            item=rows[choice["id"]]
            entry={**item,**{k:choice[k] for k in ("title_raw","entry_date","date_precision","backfill_note") if k in choice}}
            if not isinstance(entry["backfill_note"],str):
                raise ValueError("backfill note")
            if not entry["backfill_note"].strip():
                entry["backfill_note"] = None
            eid=importer.next_id(c,"entry")
            importer.add_entry(c,entry,eid,stamp,source_kind="markdown_import")
            for status in item.get("ai_status") or []:
                if status.get("status") in ("confirmed_none","pending_add","unverified","unopened_scope"):
                    c.execute("UPDATE entry_ai_links SET link_status=?,note=? WHERE entry_id=? AND response_id IS NULL",(status["status"],status.get("note"),eid))
            entries.append(eid)
            mapped[choice['id']]=eid
            for img in item["images"]:
                rel="photos_orig/"+img["sha"]+"."+img["ext"]
                if not photo_import.ORIGINAL.fullmatch(rel) or rel!=img.get("original_rel_path",rel):
                    raise ValueError("staged original path")
                raw=saved["images"][img["sha"]]
                photo_import.store_copy(root,rel,raw,created)
                display=rel
                if img.get("derived_sha"):
                    sha=img["derived_sha"]
                    display=f"photos_derived/{sha}.jpg"
                    if not photo_import.DERIVED.fullmatch(display) or display!=img["derived_rel_path"]:
                        raise ValueError("staged display path")
                    photo_import.store_copy(root,display,saved["images"][sha],created)
                pid=importer.next_id(c,"photo")
                photos.append(pid)
                src=pid+"-src"
                c.execute("INSERT INTO sources VALUES(?,?,'photo_orig',?,?,1,?)",(src,c.scope,rel,img["sha"],stamp))
                c.execute("""INSERT INTO photos(photo_id,dataset_scope,orig_source_id,derived_rel_path,derived_ops_json,width,height,has_inner_margin,taken_date_raw,date_precision)
                             VALUES(?,?,?,?,?,?,?,0,?,?)""",(pid,c.scope,src,display,img["ops"],img["width"],img["height"],img.get("taken_date_raw"),img.get("date_precision","unknown")))
                importer.photo_link(c,dict(entry_id=eid,photo_id=pid,placement=img["placement"],anchor_para_id=f"{eid}-P{img['seq']}" if img["seq"] else None,
                                           confirmed_by_user=True),importer.next_id(c,"photo_link"),stamp)
        # A second import may have changed the candidate set since preview.
        fallbacks={t["id"]:t["entry_id"] for choice in selected_replies for t in replies[choice["id"]]["targets"]
                   if t["entry_id"] and t["id"] not in mapped}
        if fallbacks:
            current=body_matches(c)
            for item_id,eid in fallbacks.items():
                row=rows[item_id]
                sig=fingerprint(row["paragraphs"])
                if row["duplicate_reason"]=="body" and current.get(sig)==[eid]:
                    mapped[item_id]=eid
        response_ids=[]
        for choice in selected_replies:
            reply=replies[choice["id"]]
            targets=list(dict.fromkeys(mapped.get(t["id"]) for t in reply["targets"]))
            rid=importer.next_id(c,"response")
            day=choice.get("response_date",reply["response_date"])
            if not isinstance(day,str) or len(day)>200:raise ValueError("response date")
            importer.add_response(c,dict(title_raw=reply["title_raw"],response_date=day or None,blocks=reply["blocks"],
                                         entry_ids=[k for k in targets if k]),rid,stamp,source_kind="markdown_import")
            for t in reply["targets"]:
                eid=mapped.get(t["id"])
                if eid and t.get("note"):
                    c.execute("UPDATE entry_ai_links SET note=? WHERE response_id=? AND entry_id=?",(t["note"],rid,eid))
            if reply.get("orphan_note"):
                c.execute("UPDATE entry_ai_links SET note=? WHERE response_id=? AND entry_id IS NULL",(reply["orphan_note"],rid))
            response_ids.append(rid)
        result=dict(response_ids=response_ids,imported_responses=len(response_ids),entry_ids=entries,photo_ids=photos,imported_entries=len(entries),imported_photos=len(photos))
        c.execute("INSERT INTO import_jobs VALUES(?,?,?,'committed',?,?,?)",(importer.next_id(c,"job"),key,sig,db.encoded(result).decode(),stamp,stamp))
    cancel(folder, token)
    return result
