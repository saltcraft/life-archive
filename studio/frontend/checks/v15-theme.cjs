/* Production bundles, isolated 虚构测试资料. Run after both offline builds. */
const assert=require('node:assert/strict')
const {pathToFileURL}=require('node:url')
const {artifact}=require('./runtime.cjs')
const {withFixture}=require('./v11-fixture.cjs')
const button=(page,name)=>page.getByRole('button',{name,exact:true})
const theme=(page,value)=>page.locator('html[data-theme="'+value+'"]').waitFor()
const ready=page=>page.locator('.fixture-label').waitFor()
const saved=async page=>page.evaluate(async()=> (await fetch('prefs')).json())
const tone=(page,value)=>page.waitForFunction(v=>window.tones.at(-1)===v,value)

async function dark(page,selector){
  await theme(page,'dark')
  await page.locator(selector).first().waitFor()
  const bright=await page.locator(selector).evaluateAll(roots=>roots.flatMap(root=>
    [root,...root.querySelectorAll('*')].filter(el=>{
      if(!el.getClientRects().length)return false
      const s=getComputedStyle(el), [r,g,b,a=1]=s.backgroundColor.match(/[\d.]+/g)?.map(Number)??[]
      return s.colorScheme!=='dark'||(a>.72 && Math.min(r,g,b)>175 && el.clientWidth>48 && el.clientHeight>19)
    }).map(el=>[el.tagName,el.className,getComputedStyle(el).backgroundColor])))
  assert.deepEqual(bright,[],selector)
}

async function cold(browser,url,lease){
  const page=await browser.newPage({colorScheme:'light'})
  page.setDefaultTimeout(7000)
  const s=await (await page.request.get(url+'session')).json()
  assert.equal(s.scope,'fixture')
  const write=await page.request.post(url+'prefs',{headers:{Origin:new URL(url).origin,'X-LA-Session-Token':s.session_token},
    data:{font:0,resume:true,theme:'dark'}})
  assert.equal(write.status(),200)
  await page.addInitScript(()=>{
    window.tones=[]
    window.pywebview={api:{set_caption_tone:async t=>window.tones.push(t),close_prompt_ack:async()=>true,close_prompt_result:async()=>true}}
    window.chrome??={}
    window.chrome.webview=new EventTarget()
    window.paints=[]
    new MutationObserver(()=>window.paints.push(document.documentElement?.dataset.theme))
      .observe(document,{childList:true,subtree:true,attributeFilter:['data-theme']})
  })
  let release
  const gate=new Promise(r=>release=r)
  await page.route(url+'prefs',async r=>{await gate;await r.continue()},{times:1})
  const pulse=lease?page.waitForRequest(/desktop-alive/):null
  const response=await page.goto(url)
  await pulse
  assert.match(await response.text(),/data-theme-pref="dark" data-theme="dark"/)
  await page.locator('#root > *').first().waitFor()
  await page.evaluate(()=>dispatchEvent(new Event('pywebviewready')))
  assert.deepEqual(await page.evaluate(()=>window.tones),[])
  release()
  await ready(page);await tone(page,'stage-dark')
  assert.deepEqual(await page.evaluate(()=>[...new Set(window.paints.filter(Boolean))]),['dark'])
  await page.evaluate(()=>{tones.length=0;dispatchEvent(new Event('pywebviewready'))})
  await tone(page,'stage-dark')
  console.log('B1-08 cold mount PASS',lease?'TabLease':'HTTP')
  return page
}

async function changes(page,url){
  const click=name=>button(page,name).click()
  await page.keyboard.press('Tab')
  assert.equal(await page.locator('.studio').getAttribute('data-input'),'keyboard')
  await click('阅读设置')
  await dark(page,'.settings-panel[open]')
  await click('暂存箱（已移出）');await dark(page,'.archive-bin')
  await click('暂存箱（已移出）')
  await click('跟随系统');await theme(page,'light');await tone(page,'stage')
  await page.emulateMedia({colorScheme:'dark'});await theme(page,'dark');await tone(page,'stage-dark')
  for(const [label,t,os] of [['暖纸','light','light'],['暗纸','dark','dark']]){
    const done=page.waitForResponse(r=>r.url()===url+'prefs'&&r.request().method()==='POST'&&r.request().postDataJSON().theme===t)
    await click(label);await theme(page,t);await done
    for(const colorScheme of [os,os==='light'?'dark':'light']){
      await page.emulateMedia({colorScheme});await page.waitForTimeout(80)
      assert.equal(await page.locator('html').getAttribute('data-theme'),t)
    }
  }
  await page.waitForFunction(async()=> (await (await fetch('prefs')).json()).theme==='dark')
  for(const fail of [2,3])await rapidChange(page,url,fail)
  await click('跟随系统');await page.emulateMedia({colorScheme:'dark'});await click('关闭设置')
  console.log('B1-07/15 fixed/system and serialized writes PASS')
}

