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


def icon_pixels(tone, pixels):
    """Count pixels visibly different from the adjacent, measured caption."""
    return sum(any(abs((c >> s & 255) - (tone >> s & 255)) > 24 for s in (0, 8, 16)) for c in pixels)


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
        slot = (pixel(dc, x, y) for y in range(max(6, mid-8), min(client_y-3, mid+9))
                for x in range(start, start + 28))
        return tone, icon_pixels(tone, slot)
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
    async function dragText(line){
      await line.scrollIntoViewIfNeeded()
      await line.hover()
      const [x,y,end]=await line.evaluate(el=>{
        getSelection().removeAllRanges()
        const walker=document.createTreeWalker(el,NodeFilter.SHOW_TEXT)
        let node=walker.nextNode()
        while(node && node.data.trim().length<4)node=walker.nextNode()
        const range=new Range(),start=node.data.length-node.data.trimStart().length
        range.setStart(node,start)
        range.setEnd(node,start+4)
        const r=range.getBoundingClientRect()
        return [r.left+1,r.top+r.height/2,r.right-1]
      })
      await page.mouse.move(x,y)
      await page.mouse.down()
      await page.mouse.move(end,y,{steps:6})
      await page.mouse.up()
      assert.ok(await line.evaluate(el=>{
        const s=getSelection()
        return el.contains(s.anchorNode) && s.toString().trim().length>0 &&
          el.dispatchEvent(new KeyboardEvent('keydown',{key:'c',ctrlKey:true,bubbles:true,cancelable:true})) &&
          el.dispatchEvent(new Event('copy',{bubbles:true,cancelable:true}))
      }),'native drag and uncancelled copy')
      await page.evaluate(()=>getSelection().removeAllRanges())
    }
    switch (process.argv[2]) {
      case 'reload-prompt': {
        const old=await page.evaluate(()=>performance.timeOrigin)
        await page.keyboard.press('F5')
        await page.waitForFunction(t=>performance.timeOrigin!==t,old)
        await page.waitForFunction(()=>typeof window.pywebview?.api?.set_dirty==='function')
        await button('整理').waitFor()
        assert.equal(await page.locator('dialog[open]').count(),0)
        break
      }
      case 'close-prompt':
      case 'discard':
      case 'dismiss':
      case 'escape':
      case 'backdrop': {
        const prompt=page.getByRole('dialog',{name:'离开前确认'})
        await prompt.waitFor()
        assert.equal(await prompt.evaluate(el=>getComputedStyle(el).colorScheme),'dark')
        assert.equal(await page.locator('dialog.archive-confirm[open]').count(),1)
        assert.equal(await prompt.locator('h2').innerText(),'离开前确认')
        assert.equal(await prompt.locator('p').innerText(),'尚有未收纳的日记、历史回应或未完成的批量导入。关闭后将丢失这些内容。')
        assert.ok(await button('继续编辑').evaluate(el=>el===document.activeElement))
        assert.ok(await page.evaluate(()=>window.promptRequests.length===1&&window.acks.length===1&&
          window.promptRequests[0]===window.acks[0]))
        if(process.argv[2]==='close-prompt')break
        if(process.argv[2]==='discard'){
          await button('放弃并关闭').evaluate(el=>{setTimeout(()=>el.click(),100)})
          break
        }
        if(process.argv[2]==='escape')await page.keyboard.press('Escape')
        else if(process.argv[2]==='backdrop')await page.mouse.click(2,2)
        else await button('继续编辑').click()
        await prompt.waitFor({state:'hidden'})
        await page.waitForFunction(()=>window.cancelled===true)
        await page.evaluate(()=>{window.acks=[];window.promptRequests=[];window.cancelled=false})
        break
      }
      case 'lost':
      case 'draft':
      case 'continue': {
        const field=page.locator('.work-form textarea[name=body]')
        if(process.argv[2]!=='continue'){
          await button('整理').click()
          await button('收日记').click()
          await page.evaluate(lost=>{
            const api=window.pywebview.api,report=api.set_dirty
            const ack=api.close_prompt_ack,result=api.close_prompt_result
            window.promptRequests=[];window.acks=[]
            window.chrome.webview.addEventListener('message',({data})=>{
              if(data?.type!=='close_request')return
              if(Object.keys(data).sort().join()!=='token,type'||!Number.isSafeInteger(data.token))throw Error('invalid close_request')
              window.promptRequests.push(data.token)
            })
            api.close_prompt_ack=async(...args)=>{
              if(args.length!==1||!Number.isSafeInteger(args[0]))throw Error('bad ack')
              window.acks.push(args[0])
              if(lost)return new Promise(()=>{})
              return ack(...args)
            }
            api.close_prompt_result=async(...args)=>{
              if(args.length!==2||!Number.isSafeInteger(args[0])||typeof args[1]!=='boolean')throw Error('bad result')
              const accepted=await result(...args)
              if(accepted&&!args[1])window.cancelled=true
              return accepted
            }
            window.dirtyReports=[]
            api.set_dirty=async(...args)=>{
              if(args.length!==2||typeof args[0]!=='boolean'||!Number.isSafeInteger(args[1]))throw Error('bad dirty')
              await report(...args)
              window.dirtyReports.push(args)
            }
          },process.argv[2]==='lost')
          await field.fill('虚构测试资料')
          await page.waitForFunction(()=>window.dirtyReports.length>0)
          assert.ok(await page.evaluate(async()=>{
            const report=window.dirtyReports.at(-1)
            if(report.length!==2||report[0]!==true||!Number.isSafeInteger(report[1]))return false
            // A delayed clean report must not authorize closing.
            await window.pywebview.api.set_dirty(false,report[1]-1)
            return true
          }))
        }else{
          assert.equal(await field.inputValue(),'虚构测试资料')
          await field.fill('虚构测试资料 · 继续编辑')
          assert.equal(await field.inputValue(),'虚构测试资料 · 继续编辑')
        }
        assert.ok(await page.evaluate(()=>window.dispatchEvent(new Event('beforeunload',{cancelable:true}))))
        break
      }
      case 'quote': {
        const get=route=>page.evaluate(async r=>(await fetch(r)).json(),route)
        assert.equal((await get('session')).scope,'fixture')
        const original=await get('discovery')
        await button('查阅').click()
        await page.locator('.work-row').filter({has:page.locator('small').filter({hasText:/· F001$/})}).getByRole('button').click()
        const line=page.locator('#reader #F001-P1')
        await line.scrollIntoViewIfNeeded()
        assert.notEqual(await line.evaluate(el=>getComputedStyle(el).userSelect),'none','native prose is selectable')
        await dragText(line)
        const text=await line.evaluate(el=>{
          const s=getSelection()
          s.setBaseAndExtent(el.firstChild,2,el.firstChild,6)
          return s.toString()
        })
        assert.equal(text.length,4)
        await button('留下这句话').click()
        await page.locator('.save-toast').filter({hasText:'这句话已留下'}).waitFor()
        const rows=await get('discovery')
        assert.equal(rows.length,original.length+1)
        assert.ok(rows.some(q=>q.para_id==='F001-P1' && q.char_start===2 && q.char_end===6 && q.quote_text===text))
        await page.locator('#reply-spine').click()
        const reply=page.locator('#reply .prose p').first()
        await reply.waitFor()
        assert.notEqual(await reply.evaluate(el=>getComputedStyle(el).userSelect),'none')
        await dragText(reply)
        await page.keyboard.press('Escape')
        await page.locator('.page-entry').waitFor()
        await button('阅读设置').click()
        await button('重置虚构演练集').click()
        await button('确认重置').click()
        await page.locator('.settings-panel[open]').waitFor({state:'hidden'})
        await page.locator('.page-stage .stage-spread').waitFor()
        assert.deepEqual(await get('discovery'),original)
        assert.deepEqual([(await get('catalog')).length,(await get('photos')).length],[8,9])
        await button('整理').click()
        await button('按篇整理').click()
        await button('选择篇目').click()
        await page.getByRole('option',{name:/候船室的纸钟/}).click()
        await dragText(page.locator('[data-para-body="F001-P1"]'))
        await button('Life Archive').click()
        await page.locator('.page-stage .stage-spread').waitFor()
        console.log('WebView2 native selection + save + reset 8/9 PASS')
        break
      }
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
      case 'rapid-middle':
      case 'rapid-last': {
        const {rapidChange}=require('./studio/frontend/checks/v15-theme.cjs')
        const middle=process.argv[2]==='rapid-middle'
        await page.waitForFunction(()=>typeof window.pywebview?.api?.set_caption_tone==='function')
        await button('阅读设置').click()
        await page.evaluate(()=>{
          const api=window.pywebview.api
          window.originalTone=api.set_caption_tone
          window.tones=[]
          api.set_caption_tone=async tone=>{
            const ok=await window.originalTone(tone)
            if(ok)window.tones.push(tone)
            return ok
          }
        })
        try {
          await rapidChange(page,url,middle?2:3)
          if(!middle)assert.deepEqual(await page.evaluate(()=>window.tones),['stage-dark','stage'])
        } finally {
          await page.evaluate(()=>{window.pywebview.api.set_caption_tone=window.originalTone})
        }
        await button('关闭设置').click()
        await page.locator('dialog[open]').waitFor({state:'hidden'})
        break
      }
      case 'system': {
        await page.locator('html[data-theme-pref=system] .fixture-label').waitFor()
        await page.waitForFunction(()=>typeof window.pywebview?.api?.set_caption_tone==='function')
        await page.evaluate(()=>{
          const api=window.pywebview.api,original=api.set_caption_tone
          window.systemTones=[]
          api.set_caption_tone=async t=>{
            const ok=await original(t)
            if(ok)window.systemTones.push(t)
            return ok
          }
        })
        const first=await page.evaluate(()=>matchMedia('(prefers-color-scheme: dark)').matches)
        for(const dark of [!first,first]){
          await page.emulateMedia({colorScheme:dark?'dark':'light'})
          await page.waitForFunction(t=>document.documentElement.dataset.theme===t &&
            window.systemTones.at(-1)===(t==='dark'?'stage-dark':'stage'),dark?'dark':'light')
        }
        break
      }
      case 'dark':
      case 'light': {
        const dark=process.argv[2]==='dark'
        await button('阅读设置').click()
        await button(dark?'暗纸':'暖纸').click()
        await button('关闭设置').click()
        await page.locator('dialog[open]').waitFor({state:'hidden'})
        await page.waitForFunction(t=>document.documentElement.dataset.theme===t,process.argv[2])
        break
      }
      case 'stage': {
        await page.waitForFunction(() => typeof window.pywebview?.api?.set_caption_tone === 'function')
        assert.deepEqual(await page.evaluate(() => Object.keys(window.pywebview.api).sort()), ['close_prompt_ack','close_prompt_result','set_caption_tone','set_dirty','toggle_fullscreen'])
        assert.ok(await page.evaluate(async()=>{
          const api=window.pywebview.api
          return (await Promise.all([api.set_dirty('true',1),api.set_dirty(true,-1),api.set_dirty(true,1.5),
            api.close_prompt_ack('1'),api.close_prompt_result(1,'true'),api.close_prompt_result(0,true),
            api.close_prompt_ack(999999)])).every(v=>v===false)
        }))
        assert.equal(await page.locator('.window-controls,.window-drag,meta[name="la-desktop-frame"]').count(), 0)
        await page.evaluate(async () => {
          for(const invalid of ['invalid','dark','stage-dark ',null,true,1,[]]){
            try { await window.pywebview.api.set_caption_tone(invalid) }
            catch { continue }
            throw Error('invalid caption tone accepted')
          }
        })
        // Use a reachable unapproved origin, with no internet dependency.
        let received = 0
        const sink = http.createServer((_, reply) => {
          received++
          reply.end('unexpected navigation')
        })
        // WebView2 can preconnect without ever sending an HTTP request.
        const sockets = new Set()
        sink.on('connection', socket => {
          sockets.add(socket)
          socket.once('close', () => sockets.delete(socket))
        })
        await new Promise(resolve => sink.listen(0, '127.0.0.1', resolve))
        try {
          probe = 'http://127.0.0.1:' + sink.address().port + '/'
          await page.evaluate(target => location.assign(target), probe)
          await page.waitForTimeout(350)
          assert.equal(page.url() === url, true, 'unapproved navigation changed the displayed page')
          assert.equal(received, 0, 'unapproved origin received a request')
        } finally {
          const closed = new Promise(resolve => sink.close(resolve))
          for (const socket of sockets) socket.destroy()
          await closed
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
        parent = db.local(db.DATA / "checks")
        parent.mkdir(parents=True, exist_ok=True)
        temp = tempfile.TemporaryDirectory(dir=parent, prefix="desktop-")
        self.work = Path(temp.name)
        def cleanup():
            for attempt in range(6):
                try:
                    temp.cleanup()
                    return
                except PermissionError as exc:
                    if getattr(exc, "winerror", None) != 32 or attempt == 5:
                        raise
                    time.sleep(.5)  # Wait for the fixture browser to close its last file.
        self.addCleanup(cleanup)
        self.profile = self.work / "profile"
        self.root = self.work / "fixture"

    def test_caption_icon_negative_control(self):
        from studio.backend.native_window import TONES
        with Image.open(BytesIO(app_icon.ico_bytes())) as ico:
            icon = ico.ico.getimage((16, 16)).convert("RGBA")
            for tone, background in TONES.values():
                slot = Image.new("RGB", (28, 17), background)

                def pixels():
                    return (r | g << 8 | b << 16 for r, g, b in (slot.getpixel((x, y)) for x in range(28) for y in range(17)))

                self.assertEqual(icon_pixels(tone, pixels()), 0)
                slot.paste(icon, (5, 0), icon)
                self.assertGreater(icon_pixels(tone, pixels()), 8)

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
        config = self.work / "broken-config.json"
        config.write_bytes(b"{")
        self.enterContext(patch.dict(os.environ, LIFE_ARCHIVE_CONFIG_PATH=str(config)))
        folder = self.work / "links"
        script = """
        $ErrorActionPreference='Stop'
        $s=(New-Object -ComObject WScript.Shell).CreateShortcut($env:LA_TEST_LINK)
        [Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
        ConvertTo-Json -InputObject @($s.TargetPath,$s.Arguments,$s.WorkingDirectory,$s.IconLocation)
        """
        def check_link(folder, scope, required=False):
            name = "Life Archive Demo" if scope == "fixture" else "Life Archive"
            link = folder / (name + ".lnk")
            self.assertTrue(link.is_file())
            info = subprocess.check_output(["powershell.exe", "-NoProfile", "-NonInteractive", "-Command", script],
                                          env=dict(os.environ, LA_TEST_LINK=str(link)), encoding="utf-8",
                                          creationflags=subprocess.CREATE_NO_WINDOW, timeout=10)
            target, arguments, workdir, icon = json.loads(info)
            self.assertEqual(Path(target), desktop.windowed_python())
            expected = "-E -B -X utf8 -m studio.backend.desktop_app --scope " + scope
            self.assertEqual(arguments, expected + (" --require-external" if required else ""))
            self.assertEqual(Path(workdir), db.PROJECT)
            path, index = icon.rsplit(",", 1)
            self.assertEqual((Path(path), int(index)), (self.profile / "LifeArchive.ico", 0))
            self.assertEqual(Path(path).read_bytes(), app_icon.ico_bytes())
            self.assertEqual(config.read_bytes(), b"{")

        args = [str(desktop.windowed_python()), "-E", "-B", "-X", "utf8", "-m", "studio.backend.desktop_app",
                "--profile-dir", str(self.profile), "--no-dialog"]
        for scope in ("fixture", "personal"):
            subprocess.run([*args, "--scope", scope, "--create-shortcut", str(folder)],
                           cwd=db.PROJECT, check=True, timeout=15)
            check_link(folder, scope)
        for options, destination in (
            (["--create-shortcut", str(self.work / "single")], self.work / "single"),
            (["--create-shortcut", str(self.work / "pair"), "--with-demo"], self.work / "pair"),
            (["--install-start-menu", "--with-demo"], self.work / "Microsoft/Windows/Start Menu/Programs"),
        ):
            with self.subTest(options=options):
                subprocess.run([*args, "--require-external", *options], cwd=db.PROJECT, check=True,
                               env=dict(os.environ, APPDATA=str(self.work)), timeout=15)
                check_link(destination, "personal", required=True)
                if "--with-demo" in options:
                    check_link(destination, "fixture")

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

    @unittest.skipUnless(os.name == "nt" and os.environ.get("LA_DESKTOP_GUI_TEST") == "1",
                         "Windows WebView2 requires LA_DESKTOP_GUI_TEST=1")
    def test_dirty_cancel_and_continue(self):
        self.check_window(True, scenario="continue")

    @unittest.skipUnless(os.name == "nt" and os.environ.get("LA_DESKTOP_GUI_TEST") == "1",
                         "Windows WebView2 requires LA_DESKTOP_GUI_TEST=1")
    def test_dirty_repeated_close(self):
        self.check_window(True, scenario="repeat")

    @unittest.skipUnless(os.name == "nt" and os.environ.get("LA_DESKTOP_GUI_TEST") == "1",
                         "Windows WebView2 requires LA_DESKTOP_GUI_TEST=1")
    def test_dirty_confirm_exit(self):
        self.check_window(True, scenario="confirm")

    @unittest.skipUnless(os.name == "nt" and os.environ.get("LA_DESKTOP_GUI_TEST") == "1",
                         "Windows WebView2 requires LA_DESKTOP_GUI_TEST=1")
    def test_clean_direct_exit(self):
        self.check_window(True, scenario="clean")

    @unittest.skipUnless(os.name == "nt" and os.environ.get("LA_DESKTOP_GUI_TEST") == "1",
                         "Windows WebView2 requires LA_DESKTOP_GUI_TEST=1")
    def test_dirty_parent_exit(self):
        self.check_window(True, scenario="parent")

    @unittest.skipUnless(os.name == "nt" and os.environ.get("LA_DESKTOP_GUI_TEST") == "1",
                         "Windows WebView2 requires LA_DESKTOP_GUI_TEST=1")
    def test_dirty_fallback(self):
        self.check_window(True, scenario="fallback")

    @unittest.skipUnless(os.name == "nt" and os.environ.get("LA_DESKTOP_GUI_TEST") == "1",
                         "Windows WebView2 requires LA_DESKTOP_GUI_TEST=1")
    def test_system_registry_fallback(self):
        for fault in ("denied", "wrong_type"):
            with self.subTest(fault=fault):
                self.check_window(True, scenario=fault)

    def check_window(self, native, *, default_profile=False, scenario=None):
        # Insist on real Chrome even if an operator configured another default.
        chrome = desktop.browser_path()
        self.assertTrue(chrome and chrome.name.lower() == "chrome.exe", "Chrome is required for desktop acceptance")
        args = [str(desktop.windowed_python()), "-E", "-B", "-X", "utf8", "-m", "studio.backend.desktop_app",
                "--scope", "fixture", "--root", str(self.root), "--profile-dir", str(self.profile),
                "--instance-key", uuid4().hex, "--no-dialog"]
        if default_profile:
            self.assertTrue(db.IS_EXTERNAL_DATA)
            self.profile = db.DATA / "app_profile/fixture"
            self.root = db.DEMO
            args = args[:args.index("--root")] + ["--no-dialog"]
        env = dict(os.environ, LA_APP_BROWSER="" if native else str(chrome),
                   LA_DESKTOP_ENGINE="webview2" if native else "chrome")
        if native:
            from studio.backend import preferences, workspace
            if scenario in ("denied", "wrong_type"):
                preferences.write(self.root, preferences.DEFAULTS | {"theme": "system"})
                # Substitute only the launcher's registry read. The actual WebView2 runs unmodified.
                launcher = """
from unittest.mock import MagicMock, patch
from studio.backend import desktop_app as desktop
import sys
original = desktop.initial_theme
reg = MagicMock(REG_DWORD=4)
reg.QueryValueEx.side_effect = [PermissionError() if sys.argv.pop(1) == "denied" else (0, 1)]
def resolve(root):
    with patch.dict(sys.modules, winreg=reg):
        result = original(root)
    reg.QueryValueEx.assert_called_once()
    assert result == "light"
    return result
with patch.object(desktop, "initial_theme", resolve):
    sys.exit(desktop.main())
"""
                args[5:7] = ["-c", launcher, scenario]
            else:
                preferences.write(self.root, preferences.DEFAULTS | {"theme": "dark"})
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
            if scenario in ("denied", "wrong_type"):
                control("system")
                self.assertEqual(preferences.read(self.root)["theme"], "system")
                scenario = "clean"
            if scenario:
                get_window = desktop.bind(u, "GetWindow", w.HWND, w.HWND, w.UINT)
                def dialog():
                    owned = []
                    @win.callback
                    def visit(candidate, _):
                        if get_window(candidate, 4) == hwnd and win.visible(candidate):
                            label = ctypes.create_unicode_buffer(64)
                            win.class_name(candidate, label, len(label))
                            if label.value == "#32770":
                                owned.append(candidate)
                        return True
                    win.enum(visit, 0)
                    self.assertLessEqual(len(owned), 1)
                    return owned[0] if owned else None

                if scenario != "clean":
                    control("lost" if scenario == "fallback" else "draft")
                    start = time.monotonic()
                    for _ in range(6 if scenario == "repeat" else 1):
                        self.assertTrue(win.post(hwnd, 0x10, 0, 0))
                    if scenario == "fallback":
                        popup = until(dialog, 5)
                        delay = time.monotonic() - start
                        self.assertGreaterEqual(delay, .48)
                        self.assertLess(delay, 2)
                        print(f"unacknowledged fallback={delay:.3f}s")
                    else:
                        for action in (["escape", "backdrop", "dismiss"] if scenario == "continue"
                                       else ["dismiss"] if scenario == "repeat" else []):
                            control(action)
                            self.assertIsNone(proc.poll())
                            self.assertFalse(dialog())
                            with self.assertRaises(workspace.Busy), workspace.own(self.root, "fixture"):
                                self.fail("cancel released workspace")
                            self.assertTrue(win.post(hwnd, 0x10, 0, 0))
                        control("close-prompt")
                        self.assertFalse(dialog())
                        if scenario == "repeat":
                            control("reload-prompt")
                            control("draft")
                            self.assertTrue(win.post(hwnd, 0x10, 0, 0))
                        elif scenario == "continue":
                            control("dismiss")
                            control("continue")
                            self.assertTrue(win.post(hwnd, 0x10, 0, 0))
                before = time.monotonic()
                if scenario == "parent":
                    proc.kill()  # Only this test's isolated launcher, with the owned dialog still open.
                    self.assertNotEqual(proc.wait(timeout=12), 0)
                else:
                    if scenario == "clean":
                        self.assertTrue(win.post(hwnd, 0x10, 0, 0))
                    elif scenario == "fallback":
                        self.assertTrue(win.post(popup, 0x111, 6, 0))  # IDYES
                    else:
                        control("discard")
                    self.assertEqual(proc.wait(timeout=12), 0)
                for handle in handles:
                    self.assertEqual(wait(handle, max(0, int(1000*(before+12-time.monotonic())))), 0)
                self.assertLess(time.monotonic()-before, 12)
                self.check_released(record, port)
                print(f"WebView2 {scenario} close={time.monotonic()-before:.2f}s handles/record/port/SQLite/workspace released")
                return
            if native:
                dpi = desktop.bind(u, "SetThreadDpiAwarenessContext", w.HANDLE, w.HANDLE)
                previous = dpi(-4)
                self.addCleanup(dpi, previous)
                class Monitor(ctypes.Structure):
                    _fields_ = [("size",w.DWORD),("monitor",w.RECT),("work",w.RECT),("flags",w.DWORD)]
                info = Monitor()
                info.size = ctypes.sizeof(info)
                # A managed session may place recalled windows on a dedicated display.
                # Pick that display before measuring the original bounds, never on recall.
                point = os.environ.get("LA_TEST_DISPLAY_POINT")
                if point:
                    x, y = map(int, point.split(","))
                    monitor = desktop.bind(u,"MonitorFromPoint",w.HANDLE,w.POINT,w.DWORD)(w.POINT(x,y),0)
                else:
                    monitor = desktop.bind(u,"MonitorFromWindow",w.HANDLE,w.HWND,w.DWORD)(hwnd,2)
                self.assertTrue(monitor)
                self.assertTrue(u.GetMonitorInfoW(w.HANDLE(monitor),ctypes.byref(info)))
                # Stay on the window's monitor. Crossing monitors can change DPI on restore.
                self.assertTrue(u.SetWindowPos(w.HWND(hwnd), None, info.work.left+40,
                                               info.work.top+40, 860, 620, 0x14))
                original = bounds()
                left, top, right, _ = original
                xc, yc = (left+right)//2, (top+client_bounds()[1])//2
                result = ctypes.c_size_t()
                self.assertTrue(win.send(hwnd,0x84,0,((yc&0xffff)<<16)|(xc&0xffff),2,1000,ctypes.byref(result)))
                self.assertEqual(result.value, 2)  # HTCAPTION
                def check_frame(tone):
                    self.assertTrue(u.GetWindowLongW(w.HWND(hwnd), -20) & 1)  # WS_EX_DLGMODALFRAME
                    self.assertTrue(has_native_icons())
                    outer, inner = bounds(), client_bounds()
                    actual, residual = caption_pixels(hwnd, inner[0] - outer[0], inner[1] - outer[1])
                    self.assertEqual(actual, tone, "caption color")
                    self.assertEqual(residual, 0, "icon slot differs from measured caption")
                    read = desktop.bind(ctypes.WinDLL("dwmapi"), "DwmGetWindowAttribute", w.LONG,
                                        w.HWND, w.DWORD, w.LPVOID, w.DWORD)
                    dark = w.DWORD()
                    self.assertEqual(read(hwnd, 20, ctypes.byref(dark), ctypes.sizeof(dark)), 0)
                    self.assertEqual(bool(dark.value), tone in (0x202422, 0x222725, 0x252B23))
                def enter_fullscreen():
                    control("fullscreen")
                    r = info.monitor
                    until(lambda: bounds() == (r.left, r.top, r.right, r.bottom), 5)
                    self.assertEqual(client_bounds(), bounds())
                    self.assertFalse(u.GetWindowLongW(w.HWND(hwnd), -16) & (0xC00000 | 0x40000))
                    self.assertFalse(u.IsZoomed(w.HWND(hwnd)))
                check_frame(0x202422)
                control("light")
                check_frame(0xEEF3F5)
                control("stage")
                control("quote")
                download_dir = db.local(self.work/"download-check")
                download_dir.mkdir()
                subprocess.run(["node", "-e", WEBVIEW_CHECK, str(debug_port), "downloads", str(download_dir)],
                               check=True, timeout=55, cwd=db.PROJECT)
                enter_fullscreen()
                control("paper")
                control("dark")
                self.assertEqual(client_bounds(), bounds())
                control("fullscreen")
                until(lambda: bounds() == original and not u.IsZoomed(w.HWND(hwnd)), 5)
                check_frame(0x222725)
                control("light")
                check_frame(0xEFF4F6)
                self.assertTrue(win.post(hwnd, 0x112, 0xF030, 0))  # SC_MAXIMIZE
                until(lambda: u.IsZoomed(w.HWND(hwnd)), 5)
                maximized = bounds()
                enter_fullscreen()
                control("reply")
                control("fullscreen")
                until(lambda: u.IsZoomed(w.HWND(hwnd)) and bounds() == maximized, 5)
                check_frame(0xEDF0EC)
                control("dark")
                check_frame(0x252B23)
                control("light")
                area = info.work
                x1,y1,x2,y2 = client_bounds()
                self.assertTrue(area.left <= x1 < x2 <= area.right and area.top <= y1 < y2 <= area.bottom)
                self.assertTrue(win.post(hwnd, 0x112, 0xF120, 0))  # SC_RESTORE
                until(lambda: not u.IsZoomed(w.HWND(hwnd)) and bounds() == original, 5)
                control("home")
                control("cover")
                control("refresh")
                # Keep CDP request interception separate from the navigation guard probe.
                control("dark")
                check_frame(0x202422)
                control("rapid-middle")
                check_frame(0xEEF3F5)
                control("rapid-last")
                check_frame(0xEEF3F5)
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
            # An exact repeat also recalls the HWND. Console must stay out.
            subprocess.run(args, cwd=db.PROJECT, env=env, check=True, timeout=8)
            console = [str(desktop.windowed_python().with_name("python.exe")), "-E", "-B", "-X", "utf8",
                       "-m", "studio.backend.server", "--scope", "fixture", "--no-browser"]
            if not default_profile:
                console.extend(["--root", str(self.root)])
            refused = subprocess.run(console, cwd=db.PROJECT, env=env, capture_output=True, timeout=8)
            self.assertNotEqual(refused.returncode, 0)
            self.assertIn("占用", refused.stderr.decode("utf8"))
            self.assertEqual(json.loads(record.read_bytes()), state)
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
            self.check_released(record, port)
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

    def check_released(self, record, port):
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
        from studio.backend import workspace
        with workspace.own(self.root, "fixture"):
            pass
