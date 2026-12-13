"""Offline Notion document structure and reference matching."""
import posixpath
import re
from urllib.parse import unquote

DATE_KEYS = "日记日期 写作日期 记录日期 成文日期 日期 写于 date".split() + ["entry date","diary date","journal date","written date"]
CREATED = ["创建时间","创建日期","created","created time","created at","date created"]
TO_REPLY = {"当年ai回应","历史ai回应","ai回应"}
PAGE_ID = re.compile(r"(?<![0-9a-f])[0-9a-f]{32}(?![0-9a-f])", re.I)
MD_REFERENCE = re.compile(r"\(<?([^)<>]+?\.md)>?\)", re.I)
TEXT_LINK = re.compile(r"(?<![!\\])\[((?:\\.|[^\]\\\n])+)\]\((<[^<>\n]+>|(?:[^()<>\n]|\([^()\n]*\))+)\)")
NOTION_URL = re.compile(r"^(?:https?:)?//(?:app\.notion\.com|(?:www\.)?notion\.so)(?::\d+)?(?=[/?#]|$)", re.I)
IMAGE = re.compile(r"""!\[[^\]]*\]\((<[^>]+>|.+?)(?:\s+(?:"[^"]*"|'[^']*'|\([^()]*\)))?\)""")
RANGE = r"→|->|–|—|~"


def field(name):
    return name.replace(" ", "").lower()


TO_ENTRY = {field(k) for k in ("对应原始日记","对应日记","关联日记","原日记","related diary","source entry")}


def date_value(props, parse):
    values = {str(k).strip().lower():v for k,v in props.items()}
    generic = [k for k in values if re.search(r"日期|date", k) and not re.search(r"创建|更新|修改|created|updated|modified", k)]
    return next((values[k] for k in [*DATE_KEYS,*generic,*CREATED] if k in values and parse(values[k])), None)


def header(lines, start, path, parse):
    props = {}
    end = start
    while end < len(lines) and lines[end].strip():
        match = re.fullmatch(r"([^:\n：]{1,40}):\s*(.*)", lines[end])
        if not match:
            return {}
        props[match[1].strip()] = match[2]
        end += 1
    relations = TO_ENTRY | TO_REPLY | {"对应日期范围","关联说明"}
    strong = any(field(k) in relations or re.search(r"app\.notion\.com|notion\.so|\.md(?:\)|$|[?#])",v,re.I) for k,v in props.items())
    if date_value(props,parse) or strong or (end-start>=2 and re.search(r"[a-f0-9]{32}\.md$",path,re.I)):
        del lines[start:end+(end<len(lines))]
        return props
    return {}


def directory_key(path):
    return "/".join(re.sub(r"\s*·\s*", "·",re.sub(r"(?:_all| [a-f0-9]{32})+$","",p,flags=re.I)) for p in path.split("/"))


def resolve(path, target):
    return posixpath.normpath(posixpath.join(posixpath.dirname(path),unquote(target.strip("<>"))))


def page_ids(value):
    return PAGE_ID.findall(unquote(value).lower())


def relative_markdown(path, target):
    target = re.split(r"[?#]", target.strip().strip("<>"), maxsplit=1)[0]
    decoded = unquote(target)
    if decoded.lower().endswith(".md") and not re.match(r"^(?:[a-z][a-z0-9+.-]*:|[/\\])", decoded, re.I):
        return resolve(path, target)
    return None


def navigation(path, lines, files):
    found = False
    notes = chars = 0
    for line in lines:
        line = line.strip()
        if not line or re.fullmatch(r"-{3,}|\*{3,}|_{3,}|#{1,6}\s+.+",line):
            continue
        link = re.fullmatch(r"(?:[-*+]\s+)?\[.*?\]\((.+?)\)",line)
        if link:
            target = resolve(path,link[1])
            if target not in files or not target.lower().endswith((".csv",".md")):
                return False
            found |= target.lower().endswith(".csv")
        else:
            notes += 1
            chars += len(line)
            if notes > 3 or chars > 200 or IMAGE.fullmatch(line):
                return False
    return found


def layout(lines):
    # Between two nonblank text lines, one or more images form a single insertion point.
    result, gaps, pending = [], [], []
    for line in lines:
        if not line.strip() or IMAGE.fullmatch(line.strip()):
            pending.append(line)
            continue
        images = [p for p in pending if IMAGE.fullmatch(p.strip())]
        blanks = [] if images else pending
        if result:
            gaps.append(bool(blanks))
        result.append((images,blanks,line))
        pending = []
    fold = bool(any(gaps)) and sum(gaps)*2 >= len(gaps)
    out = []
    for i,(images,blanks,line) in enumerate(result):
        out.extend(images)
        out.extend(blanks[1:] if i and fold else blanks)
        out.append(line)
    out.extend(p for p in pending if IMAGE.fullmatch(p.strip()))
    return out


def notion_reply_blocks(path, lines, entries, props):
    linked_paths = set(entries)
    linked_ids = {page_id for entry in entries for page_id in page_ids(posixpath.basename(entry))}
    for key, value in props.items():
        if field(key) in TO_ENTRY:
            linked_ids.update(page_ids(value))
            for target in [*MD_REFERENCE.findall(value), *value.split(",")]:
                if resolved := relative_markdown(path, target):
                    linked_paths.add(resolved)

    def redundant_card(line):
        link = TEXT_LINK.fullmatch(line.strip())
        if not link:
            return False
        target = link[2].strip().strip("<>")
        resolved = relative_markdown(path, target)
        if resolved in linked_paths:
            return True
        if resolved or NOTION_URL.match(target) or PAGE_ID.fullmatch(target):
            return not linked_ids.isdisjoint(page_ids(re.split(r"[?#]", target, maxsplit=1)[0]))
        return False

    def clean_links(text):
        def label(link):
            target = link[2].strip().strip("<>")
            return link[1] if NOTION_URL.match(target) or relative_markdown(path, target) else link[0]
        return TEXT_LINK.sub(label, text)

    return blocks([line for line in lines if not redundant_card(line)], clean_links)


