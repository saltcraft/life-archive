"""Windows windowed entry point. The existing console launcher is the recovery path."""
import argparse
import ctypes
from ctypes import wintypes as w
from contextlib import contextmanager
import json
import os
from pathlib import Path
import re
import shutil
import sqlite3
import subprocess
import sys
from threading import Lock, Thread
import time
import webbrowser

from . import db, workspace

TITLE = "Life Archive"
RECOVERY = "请检查工程内的页面与运行组件，或用 scripts/start.cmd 恢复组件。"
POLL = 0.15


class DesktopError(Exception):
    """Only fixed, public messages may be shown in the window or log."""


def checked_override(path):
    path = workspace.absolute(path)
    if db.DATA / "checks" not in path.parents:
        raise ValueError("test directory")
    return db.local(path)


def windowed_python():
    candidates = (db.PROJECT / "studio/backend/.venv/Scripts/pythonw.exe",
                  Path(sys.executable).with_name("pythonw.exe"))
    for candidate in candidates:
        if candidate.is_file():
            return candidate
    runtime = shutil.which("pythonw")
    if runtime:
        return Path(runtime)
    raise FileNotFoundError("windowed runtime")


def browser_path(override=None):
    if override and Path(override).is_absolute() and Path(override).is_file():
        return Path(override)
    program = os.environ.get("ProgramW6432") or os.environ.get("ProgramFiles")
    x86 = os.environ.get("ProgramFiles(x86)")
    user = os.environ.get("LOCALAPPDATA")
    for name, roots in (("Google/Chrome/Application/chrome.exe", (program, x86, user)),
                        ("Microsoft/Edge/Application/msedge.exe", (x86, program, user))):
        for root in filter(None, roots):
            candidate = Path(root) / name
            if candidate.is_file():
                return candidate
    return None


def browser_args(browser, url, profile):
    args = [str(browser), "--app=" + url, "--user-data-dir=" + str(profile),
            "--no-first-run", "--no-default-browser-check", "--disable-background-mode",
            "--disable-extensions", "--window-size=1280,840", "--disable-background-networking",
            "--disable-component-update", "--disable-sync", "--disable-default-apps", "--no-pings",
            "--no-proxy-server"]
    if browser.name.lower() == "msedge.exe":
        args.append("--disable-features=msEdgeSidebarV2")
    return args


def bind(lib, name, result, *args):
    fn = getattr(lib, name)
    fn.restype = result
    fn.argtypes = args
    return fn


