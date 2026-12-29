"""Local SQLite workspaces and guarded archive paths."""
from contextlib import closing, contextmanager
from datetime import datetime, timezone
from uuid import uuid4
import os
import hashlib
import json
from pathlib import Path
import sqlite3
import stat
import time

PROJECT = Path(__file__).resolve().parents[2]
DEFAULT_DATA = PROJECT / "data"
DEFAULT_PERSONAL = DEFAULT_DATA / "personal"


_context = None


def resolve_data_dir():
    from .workspace import resolve
    return resolve().data


def freeze(context):
    """Publish legacy path attributes once, only after startup intent is known."""
    global _context, DATA, IS_EXTERNAL_DATA, LIVE, DEMO, PERSONAL
    if _context is not None:
        if _context.data != context.data:
            raise ValueError("workspace already frozen")
        return _context
    DATA = context.data
    IS_EXTERNAL_DATA = DATA != DEFAULT_DATA
    LIVE = DATA / "fixture"
    DEMO = DATA / "demo" / "fixture"
    PERSONAL = DATA / "personal"
    _context = context
    return context


def context():
    if _context is None:
        # Library callers (including fixture builders) never open a host config.
        from .workspace import resolve
        freeze(resolve(isolated=True))
    return _context


def __getattr__(name):
    if name in {"DATA", "IS_EXTERNAL_DATA", "LIVE", "DEMO", "PERSONAL"}:
        context()
        return globals()[name]
    raise AttributeError(name)


SCHEMA = Path(__file__).with_name("schema.sql")
BASE_TABLES = ("sources", "entries", "paragraphs", "quotes", "ai_responses", "entry_ai_links",
          "photos", "photo_sets", "photo_set_items", "entry_photo_links", "curation_dismissals", "import_jobs")

TABLES = (*BASE_TABLES, "entity_sequences", "photo_purges")
VERSION = 4


class ArchiveConnection(sqlite3.Connection):
    scope: str