def compact_quote(lines):
    first, last = 0, len(lines)
    while first < last and not lines[first].strip():
        first += 1
    while last > first and not lines[last-1].strip():
        last -= 1
    return "\n".join(line if line.strip() else "" for i, line in enumerate(lines[first:last], first)
                     if line.strip() or not lines[i-1].strip())


def blocks(lines, clean_links=None):
    result = []
    def inline(kind, text, **fields):
        if clean_links:
            text = clean_links(text)
        runs=[]
        for token in re.split(r"(\*\*.+?\*\*|\n)",text):
            if token:
                runs.append(["break",""] if token=="\n" else ["bold",token[2:-2]] if token.startswith("**") and token.endswith("**") else ["text",token])
        result.append(dict(type=kind,**fields,**({"runs":runs} if any(k!="text" for k,_ in runs) else {"text":text})))
    i=0
    while i<len(lines):
        line=lines[i]
        i+=1
        if not line.strip():
            start=i-1
            while i<len(lines) and not lines[i].strip():i+=1
            if result and i<len(lines):
                result.extend(dict(type="paragraph",text="") for _ in range(i-start-1))
            continue
        if line.startswith("|"):
            rows=[]
            while True:
                cells=[s.strip().replace(r"\|","|").replace("<br>","\n") for s in re.split(r"(?<!\\)\|",line.strip().strip("|"))]
                if not all(re.fullmatch(r":?-{3,}:?",s) for s in cells):
                    rows.append([clean_links(s) for s in cells] if clean_links else cells)
                if i==len(lines) or not lines[i].startswith("|"):break
                line=lines[i]
                i+=1
            if rows:result.append(dict(type="table",rows=rows))
        elif line.startswith(">"):
            group=[re.sub(r"^> ?","",line)]
            while i<len(lines) and lines[i].startswith(">"):
                group.append(re.sub(r"^> ?","",lines[i]))
                i+=1
            if group[0]=="[!NOTE]":
                inline("gap_notice","\n".join(group[1:]))
            elif group[0].startswith("本人追问"):
                ident=group.pop(0)[4:].strip()
                inline("user_followup","\n".join(group),**({"followup_id":ident} if ident else {}))
            else:
                text = compact_quote(group) if clean_links else "\n".join(group)
                if text or not clean_links:
                    inline("quote",text)
        elif m:=re.match(r"^(#{1,3}) (.*)",line):inline("heading",m[2],level=min(3,max(2,len(m[1]))))
        elif m:=re.match(r"^(Q\d*)[：:]\s*(.*)",line,re.I):inline("user_followup",m[2],followup_id=m[1])
        elif m:=re.match(r"^(?:[-*+]|\d+\.)\s+(.*)",line):inline("bullet",m[1])
        elif re.fullmatch(r"-{3,}|\*{3,}|_{3,}",line.strip()):inline("rule","")
        else:inline("paragraph",line)
    return result


def valid_block(b, depth=0):
    if depth>2 or not isinstance(b,dict) or b.get("type") not in ("paragraph","heading","quote","rule","bullet","user_followup","table","gap_notice"):
        return False
    if any(not isinstance(b[k],str) for k in ("text","followup_id") if k in b):return False
    if "runs" in b and not (isinstance(b["runs"],list) and all(isinstance(r,list) and len(r)==2 and r[0] in ("text","bold","break","tab","rule") and isinstance(r[1],str) for r in b["runs"])):return False
    if "rows" in b and not (isinstance(b["rows"],list) and all(isinstance(row,list) and all(isinstance(cell,str) for cell in row) for row in b["rows"])):return False
    return "cells" not in b or (isinstance(b["cells"],list) and all(isinstance(row,list) and all(isinstance(cell,list) and all(valid_block(p,depth+1) for p in cell) for cell in row) for row in b["cells"]))


def pair_documents(docs):
    def normalized_id(key):
        return key.lower() if PAGE_ID.fullmatch(key) else key

    aliases={}
    for d in docs:
        path=d["path"]
        keys=[path, *page_ids(posixpath.basename(path)), d["meta"].get("entry_id"),d["meta"].get("response_id")]
        for key in keys:
            if isinstance(key,str) and key:
                aliases.setdefault(normalized_id(key),set()).add(path)
    edges=set()
    for d in docs:
        path,meta=d["path"],d["meta"]
        def connect(value,forward):
            raw=unquote(str(value))
            refs=[*page_ids(str(value)),raw]
            refs.extend(resolve(path,m) for m in MD_REFERENCE.findall(str(value)))
            refs.extend(resolve(path,v.strip()) for v in str(value).split(","))
            for ref in refs:
                matches=aliases.get(normalized_id(ref),set())
                if len(matches)==1:
                    other=next(iter(matches))
                    edges.add((path,other) if forward else (other,path))
        for k,v in d["props"].items():
            if field(k) in TO_REPLY:connect(v,True)
            if field(k) in TO_ENTRY:connect(v,False)
        for r in meta.get("responses") or []:
            if isinstance(r,dict):
                for k in ("response_id","path"):
                    if r.get(k):connect(r[k],True)
        for l in meta.get("links") or []:
            if isinstance(l,dict) and l.get("entry_id"):connect(l["entry_id"],False)
    return edges
