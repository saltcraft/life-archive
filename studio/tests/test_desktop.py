"""Windows integration checks. Only data/checks receives test data."""
import base64
from contextlib import closing
import ctypes
from ctypes import wintypes as w
from http.client import HTTPConnection
from io import BytesIO
import json
import os
from pathlib import Path
import re
import socket
import sqlite3
import subprocess
import tempfile
import time
import unittest
from unittest.mock import Mock, patch
from uuid import uuid4

from PIL import Image
from studio.backend import app_icon, db, desktop_app as desktop, server


def until(probe, seconds):
    end = time.monotonic() + seconds
    while time.monotonic() < end:
        value = probe()
        if value:
            return value
        time.sleep(.1)
    raise AssertionError("timed out waiting for " + probe.__name__)


def caption_pixels(hwnd, client_x, client_y):
    """Render only this fixture window's caption strip, independent of any overlapping app."""
    user = ctypes.WinDLL("user32", use_last_error=True)
    gdi = ctypes.WinDLL("gdi32", use_last_error=True)
    bind = desktop.bind
    get_dc = bind(user, "GetWindowDC", w.HDC, w.HWND)
    release = bind(user, "ReleaseDC", ctypes.c_int, w.HWND, w.HDC)
    create_dc = bind(gdi, "CreateCompatibleDC", w.HDC, w.HDC)
    bitmap = bind(gdi, "CreateCompatibleBitmap", w.HANDLE, w.HDC, ctypes.c_int, ctypes.c_int)
    select = bind(gdi, "SelectObject", w.HANDLE, w.HDC, w.HANDLE)
    pixel = bind(gdi, "GetPixel", w.DWORD, w.HDC, ctypes.c_int, ctypes.c_int)
    destroy = bind(gdi, "DeleteObject", w.BOOL, w.HANDLE)
    delete_dc = bind(gdi, "DeleteDC", w.BOOL, w.HDC)
    render = bind(user, "PrintWindow", w.BOOL, w.HWND, w.HDC, w.UINT)
    screen = get_dc(hwnd)
    dc = create_dc(screen)
    strip = bitmap(screen, 100, client_y)
    old = select(dc, strip)
    try:
        if not render(hwnd, dc, 2):
            raise AssertionError("fixture window caption capture failed")
        mid = client_y // 2
        tone = pixel(dc, 90, mid)
        # A maximized window can have a resize frame beyond the visible monitor edge.
        # Measure the caption inside that frame while still covering the icon slot.
        start = max(10, client_x + 1)
        dark = sum(max(c & 255, c >> 8 & 255, c >> 16 & 255) < 160
                   for y in range(max(5, mid-8), min(client_y, mid+9)) for x in range(start, start + 28)
                   for c in [pixel(dc, x, y)])
        return tone, dark
    finally:
        select(dc, old)
        destroy(strip)
        delete_dc(dc)
        release(hwnd, screen)


