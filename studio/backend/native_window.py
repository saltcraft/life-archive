"""Optional WebView2 host with a native Windows caption."""
import ctypes
from ctypes import wintypes as w
import json
import os
import sys
from threading import Thread
from urllib.parse import urlsplit

from . import db
from .desktop_app import TITLE, Windows, bind, window_icons

DWMWA_USE_IMMERSIVE_DARK_MODE = 20
DWMWA_WINDOW_CORNER_PREFERENCE = 33
DWMWA_BORDER_COLOR = 34
DWMWA_CAPTION_COLOR = 35
DWMWA_TEXT_COLOR = 36
TONES = {
    "stage": (0x00EEF3F5, "#f5f3ee"),
    "paper": (0x00EFF4F6, "#f6f4ef"),
    "reply": (0x00EDF0EC, "#ecf0ed"),
}
GWL_STYLE, GWL_EXSTYLE = -16, -20
WS_CAPTION, WS_THICKFRAME, WS_MAXIMIZE = 0xC00000, 0x40000, 0x1000000
WS_EX_DLGMODALFRAME = 1
SWP_FRAMECHANGED, SWP_NOZORDER = 0x20, 4


class Placement(ctypes.Structure):
    _fields_ = [("length", w.UINT), ("flags", w.UINT), ("show", w.UINT),
                ("minimum", w.POINT), ("maximum", w.POINT), ("normal_bounds", w.RECT)]


