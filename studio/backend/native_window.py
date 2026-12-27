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
    "stage-dark": (0x00202422, "#222420"),
    "paper-dark": (0x00222725, "#252722"),
    "reply-dark": (0x00252B23, "#232b25"),
}
GWL_STYLE, GWL_EXSTYLE = -16, -20
WS_CAPTION, WS_THICKFRAME, WS_MAXIMIZE = 0xC00000, 0x40000, 0x1000000
WS_EX_DLGMODALFRAME = 1
SWP_FRAMECHANGED, SWP_NOZORDER = 0x20, 4


class Placement(ctypes.Structure):
    _fields_ = [("length", w.UINT), ("flags", w.UINT), ("show", w.UINT),
                ("minimum", w.POINT), ("maximum", w.POINT), ("normal_bounds", w.RECT)]


def run(config):
    from .workspace import Context, checked
    from pathlib import Path
    data = Path(config["data_dir"])
    if data != db.DEFAULT_DATA:
        data = checked(data)
    db.freeze(Context(data, "parent"))
    import webview
    from System import Action, Boolean, Func
    from System.Drawing import ColorTranslator
    from System.Windows.Forms import Screen, Timer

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
    current_tone = "stage-dark" if config["initial_theme"] == "dark" else "stage"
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
        dark = tone.endswith("-dark")
        border = 0x00404742 if dark else 0x00CAD4D8
        applied = True
        for attribute, value in ((DWMWA_USE_IMMERSIVE_DARK_MODE, int(dark)),
                                 (DWMWA_CAPTION_COLOR, color),
                                 (DWMWA_TEXT_COLOR, color),
                                 (DWMWA_BORDER_COLOR, 0xFFFFFFFE if saved else border)):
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

    # FormClosing reads only cached state. Never call the web process or wait
    # for a JS reply here. Bridge deliveries may arrive out of order.
    dirty = confirming = allow_close_once = force_shutdown = False
    sequence = -1
    token = 0
    acknowledged = fallback_open = False
    timer = None
    get_popup = bind(user, "GetLastActivePopup", w.HWND, w.HWND)

    # All transitions except the emergency flag run on the form thread. The
    # bridge calls below originate on pywebview workers, never in FormClosing.
    def stop_timer():
        nonlocal timer
        if timer is not None:
            timer.Stop()
            timer.Dispose()
            timer = None

    def complete(leave):
        nonlocal confirming, allow_close_once
        stop_timer()
        confirming = False
        form = window.native
        if leave and not force_shutdown and not form.IsDisposed:
            allow_close_once = True
            form.BeginInvoke(Action(form.Close))

    def request_prompt(current):
        nonlocal timer
        form = window.native
        if force_shutdown or form.IsDisposed or not confirming or token != current:
            return

        def fallback(*_):
            nonlocal fallback_open
            if force_shutdown or form.IsDisposed or not confirming or token != current or acknowledged:
                return
            stop_timer()
            fallback_open = True  # reject late web replies during the modal message loop
            try:
                leave = win.message(form.Handle.ToInt64(),
                    "尚有未收纳的日记、历史回应或未完成的批量导入。关闭后将丢失这些内容。\n\n确定放弃并关闭吗？选择“否”可继续编辑。",
                    TITLE, 0x134) == 6  # MB_YESNO | MB_ICONWARNING | MB_DEFBUTTON2
            finally:
                fallback_open = False
            if confirming and token == current:
                complete(leave)

        timer = Timer()
        timer.Interval = 500
        timer.Tick += fallback
        timer.Start()
        try:
            form.webview.CoreWebView2.PostWebMessageAsJson(json.dumps({"type": "close_request", "token": current}))
        except Exception:
            pass  # Renderer unavailable. The same timer still owns this request.

    def closing(form, args):
        nonlocal confirming, allow_close_once, token, acknowledged
        if force_shutdown:
            return
        if allow_close_once:
            allow_close_once = False
            return
        if not dirty and not confirming:
            return
        args.Cancel = True
        if not confirming:
            confirming, acknowledged = True, False
            token += 1
            current = token
            form.BeginInvoke(Action(lambda: request_prompt(current)))

    def dismiss_fallback(form):
        if fallback_open:
            owner = form.Handle.ToInt64()
            popup = get_popup(owner)
            if popup and popup != owner:
                win.post(popup, 0x111, 7, 0)

    def shutdown():
        nonlocal force_shutdown
        force_shutdown = True
        form = window.native
        if form is None or form.IsDisposed or not form.IsHandleCreated:
            return  # setup also checks force_shutdown
        def finish():
            if form.IsDisposed:
                return
            stop_timer()
            dismiss_fallback(form)
            form.BeginInvoke(Action(form.Close))
        form.BeginInvoke(Action(finish))

    def active_prompt(current):
        return (type(current) is int and current == token and confirming
                and not fallback_open and not force_shutdown)

    class Caption:
        def set_dirty(self, value, seq):
            if type(value) is not bool or type(seq) is not int or not 0 <= seq < 2**53:
                return False

            def update():
                nonlocal dirty, sequence
                if force_shutdown or seq <= sequence:
                    return False
                sequence, dirty = seq, value
                if not dirty and confirming:
                    dismiss_fallback(window.native)
                    complete(False)
                return True

            return bool(window.native.Invoke(Func[Boolean](update)))

        def close_prompt_ack(self, token):
            def accept():
                nonlocal acknowledged
                if not active_prompt(token) or acknowledged:
                    return False
                acknowledged = True
                stop_timer()
                return True

            return bool(window.native.Invoke(Func[Boolean](accept)))

        def close_prompt_result(self, token, leave):
            def resolve():
                if not active_prompt(token) or type(leave) is not bool:
                    return False
                complete(leave)
                return True

            return bool(window.native.Invoke(Func[Boolean](resolve)))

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
                                   min_size=(860, 620), frameless=False, resizable=True, text_select=True,
                                   background_color=TONES[current_tone][1])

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
            shutdown()
            return
        install_navigation_guard(sender.CoreWebView2)

    def setup():
        from webview.platforms import winforms
        form = window.native
        form.FormClosing += closing
        if force_shutdown or winforms.renderer != "edgechromium":
            shutdown()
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
        if force_shutdown or record.exists():
            return
        form = window.native
        def publish():
            if force_shutdown:
                return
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
        shutdown()

    window.events.before_show += setup
    window.events.loaded += loaded
    with window_icons(win, db.local(config["icon"])) as icons:
        Thread(target=watch_parent, daemon=True).start()
        try:
            webview.start(gui="edgechromium", storage_path=str(storage), private_mode=False, debug=False,
                          icon=config["icon"])
        finally:
            # A killed launcher cannot run its normal record cleanup. Never
            # remove the record of a subsequently started instance.
            if force_shutdown:
                try:
                    if json.loads(record.read_bytes()).get("window_pid") == os.getpid():
                        record.unlink(missing_ok=True)
                except (OSError, ValueError):
                    pass


if __name__ == "__main__":
    import clr
    clr.AddReference("System.Windows.Forms")
    run(json.loads(sys.stdin.buffer.readline()))
