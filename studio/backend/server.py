"""Run with python -B -m studio.backend.server [--demo] [--no-browser]."""
import argparse
from contextlib import closing
import hmac
import json
import re
import secrets
import socket
import time
from datetime import datetime, timezone
from pathlib import Path
import sqlite3
import stat
import sys
from threading import Lock
from urllib.parse import parse_qs, urlsplit
from zipfile import BadZipFile

from . import db, workspace


def startup():
    parser = argparse.ArgumentParser()
    parser.add_argument("command", nargs="?", choices=workspace.COMMANDS)
    parser.add_argument("data_dir", nargs="?")
    parser.add_argument("--scope", choices=("fixture", "personal"))
    parser.add_argument("--demo", action="store_true")
    # Preserve the former unambiguous --r abbreviation after adding --require-external.
    parser.add_argument("--root", "--r", type=Path)
    parser.add_argument("--no-browser", action="store_true")
    parser.add_argument("--require-external", action="store_true")
    args = parser.parse_args()
    if args.require_external and (args.command or args.demo or args.scope == "fixture" or args.root):
        parser.error("--require-external requires a personal workspace launch without --root")
    if args.command:
        if args.scope or args.demo or args.root or args.no_browser:
            parser.error("archive commands cannot launch a workspace")
        print(json.dumps(workspace.manage(args.command, args.data_dir), ensure_ascii=False))
        return None
    if args.demo:
        args.scope = "fixture"
    if args.data_dir:
        parser.error("unexpected path")
    if args.root and args.scope != "fixture":
        parser.error("--root requires --scope fixture")
    db.freeze(workspace.resolve(args.root, require_external=args.require_external))
    if args.scope is None:
        args.scope = "personal"
    return args


def diagnostic(exc):
    print(str(exc) if isinstance(exc, workspace.Refused) else "启动失败，请检查档案、路径和配置。", file=sys.stderr)
    return 1


if __name__ == "__main__":
    try:
        intent = startup()
    except (ValueError, OSError, sqlite3.Error) as exc:
        raise SystemExit(diagnostic(exc))
    if intent is None:
        raise SystemExit(0)


from . import archive_export, batch_import, fixture_seed, importer, random_pool, photo_import, preferences, archive_trash

CSP = ("default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; "
       "connect-src 'self'; font-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'")
LIMIT = 256 * 1024
HEADERS = [("Cache-Control","no-store"),("Referrer-Policy","no-referrer"),
           ("X-Content-Type-Options","nosniff"),("Content-Security-Policy",CSP)]

DIST = db.PROJECT / "studio/frontend/dist"