def run(config):
    import webview
    from System import Action, Boolean, Func
    from System.Drawing import ColorTranslator
    from System.Windows.Forms import Screen

    url = config["url"]
    origin = urlsplit(url)
    if origin.scheme != "http" or origin.hostname != "127.0.0.1" or not origin.port:
        raise ValueError("loopback required")
    storage = db.local(config["storage"])
    record = db.local(config["record"])
    win = Windows()
    dwm = ctypes.WinDLL("dwmapi", use_last_error=True)
    shell = ctypes.WinDLL("shell32", use_last_error=True)
    user = ctypes.WinDLL("user32", use_last_error=True)
    theme = ctypes.WinDLL("uxtheme", use_last_error=True)
    set_theme = bind(theme, "SetWindowThemeAttribute", w.LONG, w.HWND, ctypes.c_int,
                     w.LPVOID, w.DWORD)
    get_style = bind(user, "GetWindowLongW", w.LONG, w.HWND, ctypes.c_int)
    set_style = bind(user, "SetWindowLongW", w.LONG, w.HWND, ctypes.c_int, w.LONG)
    set_pos = bind(user, "SetWindowPos", w.BOOL, w.HWND, w.HWND,
                   ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_int, w.UINT)
    placement_args = (w.HWND, ctypes.POINTER(Placement))
    get_placement = bind(user, "GetWindowPlacement", w.BOOL, *placement_args)
    set_placement = bind(user, "SetWindowPlacement", w.BOOL, *placement_args)
    set_attribute = bind(dwm, "DwmSetWindowAttribute", w.LONG, w.HWND, w.DWORD, w.LPVOID, w.DWORD)
    set_app_id = bind(shell, "SetCurrentProcessExplicitAppUserModelID", w.LONG, w.LPCWSTR)
    set_app_id("LifeArchive.Desktop." + config["scope"])
    current_tone = "stage"
    saved = None

    def apply_attribute(hwnd, key, value):
        data = w.DWORD(value)
        return set_attribute(hwnd, key, ctypes.byref(data), ctypes.sizeof(data)) == 0

    def caption_icons(hwnd):
        # Suppress non-client icon painting even if DWM derives a small image from ICON_BIG.
        no_draw_icon = (w.DWORD * 2)(2, 2)  # WTA_OPTIONS(dwFlags,dwMask), WTNCA_NODRAWICON
        set_theme(hwnd, 1, ctypes.byref(no_draw_icon), ctypes.sizeof(no_draw_icon))
        set_style(hwnd, GWL_EXSTYLE, get_style(hwnd, GWL_EXSTYLE) | WS_EX_DLGMODALFRAME)
        win.send(hwnd, 0x80, 1, icons[1], 2, 500, None)  # ICON_BIG for task switcher
        win.send(hwnd, 0x80, 0, 0, 2, 500, None)
        set_pos(hwnd, None, 0, 0, 0, 0, SWP_FRAMECHANGED | SWP_NOZORDER | 0x13)

    def apply_tone(tone):
        nonlocal current_tone
        current_tone = tone
        form = window.native
        hwnd = form.Handle.ToInt64()
        color, background = TONES[tone]
        applied = True
        for attribute, value in ((DWMWA_USE_IMMERSIVE_DARK_MODE, 0),
                                 (DWMWA_CAPTION_COLOR, color),
                                 (DWMWA_TEXT_COLOR, color),
                                 (DWMWA_BORDER_COLOR, 0xFFFFFFFE if saved else 0x00CAD4D8)):
            # Unsupported attributes on older Windows leave the native chrome in place.
            if not apply_attribute(hwnd, attribute, value):
                applied = False
        form.BackColor = ColorTranslator.FromHtml(background)
        return applied

    def fullscreen():
        nonlocal saved
        form = window.native
        hwnd = form.Handle.ToInt64()
        if saved is None:
            place = Placement()
            place.length = ctypes.sizeof(place)
            if not get_placement(hwnd, ctypes.byref(place)):
                raise ctypes.WinError(ctypes.get_last_error())
            style, extended = get_style(hwnd, GWL_STYLE), get_style(hwnd, GWL_EXSTYLE)
            screen = Screen.FromControl(form).Bounds
            saved = place, style, extended
            if style & WS_MAXIMIZE:
                win.show(hwnd, 9)  # restore before removing the frame
            set_style(hwnd, GWL_STYLE, style & ~(WS_CAPTION | WS_THICKFRAME | WS_MAXIMIZE))
            set_style(hwnd, GWL_EXSTYLE, extended & ~WS_EX_DLGMODALFRAME)
            apply_attribute(hwnd, DWMWA_WINDOW_CORNER_PREFERENCE, 1)
            apply_attribute(hwnd, DWMWA_BORDER_COLOR, 0xFFFFFFFE)
            if set_pos(hwnd, None, screen.X, screen.Y, screen.Width, screen.Height, SWP_FRAMECHANGED):
                return True
            # A monitor disappearing mid-switch should still leave a usable framed window.
        place, style, extended = saved
        set_style(hwnd, GWL_STYLE, style & ~WS_MAXIMIZE)
        set_style(hwnd, GWL_EXSTYLE, extended)
        if not set_placement(hwnd, ctypes.byref(place)):
            raise ctypes.WinError(ctypes.get_last_error())
        saved = None
        apply_attribute(hwnd, DWMWA_WINDOW_CORNER_PREFERENCE, 0)
        caption_icons(hwnd)
        apply_tone(current_tone)
        return False

    class Caption:
        def toggle_fullscreen(self):
            return bool(window.native.Invoke(Func[Boolean](fullscreen)))

        def set_caption_tone(self, tone: str):
            if not isinstance(tone, str) or tone not in TONES:
                raise ValueError("invalid caption tone")
            return bool(window.native.Invoke(Func[Boolean](lambda: apply_tone(tone))))

    webview.settings["OPEN_EXTERNAL_LINKS_IN_BROWSER"] = False
    webview.settings["ALLOW_DOWNLOADS"] = True
    webview.settings["ALLOW_FILE_URLS"] = False
    window = webview.create_window(TITLE, url, js_api=Caption(), width=1280, height=840,
                                   min_size=(860, 620), frameless=False, resizable=True,
                                   background_color="#f6f4ef")

    def guard(sender, event):
        target = urlsplit(str(event.get_Uri()))
        if (target.scheme, target.netloc) != (origin.scheme, origin.netloc):
            event.set_Cancel(True)

    def install_navigation_guard(core):
        # Use WebView2's own download UI. A synchronous WinForms Save As dialog
        # inside DownloadStarting can stall subsequent WebView2 callbacks.
        core.DownloadStarting -= window.native.browser.on_download_starting
        core.NavigationStarting += guard
        core.FrameNavigationStarting += guard

        def block_resource(_, args):
            target = urlsplit(str(args.Request.Uri))
            if target.scheme in ("http", "https") and (target.scheme, target.netloc) != (origin.scheme, origin.netloc):
                # NavigationStarting can cancel a page without stopping its initial GET.
                args.Response = core.Environment.CreateWebResourceResponse(None, 403, "Forbidden", "Content-Length: 0")

        def external(_, args):
            args.Cancel = True

        # pywebview already registers an all-resources filter on this core.
        core.WebResourceRequested += block_resource
        core.LaunchingExternalUriScheme += external

    def ready(sender, event):
        if not event.IsSuccess:
            window.native.BeginInvoke(Action(window.native.Close))
            return
        install_navigation_guard(sender.CoreWebView2)

    def setup():
        from webview.platforms import winforms
        form = window.native
        if winforms.renderer != "edgechromium":
            form.BeginInvoke(Action(form.Close))
            return
        # The WinForms control may already have initialized while its form was constructed.
        core = form.webview.CoreWebView2
        if core is None:
            form.webview.CoreWebView2InitializationCompleted += ready
        else:
            install_navigation_guard(core)
        form.ShowIcon = False
        hwnd = form.Handle.ToInt64()
        apply_tone(current_tone)
        caption_icons(hwnd)

    def loaded():
        if record.exists():
            return
        form = window.native
        def publish():
            core = form.webview.CoreWebView2
            state = dict(engine="edgechromium", hwnd=form.Handle.ToInt64(), window_pid=os.getpid(),
                         browser_pid=int(core.BrowserProcessId), port=origin.port, title=TITLE,
                         launcher_pid=config["launcher_pid"], console_window=config["console_window"] or bool(win.console()))
            temp = db.local(record.with_suffix(".tmp"))
            temp.write_bytes(db.encoded(state))
            temp.replace(record)
        form.Invoke(Action(publish))

    def watch_parent():
        os.read(sys.stdin.fileno(), 1)
        window.destroy()

    window.events.before_show += setup
    window.events.loaded += loaded
    with window_icons(win, db.local(config["icon"])) as icons:
        Thread(target=watch_parent, daemon=True).start()
        webview.start(gui="edgechromium", storage_path=str(storage), private_mode=False, debug=False,
                      icon=config["icon"])


if __name__ == "__main__":
    import clr
    clr.AddReference("System.Windows.Forms")
    run(json.loads(sys.stdin.buffer.readline()))