WEBVIEW_CHECK = r"""
/* Only connects to the disposable WebView2 fixture opened by test_desktop.py. */
const assert = require('node:assert/strict')
const http = require('node:http')
const {chromium} = require(process.env.LA_PLAYWRIGHT || 'playwright')

async function run() {
  const browser = await chromium.connectOverCDP('http://127.0.0.1:' + Number(process.argv[1]))
  try {
    const page = browser.contexts()[0].pages()[0]
    page.setDefaultTimeout(6000)
    let errors = 0, outside = 0, probe
    const url = page.url()
    page.on('pageerror', () => errors++)
    page.on('requestfinished', request => {
      const target = new URL(request.url())
      if (request.url() !== probe && !['data:', 'blob:'].includes(target.protocol) &&
          target.origin !== new URL(url).origin) outside++
    })
    const button = name => page.getByRole('button', {name, exact:true})
    switch (process.argv[2]) {
      case 'downloads':
        await require('./studio/frontend/checks/v13-export.cjs').downloadChecks(page,process.argv[3],'native')
        break
      case 'cover':
        await page.locator('.stage-spread').waitFor()
        for (let i = 0; i < 40 && !(await page.locator('.quote-spread #stage-open').count()); i++) {
          const previous = await page.locator('.stage-spread').getAttribute('data-clue-id')
          await button('下一条').click()
          await page.waitForFunction(id => {
            const clue = document.querySelector('.stage-spread')
            return clue && clue.dataset.clueId !== id
          }, previous)
        }
        const cover = page.locator('.quote-spread')
        const clueId = await cover.getAttribute('data-clue-id')
        await cover.locator('#stage-open').click()
        await page.locator('#reader h1').waitFor()
        await page.locator('.masthead .return').click()
        await page.locator('.page-stage .quote-spread').waitFor()
        assert.equal(await cover.getAttribute('data-clue-id'), clueId)
        break
      case 'stage': {
        await page.waitForFunction(() => typeof window.pywebview?.api?.set_caption_tone === 'function')
        assert.deepEqual(await page.evaluate(() => Object.keys(window.pywebview.api).sort()), ['set_caption_tone','toggle_fullscreen'])
        assert.equal(await page.locator('.window-controls,.window-drag,meta[name="la-desktop-frame"]').count(), 0)
        await page.evaluate(async () => {
          try { await window.pywebview.api.set_caption_tone('invalid') }
          catch { return }
          throw Error('invalid caption tone accepted')
        })
        // Use a reachable unapproved origin, with no internet dependency.
        let received = 0
        const sink = http.createServer((_, reply) => {
          received++
          reply.end('unexpected navigation')
        })
        await new Promise(resolve => sink.listen(0, '127.0.0.1', resolve))
        try {
          probe = 'http://127.0.0.1:' + sink.address().port + '/'
          await page.evaluate(target => location.assign(target), probe)
          await page.waitForTimeout(350)
          assert.equal(page.url() === url, true, 'unapproved navigation changed the displayed page')
          assert.equal(received, 0, 'unapproved origin received a request')
        } finally {
          await new Promise(resolve => sink.close(resolve))
        }
        const chooser = page.waitForEvent('filechooser')
        await page.evaluate(() => {
          const input = document.createElement('input')
          input.type = 'file'
          input.accept = 'image/*'
          input.id = 'local-file-check'
          document.body.append(input)
          input.click()
        })
        const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a8WQAAAAASUVORK5CYII=', 'base64')
        await (await chooser).setFiles({name:'fixture.png', mimeType:'image/png', buffer:png})
        assert.equal(await page.locator('#local-file-check').evaluate(n => n.files.length), 1)
        await page.locator('#local-file-check').evaluate(n => n.remove())
        await page.waitForFunction(() => typeof window.pywebview?.api?.set_caption_tone === 'function')
        assert.equal(await page.evaluate(async () => {
          const api = window.pywebview.api
          const setTone = api.set_caption_tone
          window.testDwmTones = []
          api.set_caption_tone = async tone => {
            const applied = await setTone(tone)
            window.testDwmTones.push({tone, applied})
            return applied
          }
          return api.set_caption_tone('stage')
        }), true, 'DWM accepted stage attributes')
        break
      }
      case 'paper':
        await button('查阅').click()
        await page.locator('.work-row').filter({has:page.locator('small').filter({hasText:/· F001$/})}).getByRole('button').click()
        await page.locator('#reader h1').waitFor()
        await page.waitForFunction(() => window.testDwmTones.some(t => t.tone === 'paper' && t.applied))
        break
      case 'reply':
        await page.locator('#reply-spine').click()
        await page.locator('#reply').waitFor()
        await page.waitForFunction(() => window.testDwmTones.some(t => t.tone === 'reply' && t.applied))
        break
      case 'fullscreen':
        await page.keyboard.press('F11')
        break
      case 'home':
        await button('Life Archive').click()
        await page.locator('.page-stage').waitFor()
        break
      case 'refresh':
        for (const key of ['F5', 'Control+r']) {
          const before = await page.evaluate(() => performance.timeOrigin)
          await page.keyboard.press(key)
          await page.waitForFunction(t => performance.timeOrigin !== t, before)
          await page.waitForFunction(() => typeof window.pywebview?.api?.set_caption_tone === 'function')
        }
        break
      default:
        throw Error('unknown native check')
    }
    assert.equal(errors, 0, 'page errors')
    assert.equal(outside, 0, 'external requests')
  } finally { await browser.close() }
}
run().catch(e => {
  console.error(e.message.replace(/http:\/\/127\.0\.0\.1[^ ]*/g, 'loopback'))
  process.exitCode = 1
})
"""


