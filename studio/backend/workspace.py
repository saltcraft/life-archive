"""Startup intent, external archive bindings and single-process ownership."""
from contextlib import closing, contextmanager
from dataclasses import dataclass
from datetime import datetime
import json
import os
from pathlib import Path, PureWindowsPath
import sqlite3
import stat
from uuid import UUID, uuid4

from . import db

COMMANDS = ("show-config", "set-data-dir", "init-archive", "attach-archive",
            "relocate-archive", "clear-data-dir")
IDENTITY = "archive_identity.json"


class Refused(ValueError):
    """Public, fixed diagnostics only."""


class Busy(Refused):
    def __init__(self):
        super().__init__("工作区已被占用，请切回现有窗口或关闭占用它的进程。")


def overlaps(a, b):
    return a.is_relative_to(b) or b.is_relative_to(a)


def absolute(raw):
    path = Path(raw)
    if (not path.is_absolute() or ".." in path.parts or path.drive.startswith(("\\\\?", "\\\\."))
            or any(p.endswith((" ", ".")) or PureWindowsPath(p).is_reserved()
                   or any(ch in '<>:"|?*' or ord(ch) < 32 for ch in p) for p in path.parts[1:])):
        raise Refused("请使用不含上跳、设备名或保留字符的绝对路径。")
    return path