class Windows:
    """Keep HWND/HANDLE pointer-sized on 64-bit Windows."""
    def __init__(self):
        k = ctypes.WinDLL("kernel32", use_last_error=True)
        u = ctypes.WinDLL("user32", use_last_error=True)
        self.callback = ctypes.WINFUNCTYPE(w.BOOL, w.HWND, w.LPARAM)
        self.create_mutex = bind(k, "CreateMutexW", w.HANDLE, w.LPVOID, w.BOOL, w.LPCWSTR)
        self.release_mutex = bind(k, "ReleaseMutex", w.BOOL, w.HANDLE)
        self.close_handle = bind(k, "CloseHandle", w.BOOL, w.HANDLE)
        self.console = bind(k, "GetConsoleWindow", w.HWND)
        self.enum = bind(u, "EnumWindows", w.BOOL, self.callback, w.LPARAM)
        self.owner = bind(u, "GetWindowThreadProcessId", w.DWORD, w.HWND, ctypes.POINTER(w.DWORD))
        self.visible = bind(u, "IsWindowVisible", w.BOOL, w.HWND)
        self.caption = bind(u, "GetWindowTextW", ctypes.c_int, w.HWND, w.LPWSTR, ctypes.c_int)
        self.class_name = bind(u, "GetClassNameW", ctypes.c_int, w.HWND, w.LPWSTR, ctypes.c_int)
        self.minimized = bind(u, "IsIconic", w.BOOL, w.HWND)
        self.show = bind(u, "ShowWindow", w.BOOL, w.HWND, ctypes.c_int)
        self.foreground = bind(u, "SetForegroundWindow", w.BOOL, w.HWND)
        self.post = bind(u, "PostMessageW", w.BOOL, w.HWND, w.UINT, w.WPARAM, w.LPARAM)
        self.load_image = bind(u, "LoadImageW", w.HANDLE, w.HINSTANCE, w.LPCWSTR, w.UINT, ctypes.c_int, ctypes.c_int, w.UINT)
        self.send = bind(u, "SendMessageTimeoutW", w.LPARAM, w.HWND, w.UINT, w.WPARAM, w.LPARAM,
                         w.UINT, w.UINT, ctypes.POINTER(ctypes.c_size_t))
        self.destroy_icon = bind(u, "DestroyIcon", w.BOOL, w.HANDLE)
        self.metric = bind(u, "GetSystemMetrics", ctypes.c_int, ctypes.c_int)
        self.message = bind(u, "MessageBoxW", ctypes.c_int, w.HWND, w.LPCWSTR, w.LPCWSTR, w.UINT)

    @contextmanager
    def mutex(self, name):
        ctypes.set_last_error(0)
        handle = self.create_mutex(None, True, "Local\\LifeArchive_Desktop_" + name)
        if not handle:
            raise ctypes.WinError(ctypes.get_last_error())
        first = ctypes.get_last_error() != 183  # ERROR_ALREADY_EXISTS
        try:
            yield first
        finally:
            if first:
                self.release_mutex(handle)
            self.close_handle(handle)

    def window(self, pid, known=None):
        found = []

        @self.callback
        def visit(hwnd, _):
            owner = w.DWORD()
            self.owner(hwnd, ctypes.byref(owner))
            if owner.value == pid and self.visible(hwnd):
                title = ctypes.create_unicode_buffer(512)
                kind = ctypes.create_unicode_buffer(64)
                self.caption(hwnd, title, len(title))
                self.class_name(hwnd, kind, len(kind))
                if kind.value == "Chrome_WidgetWin_1" and (hwnd == known or TITLE in title.value):
                    found.append(hwnd)
                    return False
            return True

        self.enum(visit, 0)
        return found[0] if found else None


def focus_existing(win, record):
    # A second double-click can arrive while Chrome is still creating its window.
    deadline = time.monotonic() + 12
    while time.monotonic() < deadline:
        try:
            state = json.loads(db.local(record).read_bytes())
            if state.get("hwnd"):
                hwnd = state["hwnd"]
                owner = w.DWORD()
                win.owner(hwnd, ctypes.byref(owner))
                if owner.value == state.get("window_pid"):
                    if win.minimized(hwnd):
                        win.show(hwnd, 9)
                    win.foreground(hwnd)
                    return True
            if state["browser_pid"] is None:  # The default browser owns its own tabs.
                return True
            hwnd = win.window(state["browser_pid"])
            if hwnd:
                if win.minimized(hwnd):
                    win.show(hwnd, 9)  # SW_RESTORE
                win.foreground(hwnd)
                return True
        except (FileNotFoundError, ValueError, KeyError):
            pass
        time.sleep(POLL)


@contextmanager
def window_icons(win, path):
    handles = []
    try:
        for metric in (49, 11):  # SM_CXSMICON, SM_CXICON
            size = win.metric(metric)
            icon = win.load_image(None, str(path), 1, size, size, 0x10)  # IMAGE_ICON, LR_LOADFROMFILE
            if not icon:
                raise ctypes.WinError(ctypes.get_last_error())
            handles.append(icon)
        yield handles
    finally:
        for icon in handles:
            win.destroy_icon(icon)


def monitor(win, proc, worker, icons, on_window=None):
    hwnd = None
    last_visible = time.monotonic()
    while proc.poll() is None:
        if not worker.is_alive():
            raise DesktopError("本机阅读服务意外停止。")
        current = win.window(proc.pid, hwnd)
        if current:
            if current != hwnd:
                for kind, icon in enumerate(icons):  # WM_SETICON: caption and task switcher
                    win.send(current, 0x80, kind, icon, 2, 500, None)
                if on_window:
                    on_window(current)
            hwnd = current
            last_visible = time.monotonic()
        elif time.monotonic() - last_visible > (5 if hwnd else 40):
            if hwnd:
                return
            raise DesktopError("浏览器已启动，但未能打开阅读窗口。")
        time.sleep(POLL)
    if not hwnd or proc.returncode:
        raise DesktopError("浏览器在阅读窗口就绪前退出或异常关闭。")