// Shared with the real WebView2 test. Each burst starts with the settings panel open.
async function rapidChange(page,url,fail){
  let n=0
  await page.route(url+'prefs',async r=>{
    if(r.request().method()==='GET')return r.continue()
    const i=++n
    if(i===1)await new Promise(resolve=>setTimeout(resolve,250))
    if(i===fail)return r.fulfill({status:503,json:{}})
    await r.continue()
  })
  const before=await saved(page)
  const sent=page.waitForResponse(r=>r.url()===url+'prefs' && r.request().method()==='POST' && n===3)
  await page.evaluate(last=>{
    document.querySelector('.font-options button:nth-child('+last+')').click()
    document.querySelector('.resume-option input').click()
    document.querySelector('.theme-options button[aria-pressed=false]').click()
  },fail)
  await sent
  const expected={font:fail-1,resume:!before.resume,theme:'light'}
  if(fail===3){
    expected.theme=before.theme
    await page.getByText(/偏好未能保存/).first().waitFor()
  }else await page.waitForFunction(async()=> (await (await fetch('prefs')).json()).theme==='light')
  await theme(page,expected.theme)
  await tone(page,'stage')
  assert.equal(n,3)
  assert.deepEqual(await saved(page),expected)
  assert.equal(await page.locator('html').getAttribute('data-theme-pref'),expected.theme)
  assert.equal(await button(page,'暖纸').getAttribute('aria-pressed'),'true')
  assert.equal(await page.locator('.font-options button').nth(expected.font).getAttribute('aria-pressed'),'true')
  assert.equal(await page.locator('.resume-option input').isChecked(),expected.resume)
  await page.unroute(url+'prefs')
}