def checked(raw, *, file=False):
    """Reject aliases before following anything, including a missing leaf's parents."""
    path = absolute(raw)
    if overlaps(path, db.PROJECT) or overlaps(path, db.DEFAULT_PERSONAL):
        raise Refused("外置路径不能与工程或默认个人库重叠。")
    for part in (*reversed(path.parents), path):
        try:
            info = part.lstat()
        except FileNotFoundError:
            continue
        if stat.S_ISLNK(info.st_mode) or getattr(info, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT:
            raise Refused("不能使用目录联接或重解析点。")
        if file and part == path:
            if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1:
                raise Refused("文件类型或链接数异常。")
        elif not stat.S_ISDIR(info.st_mode):
            raise Refused("不能使用链接或非目录路径。")
    resolved = path.resolve()
    if overlaps(resolved, db.PROJECT) or overlaps(resolved, db.DEFAULT_PERSONAL):
        raise Refused("外置路径不能与工程或默认个人库重叠。")
    return resolved


def config_location():
    if "LIFE_ARCHIVE_CONFIG_PATH" in os.environ:
        return os.environ["LIFE_ARCHIVE_CONFIG_PATH"]
    if os.name == "nt":
        local = os.environ.get("LOCALAPPDATA")
        return Path(local)/"LifeArchive/config.json" if local else None
    return Path(os.environ.get("XDG_CONFIG_HOME") or Path.home()/".config") / "life-archive/config.json"


def config_path():
    raw = config_location()
    if raw is None:
        raise Refused("无法定位配置目录，请检查 LOCALAPPDATA。")
    path = checked(raw, file=True)
    if (path.name.casefold() in (IDENTITY, "prefs.json", "instance.json")
            or ".sqlite" in path.name.casefold()):
        raise Refused("档案成员不能用作配置文件。")
    for marker in ("personal.sqlite", IDENTITY):
        try:
            (path.parent/marker).lstat()
        except FileNotFoundError:
            continue
        raise Refused("配置文件不能放在档案目录内。")
    return path


def atomic(path, obj):
    checked(path, file=True)
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = checked(path.with_name(uuid4().hex+".tmp"), file=True)
    stream = tmp.open("xb")
    try:
        with stream:
            stream.write(db.encoded(obj))
            stream.flush()
            os.fsync(stream.fileno())
        checked(tmp, file=True).replace(checked(path, file=True))
    finally:
        tmp.unlink(missing_ok=True)


def uuid_hex(value):
    return isinstance(value, str) and len(value) == 32 and UUID(value, version=4).hex == value


def versioned(obj):
    return isinstance(obj, dict) and type(obj.get("version")) is int and obj["version"] == 1


def load_config(path):
    try:
        raw = checked(path, file=True).read_bytes()
    except FileNotFoundError:
        return None
    try:
        obj = json.loads(raw.decode("utf8"))
        if (not versioned(obj) or not isinstance(obj.get("data_dir"), str)
                or type(obj.get("initialized")) is not bool
                or not (uuid_hex(obj["personal_archive_id"]) if obj["initialized"]
                        else obj["personal_archive_id"] is None)
                or datetime.fromisoformat(obj["updated_at"]).tzinfo is None):
            raise ValueError
        absolute(obj["data_dir"])
        return obj
    except (TypeError, ValueError, KeyError, RecursionError):
        raise Refused("配置损坏或版本未知，请用 show-config 检查，再用 set-data-dir 或 clear-data-dir 恢复。") from None


def save_config(path, data, key):
    atomic(path, dict(version=1, data_dir=str(data), personal_archive_id=key,
                      initialized=key is not None, updated_at=db.now()))


def identity(root, *, bound=True):
    path = checked(root/IDENTITY, file=True)
    try:
        obj = json.loads(path.read_text(encoding="utf8"))
        if not versioned(obj) or not uuid_hex(obj.get("archive_id")):
            raise ValueError
        return obj["archive_id"]
    except FileNotFoundError:
        if bound:
            raise Refused("已绑定身份丢失，禁止自动重绑。请恢复原 archive_identity.json。未新建空白库。") from None
        raise Refused("缺少 archive_identity.json。历史库核对后可用 attach-archive 关联。未新建空白库。") from None
    except (OSError, ValueError, RecursionError):
        raise Refused("档案身份文件 archive_identity.json 损坏或无法读取。请恢复原文件。未新建空白库。") from None


def inspect_database(root):
    """One WAL-aware read transaction. No creation, migrations or recovery writes."""
    path = checked(root/"personal.sqlite", file=True)
    for suffix in ("-wal", "-shm", "-journal"):
        checked(str(path)+suffix, file=True)
    if checked(root/"fixture.sqlite", file=True).exists():
        raise Refused("检测到双库，无法确认工作区。未新建空白库。")
    try:
        if not path.stat().st_size:
            raise ValueError
        with closing(sqlite3.connect(path.as_uri()+"?mode=ro", uri=True, timeout=2)) as c:
            c.execute("BEGIN")
            tables = {r[0] for r in c.execute("SELECT name FROM sqlite_master WHERE type='table'")}
            if (c.execute("PRAGMA user_version").fetchone() != (db.VERSION,)
                    or not tables.issuperset(db.TABLES)
                    or c.execute("PRAGMA integrity_check").fetchall() != [("ok",)]
                    or c.execute("PRAGMA foreign_key_check").fetchone()):
                raise ValueError
            for table in ("sources", "entries", "photos", "photo_sets", "ai_responses"):
                if c.execute(f"SELECT 1 FROM {table} WHERE dataset_scope IS NOT 'personal' LIMIT 1").fetchone():
                    raise ValueError
    except FileNotFoundError:
        raise Refused("个人库缺失，请检查 personal.sqlite 或备份。未新建空白库。") from None
    except (OSError, ValueError, sqlite3.Error):
        raise Refused("个人库损坏、无法读取、版本或范围不符。请检查磁盘、原库或隔离还原的备份。未新建空白库。") from None


def missing_directory(source):
    if source == "environment":
        return Refused("外置目录尚未初始化，请用 init-archive。未新建空白库。")
    return Refused("找不到已绑定的档案目录，请检查磁盘或用 relocate-archive 重新定位。未新建空白库。")


@dataclass(frozen=True)
class Context:
    data: Path
    source: str
    key: str | None = None

    def verify(self):
        if self.data == db.DEFAULT_DATA:
            return
        if self.source == "config" and self.key is None:
            raise Refused("尚未绑定档案。请用 init-archive 新建或 attach-archive 关联已有库。未新建空白库。")
        root = checked(self.data/"personal")
        if not root.exists() or not any(root.iterdir()):
            raise missing_directory(self.source)
        if not checked(root/"personal.sqlite", file=True).exists():
            raise Refused("个人库缺失，请检查 personal.sqlite 或备份。未新建空白库。")
        current = identity(root, bound=self.source == "config")
        if self.key and self.key != current:
            raise Refused("档案身份不一致。请核对原目录并用 relocate-archive 重新定位。未新建空白库。")
        inspect_database(root)


def resolve(test_path=None, *, isolated=False, require_external=False):
    if test_path is not None:
        path = absolute(test_path)
        if db.DEFAULT_DATA/"checks" in path.parents:
            return Context(db.DEFAULT_DATA, "checks")
    raw = os.environ.get("LIFE_ARCHIVE_DATA_DIR", "")
    if raw.strip():
        data = checked(raw)
        if not isolated and test_path is None:
            location = config_location()
            if location is not None and overlaps(data, checked(location, file=True)):
                raise Refused("配置文件不能与数据目录重叠。")
        if test_path is not None and data/"checks" not in path.parents:
            raise Refused("测试目录必须位于 checks 内。")
        return Context(data, "environment")
    if test_path is not None:
        raise Refused("测试目录必须位于 checks 内。")
    if not isolated:
        path = config_path()
        obj = load_config(path)
        if obj:
            data = checked(obj["data_dir"])
            if overlaps(data, path):
                raise Refused("配置文件不能与数据目录重叠。")
            return Context(data, "config", obj["personal_archive_id"])
    if require_external:
        raise Refused("未找到已绑定的外置档案配置，已阻止回退至程序内置目录。"
                      "请先用 attach-archive 重新关联或恢复配置文件。未新建空白库。")
    return Context(db.DEFAULT_DATA, "default")


def initialize(root):
    from . import preferences
    if root.exists() and any(root.iterdir()):
        raise Refused("请使用全新空目录，已有档案请用 attach-archive。")
    root.mkdir(parents=True, exist_ok=True)
    path = checked(root/"personal.sqlite", file=True)
    with path.open("xb"):
        pass
    with closing(sqlite3.connect(path.as_uri()+"?mode=rw", uri=True)) as c:
        c.executescript(db.SCHEMA.read_text(encoding="utf8"))
    checked(root/"photos_orig").mkdir()
    atomic(root/"prefs.json", preferences.DEFAULTS)


def manage(command, target=None):
    if command not in COMMANDS or (target is not None and command in ("show-config", "clear-data-dir")):
        raise Refused("请检查命令和路径参数。")
    temporary = bool(os.environ.get("LIFE_ARCHIVE_DATA_DIR", "").strip())
    if temporary and command in ("init-archive", "attach-archive"):
        data = resolve().data
        if target is not None and checked(target) != data:
            raise Refused("临时覆盖路径与命令目标不同。")
        config = old = None
    else:
        config = config_path()
        if command == "clear-data-dir":
            config.unlink(missing_ok=True)
            return {"status":"cleared"}
        try:
            old = load_config(config)
        except Refused:
            if command == "show-config":
                return {"status":"invalid"}
            if command != "set-data-dir":
                raise
            old = None
        if command == "show-config":
            result = {"config": old, "status":"default"}
            try:
                ctx = resolve()
                result.update(source=ctx.source, data_dir=str(ctx.data))
                if ctx.data != db.DEFAULT_DATA:
                    ctx.verify()
                    result["status"] = "ready"
            except (ValueError, OSError) as exc:
                result.update(status="unavailable", reason=str(exc) if isinstance(exc, Refused) else "路径不可用")
            return result
        if target is None and (not old or command in ("set-data-dir", "relocate-archive")):
            raise Refused("请指定外置数据根的绝对路径。")
        data = checked(target if target is not None else old["data_dir"])
        if overlaps(data, config):
            raise Refused("配置文件不能与数据目录重叠。")
    bound = old and old["personal_archive_id"]
    same = old and Path(old["data_dir"]) == data
    if bound and not same and overlaps(data, Path(old["data_dir"])/"personal"):
        raise Refused("请勿与当前个人库重叠。")
    if command == "set-data-dir":
        save_config(config, data, bound if same else None)
        return {"status":"configured"}
    if command == "relocate-archive" and not bound:
        raise Refused("没有可重定位的绑定。")
    root = checked(data/"personal")
    with own(root, "personal", create=command == "init-archive"):
        if command == "init-archive":
            if bound and same:
                raise Refused("该目录已有绑定，不能重新初始化。")
            initialize(root)
        inspect_database(root)
        path = checked(root/IDENTITY, file=True)
        if command == "relocate-archive" or (bound and same):
            key = identity(root)
            if key != bound:
                raise Refused("档案身份不一致，未更改绑定。")
        elif path.exists():
            key = identity(root)
        else:
            key = uuid4().hex
            atomic(path, dict(version=1, archive_id=key))
        if config:
            save_config(config, data, key)
    return {"status":"ready", "data_dir":str(data), "personal_archive_id":key}


def lock_root(root, scope):
    # Rehearsal of <other>/personal and its eventual attachment share one key.
    root = Path(root).resolve()
    if scope == "personal" and root.match("personal"):
        return root.parent
    if scope == "fixture" and root.match("demo/fixture"):
        return root.parent.parent
    return root


def lock_key(root, scope):
    root = lock_root(root, scope)
    text = str(root).casefold() if os.name == "nt" else str(root)
    return db.digest(os.fsencode(text)+b"\0"+scope.encode("ascii"))[:24]


@contextmanager
def mutex(root, scope, key, allow_create):
    if os.name == "nt":
        import ctypes
        from ctypes import wintypes as w
        kernel = ctypes.WinDLL("kernel32", use_last_error=True)
        create = kernel.CreateMutexW
        create.restype = w.HANDLE
        create.argtypes = w.LPVOID, w.BOOL, w.LPCWSTR
        kernel.ReleaseMutex.argtypes = (w.HANDLE,)
        kernel.ReleaseMutex.restype = w.BOOL
        kernel.CloseHandle.argtypes = (w.HANDLE,)
        kernel.CloseHandle.restype = w.BOOL
        ctypes.set_last_error(0)
        handle = create(None, True, "Local\\LifeArchive_Workspace_"+key)
        error = ctypes.get_last_error()
        if not handle:
            raise ctypes.WinError(error)
        try:
            if error == 183:
                raise Busy()
            try:
                yield
            finally:
                kernel.ReleaseMutex(w.HANDLE(handle))
        finally:
            kernel.CloseHandle(w.HANDLE(handle))
    else:
        folder = lock_root(root, scope)
        if folder == root:
            folder = root.parent
        # A new public installation may have no data directory yet. Only its
        # built-in root can be created implicitly before taking the file lock.
        if folder == db.DEFAULT_DATA:
            db.local(folder).mkdir(exist_ok=True)
        elif not folder.is_dir():
            if scope == "personal" and not allow_create:
                raise missing_directory(db.context().source)
            # Bootstrap only when explicitly initializing or seeding a fixture.
            # All contenders also acquire the stable lock below before opening data.
            parent = next((p for p in folder.parents if p.is_dir()), None)
            if parent is None:
                raise Refused("找不到可用的上级目录。")
            with file_mutex(parent, key):
                folder.mkdir(parents=True, exist_ok=True)
        with file_mutex(folder, key):
            yield


@contextmanager
def file_mutex(folder, key):
    import fcntl
    # Keep the lock inode, never unlink it while a contender can open it.
    path = folder/(".life-archive-"+key+".lock")
    fd = os.open(path, os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW, 0o600)
    try:
        info = os.fstat(fd)
        if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1:
            raise Refused("锁文件异常。")
        try:
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise Busy() from None
        yield
    finally:
        os.close(fd)


class Lease:
    active = False

    def require(self, root, scope):
        if not self.active or self.key != lock_key(root, scope):
            raise Refused("未持有该工作区的启动锁。")


@contextmanager
def own(root, scope, *, create=False):
    lease = Lease()
    lease.key = lock_key(root, scope)
    with mutex(root, scope, lease.key, create):
        lease.active = True
        try:
            yield lease
        finally:
            lease.active = False