class TabLease:
    """Default-browser fallback only. Its process can outlive the reading tab."""
    script = (b"const page=Math.random().toString(36).slice(2);"
              b"const pulse=()=>fetch('./desktop-alive?'+page,{cache:'no-store'}).catch(()=>{});"
              b"pulse();setInterval(pulse,15000);addEventListener('pageshow',pulse);"
              b"addEventListener('pagehide',()=>fetch('./desktop-left?'+page,{keepalive:true}).catch(()=>{}));")

    def __init__(self, app):
        self.app = app
        self.pages = {}
        self.lock = Lock()
        self.initial_deadline = time.monotonic() + 60

    def active(self):
        with self.lock:
            return time.monotonic() < max(self.pages.values(), default=self.initial_deadline)

    def __call__(self, env, start):
        from .server import HEADERS, render_index_html
        prefix = self.app.prefix
        route = env["PATH_INFO"]
        if env.get("HTTP_HOST") == self.app.host and env["REQUEST_METHOD"] == "GET":
            page = env.get("QUERY_STRING", "")
            if route in (prefix+"desktop-alive", prefix+"desktop-left") and re.fullmatch(r"[a-z0-9]{1,24}", page):
                now = time.monotonic()
                with self.lock:
                    self.pages = {key: end for key, end in self.pages.items() if end > now}
                    self.pages[page] = now + (180 if route.endswith("alive") else 8)
                start("204 No Content", HEADERS)
                return []
            if route == prefix:
                mime, page = render_index_html(self.app.root)
                data = page.replace(b"</head>", b'<script defer src="./desktop-tab.js"></script></head>')
            elif route == prefix+"desktop-tab.js":
                mime, data = "text/javascript", self.script
            else:
                return self.app(env, start)
            start("200 OK", HEADERS + [("Content-Type", mime), ("Content-Length", str(len(data)))])
            return [data]
        return self.app(env, start)

    @property
    def host(self):
        return self.app.host

    @host.setter
    def host(self, value):
        self.app.host = value


@contextmanager
def serving(app):
    from .server import listener
    server = listener(app)
    worker = Thread(target=server.run, name="studio-loopback", daemon=True)
    worker.start()
    try:
        yield worker
    finally:
        server.task_dispatcher.shutdown()

        def close():
            for channel in list(server.active_channels.values()):
                channel.close()
            server.close()

        # Close watched sockets on Waitress's own select thread.
        if worker.is_alive():
            server.trigger.pull_trigger(close)
            worker.join(3)
            if worker.is_alive():
                raise DesktopError("本机阅读服务未能及时关闭。")
        else:
            close()


def initial_theme(root):
    from .preferences import first_theme
    theme = first_theme(root)
    if theme != "system":
        return theme
    try:
        import winreg
        path = r"Software\Microsoft\Windows\CurrentVersion\Themes\Personalize"
        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, path) as key:
            value, kind = winreg.QueryValueEx(key, "AppsUseLightTheme")
        if kind == winreg.REG_DWORD and type(value) is int and value == 0:
            return "dark"
    except (ImportError, OSError):
        pass
    return "light"


def native_session(site, scope, profile, icon, record, win):
    from importlib.util import find_spec
    if find_spec("webview") is None:
        return False
    storage = db.local(profile / "webview" if db.DATA / "checks" in profile.parents else db.DATA / "webview_profile" / scope)
    with serving(site) as worker:
        config = dict(initial_theme=initial_theme(site.root), data_dir=str(db.DATA),
                      url="http://" + site.host + site.prefix, scope=scope, storage=str(storage),
                      icon=str(icon), record=str(record), launcher_pid=os.getpid(), console_window=bool(win.console()))
        with subprocess.Popen([str(windowed_python()), "-E", "-B", "-X", "utf8", "-m", "studio.backend.native_window"],
                              stdin=subprocess.PIPE, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                              cwd=db.PROJECT) as child:
            try:
                try:
                    child.stdin.write(db.encoded(config) + b"\n")
                    child.stdin.flush()
                except BrokenPipeError:
                    return False
                deadline = time.monotonic() + 30
                while child.poll() is None and worker.is_alive():
                    if not record.exists() and time.monotonic() > deadline:
                        break
                    time.sleep(POLL)
                return record.exists()
            finally:
                try:
                    child.stdin.close()
                except BrokenPipeError:
                    pass
                if child.poll() is None:
                    try:
                        child.wait(3)
                    except subprocess.TimeoutExpired:
                        subprocess.run(["taskkill.exe", "/PID", str(child.pid), "/T", "/F"],
                                       creationflags=subprocess.CREATE_NO_WINDOW, capture_output=True)