def local(path):
    context()
    path = Path(path).absolute()
    if not path.is_relative_to(DATA) or ".." in path.parts:
        raise ValueError("storage boundary")
    for part in (*reversed(path.parents), path):
        try:
            info = part.lstat()
            # A concurrent last close can unlink a SQLite sidecar during lstat.
            # Recheck only zero-link regular files, never accept a linked file.
            if part == path and part.name.endswith(
                    (".sqlite-wal", ".sqlite-shm", ".sqlite-journal")):
                for delay in (0.001, 0.004, 0.016):
                    if (info.st_nlink != 0 or not stat.S_ISREG(info.st_mode)
                            or getattr(info, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT):
                        break
                    time.sleep(delay)
                    info = part.lstat()
        except FileNotFoundError:
            continue
        if (stat.S_ISLNK(info.st_mode) or getattr(info, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT
                or (stat.S_ISREG(info.st_mode) and info.st_nlink != 1)):
            raise ValueError("linked storage")
    return path


def digest(data):
    return hashlib.sha256(data).hexdigest()


def encoded(obj):
    return json.dumps(obj, ensure_ascii=False, sort_keys=True, separators=(",", ":"), allow_nan=False).encode()


def now():
    return datetime.now(timezone.utc).isoformat()


def is_personal_path(path):
    context()
    return path.is_relative_to(PERSONAL) or path.is_relative_to(DEFAULT_PERSONAL)


def workspace_scope(root):
    root = local(root)
    available = [scope for scope in ("personal", "fixture")
                 if local(root / f"{scope}.sqlite").is_file()]
    if len(available) > 1:
        raise ValueError("ambiguous workspace")
    if root == PERSONAL:
        if available and available != ["personal"]:
            raise ValueError("workspace scope")
        return "personal"
    return available[0] if available else "fixture"


def connect(root=None, *, create=False, scope=None):
    context()
    root = local(LIVE if root is None else root)
    actual = workspace_scope(root)
    if scope is None:
        scope = actual
    elif scope not in ("personal", "fixture") or (scope != actual and (
            root == PERSONAL or (root / f"{actual}.sqlite").exists())):
        raise ValueError("workspace scope")
    path = local(root / (scope + ".sqlite"))
    for suffix in ("-wal", "-shm", "-journal"):
        local(str(path) + suffix)
    if root == PERSONAL and IS_EXTERNAL_DATA and create:
        raise ValueError("use init-archive")
    if create:
        root.mkdir(parents=True, exist_ok=True)
    con = sqlite3.connect(path.as_uri() + ("?mode=rwc" if create else "?mode=rw"), uri=True,
                          timeout=15, isolation_level=None, factory=ArchiveConnection)
    con.scope = scope
    con.row_factory = sqlite3.Row
    try:
        con.execute("PRAGMA foreign_keys=ON")
        version = con.execute("PRAGMA user_version").fetchone()[0]
        if version == 0 and create:
            con.executescript(SCHEMA.read_text(encoding="utf-8"))
            version = con.execute("PRAGMA user_version").fetchone()[0]
        if root == PERSONAL and IS_EXTERNAL_DATA and version != VERSION:
            raise ValueError("external archive version")
        if version in (1, 2, 3):
            migrate(con, path)
        elif version != VERSION:
            raise ValueError("schema version")
        return con
    except BaseException:
        con.close()
        raise


@contextmanager
def transaction(con, *, on_rollback=None):
    con.execute("BEGIN IMMEDIATE")
    try:
        yield
        con.commit()
    except BaseException:
        try:
            if on_rollback is not None:
                on_rollback()
        finally:
            con.rollback()
        raise


def migration_backup(path, version):
    folder = local(path.parent / "migration_backups")
    folder.mkdir(exist_ok=True)
    stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    target = local(folder / f"{path.stem}.v{version}-to-v{VERSION}.{stamp}.{uuid4().hex[:8]}.sqlite")
    tmp = local(target.with_suffix(".tmp"))
    with tmp.open("xb"):
        pass
    try:
        # The caller holds BEGIN IMMEDIATE. Backing up the writer itself would
        # wait on its own write transaction. A separate reader sees the locked snapshot.
        with closing(sqlite3.connect(path.as_uri()+"?mode=ro", uri=True, timeout=15)) as reader, closing(sqlite3.connect(tmp)) as copy:
            reader.backup(copy)
            if (copy.execute("PRAGMA journal_mode=DELETE").fetchone()[0] != "delete"
                    or copy.execute("PRAGMA integrity_check").fetchall() != [("ok",)]
                    or copy.execute("PRAGMA user_version").fetchone()[0] != version):
                raise ValueError("migration backup verification")
        with tmp.open("r+b") as stream:
            os.fsync(stream.fileno())
        tmp.replace(target)
    finally:
        for suffix in ("", "-wal", "-shm", "-journal"):
            local(str(tmp) + suffix).unlink(missing_ok=True)


def migrate(con, path):
    # Rebuild the parent table under a single write lock. Child FK declarations keep
    # their original target; checking them before commit catches a broken migration.
    con.execute("PRAGMA foreign_keys=OFF")
    try:
        with transaction(con):
            version = con.execute("PRAGMA user_version").fetchone()[0]
            if version == VERSION:
                return
            if version not in (1, 2, 3):
                raise ValueError("schema version")
            try:
                migration_backup(path, version)
            except Exception as exc:
                raise RuntimeError("pre-migration backup failed") from exc
            if version == 1:
                for table in ("entries", "photos", "photo_sets"):
                    if "deleted_at" not in {row[1] for row in con.execute(f"PRAGMA table_info({table})")}:
                        con.execute(f"ALTER TABLE {table} ADD COLUMN deleted_at TEXT")
                con.execute("CREATE TABLE IF NOT EXISTS entity_sequences (kind TEXT PRIMARY KEY NOT NULL, last_number INTEGER NOT NULL)")
                con.execute("""CREATE TABLE IF NOT EXISTS photo_purges (photo_id TEXT PRIMARY KEY NOT NULL
                               REFERENCES photos(photo_id) ON DELETE CASCADE, deleted_at TEXT NOT NULL)""")
            if "date_precision" not in {row[1] for row in con.execute("PRAGMA table_info(entries)")}:
                con.execute("ALTER TABLE entries ADD COLUMN date_precision TEXT NOT NULL DEFAULT 'exact' CHECK(date_precision IN ('exact','month','year','unknown'))")
            schema = SCHEMA.read_text(encoding="utf-8")
            definition = schema.split("CREATE TABLE IF NOT EXISTS sources (", 1)[1].split(");", 1)[0]
            con.execute("CREATE TABLE new_sources (" + definition + ")")
            con.execute("INSERT INTO new_sources SELECT * FROM sources")
            con.execute("DROP TABLE sources")
            con.execute("ALTER TABLE new_sources RENAME TO sources")
            if con.execute("PRAGMA foreign_key_check").fetchone():
                raise ValueError("migration foreign keys")
            if [row[0] for row in con.execute("PRAGMA integrity_check")] != ["ok"]:
                raise ValueError("migration integrity")
            con.execute(f"PRAGMA user_version={VERSION}")
    finally:
        con.execute("PRAGMA foreign_keys=ON")


def rows(con, sql, args=()):
    return [dict(row) for row in con.execute(sql, args)]


def detail(con, entry):
    data = rows(con, "SELECT * FROM entries WHERE entry_id=? AND deleted_at IS NULL", (entry,))
    if not data:
        raise KeyError(entry)
    return dict(data[0], paragraphs=rows(con, "SELECT * FROM paragraphs WHERE entry_id=? ORDER BY seq_no", (entry,)),
                photos=rows(con, """SELECT p.*,l.placement,l.anchor_para_id FROM entry_photo_links l
                           JOIN photos p USING(photo_id) WHERE entry_id=? AND p.deleted_at IS NULL AND confirmed_by_user=1 ORDER BY l.link_id""", (entry,)),
                links=rows(con, "SELECT * FROM entry_ai_links WHERE entry_id=?", (entry,)))


def search(con, phrase):
    return rows(con, """SELECT entry_id,para_id,seq_no FROM paragraphs JOIN entries USING(entry_id)
                WHERE deleted_at IS NULL AND instr(text_raw,?)>0 ORDER BY entry_id,seq_no""", (phrase,)) if phrase else []

def media_path(root, rel):
    path = local(root / rel)
    # v1.2's internal fixture could reference existing shared originals.
    # All new copies and restores stay in their own workspace.
    if root == LIVE and rel.startswith("photos_orig/") and not path.exists():
        legacy = local(DATA / rel)
        if legacy.is_file():
            return legacy
    return path


def prefs_path(root):
    context()
    if root == LIVE:
        legacy = local(DATA / "prefs.json")
        if legacy.is_file() and not local(root / "prefs.json").exists():
            return legacy
    area = root.parent if root == DEMO else root
    return local(area / "prefs.json")