def static_asset(route):
    if route == "":
        path, mime = DIST / "index.html", "text/html; charset=utf-8"
    elif re.fullmatch(r"assets/[A-Za-z0-9_-]+\.(js|css)", route):
        path = DIST / route
        mime = "text/javascript; charset=utf-8" if path.suffix == ".js" else "text/css; charset=utf-8"
    else:
        raise KeyError("asset")
    for part in (path, *path.parents):
        if part == db.PROJECT:
            break
        info = part.lstat()
        if getattr(info, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT or part.is_symlink():
            raise KeyError("asset")
    if path.stat().st_nlink != 1:
        raise KeyError("asset")
    return mime, path.read_bytes()


def render_index_html(root):
    mime, template = static_asset("")
    pref = preferences.first_theme(root)
    theme = "dark" if pref == "dark" else "light"
    attrs = f'<html lang="zh-CN" data-theme-pref="{pref}" data-theme="{theme}">'
    return mime, template.replace(b'<html lang="zh-CN">', attrs.encode("ascii"), 1)


def single(c, sql, args):
    data = db.rows(c,sql,args)
    if not data:
        raise KeyError("missing")
    return data[0]


def photo_summaries(c):
    # Reduce the two independent many-to-many relations before joining either
    # to photos. One statement also gives all three reads the same snapshot.
    rows = db.rows(c, """
        WITH memberships AS (
            SELECT i.photo_id, json_group_array(DISTINCT i.set_id) AS sets
            FROM photo_set_items i JOIN photo_sets s USING(set_id)
            WHERE s.deleted_at IS NULL GROUP BY i.photo_id
        ), confirmed AS (
            SELECT l.photo_id, json_group_array(DISTINCT l.entry_id) AS entries
            FROM entry_photo_links l JOIN entries e USING(entry_id)
            WHERE l.confirmed_by_user=1 AND e.deleted_at IS NULL GROUP BY l.photo_id
        )
        SELECT p.photo_id,p.taken_date_raw,p.date_precision,p.width,p.height,
               p.has_inner_margin,p.derived_ops_json,m.sets,c.entries
        FROM photos p LEFT JOIN memberships m USING(photo_id)
                      LEFT JOIN confirmed c USING(photo_id)
        WHERE p.deleted_at IS NULL ORDER BY p.photo_id""")
    result = []
    for row in rows:
        photo_import.for_display(row)
        result.append(dict(photo_id=row["photo_id"], taken_date_raw=row["taken_date_raw"],
                           date_precision=row["date_precision"], width=row["width"], height=row["height"],
                           has_inner_margin=bool(row["has_inner_margin"]),
                           set_ids=sorted(json.loads(row["sets"] or "[]")),
                           confirmed_entry_ids=sorted(json.loads(row["entries"] or "[]"))))
    return result


def fixture_get(c, path, args, root):
    value = lambda name, default="": args.get(name,[default])[0]
    if path == "entry-count":
        return c.execute("SELECT count(*) FROM entries WHERE deleted_at IS NULL").fetchone()[0]
    if path in ("entries","catalog"):
        return db.rows(c,"SELECT * FROM entries WHERE deleted_at IS NULL ORDER BY CASE WHEN entry_date='' THEN 1 ELSE 0 END,entry_date,entry_id")
    if path == "search":
        phrase = value("q")
        return db.rows(c, """SELECT entry_id,para_id,seq_no,text_raw FROM paragraphs JOIN entries USING(entry_id)
                       WHERE deleted_at IS NULL AND instr(text_raw,?)>0 ORDER BY entry_id,seq_no""",(phrase,)) if phrase else []
    if path == "orphan-responses":
        return db.rows(c,"""SELECT r.response_id,r.title_raw,coalesce(l.note,'当前未关联篇目') AS note FROM ai_responses r
                       LEFT JOIN entry_ai_links l USING(response_id) WHERE l.link_status='orphan_missing_input'
                       OR l.link_id IS NULL ORDER BY r.response_id""")
    if path in ("sets","albums"):
        return db.rows(c,"""WITH members AS (
                    SELECT i.set_id,i.photo_id,count(*) OVER (PARTITION BY i.set_id) AS total,
                           row_number() OVER (PARTITION BY i.set_id ORDER BY i.item_order) AS position
                    FROM photo_set_items i JOIN photos p USING(photo_id) WHERE p.deleted_at IS NULL)
                    SELECT s.*,m.photo_id AS first_photo_id,coalesce(m.total,0) AS photo_count FROM photo_sets s
                    LEFT JOIN members m ON m.set_id=s.set_id AND m.position=1
                    WHERE s.deleted_at IS NULL ORDER BY s.date_hint,s.set_id""")
    if path == "photo-summaries":
        return photo_summaries(c)
    if path == "photos":
        return [photo_import.for_display(p) for p in db.rows(c,"SELECT * FROM photos WHERE deleted_at IS NULL ORDER BY photo_id")]
    if path == "curation":
        return dict(entries=db.rows(c, """SELECT e.entry_id,e.title_raw,e.entry_date,e.date_precision,
                    EXISTS(SELECT 1 FROM quotes q WHERE q.entry_id=e.entry_id AND q.status='user_confirmed') AS has_quote,
                    EXISTS(SELECT 1 FROM entry_ai_links a WHERE a.entry_id=e.entry_id AND a.link_status='linked') AS has_ai,
                    EXISTS(SELECT 1 FROM entry_ai_links a WHERE a.entry_id=e.entry_id AND a.link_status='confirmed_none') AS confirmed_none
                    FROM entries e WHERE e.deleted_at IS NULL ORDER BY CASE WHEN entry_date='' THEN 1 ELSE 0 END,entry_date,entry_id"""),
                    dismissed=db.rows(c,"SELECT entry_id,dismiss_kind FROM curation_dismissals JOIN entries USING(entry_id) WHERE deleted_at IS NULL"),
                    candidates=db.rows(c,"SELECT entry_id,quote_id,quote_text FROM quotes JOIN entries USING(entry_id) WHERE deleted_at IS NULL AND status='ai_candidate' ORDER BY quotes.created_at"))
    if path == "simulate":
        return random_pool.simulate(c,value("mode","equal_entry"),int(value("seed","24")))
    if path == "discovery":
        quotes = db.rows(c,"""SELECT q.quote_id,q.entry_id,q.quote_text,q.para_id,q.char_start,q.char_end,q.created_at,
                              e.entry_date,e.date_precision,e.title_raw,p.seq_no,
                              coalesce(q.weight_override, 1) AS weight_override,
                              (SELECT count(*) FROM entries WHERE deleted_at IS NULL) AS entry_count,
                              EXISTS(SELECT 1 FROM entry_ai_links l WHERE l.entry_id=q.entry_id
                                     AND l.link_status='linked' AND l.response_id IS NOT NULL) AS linked,
                              'quote' AS kind FROM quotes q JOIN entries e USING(entry_id)
                              JOIN paragraphs p ON p.entry_id=q.entry_id AND p.para_id=q.para_id
                              WHERE e.deleted_at IS NULL AND q.status='user_confirmed' ORDER BY q.quote_id""")
        photos = db.rows(c,"""SELECT p.photo_id,i.set_id,p.width,p.height,p.derived_ops_json,p.has_inner_margin,p.taken_date_raw,'photo' AS kind
                              FROM photos p LEFT JOIN (SELECT photo_id,set_id FROM photo_set_items JOIN photo_sets USING(set_id)
                              WHERE deleted_at IS NULL) i USING(photo_id) WHERE p.deleted_at IS NULL ORDER BY p.photo_id,i.set_id""")
        return quotes + [photo_import.for_display(p) for p in photos]
    kind,sep,key = path.partition("/")
    if not sep or "/" in key:
        raise KeyError("route")
    if kind == "entries":
        item = db.detail(c,key)
        item['photos'] = [photo_import.for_display(p) for p in item['photos']]
        return item
    if kind == "responses":
        item = single(c,"""SELECT * FROM ai_responses r WHERE response_id=? AND (
                       NOT EXISTS(SELECT 1 FROM entry_ai_links WHERE response_id=r.response_id) OR
                       EXISTS(SELECT 1 FROM entry_ai_links l LEFT JOIN entries e USING(entry_id)
                              WHERE l.response_id=r.response_id AND e.deleted_at IS NULL))""",(key,))
        item["blocks"] = json.loads(item.pop("blocks_json"))
        item["links"] = db.rows(c,"SELECT l.* FROM entry_ai_links l LEFT JOIN entries e USING(entry_id) WHERE response_id=? AND e.deleted_at IS NULL",(key,))
        return item
    if kind == "sets":
        item = single(c,"SELECT * FROM photo_sets WHERE set_id=? AND deleted_at IS NULL",(key,))
        item["items"] = db.rows(c,"""SELECT p.*,i.item_order FROM photo_set_items i JOIN photos p USING(photo_id)
                                     WHERE set_id=? AND p.deleted_at IS NULL ORDER BY item_order""",(key,))
        item["items"] = [photo_import.for_display(p) for p in item["items"]]
        return item
    if kind == "photos":
        item = single(c,"SELECT * FROM photos WHERE photo_id=? AND deleted_at IS NULL",(key,))
        photo_import.for_display(item)
        item["links"] = db.rows(c,"SELECT entry_id,placement FROM entry_photo_links JOIN entries USING(entry_id) WHERE photo_id=? AND deleted_at IS NULL AND confirmed_by_user=1",(key,))
        return item
    if kind == "images":
        row = single(c,"SELECT derived_rel_path,sha256 FROM photos JOIN sources ON orig_source_id=source_id WHERE photo_id=? AND deleted_at IS NULL",(key,))
        return photo_import.read_image(root, row["derived_rel_path"], row["sha256"])
    raise KeyError("route")


class Download:
    def __init__(self,path,filename,*,blob=False):
        self.path = path
        self.stream = path.open("rb")
        self.headers = [("Accept-Ranges","none"),("Content-Type","application/octet-stream" if blob else "application/zip"),
                        ("Content-Length",str(path.stat().st_size))]
        if not blob:
            self.headers.append(("Content-Disposition",f'attachment; filename="{filename}"'))

    def __iter__(self):
        try:
            while chunk := self.stream.read(65536):
                yield chunk
        finally:
            self.close()

    def close(self):
        self.stream.close()
        self.path.unlink(missing_ok=True)


def remove_export(path):
    try:
        db.local(path).unlink(missing_ok=True)
    except PermissionError:
        pass  # A download may still be streaming on Windows.


class Application:
    def __init__(self, scope, root=None):
        if scope not in ("personal","fixture"):
            raise ValueError("scope")
        self.scope = scope
        self.root = db.local(root or (db.PERSONAL if scope == "personal" else db.LIVE))
        if (scope != "personal" and self.root == db.PERSONAL) or db.PERSONAL in self.root.parents:
            raise ValueError("workspace scope")
        self.prefix = "/" + secrets.token_urlsafe(24) + "/"
        self.token = secrets.token_urlsafe(32)
        self.host = ""
        self.write_lock = Lock()
        self.tickets = {}
        if scope == "fixture":
            fixture_seed.seed(self.root)
        elif db.IS_EXTERNAL_DATA:
            if self.root == db.PERSONAL:
                db.context().verify()
            else:
                # External rehearsal copies must already be valid v4 archives.
                workspace.inspect_database(self.root)
        elif self.root == db.DEFAULT_PERSONAL or db.DEFAULT_DATA / "test-workspaces" in self.root.parents:
            with closing(db.connect(self.root, create=True, scope="personal")):
                db.local(self.root / "photos_orig").mkdir(exist_ok=True)
                if not db.prefs_path(self.root).exists():
                    preferences.write(self.root, preferences.DEFAULTS)
        else:
            # A restored copy must already exist. Never initialize or bind it.
            with closing(db.connect(self.root, scope="personal")):
                pass

    def startup_housekeeping(self, lease):
        lease.require(self.root, self.scope)
        with closing(db.connect(self.root, scope=self.scope)) as c:
            archive_trash.recover(c, self.root)
        batch_import.cleanup(self.root/"import_tmp", startup=True)
        for leftover in db.local(self.root/"export_tmp").glob("*.zip"):
            remove_export(leftover)

    def export(self,kind):
        folder = db.local(self.root/"export_tmp")
        folder.mkdir(exist_ok=True)
        now = time.monotonic()
        for token,(expires,path,_) in list(self.tickets.items()):
            if expires <= now:
                del self.tickets[token]
                remove_export(path)
        for leftover in folder.glob("*.zip"):
            try:
                old = db.local(leftover).stat().st_mtime < time.time()-600
            except FileNotFoundError:
                continue  # The streaming response already removed it.
            if old:
                remove_export(leftover)
        ticket = secrets.token_urlsafe(24)
        path = db.local(folder/(ticket+".zip"))
        builder = archive_export.build_readable_zip if kind=="readable" else archive_export.build_backup_zip
        receipt = builder(self.root,path)
        stamp = datetime.now(timezone.utc).strftime("%Y%m%d-%H%M%S")
        filename = f"LifeArchive-{kind.title()}-{self.scope}-{stamp}.zip"
        self.tickets[ticket] = (time.monotonic()+120,path,filename)
        return dict(receipt,ticket=ticket,filename=filename)

    def authorized_write(self, env):
        origin = "http://" + self.host
        supplied = env.get("HTTP_ORIGIN")
        referer = env.get("HTTP_REFERER")
        if not (supplied or referer) or (supplied is not None and supplied != origin):
            return False
        if referer is not None:
            parsed = urlsplit(referer)
            if parsed.scheme != "http" or parsed.netloc != self.host:
                return False
        return hmac.compare_digest(env.get("HTTP_X_LA_SESSION_TOKEN","").encode(),self.token.encode())

    def write(self, env, path):
        if not self.authorized_write(env):
            return "403 Forbidden", {}
        if env["REQUEST_METHOD"] != "POST" or (path != "prefs" and (
                (path == "fixture/reset" and self.scope != "fixture") or path not in ("imports","curation","photos/import","fixture/reset",
                    "imports/batch-preview","imports/batch-commit","imports/batch-cancel","exports/readable","exports/backup","trash/list","trash/move","trash/restore","trash/purge",
                    "trash/move-batch","trash/restore-all","trash/purge-all"))):
            raise KeyError("route")
        photos = path == "photos/import"
        content_type = env.get("CONTENT_TYPE","")
        preview = path == "imports/batch-preview"
        expected = "multipart/form-data" if photos or preview else "application/json"
        if content_type.partition(";")[0].strip().lower() != expected:
            return "415 Unsupported Media Type", {"error":"上传格式无效"} if path.startswith("imports/batch-") else {}
        size = int(env.get("CONTENT_LENGTH") or 0)
        if path == "imports/batch-commit" and size <= 0:
            return "400 Bad Request", {"code":"invalid_confirmation","error":"确认数据无效"}
        if not 0 < size <= (photo_import.BODY_LIMIT if photos else batch_import.BODY_LIMIT if preview else LIMIT):
            if path == "imports/batch-commit":
                return "413 Payload Too Large", {"error":"确认数据超过 256 KiB，请减少修改或分批勾选","code":"payload_too_large"}
            return "413 Payload Too Large", {"error":"批量上传上限为 256 MiB" if preview else "确认数据体积超限"} if path.startswith("imports/batch-") else {}
        raw = env["wsgi.input"].read(size)
        if len(raw) != size:
            raise ValueError("incomplete request")
        try:
            if preview:
                with closing(db.connect(self.root)) as c:
                    return "200 OK", batch_import.preview_batch(c,self.root,content_type,raw,self.root/"import_tmp")
            if photos:
                meta, files = photo_import.unpack(content_type, raw)
                with closing(db.connect(self.root)) as c:
                    return "200 OK", photo_import.save(c,self.root,meta,files)
            p = json.loads(raw)
            if path == "imports/batch-cancel":
                batch_import.cancel(db.local(self.root/"import_tmp"), p["preview_token"])
                return "200 OK", {}
            if path.startswith("exports/") and p == {}:
                return "200 OK", self.export(path.split("/")[1])
            if path == "prefs":
                return "200 OK", preferences.write(self.root,p)
            with closing(db.connect(self.root)) as c:
                if path == "imports/batch-commit":
                    return "200 OK", batch_import.commit_batch(c,self.root,self.root/"import_tmp",p["preview_token"],p)
                if path == "trash/list" and p == {}:
                    return "200 OK", archive_trash.contents(c)
                if path in ("trash/move-batch","trash/restore-all","trash/purge-all"):
                    return "200 OK", archive_trash.batch(c,self.root,path.removeprefix("trash/"),p)
                if path.startswith("trash/"):
                    return "200 OK", archive_trash.change(c,self.root,path.removeprefix("trash/"),p)
                if path == "fixture/reset":
                    if p != {"confirm":"reset-fixture"}:
                        raise ValueError("reset confirmation")
                    batch_import.cleanup(self.root/"import_tmp",startup=True)
                    fixture_seed.reset(c,self.root)
                    self.token = secrets.token_urlsafe(32)
                    return "200 OK", {"session_token":self.token}
                if path == "curation" and p["payload"]["kind"] not in ("response","quote","confirm_quote","archive_quote","photo_link","reminder"):
                    raise ValueError("curation action")
                return "200 OK", {"id":importer.submit(c,p["idempotency_key"],p["payload"])}
        except batch_import.BatchError as err:
            from http import HTTPStatus
            return f"{err.status} {HTTPStatus(err.status).phrase}", err.detail
        except (KeyError,AttributeError,TypeError,ValueError,sqlite3.IntegrityError) as err:
            if path == "imports/batch-commit":
                return "400 Bad Request", {"code":"invalid_confirmation","error":"确认数据无效，请核对勾选项和日期"}
            if path.startswith("imports/batch-"):
                messages={"upload limit":"批量上传上限为 256 MiB","ZIP nesting":"压缩包嵌套过深","ZIP size limit":"展开体积超过 512 MiB","ZIP member limit":"单批超过 2000 个文件",
                          "upload limit or manifest":"上传超过限额或文件清单无效","preview expired":"预览已过期，请重新选择","entry date or precision":"篇目日期与精度不符",
                          "unsupported ZIP compression":"仅支持 Store 或 Deflate 压缩","invalid relative path":"文件相对路径无效"}
                return "400 Bad Request", {"error":messages.get(str(err),"文件格式或确认数据无效")}
            return "400 Bad Request", {}

    def dispatch(self, env):
        full = env["PATH_INFO"]
        if (env.get("HTTP_HOST") == self.host and env["REQUEST_METHOD"] == "GET"
                and full in ("/favicon.ico", self.prefix + "favicon.ico")):
            from .app_icon import ico_bytes
            return "200 OK", ("image/x-icon", ico_bytes())
        if env.get("HTTP_HOST") != self.host or not full.startswith(self.prefix):
            raise KeyError("route")
        path = full[len(self.prefix):]
        method = env["REQUEST_METHOD"]
        if method in ("POST","PATCH","DELETE","PUT"):
            with self.write_lock:
                return self.write(env, path)
        if method != "GET":
            return "405 Method Not Allowed", {}
        if path.startswith("exports/download/"):
            with self.write_lock:
                expires, file, filename = self.tickets.pop(path.removeprefix("exports/download/"))
                if expires <= time.monotonic():
                    remove_export(file)
                    raise KeyError("expired ticket")
                # The browser saves the Blob itself. Attachment headers can trigger
                # a third-party download manager even on a fetch request.
                blob = parse_qs(env.get("QUERY_STRING","")).get("delivery") == ["blob"]
                return "200 OK", Download(file,filename,blob=blob)
        if path == "" or path.startswith("assets/"):
            try:
                return "200 OK", static_asset(path) if path else render_index_html(self.root)
            except FileNotFoundError:
                raise KeyError("asset") from None
        if path == "prefs":
            try:
                return "200 OK", preferences.read(self.root)
            except preferences.Invalid:
                return "400 Bad Request", {"code": "prefs_invalid"}
            except preferences.Unavailable:
                return "503 Service Unavailable", {"code": "prefs_io"}
        if path == "session":
            # A live HTTP server can outlast a disconnected workspace.
            if self.root == db.PERSONAL and db.IS_EXTERNAL_DATA:
                db.context().verify()
            else:
                path = db.local(self.root / (self.scope + ".sqlite"))
                for suffix in ("-wal", "-shm", "-journal"):
                    db.local(str(path) + suffix)
                with closing(sqlite3.connect(path.as_uri() + "?mode=ro", uri=True)) as c:
                    if c.execute("PRAGMA user_version").fetchone() != (db.VERSION,):
                        raise ValueError("schema version")
                    c.execute("SELECT 1 FROM entries LIMIT 1")
            return "200 OK", dict(heif_supported=photo_import.HEIF_AVAILABLE,scope=self.scope,writable=True,session_token=self.token,allow_scope_switch=False,
                                  label=importer.LABEL if self.scope=="fixture" else None)
        with closing(db.connect(self.root)) as c:
            return "200 OK",fixture_get(c,path,parse_qs(env.get("QUERY_STRING","")),self.root)

    def __call__(self, env, start):
        try:
            status, obj = self.dispatch(env)
        except KeyError:
            status,obj = "404 Not Found",{}
        except (ValueError,TypeError):
            status,obj = "400 Bad Request",{}
        except (OSError,sqlite3.Error,BadZipFile):
            status,obj = "503 Service Unavailable",{}
        except Exception:
            status,obj = "500 Internal Server Error",{}
        if isinstance(obj,Download):
            try:
                start(status,HEADERS+obj.headers)
            except BaseException:
                obj.close()
                raise
            return obj
        if isinstance(obj,tuple):
            mime,body = obj
        else:
            mime,body = "application/json; charset=utf-8",db.encoded(obj)
        start(status,HEADERS+[("Content-Type",mime),("Content-Length",str(len(body)))])
        return [body]



def listener(app):
    from waitress import create_server
    sock = socket.socket(socket.AF_INET,socket.SOCK_STREAM)
    try:
        sock.bind(("127.0.0.1",0))
        sock.listen(32)
        app.host = "127.0.0.1:" + str(sock.getsockname()[1])
        # Previews can exceed the photo limit. Keep Waitress response buffers
        # in RAM even when many CSV rows expand into one JSON response.
        return create_server(app,sockets=[sock],expose_tracebacks=False,ident="LA",
                             max_request_body_size=max(photo_import.BODY_LIMIT,batch_import.BODY_LIMIT)+1,inbuf_overflow=max(photo_import.BODY_LIMIT,batch_import.BODY_LIMIT)+1,
                             outbuf_overflow=sys.maxsize,asyncore_loop_timeout=1,clear_untrusted_proxy_headers=True)
    except BaseException:
        sock.close()
        raise


def main(args=None):
    try:
        if args is None:
            args = startup()
            if args is None:
                return 0
        from waitress import create_server  # Check offline dependency before opening any archive.
        static_asset("")
        scope = args.scope
        root = db.local(args.root or (db.DEMO if scope == "fixture" else db.PERSONAL))
        with workspace.own(root, scope) as lease:
            app = Application(scope, root)
            app.startup_housekeeping(lease)
            service = listener(app)
            try:
                url = "http://" + app.host + app.prefix
                print(url, flush=True)
                if not args.no_browser:
                    import webbrowser
                    webbrowser.open(url)
                service.run()
            finally:
                service.task_dispatcher.shutdown()
                for channel in list(service.active_channels.values()):
                    channel.close()
                service.close()
        return 0
    except (ValueError, OSError, sqlite3.Error) as exc:
        return diagnostic(exc)


if __name__ == "__main__":
    raise SystemExit(main(intent))