class DesktopTests(unittest.TestCase):
    def setUp(self):
        parent = db.local(desktop.CHECKS)
        parent.mkdir(parents=True, exist_ok=True)
        temp = tempfile.TemporaryDirectory(dir=parent, prefix="desktop-")
        self.work = Path(temp.name)
        self.addCleanup(temp.cleanup)
        self.profile = self.work / "profile"
        self.root = self.work / "fixture"

    def test_book_and_inline_icons(self):
        path = app_icon.write_icon(self.work / "book.ico")
        self.assertEqual(path.read_bytes(), app_icon.ico_bytes())
        with Image.open(path) as icon:
            self.assertEqual(icon.format, "ICO")
            self.assertEqual(icon.ico.sizes(), {(n, n) for n in app_icon.SIZES})
            for n in app_icon.SIZES:
                self.assertEqual(icon.ico.getimage((n, n)).size, (n, n))
        with Image.open(BytesIO(app_icon.png_bytes())) as icon:
            self.assertEqual((icon.format, icon.size), ("PNG", (64, 64)))
        with Image.open(app_icon.SOURCE) as master:
            self.assertEqual((master.size, master.mode), ((512,512), "RGBA"))
            for point in ((0,0),(511,0),(0,511),(511,511)):
                self.assertEqual(master.getpixel(point)[3], 0)
            for y in (.34,.12):
                self.assertEqual(master.getpixel((256,int(512*y)))[3], 255)
        html = (db.PROJECT / "studio/frontend/index.html").read_text(encoding="utf-8")
        self.assertNotIn("data:image/svg+xml,", html)
        embedded = base64.b64decode(re.search(r'data:image/png;base64,([^"]+)', html)[1])
        with Image.open(BytesIO(embedded)) as favicon, Image.open(BytesIO(app_icon.png_bytes())) as expected:
            self.assertEqual((favicon.format, favicon.mode, favicon.size, favicon.info),
                             ("PNG", "RGBA", (64, 64), {}))
            self.assertEqual(favicon.tobytes(), expected.tobytes())

    def test_public_and_prefixed_icons_keep_host_guard(self):
        site = server.Application("fixture", self.root)
        with desktop.serving(site):
            with closing(HTTPConnection(site.host, timeout=3)) as client:
                for route in ("/favicon.ico", site.prefix + "favicon.ico"):
                    client.request("GET", route)
                    reply = client.getresponse()
                    self.assertEqual((reply.status, reply.getheader("Content-Type")), (200, "image/x-icon"))
                    self.assertEqual(reply.getheader("Content-Security-Policy"), server.CSP)
                    self.assertEqual(reply.read(), app_icon.ico_bytes())
                    client.request("GET", route, headers={"Host": "invalid.local"})
                    self.assertEqual(client.getresponse().status, 404)
                    client.close()
                client.request("GET", "/session")
                self.assertEqual(client.getresponse().status, 404)

    def test_browser_priority(self):
        program, x86, local = (self.work / name for name in ("program", "x86", "local"))
        with patch.dict(os.environ, clear=True, ProgramW6432=str(program), LOCALAPPDATA=str(local),
                        **{"ProgramFiles(x86)": str(x86)}):
            self.assertIsNone(desktop.browser_path())
            order = [root / "Google/Chrome/Application/chrome.exe" for root in (program, x86, local)]
            order.extend(root / "Microsoft/Edge/Application/msedge.exe" for root in (x86, program, local))
            for candidate in reversed(order):
                candidate.parent.mkdir(parents=True, exist_ok=True)
                candidate.touch()
                self.assertEqual(desktop.browser_path(), candidate)
            self.assertEqual(desktop.browser_path(str(order[-1])), order[-1])
            self.assertIn("--disable-features=msEdgeSidebarV2",
                          desktop.browser_args(order[-1], "http://127.0.0.1/", self.profile))
            self.assertFalse(any("--host-resolver-rules" in flag for flag in
                                 desktop.browser_args(order[0], "http://127.0.0.1/", self.profile)))

    def test_background_browser_close_grace(self):
        win, proc, worker = Mock(), Mock(), Mock()
        proc.poll.return_value = None  # Browser process remains after the window closes.
        win.window.side_effect = [7, None, 7, None, None]
        with patch.object(desktop.time, "monotonic", side_effect=[0, 1, 4, 5, 8, 11]), \
                patch.object(desktop.time, "sleep"):
            desktop.monitor(win, proc, worker, [1, 2])
        self.assertEqual(win.window.call_count, 5)
        self.assertEqual(win.send.call_count, 2)

    def test_default_browser_lease_survives_late_pagehide_on_refresh(self):
        site = server.Application("fixture", self.root)
        site.host = "127.0.0.1:12345"
        lease = desktop.TabLease(site)

        def request(route, page="", host=site.host):
            result = []
            env = dict(PATH_INFO=site.prefix + route, QUERY_STRING=page, REQUEST_METHOD="GET", HTTP_HOST=host)
            body = b"".join(lease(env, lambda status, headers: result.append(status)))
            return result[0], body

        with patch.object(server, "static_asset", return_value=("text/html", b"<head></head>")):
            self.assertIn(b"desktop-tab.js", request("")[1])
        self.assertEqual(request("desktop-tab.js")[1], lease.script)
        self.assertEqual(request("desktop-alive", "old", "wrong")[0], "404 Not Found")
        with patch.object(desktop.time, "monotonic", return_value=10):
            self.assertEqual(request("desktop-alive", "new")[0], "204 No Content")
            self.assertEqual(request("desktop-left", "old")[0], "204 No Content")
        with patch.object(desktop.time, "monotonic", return_value=20):
            self.assertTrue(lease.active())
            request("desktop-left", "new")
        with patch.object(desktop.time, "monotonic", return_value=29):
            self.assertFalse(lease.active())

    @unittest.skipUnless(os.name == "nt", "Windows Shell")
    def test_temporary_shortcuts_round_trip(self):
        folder = self.work / "links"
        script = """
        $ErrorActionPreference='Stop'
        $s=(New-Object -ComObject WScript.Shell).CreateShortcut($env:LA_TEST_LINK)
        [Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
        ConvertTo-Json -InputObject @($s.TargetPath,$s.Arguments,$s.WorkingDirectory,$s.IconLocation)
        """
        for scope, name in (("fixture", "Life Archive Demo"), ("personal", "Life Archive")):
            args = [str(desktop.windowed_python()), "-E", "-B", "-X", "utf8", "-m", "studio.backend.desktop_app",
                    "--scope", scope, "--profile-dir", str(self.profile), "--no-dialog", "--create-shortcut", str(folder)]
            subprocess.run(args, cwd=db.PROJECT, check=True, timeout=15)
            link = folder / (name + ".lnk")
            info = subprocess.check_output(["powershell.exe", "-NoProfile", "-NonInteractive", "-Command", script],
                                          env=dict(os.environ, LA_TEST_LINK=str(link)), encoding="utf-8",
                                          creationflags=subprocess.CREATE_NO_WINDOW, timeout=10)
            target, arguments, workdir, icon = json.loads(info)
            self.assertEqual(Path(target), desktop.windowed_python())
            self.assertEqual(arguments, "-E -B -X utf8 -m studio.backend.desktop_app --scope " + scope)
            self.assertEqual(Path(workdir), db.PROJECT)
            path, index = icon.rsplit(",", 1)
            self.assertEqual((Path(path), int(index)), (self.profile / "LifeArchive.ico", 0))
            self.assertEqual(Path(path).read_bytes(), app_icon.ico_bytes())

    @unittest.skipUnless(os.name == "nt", "windowed runtime")
    def test_startup_failure_has_sanitized_local_diagnostic(self):
        args = ["desktop_app", "--scope", "fixture", "--no-dialog", "--profile-dir", str(self.profile),
                "--root", str(self.root), "--instance-key", uuid4().hex]
        with patch("sys.argv", args), patch.object(server, "static_asset", side_effect=OSError("test-secret")):
            self.assertEqual(desktop.main(), 1)
        log = (self.profile / "launcher.log").read_text(encoding="utf-8")
        self.assertIn("scripts/start.cmd", log)
        self.assertNotIn("test-secret", log)
        self.assertFalse(self.root.exists())
        self.assertFalse((self.profile / "instance.json").exists())

    @unittest.skipUnless(os.name == "nt" and os.environ.get("LA_DESKTOP_GUI_TEST") == "1",
                         "Windows app window requires LA_DESKTOP_GUI_TEST=1")
    def test_real_chrome_window_reuse_and_shutdown(self):
        self.check_window(native=False)

    @unittest.skipUnless(os.name == "nt" and os.environ.get("LA_DESKTOP_GUI_TEST") == "1",
                         "Windows WebView2 requires LA_DESKTOP_GUI_TEST=1")
    def test_real_webview2_window_reuse_and_shutdown(self):
        self.check_window(native=True)

    def check_window(self, native, *, default_profile=False):
        # Insist on real Chrome even if an operator configured another default.
        chrome = desktop.browser_path()
        self.assertTrue(chrome and chrome.name.lower() == "chrome.exe", "Chrome is required for desktop acceptance")
        args = [str(desktop.windowed_python()), "-E", "-B", "-X", "utf8", "-m", "studio.backend.desktop_app",
                "--scope", "fixture", "--root", str(self.root), "--profile-dir", str(self.profile),
                "--instance-key", uuid4().hex, "--no-dialog"]
        if default_profile:
            self.assertTrue(db.IS_EXTERNAL_DATA)
            self.profile = desktop.PROFILES / "fixture"
            self.root = db.DEMO
            args = args[:args.index("--root")] + ["--no-dialog"]
        env = dict(os.environ, LA_APP_BROWSER="" if native else str(chrome),
                   LA_DESKTOP_ENGINE="webview2" if native else "chrome")
        if native:
            with socket.socket() as reserve:
                reserve.bind(("127.0.0.1",0))
                debug_port = reserve.getsockname()[1]
            env["WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS"] = f"--remote-debugging-port={debug_port}"

        def control(action):
            subprocess.run(["node", "-e", WEBVIEW_CHECK, str(debug_port), action],
                           check=True, timeout=90 if action == "cover" else 25, cwd=db.PROJECT)

        def bounds():
            rect = w.RECT()
            self.assertTrue(u.GetWindowRect(w.HWND(hwnd), ctypes.byref(rect)))
            return rect.left, rect.top, rect.right, rect.bottom

        def client_bounds():
            rect = w.RECT()
            self.assertTrue(u.GetClientRect(w.HWND(hwnd), ctypes.byref(rect)))
            origin = w.POINT()
            self.assertTrue(u.ClientToScreen(w.HWND(hwnd), ctypes.byref(origin)))
            return origin.x, origin.y, origin.x+rect.right, origin.y+rect.bottom

        u = ctypes.WinDLL("user32", use_last_error=True)
        win = desktop.Windows()
        proc = subprocess.Popen(args, cwd=db.PROJECT, env=env)
        record = self.profile / "instance.json"
        kernel = ctypes.WinDLL("kernel32", use_last_error=True)
        open_process = desktop.bind(kernel, "OpenProcess", w.HANDLE, w.DWORD, w.BOOL, w.DWORD)
        wait = desktop.bind(kernel, "WaitForSingleObject", w.DWORD, w.HANDLE, w.DWORD)
        handles = []
        hwnd = None
        try:
            def read_record():
                self.assertIsNone(proc.poll(), "launcher exited during startup")
                try:
                    return json.loads(record.read_bytes())
                except (FileNotFoundError, ValueError):
                    return None
            state = until(read_record, 30)
            for pid in {state["launcher_pid"], state["browser_pid"], state.get("window_pid",state["launcher_pid"])}:
                handle = open_process(0x100000, False, pid)  # SYNCHRONIZE only
                self.assertTrue(handle)
                handles.append(handle)
            self.assertFalse(state["console_window"])
            if native:
                self.assertEqual(state.get("engine"), "edgechromium")
                hwnd = state["hwnd"]
                style = u.GetWindowLongW(w.HWND(hwnd), -16)
                self.assertEqual(style & 0xC00000, 0xC00000)
                self.assertTrue(style & 0x40000)
                title = ctypes.create_unicode_buffer(64)
                win.caption(hwnd, title, len(title))
                self.assertEqual(title.value, "Life Archive")
            else:
                hwnd = until(lambda: win.window(state["browser_pid"]), 30)
            def has_native_icons():
                for kind in (0, 1):
                    value = ctypes.c_size_t()
                    if not win.send(hwnd, 0x7F, kind, 0, 2, 500, ctypes.byref(value)):
                        return False
                    if bool(value.value) != (not native or kind == 1):
                        return False
                return True
            until(has_native_icons, 5)
            port = state["port"]
            with closing(HTTPConnection("127.0.0.1", port, timeout=2)) as client:
                client.request("GET", "/favicon.ico")
                self.assertEqual(client.getresponse().read(), app_icon.ico_bytes())
            if native:
                dpi = desktop.bind(u, "SetThreadDpiAwarenessContext", w.HANDLE, w.HANDLE)
                previous = dpi(-4)
                self.addCleanup(dpi, previous)
                u.SetWindowPos(w.HWND(hwnd), None, 40, 40, 860, 620, 0x14)
                original = bounds()
                left, top, right, _ = original
                xc, yc = (left+right)//2, (top+client_bounds()[1])//2
                result = ctypes.c_size_t()
                self.assertTrue(win.send(hwnd,0x84,0,((yc&0xffff)<<16)|(xc&0xffff),2,1000,ctypes.byref(result)))
                self.assertEqual(result.value, 2)  # HTCAPTION
                class Monitor(ctypes.Structure):
                    _fields_ = [("size",w.DWORD),("monitor",w.RECT),("work",w.RECT),("flags",w.DWORD)]
                info = Monitor()
                info.size = ctypes.sizeof(info)
                monitor = desktop.bind(u,"MonitorFromWindow",w.HANDLE,w.HWND,w.DWORD)(hwnd,2)
                self.assertTrue(u.GetMonitorInfoW(w.HANDLE(monitor),ctypes.byref(info)))
                def check_frame(tone):
                    self.assertTrue(u.GetWindowLongW(w.HWND(hwnd), -20) & 1)  # WS_EX_DLGMODALFRAME
                    self.assertTrue(has_native_icons())
                    outer, inner = bounds(), client_bounds()
                    actual = caption_pixels(hwnd, inner[0] - outer[0], inner[1] - outer[1])
                    self.assertEqual(actual, (tone, 0), 'caption color and dark icon pixels')
                def enter_fullscreen():
                    control("fullscreen")
                    r = info.monitor
                    until(lambda: bounds() == (r.left, r.top, r.right, r.bottom), 5)
                    self.assertEqual(client_bounds(), bounds())
                    self.assertFalse(u.GetWindowLongW(w.HWND(hwnd), -16) & (0xC00000 | 0x40000))
                    self.assertFalse(u.IsZoomed(w.HWND(hwnd)))
                check_frame(0xEEF3F5)
                control("stage")
                download_dir = db.local(self.work/"download-check")
                download_dir.mkdir()
                subprocess.run(["node", "-e", WEBVIEW_CHECK, str(debug_port), "downloads", str(download_dir)],
                               check=True, timeout=55, cwd=db.PROJECT)
                enter_fullscreen()
                control("paper")
                control("fullscreen")
                until(lambda: bounds() == original and not u.IsZoomed(w.HWND(hwnd)), 5)
                check_frame(0xEFF4F6)
                self.assertTrue(win.post(hwnd, 0x112, 0xF030, 0))  # SC_MAXIMIZE
                until(lambda: u.IsZoomed(w.HWND(hwnd)), 5)
                maximized = bounds()
                enter_fullscreen()
                control("reply")
                control("fullscreen")
                until(lambda: u.IsZoomed(w.HWND(hwnd)) and bounds() == maximized, 5)
                check_frame(0xEDF0EC)
                area = info.work
                x1,y1,x2,y2 = client_bounds()
                self.assertTrue(area.left <= x1 < x2 <= area.right and area.top <= y1 < y2 <= area.bottom)
                self.assertTrue(win.post(hwnd, 0x112, 0xF120, 0))  # SC_RESTORE
                until(lambda: not u.IsZoomed(w.HWND(hwnd)) and bounds() == original, 5)
                control("home")
                control("cover")
                control("refresh")
                win.show(hwnd, 6)
            else:
                audit = """
                $ErrorActionPreference='Stop'
                Add-Type -AssemblyName UIAutomationClient
                $root=[Windows.Automation.AutomationElement]::FromHandle([IntPtr][long]$env:LA_TEST_HWND)
                $nodes=$root.FindAll([Windows.Automation.TreeScope]::Descendants,
                  [Windows.Automation.Condition]::TrueCondition)
                if ($nodes.Count -lt 3) { exit 2 }
                foreach ($n in $nodes) {
                    if ($n.Current.ClassName -match 'InfoBar(Container|View)' -or
                        $n.Current.Name -match 'unsupported command.line|host-resolver-rules|不受支持的命令行') { exit 3 }
                }
                """
                subprocess.run(["powershell.exe","-NoProfile","-NonInteractive","-Command",audit],
                               env=dict(os.environ,LA_TEST_HWND=str(hwnd)), check=True,timeout=15,
                               creationflags=subprocess.CREATE_NO_WINDOW)
                win.show(hwnd, 6)
            self.assertTrue(win.minimized(hwnd))
            # A different, absent fixture directory makes a second SQLite open observable.
            duplicate = list(args)
            if not default_profile:
                duplicate[duplicate.index("--root") + 1] = str(self.work / "unused")
            before = time.monotonic()
            subprocess.run(duplicate, cwd=db.PROJECT, env=env, check=True, timeout=8)
            reuse_seconds = time.monotonic() - before
            self.assertLess(reuse_seconds, 5)
            self.assertFalse((self.work / "unused").exists())
            self.assertEqual(json.loads(record.read_bytes()), state)
            self.assertFalse(win.minimized(hwnd))
            if native:
                self.assertEqual(bounds(), original)
            else:
                self.assertEqual(win.window(state["browser_pid"]), hwnd)
            # Check survival beyond the close grace period after the actual WebView2 refreshes.
            if not native:
                self.assertTrue(win.post(hwnd, 0x100, 0x74, 1))
                self.assertTrue(win.post(hwnd, 0x101, 0x74, 0xC0000001))
            time.sleep(5.2)
            self.assertIsNone(proc.poll())
            before = time.monotonic()
            self.assertTrue(win.post(hwnd, 0x10, 0, 0))  # WM_CLOSE
            self.assertEqual(proc.wait(timeout=12), 0)
            for handle in handles:
                self.assertEqual(wait(handle, 1000), 0)
            close_seconds = time.monotonic() - before
            self.assertFalse(record.exists())
            with socket.socket() as rebound:
                rebound.bind(("127.0.0.1", port))
                rebound.listen(1)
            with closing(sqlite3.connect((self.root / "fixture.sqlite").as_uri() + "?mode=rw",
                                         uri=True, timeout=0)) as con:
                con.execute("PRAGMA locking_mode=EXCLUSIVE")
                con.execute("BEGIN EXCLUSIVE")
                con.execute("CREATE TABLE desktop_lock_probe(id INTEGER)")
                con.rollback()
            engine = "WebView2" if native else "Chrome"
            print(f"desktop fixture {engine}: reuse={reuse_seconds:.2f}s close={close_seconds:.2f}s port/SQLite released")
        finally:
            if proc.poll() is None:
                if hwnd:
                    win.post(hwnd, 0x10, 0, 0)
                try:
                    proc.wait(timeout=10)
                except subprocess.TimeoutExpired:
                    subprocess.run(["taskkill.exe", "/PID", str(proc.pid), "/T", "/F"],
                                   capture_output=True, creationflags=subprocess.CREATE_NO_WINDOW)
                    proc.wait(timeout=5)
            for handle in handles:
                wait(handle, 5000)
                win.close_handle(handle)