async function pages(page){
  const click=name=>button(page,name).click()
  const id=()=>page.locator('.stage-spread').getAttribute('data-clue-id')
  for(let i=0;i<80 && !(await id()).startsWith('F001-');i++){
    const old=await id();await click('下一条')
    await page.waitForFunction(v=>document.querySelector('.stage-spread')?.dataset.clueId!==v,old)
  }
  await dark(page,'.cover-stage')
  async function turn(){
    const selector='body > .paper-transition .turn-spine'
    const spine=page.locator(selector)
    await dark(page,selector)
    const color=()=>spine.evaluate(el=>getComputedStyle(el).backgroundImage)
    const initial=await color()
    await page.emulateMedia({colorScheme:'light'});await theme(page,'light')
    assert.notEqual(await color(),initial)
    await page.emulateMedia({colorScheme:'dark'});await theme(page,'dark')
    assert.equal(await color(),initial)
    await spine.waitFor({state:'detached'})
  }
  await page.locator('#stage-open').click();await turn()
  await dark(page,'#reader');await tone(page,'paper-dark')
  async function original(selector){
    const img=page.locator(selector).first()
    await img.evaluate(el=>el.decode());await page.waitForTimeout(500)
    const sample=()=>img.evaluate(el=>[el.currentSrc,getComputedStyle(el).filter,getComputedStyle(el).opacity,getComputedStyle(el).mixBlendMode])
    // Compare a rendered interior patch too: this catches overlays and ancestor filters.
    await img.scrollIntoViewIfNeeded()
    const box=await img.boundingBox()
    const clip={x:Math.floor(box.x+box.width/2)-24,y:Math.floor(box.y+box.height/2)-24,width:48,height:48}
    const pixels=await page.screenshot({clip})
    const a=await sample()
    assert.deepEqual(a.slice(1),['none','1','normal'])
    await page.emulateMedia({colorScheme:'light'});await theme(page,'light')
    assert.deepEqual(await sample(),a)
    assert.ok(pixels.equals(await page.screenshot({clip})),selector+' interior changed')
    await page.emulateMedia({colorScheme:'dark'});await theme(page,'dark')
  }
  await original('.entry-hero img')
  await page.locator('#F001-P1').evaluate(async p=>{
    // The pane wakes on scroll. Drain the event from this move before testing F.
    const pane=p.closest('#reader'),before=pane.scrollTop
    p.scrollIntoView({block:'center',behavior:'instant'})
    if(pane.scrollTop!==before)await new Promise(resolve=>pane.addEventListener('scroll',resolve,{once:true}))
    getSelection().setBaseAndExtent(p.firstChild,2,p.firstChild,5)
  })
  await dark(page,'.reader-quote')
  const contrast=await page.evaluate(()=>{
    const css=selector=>getComputedStyle(document.querySelector(selector))
    function luminance(color){
      const [r,g,b]=color.match(/\d+/g).map(n=>Number(n)/255).map(c=>c<=.04045?c/12.92:((c+.055)/1.055)**2.4)
      return .2126*r+.7152*g+.0722*b
    }
    const ratio=(fg,bg)=>(luminance(fg)+.05)/(luminance(bg)+.05)
    const paper=css('#reader').backgroundColor
    return [ratio(css('#F001-P1').color,paper),ratio(css('.reader-quote').color,css('.reader-quote').backgroundColor),
      ratio(css('.mini-spine [data-kind*="摘句"] .spine-dot').backgroundColor,paper)]
  })
  assert.ok(contrast[0]>=4.5 && contrast[1]>=4.5 && contrast[2]>=3,contrast.join('/'))
  console.log('B1-13 text/quote/spine contrast',contrast.map(n=>n.toFixed(2)).join('/'))
  await page.evaluate(()=>getSelection().removeAllRanges())
  await page.locator('.reader-quote').waitFor({state:'hidden'})
  await page.keyboard.press('f')
  await page.locator('[data-quiet] [data-center]').first().waitFor()
  await page.waitForFunction(()=>getComputedStyle(document.querySelector('.hero-frame')).opacity==='0.045')
  assert.equal(await page.locator('[data-center]').first().evaluate(el=>getComputedStyle(el).opacity),'1')
  await page.mouse.move(350,300)
  await page.locator('#reader[data-quiet]').waitFor({state:'detached'})
  await page.locator('#reader[data-quiet]').waitFor({timeout:9500})
  await page.mouse.move(400,350)
  await page.keyboard.press('Escape');await turn()
  await click('查阅');await dark(page,'.work-sheet')
  await page.keyboard.press('Control+k');await dark(page,'.command-panel[open]');await click('关闭')
  await page.locator('.work-row').filter({has:page.locator('small').filter({hasText:/· F001$/})}).getByRole('button').click()
  await page.locator('#reply-spine').click();await dark(page,'#reply');await tone(page,'reply-dark')
  await click('Life Archive');await click('照片')
  await original('.album-stack .front-leaf img')
  await page.locator('.album-open').click()
  await page.locator('.mounted-photo').waitFor()
  await page.evaluate(()=>{
    const animate=Element.prototype.animate
    window.turnFrames=[]
    Element.prototype.animate=function(frames,options){
      if(this.matches('.mounted-photo'))window.turnFrames.push(frames.map(f=>f.opacity))
      return animate.call(this,frames,options)
    }
  })
  await click('下一张');await page.waitForFunction(()=>window.turnFrames.length>0)
  assert.deepEqual(await page.evaluate(()=>window.turnFrames[0]),[.55,1])
  await click('返回照片页');await click('散照')
  await dark(page,'.gallery-sheet');await original('.singles-wall img')
  await page.locator('.singles-wall .gallery-print button').first().click()
  await dark(page,'.photo-view');await original('.photo-view img')
  await click('返回照片页')
  await click('管理');await click('勾选 FP07');await click('移出所选（1）')
  await dark(page,'.archive-confirm[open]');await click('确认移入暂存箱')
  await page.locator('.archive-confirm[open]').waitFor({state:'hidden'})
  await click('阅读设置');await click('暂存箱（已移出）')
  await dark(page,'.bin-list article')
  for(const label of ['清空暂存箱','彻底清除']){
    await click(label);await dark(page,'.archive-confirm[open]');await click('取消')
    await page.locator('.archive-confirm[open]').waitFor({state:'hidden'})
  }
  await click('恢复全部');await dark(page,'.archive-confirm[open]');await click('确认恢复全部')
  await page.locator('.archive-confirm[open]').waitFor({state:'hidden'})
  await click('关闭设置');await page.locator('.settings-panel[open]').waitFor({state:'hidden'})
  await page.keyboard.press('Escape');await click('导入照片')
  await page.getByLabel('新建照片集',{exact:true}).check()
  await page.getByLabel('年月日',{exact:true}).check()
  await click('打开照片日期日历');await dark(page,'.import-dialog[open]');await dark(page,'.calendar-grid')
  await click('今天');await click('关闭导入照片')
  await click('整理');await click('按篇整理');await click('选择篇目');await dark(page,'.paper-popup')
  await page.keyboard.press('Escape');await click('收日记')
  await page.getByRole('tab',{name:'批量导入'}).click();await dark(page,'.batch-import')
  await page.locator('.intake-tabs [role=tab]').first().click()
  await page.locator('.work-form textarea[name=body]').fill('虚构测试资料')
  await page.evaluate(()=>chrome.webview.dispatchEvent(new MessageEvent('message',{data:{type:'close_request',token:1}})))
  await dark(page,'.archive-confirm[open]');await click('继续编辑')
  assert.equal(await page.locator('.work-form textarea[name=body]').inputValue(),'虚构测试资料')
  console.log('B1-04/05/06/13 dark surfaces, turns, original photos and quiet PASS')
}