def profile_key(profile):
    return db.digest(os.fsencode(str(profile.resolve()).casefold()))[:24]


def launch(args, root, profile, win):
    root = db.local(root)
    record = db.local(profile / "instance.json")
    with win.mutex(profile_key(profile)) as first:
        if not first:
            if not focus_existing(win, record):
                raise workspace.Busy()
            return
        with workspace.own(root, args.scope) as lease:
            if args.scope == "personal":
                db.context().verify()
            profile.mkdir(parents=True, exist_ok=True)
            try:
                run_window(args, root, profile, record, win, lease)
            except Exception as exc:
                try:
                    with db.local(profile / "launcher.log").open("a", encoding="utf-8") as log:
                        log.write(time.strftime("%Y-%m-%d %H:%M:%S ") + type(exc).__name__ + " " + RECOVERY + "\n")
                except (ValueError, OSError):
                    pass
                raise


def run_window(args, root, profile, record, win, lease):
    from . import server
    record.unlink(missing_ok=True)
    try:
        server.static_asset("")
    except (KeyError, OSError) as exc:
        raise DesktopError("无法读取页面文件 studio/frontend/dist/index.html。") from exc
    from waitress import create_server  # Check the runtime before opening an archive.
    from . import app_icon
    browser_override = os.environ.get("LA_APP_BROWSER")
    browser = browser_path(browser_override)
    site = server.Application(args.scope, root)
    site.startup_housekeeping(lease)
    app = site if browser else TabLease(site)
    proc = None
    try:
        icon = app_icon.write_icon(profile / "LifeArchive.ico" if db.DATA / "checks" in profile.parents else None)
        if os.environ.get("LA_DESKTOP_ENGINE") != "chrome" and not browser_override:
            if native_session(site, args.scope, profile, icon, record, win):
                return
        with serving(app) as worker:
            url = "http://" + site.host + site.prefix
            if browser:
                proc = subprocess.Popen(browser_args(browser, url, profile), cwd=db.PROJECT)
            else:
                if not args.no_dialog:
                    win.message(None, "未找到 Chrome 或 Edge，将用系统默认浏览器打开。", TITLE, 64)
                app.initial_deadline = time.monotonic() + 60
                if not webbrowser.open(url):
                    raise DesktopError("系统默认浏览器未能打开本机页面。")
            state = dict(launcher_pid=os.getpid(), browser_pid=proc.pid if proc else None,
                         title=TITLE, port=int(site.host.split(":")[1]), console_window=bool(win.console()))
            if proc:
                def publish(hwnd):
                    record.write_bytes(db.encoded(dict(state, hwnd=hwnd, window_pid=proc.pid)))
                with window_icons(win, icon) as icons:
                    monitor(win, proc, worker, icons, publish)
            else:
                record.write_bytes(db.encoded(state))
                while app.active():
                    if not worker.is_alive():
                        raise DesktopError("本机阅读服务意外停止。")
                    time.sleep(POLL)
    finally:
        try:
            if proc and proc.poll() is None:
                proc.terminate()  # Only our private browser, after the last window disappears.
                proc.wait(timeout=5)
        finally:
            db.local(record).unlink(missing_ok=True)


SHORTCUT_SCRIPT = """
$ErrorActionPreference='Stop'
$s=(New-Object -ComObject WScript.Shell).CreateShortcut($env:LA_LINK_FILE)
$s.TargetPath=$env:LA_LINK_TARGET
$s.Arguments=$env:LA_LINK_ARGS
$s.WorkingDirectory=$env:LA_LINK_CWD
$s.IconLocation=$env:LA_LINK_ICON+',0'
$s.Save()
"""