async function failures(browser,url,checks){
  const fs=require('node:fs/promises'),path=require('node:path')
  const dirs=await fs.readdir(path.join(checks,'checks'))
  assert.equal(dirs.length,1)
  assert.match(dirs[0],/^ui-v11-/)
  const file=path.join(checks,'checks',dirs[0],'fixture','prefs.json')
  const scriptless=await browser.newPage({javaScriptEnabled:false,colorScheme:'dark'})
  await fs.writeFile(file,JSON.stringify({font:0,resume:true,theme:'system'}))
  await scriptless.goto(url)
  assert.equal(await scriptless.locator('html').evaluate(root=>getComputedStyle(root).colorScheme),'dark')
  await scriptless.close()
  for(const [code,reason] of [['prefs_invalid','损坏'],['prefs_io','无法访问']]){
    const page=await browser.newPage()
    let writes=0
    if(code==='prefs_io'){
      await fs.rename(file,file+'.bak')
      await fs.mkdir(file)
    }else await fs.writeFile(file,'{')
    page.on('request',r=>{if(r.url()===url+'prefs'&&r.method()==='POST')writes++})
    await page.goto(url);await ready(page);await theme(page,'light')
    await page.getByText(new RegExp('阅读设置.*'+reason)).first().waitFor()
    await button(page,'查阅').click()
    // Orphan responses can arrive before the entry list.
    await page.locator('.work-row').filter({has:page.locator('small').filter({hasText:/· F001$/})}).getByRole('button').click()
    await page.locator('#reader #F001-P1').waitFor();await theme(page,'light')
    await button(page,'阅读设置').click();assert.ok(await button(page,'暗纸').isDisabled())
    assert.equal(writes,0);await page.close()
    if(code==='prefs_invalid')assert.equal(await fs.readFile(file,'utf8'),'{')
    else assert.ok((await fs.stat(file)).isDirectory())
  }
  const page=await browser.newPage()
  await page.route(url+'session',r=>r.fulfill({status:503,json:{}}))
  await page.goto(url);await page.getByText(/工作区暂时无法读取/).first().waitFor()
  assert.equal(await page.locator('.fixture-label,#settings').count(),0)
  await page.close()
  console.log('B1-09 isolated preference errors and fatal session PASS')
}

async function portable(browser){
  for(const mode of ['normal','blocked','quota']){
    const page=await browser.newPage({offline:true})
    page.setDefaultTimeout(7000)
    const issues=[]
    page.on('pageerror',e=>issues.push(e.message))
    page.on('request',r=>{if(!/^(file|data|blob):/.test(r.url()))issues.push(r.url())})
    await page.addInitScript(mode=>{
      if(mode==='blocked')Object.defineProperty(window,'localStorage',{get(){throw new DOMException('disabled','SecurityError')}})
      if(mode==='quota')Storage.prototype.setItem=()=>{throw new DOMException('full','QuotaExceededError')}
      new MutationObserver(()=>{
        if(document.body && !window.initial)window.initial=document.documentElement.dataset.theme
      }).observe(document,{childList:true,subtree:true})
    },mode)
    await page.goto(pathToFileURL(artifact).href);await ready(page)
    if(mode==='normal'){
      const old=await page.evaluate(()=>{
        const key='la.portable.1.'+document.querySelector('#portable-seed').dataset.version+'.'+location.pathname+'.prefs'
        const value=JSON.stringify({font:2,resume:false,stage_motion:1,book_breath:false})
        localStorage.setItem(key,value)
        return {key,value}
      })
      await page.reload();await ready(page);await theme(page,'light')
      assert.equal(await page.evaluate(k=>localStorage.getItem(k),old.key),old.value)
      await page.evaluate(k=>localStorage.setItem(k,'{'),old.key)
      await page.reload();await ready(page);await theme(page,'light')
    }
    await button(page,'阅读设置').click();await button(page,'暗纸').click();await theme(page,'dark')
    if(mode!=='normal')await page.locator('[data-storage-degraded="'+mode+'"]').waitFor()
    await page.reload();await ready(page)
    const expected=mode==='normal'?'dark':'light'
    assert.equal(await page.evaluate(()=>window.initial),expected)
    await theme(page,expected)
    assert.deepEqual(issues,[]);await page.close()
  }
  console.log('B1-10 portable normal/blocked/quota PASS')
}

async function run(){
  await withFixture(async(browser,url,_probe,checks)=>{
    const page=await cold(browser,url,false)
    await changes(page,url);await pages(page);await page.close()
    await failures(browser,url,checks);await portable(browser)
  })
  await withFixture(async(browser,url)=>{await (await cold(browser,url,true)).close()},{lease:true})
}
module.exports={rapidChange}
if(require.main===module)run().catch(e=>{console.error(e);process.exitCode=1})