def shortcut(directory, scope, icon_dir, *, install=False, require_external=False):
    from .app_icon import write_icon
    if not install:
        directory = Path(directory).absolute()
        if db.is_personal_path(directory):
            raise ValueError("shortcut directory")
        directory = db.local(directory)
    directory.mkdir(parents=True, exist_ok=True)
    link = directory / ("Life Archive Demo.lnk" if scope == "fixture" else "Life Archive.lnk")
    if not install:
        db.local(link)
    icon = write_icon(icon_dir / "LifeArchive.ico")
    arguments = "-E -B -X utf8 -m studio.backend.desktop_app --scope " + scope
    if require_external and scope == "personal":
        arguments += " --require-external"
    env = dict(os.environ, LA_LINK_FILE=str(link), LA_LINK_TARGET=str(windowed_python()),
               LA_LINK_ARGS=arguments,
               LA_LINK_CWD=str(db.PROJECT), LA_LINK_ICON=str(icon))
    powershell = Path(os.environ["SystemRoot"]) / "System32/WindowsPowerShell/v1.0/powershell.exe"
    subprocess.run([str(powershell), "-NoProfile", "-NonInteractive", "-Command", SHORTCUT_SCRIPT],
                   env=env, check=True, creationflags=subprocess.CREATE_NO_WINDOW,
                   stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--scope", choices=("personal", "fixture"), default="personal")
    # Preserve the former unambiguous --r abbreviation after adding --require-external.
    parser.add_argument("--root", "--r", type=Path)
    parser.add_argument("--profile-dir", type=Path)
    parser.add_argument("--instance-key")
    parser.add_argument("--no-dialog", action="store_true")
    modes = parser.add_mutually_exclusive_group()
    modes.add_argument("--create-shortcut", type=Path)
    modes.add_argument("--install-start-menu", action="store_true")
    parser.add_argument("--with-demo", action="store_true")
    parser.add_argument("--require-external", action="store_true")
    args = parser.parse_args()
    if args.require_external and args.scope == "fixture" and not (args.install_start_menu and args.with_demo):
        parser.error("--require-external requires personal mode")
    win = Windows()
    try:
        if args.with_demo and not (args.install_start_menu or (args.create_shortcut and args.require_external)):
            raise ValueError("install mode")
        if args.create_shortcut or args.install_start_menu:
            # Shortcut arguments always defer the archive choice to launch.
            if args.create_shortcut:
                db.freeze(workspace.resolve(args.profile_dir or args.create_shortcut))
                checked_override(args.create_shortcut)
            else:
                db.freeze(workspace.Context(db.DEFAULT_DATA, "install"))
            profile = checked_override(args.profile_dir) if args.profile_dir else db.local(db.DATA/"app_profile")
            profile.mkdir(parents=True, exist_ok=True)
            directory = args.create_shortcut or Path(os.environ["APPDATA"]) / "Microsoft/Windows/Start Menu/Programs"
            for scope in (("personal", "fixture") if args.with_demo else (args.scope,)):
                shortcut(directory, scope, profile, install=args.install_start_menu,
                         require_external=args.require_external)
        else:
            db.freeze(workspace.resolve(args.root or args.profile_dir, isolated=args.instance_key is not None,
                                        require_external=args.require_external))
            if args.root or args.profile_dir or args.instance_key is not None:
                if args.scope != "fixture" or (args.instance_key is not None and
                        not re.fullmatch(r"[a-zA-Z0-9_-]{1,64}", args.instance_key)):
                    raise ValueError("test instance")
                base = db.DATA / "checks" / ("desktop-" + (args.instance_key or "fixture"))
                profile = checked_override(args.profile_dir or base / "profile")
                root = checked_override(args.root or base / "fixture")
                if root == profile or root in profile.parents or profile in root.parents:
                    raise ValueError("overlapping test directories")
            else:
                profile = db.local(db.DATA / "app_profile" / args.scope)
                root = db.DEMO if args.scope == "fixture" else db.PERSONAL
            launch(args, root, profile, win)
        return 0
    except Exception as exc:
        if isinstance(exc, (DesktopError, workspace.Refused)):
            reason = str(exc)
        elif isinstance(exc, sqlite3.Error):
            reason = "无法打开档案数据库或完成数据库操作。"
        elif isinstance(exc, ImportError):
            reason = "工程内的离线运行组件未能加载。"
        else:
            reason = "未能完成启动操作，请检查所选目录和参数。"
        message = reason + RECOVERY
        if sys.stderr is not None:
            print(message, file=sys.stderr)
        if not args.no_dialog:
            win.message(None, message, TITLE, 16)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
