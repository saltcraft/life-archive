/* Run from the repository root after the ordinary offline build. Every run owns a disposable fixture. */
const assert=require('node:assert/strict')
const fs=require('node:fs/promises')
const {spawn}=require('node:child_process')
const {createInterface}=require('node:readline')
const {root, python, chromium, executablePath, workspace}=require('./runtime.cjs')
const service=`
import sys, tempfile, threading, json
from pathlib import Path
from contextlib import closing
from studio.backend import db,server
assert sys.argv[1:] in (["--scope","fixture"],["--scope","fixture","--lease"])
checks=db.local(db.DATA/"checks")
checks.mkdir(parents=True,exist_ok=True)
with tempfile.TemporaryDirectory(dir=checks,prefix="ui-v11-") as area:
    root=Path(area)/"fixture"
    site=server.Application("fixture",root)
    from studio.backend.desktop_app import TabLease
    http=server.listener(TabLease(site) if "--lease" in sys.argv else site)
    threading.Thread(target=http.run,daemon=True).start()
    print("http://"+site.host+site.prefix,flush=True)
    for command in sys.stdin:
        if command.strip()=="quotes":
            with closing(db.connect(root)) as c:
                print(json.dumps(db.rows(c,"SELECT char_start,char_end FROM quotes WHERE entry_id='F009' ORDER BY char_start,char_end")),flush=True)
    http.trigger.pull_trigger(http.close)
`
async function exercise(browser,url,size,reduced,probe){
  const touch=size.width===390,ctx=await browser.newContext({viewport:size,hasTouch:touch,reducedMotion:reduced?'reduce':'no-preference',serviceWorkers:'block'})
  const page=await ctx.newPage(), errors=[],external=[]
  const measurements=[]
  const btn=(name)=>page.getByRole('button',{name,exact:true})
  const has=(selector)=>page.locator(selector).first().waitFor()
  const absent=(selector)=>page.locator(selector).first().waitFor({state:'hidden'})
  const until=(fn,arg)=>page.waitForFunction(fn,arg,{timeout:5000})
  const checkWidth=async()=>{
    const over=await page.evaluate(()=>Array.from(document.querySelectorAll('html,.work-sheet,.reading-pane,.photo-view,dialog[open],.quote-scroll'))
      .filter(el=>el.clientWidth&&el.scrollWidth>el.clientWidth+1).map(el=>el.className||el.tagName))
    assert.deepEqual(over,[])
  }
  const api=async(route)=>page.evaluate(async r=>(await fetch(r)).json(),route)
  const pick=async(label,option)=>{
    await btn(label).click()
    await page.getByRole('option',{name:option,exact:typeof option==='string'}).click()
  }
  async function dismiss(selector,how){
    if(how==='escape')await page.keyboard.press('Escape')
    else if(how==='outside')await page.mouse.click(2,2)
    else await btn(how).click()
    await absent(selector+'[open]')
  }
  async function range(start,end,cross=false){
    await page.locator('[data-para-body]').nth(2).evaluate((body,[a,b,cross])=>{
      function point(el,n){
        const walk=document.createTreeWalker(el,NodeFilter.SHOW_TEXT)
        for(let node=walk.nextNode();node;node=walk.nextNode()){
          if(n<=node.length)return [node,n]
          n-=node.length
        }
        throw Error('range endpoint')
      }
      const chars=Array.from(body.textContent)
      const r=new Range()
      r.setStart(...point(body,chars.slice(0,a).join('').length))
      if(cross)r.setEnd(...point(body.parentElement.nextElementSibling.querySelector('p'),1))
      else r.setEnd(...point(body,chars.slice(0,b).join('').length))
      const s=getSelection();s.removeAllRanges();s.addRange(r)
    },[start,end,cross])
  }
  page.setDefaultTimeout(5500)
  page.on('console',m=>{if(m.type()==='error')errors.push(m.text())});page.on('pageerror',e=>errors.push(e.message))
  await ctx.route('**/*',route=>{
    const u=route.request().url()
    if(!u.startsWith(url)&&!u.startsWith('data:')&&!u.startsWith('blob:')){external.push(new URL(u).origin);return route.abort()}
    return route.continue()
  })
  let phase='封面'
  page.on('response',r=>{
    if(r.status()>=400)errors.push(phase+' '+httpFailure(r,url))
  })
  try{
    await page.goto(url);await has('.fixture-label')
    assert.equal(await page.locator('.window-controls,meta[name="la-desktop-frame"]').count(),0)
    assert.equal((await api('session')).scope,'fixture')
    const stageItem=page.locator('.stage-spread[data-clue-id]')
    await stageItem.waitFor()
    const stageId=()=>stageItem.getAttribute('data-clue-id')
    async function turn(direction='下一条'){
      const before=await stageId()
      await btn(direction).click()
      await until(id=>{const item=document.querySelector('.stage-spread[data-clue-id]');return item && item.dataset.clueId!==id},before)
    }
    const initial=await stageId()
    assert.ok(await btn('上一条').isDisabled())
    assert.equal(await page.locator('.stage-footer .folio').count(),0)
    const wheelGap=await page.locator('.cover-stage').evaluate(stage=>{
      const start=performance.now()
      stage.dispatchEvent(new WheelEvent('wheel',{deltaY:-120,bubbles:true}))
      const gap=performance.now()-start
      stage.dispatchEvent(new WheelEvent('wheel',{deltaY:120,bubbles:true}))
      return gap
    })
    assert.ok(wheelGap<80)
    await until(id=>{const item=document.querySelector('.stage-spread[data-clue-id]');return item && item.dataset.clueId!==id},initial)
    const next=await stageId()
    assert.ok(!(await btn('上一条').isDisabled()))
    await turn('上一条')
    assert.equal(await stageId(),initial)
    assert.ok(await btn('上一条').isDisabled())
    await turn()
    assert.equal(await stageId(),next)
    const dated=page.locator('.photo-spread .photo-date')
    for(let i=0;i<80 && !await dated.count();i++)await turn()
    await dated.waitFor()
    const sizes=size.width===1440?[[1440,900],[1280,720],[900,700],[390,844],[360,568],[800,500]]:[[size.width,size.height]]
    for(const [width,height] of sizes){
      await page.setViewportSize({width,height})
      await until(()=>{
        const date=document.querySelector('.photo-date'),footer=document.querySelector('.stage-footer')
        const action=document.querySelector('.photo-spread .stage-action')
        return date && action && footer && /^\d{4}(?: · \d{2}){0,2}$/.test(date.textContent)
          && action.getBoundingClientRect().bottom<=footer.getBoundingClientRect().top
      })
    }
    await page.setViewportSize(size)
    for(let i=0;i<80 && !(await stageId()).startsWith('F001-');i++)await turn()
    assert.match(await stageId(),/^F001-/)
    await page.locator('#stage-open').click()
    if(!reduced)await has('.paper-transition')
    await has('#reader [data-para]');await checkWidth()
    await page.locator('#reply-end').click();await has('#reply table')
    assert.ok(await page.locator('#reply blockquote').count())
    await page.keyboard.press('Escape');await has('.page-entry')
    await btn('回到封面').first().click();await has('.page-stage')
    if(!reduced)await has('.paper-transition')
    phase='查阅与弹窗'
    await btn('查阅').click()
    await btn('年月').click();await page.waitForTimeout(210)
    const arrow=await btn('年月').locator('svg').evaluate(el=>{const r=el.getBoundingClientRect(),b=el.parentElement.getBoundingClientRect();return [r.y+r.height/2-b.y-b.height/2,new DOMMatrix(getComputedStyle(el).transform).a]})
    assert.ok(Math.abs(arrow[0])<1 && (reduced||arrow[1]<-.99))
    await page.keyboard.press('End');await page.keyboard.press('Enter')
    await pick('年月','全部年月')
    await page.evaluate(()=>{
      window.edgeFrames=[]
      const tick=()=>{
        const reader=document.querySelector('#reader'),edge=reader?.querySelector('.reader-edge')
        if(edge)window.edgeFrames.push([edge.getBoundingClientRect().top,getComputedStyle(reader).transform])
        if(window.edgeFrames.length<50)requestAnimationFrame(tick)
      };requestAnimationFrame(tick)
    })
    await page.locator('.work-row>button').first().click();await has('#reader h1')
    await until(()=>window.edgeFrames.length===50)
    const frames=await page.evaluate(()=>window.edgeFrames)
    assert.ok(frames.every(f=>f[1]==='none') && Math.max(...frames.map(f=>f[0]))-Math.min(...frames.map(f=>f[0]))<1,'reader edge drift')
    await page.locator('.read-end').getByRole('button',{name:/返回查阅/}).click()
    await has('.page-lookup');await checkWidth()
    await page.keyboard.press('Control+k');await has('.command-panel[open] input');await dismiss('.command-panel','escape')
    await page.keyboard.press('Control+k')
    const lookupText=(await api('entries/F001')).paragraphs.find(p=>p.text_raw.trim()).text_raw.trim().slice(0,4)
    await page.locator('.command-panel input').fill(lookupText)
    await page.locator('.command-panel .hit').first().click()
    await has('#reader h1');await absent('.command-panel[open]');await page.keyboard.press('Escape');await has('.page-lookup')
    await btn('阅读设置').click();await has('.settings-panel[open]')
    assert.equal(await page.locator('.settings-panel').getByText('偶遇权重与抽样预览').count(),0)
    await btn('暂存箱（已移出）').click();await has('.bin-list')
    if(!reduced){
      const fade=await page.locator('.settings-panel[open]').evaluate(async el=>{
        el.querySelector('[aria-label="关闭设置"]').click()
        await new Promise(r=>setTimeout(r,65))
        return [el.open,Number(getComputedStyle(el).opacity),Number(getComputedStyle(el,'::backdrop').opacity)]
      })
      assert.ok(fade[0]&&fade.slice(1).every(n=>n>0&&n<1),'panel/backdrop exit')
      await absent('.settings-panel[open]');await btn('阅读设置').click()
    }
    await dismiss('.settings-panel','outside');assert.equal(await page.evaluate(()=>document.activeElement.id),'settings')
    phase='影集'
    await btn('照片').click();await btn('导入照片').click()
    await page.getByLabel('新建照片集',{exact:true}).check()
    await page.getByLabel('年月',{exact:true}).check()
    await btn('选择年月').click();assert.equal(await page.locator('.month-grid button').count(),12)
    await btn('下一年').click();await btn('3月').click()
    const monthInput=page.locator('.date-line input:visible')
    assert.match(await monthInput.inputValue(),/^\d{4}-03$/)
    await monthInput.fill('2026-13');assert.ok(!await monthInput.evaluate(el=>el.checkValidity()))
    await monthInput.fill('2026-09');assert.equal(await monthInput.evaluate(el=>new FormData(el.form).get('date')),'2026-09')
    await page.getByLabel('年月日',{exact:true}).check()
    await btn('打开照片日期日历').click()
    await page.waitForTimeout(210)
    const dayBox=await page.locator('.calendar-grid button').first().boundingBox()
    assert.ok(Math.abs(dayBox.width-dayBox.height)<.1)
    await btn('今天').click()
    await checkWidth();await dismiss('.import-dialog','关闭导入照片')
    if(size.width===1440){
      await btn('导入照片').click()
      const bitmap=await page.evaluate(()=>{const c=document.createElement('canvas');c.width=c.height=12;return c.toDataURL().split(',')[1]})
      await page.locator('.import-dialog input[type=file]').setInputFiles({name:'fiction.png',mimeType:'image/png',buffer:Buffer.from(bitmap,'base64')})
      let release
      const gate=new Promise(resolve=>release=resolve)
      await page.route('**/photos/import',async r=>{await gate;await r.continue()},{times:1})
      try{
        await btn('确认导入').click();await btn('正在导入…').waitFor()
        await page.keyboard.press('Escape');await page.mouse.click(2,2)
        assert.ok(await page.locator('.import-dialog[open]').isVisible())
      }finally{release()}
      await absent('.import-dialog[open]');await btn('影集').click()
    }
    await btn('管理').click();await page.locator('.album-open').click()
    await has('.member-wall .print-open')
    await btn('选择 FS01').click();await btn('勾选 FP01').click()
    await btn('勾选 FP04').click({modifiers:['Shift']})
    await btn('移出所选（5）').click();await has('.archive-confirm[open]');await btn('取消').click()
    await absent('.archive-confirm[open]');await btn('散照').click();assert.ok(await btn('移出所选（0）').isDisabled())
    await btn('勾选 FP07').click();await btn('勾选 FP09').click({modifiers:['Shift']})
    await btn('移出所选（3）').click();await btn('确认移入暂存箱').click();await absent('.archive-confirm[open]')
    await btn('阅读设置').click();await btn('暂存箱（已移出）').click()
    await btn('恢复全部').click();await btn('确认恢复全部').click();await absent('.archive-confirm[open]')
    await btn('关闭设置').click();await absent('.settings-panel[open]')
    await btn('全选当前').click();await btn('取消全选').click();await btn('勾选 FP07').click()
    await btn('移出所选（1）').click();await btn('确认移入暂存箱').click();await absent('.archive-confirm[open]')
    await btn('阅读设置').click();await btn('暂存箱（已移出）').click()
    await btn('清空暂存箱').click();await btn('确认清空').click();await absent('.archive-confirm[open]')
    await has('.bin-list');assert.ok(!(await api('discovery')).some(q=>q.photo_id==='FP07'))
    await btn('关闭设置').click();await absent('.settings-panel[open]');await page.keyboard.press('Escape')
    await absent('.bulk-toolbar');await btn('影集').click()
    const focusKey='a-FS01';await page.locator('.album-open').click();await has('.mounted-photo')
    const photoId=()=>page.locator('.photo-view').getAttribute('data-photo')
    const first=await photoId()
    await btn('下一张').click();await until(id=>document.querySelector('.photo-view')?.dataset.photo!==id,first)
    await page.keyboard.press('ArrowLeft');await until(id=>document.querySelector('.photo-view')?.dataset.photo===id,first)
    await page.locator('.viewer-board').hover();await page.mouse.wheel(0,100)
    await until(id=>document.querySelector('.photo-view')?.dataset.photo!==id,first)
    const board=page.locator('.viewer-board')
    await board.evaluate(target=>{
      const contact=x=>new Touch({identifier:0,target,clientX:x,clientY:80})
      target.dispatchEvent(new TouchEvent('touchstart',{bubbles:true,touches:[contact(50)]}))
      target.dispatchEvent(new TouchEvent('touchend',{bubbles:true,changedTouches:[contact(150)]}))
    })
    await until(id=>document.querySelector('.photo-view')?.dataset.photo===id,first)
    phase='影集返回焦点';await btn('返回照片页').click();await until(k=>document.activeElement.dataset.galleryFocus===k,focusKey)
    await checkWidth()
    phase='提醒'
    await btn('整理').click()
    for(const [label,action] of [['待摘句','暂不摘句'],['未关联回应','暂不关联']]){
      await page.getByRole('tab',{name:label,exact:true}).click()
      const count=await page.locator('.reminder-row').count()
      const row=page.locator('.reminder-row').first(),act=row.getByRole('button',{name:action,exact:true})
      await page.mouse.move(1,1)
      await until(([touch])=>{const el=document.querySelector('.reminder-action');return el&&Number(getComputedStyle(el).opacity)===(touch?1:0)},[touch])
      await row.hover();await act.click()
      await has('.save-toast');await btn('暂不处理（1）').click()
      await btn('恢复提醒').first().click();await absent('.reminder-aside')
      await page.getByText(/已恢复提醒/).first().waitFor()
      assert.equal(await page.locator('.reminder-row').count(),count)
    }
    phase='长篇与日历'
    await btn('收日记').click()
    const form=page.locator('form').filter({has:page.locator('[name=body]')})
    const input=form.locator('[name=date]')
    await input.fill('2026-02-31');assert.equal(await input.evaluate(n=>n.checkValidity()),false)
    await btn('打开篇目日期日历').click()
    const focusedDay=form.locator('.calendar-grid button[tabindex="0"]:focus')
    const initialDay=await focusedDay.getAttribute('aria-label')
    await page.keyboard.press('ArrowRight')
    // The picker moves keyboard focus on the next animation frame.
    await until(old=>{
      const day=document.querySelector('.calendar-grid button[tabindex="0"]:focus')
      return day && day.getAttribute('aria-label')!==old
    },initialDay)
    const chosenDay=await focusedDay.getAttribute('aria-label')
    await page.keyboard.press('Enter')
    await until(day=>document.querySelector('[name=date]').value===day &&
      document.querySelector('.date-line button').getAttribute('aria-expanded')==='false',chosenDay)
    assert.equal(await input.inputValue(),chosenDay)
    await btn('打开篇目日期日历').click();await btn('清除').click();assert.equal(await input.evaluate(n=>n.checkValidity()),false)
    await btn('打开篇目日期日历').click()
    await page.getByRole('spinbutton',{name:'年份'}).fill('2024')
    await page.getByRole('spinbutton',{name:'月份'}).fill('2');await page.getByRole('spinbutton',{name:'月份'}).press('Enter')
    await btn('2024-02-29').click();assert.equal(await input.inputValue(),'2024-02-29')
    await input.fill('2026-01-31')
    const rows=Array.from({length:35},(_,i)=>i===1?'':i===2?'  甲🌱乙🪶丙丁戊己庚':'虚构段 '+(i+1))
    await form.locator('[name=title]').fill('虚构测试资料 · 多段')
    await form.locator('[name=body]').fill(rows.join('\n')+'\n  \n')
    await btn('收下日记').click();await has('.quote-scroll')
    assert.deepEqual(await page.locator('[data-para-body]').allTextContents(),rows)
    await has('.quote-invitation')
    await checkWidth()
    await range(2,5);await btn('确认摘句').click()
    await has('[data-para-body] mark')
    await range(6,8);await page.locator('.selection-bar').filter({hasText:'第 7–8 字'}).waitFor()
    await page.keyboard.press('Control+Enter')
    await until(()=>document.querySelectorAll('[data-para-body] mark').length===2)
    assert.equal(await page.locator('.quote-invitation').count(),0)
    await range(3,7);await btn('确认摘句').click()
    await until(()=>document.querySelectorAll('[data-para-body] mark').length===5)
    assert.deepEqual(await probe(),[{char_start:2,char_end:5},{char_start:3,char_end:7},{char_start:6,char_end:8}])
    const quotes=(await api('discovery')).filter(q=>q.entry_id==='F009'&&q.kind==='quote')
    assert.equal(quotes.length,3)
    for(const q of quotes)assert.equal(q.quote_text,Array.from(rows[2]).slice(q.char_end-Array.from(q.quote_text).length,q.char_end).join(''))
    await page.locator('mark[data-quotes]').nth(1).click()
    assert.equal(await btn('移出此句').count(),2)
    await btn('移出此句').first().click();await btn('取消').click();await absent('.archive-confirm[open]')
    await btn('移出此句').first().click();await btn('确认移出').click();await absent('.archive-confirm[open]')
    // The dialog can close before discovery refreshes and the old row exits.
    await until(()=>document.querySelectorAll('.collected-list article').length===2)
    await page.locator('.collected-list article').first().hover()
    await page.locator('.collected-list button').first().click();await btn('确认移出').click();await absent('.archive-confirm[open]')
    await until(()=>document.querySelectorAll('.collected-list article').length===1)
    assert.equal((await api('discovery')).filter(q=>q.entry_id==='F009').length,1)
    await range(2,4,true);await page.getByText('摘句需落在同一原段内').waitFor();assert.ok(await btn('确认摘句').isDisabled())
    await page.keyboard.press('Escape');await has('.page-curate')
    const order=(await api('curation')).entries.map(e=>e.entry_id)
    assert.equal(order[0],'F009')
    assert.ok(await btn('‹ 上一篇').isDisabled())
    await btn('下一篇 ›').click();await until(id=>document.querySelector('.para-bar')?.dataset.current?.startsWith(id+'-'),order[1])
    await btn('‹ 上一篇').click();await until(()=>document.querySelector('.para-bar')?.dataset.current==='F009-P1')
    await btn('选择篇目').click();await page.getByRole('option').last().click()
    await until(id=>document.querySelector('.para-bar')?.dataset.current?.startsWith(id+'-'),order.at(-1))
    assert.ok(await btn('下一篇 ›').isDisabled())
    await btn('选择篇目').click();await page.getByRole('option',{name:/多段/}).click()
    await until(()=>document.querySelector('.para-bar')?.dataset.current==='F009-P1');await pick('段号快跳',/第 30 段/)
    await page.locator('.para-bar').hover();await page.mouse.wheel(0,90)
    await until(()=>document.querySelector('.para-bar').dataset.current==='F009-P31')
    const scroll=page.locator('.quote-scroll')
    await scroll.hover();await page.waitForTimeout(reduced?20:600)
    const beforeScroll=await scroll.evaluate(el=>el.scrollTop)
    await page.mouse.wheel(0,-100)
    await until(n=>document.querySelector('.quote-scroll').scrollTop<n,beforeScroll)
    await until(()=>document.querySelector('.para-bar').dataset.current==='F009-P31')
    await pick('选择照片','FP01');await pick('呈现位置','所选原段之后');await btn('确认照片及位置').click()
    await until(async()=>{const e=await (await fetch('entries/F009')).json();return e.photos.some(p=>p.anchor_para_id==='F009-P31')})
    await btn('选择篇目').click();await page.getByRole('combobox').fill('多段')
    assert.equal(await page.getByRole('option').count(),1);await page.keyboard.press('Escape')
    const quickToggle=btn('段号快跳')
    for(let i=0;i<4;i++)await quickToggle.evaluate(b=>b.click())
    await until(()=>document.querySelector('.para-bar [aria-haspopup=listbox]').getAttribute('aria-expanded')==='false')
    phase='长篇帧采样'
    measurements.push(await scroll.evaluate(async el=>{
      const times=[];let last=performance.now()
      for(let i=0;i<42;i++){await new Promise(requestAnimationFrame);const now=performance.now();if(i>1)times.push(now-last);last=now;el.scrollTop-=5}
      return Math.round(times.sort((a,b)=>a-b)[Math.floor(.95*times.length)]*10)/10
    }))
    phase='切篇保留原位'
    const select=btn('选择篇目')
    const catalog=await api('catalog')
    const pickEntry=async id=>{
      await select.click()
      const desired=catalog.find(e=>e.entry_id===id)
      await page.getByRole('option',{name:desired.entry_date.replaceAll('-',' · ')+' · '+desired.title_raw,exact:true}).click()
    }
    let finishLoad
    const loadGate=new Promise(resolve=>finishLoad=resolve)
    await page.route('**/entries/F001',async r=>{await loadGate;await r.continue()},{times:1})
    try{
      await pickEntry('F001');await has('.entry-tools[aria-busy=true]')
      assert.equal(await page.locator('[data-para-body]').count(),35)
      assert.ok(await page.locator('.entry-tools .move-out').isDisabled())
    }finally{finishLoad()}
    await has('[data-para-body="F001-P1"]');await pickEntry('F009');await has('[data-para-body="F009-P35"]')
    phase='暂存箱'
    await page.locator('.entry-tools .move-out').click()
    await dismiss('.archive-confirm','取消')
    await page.locator('.entry-tools .move-out').click();await btn('确认移入暂存箱').click();await absent('.archive-confirm[open]')
    await btn('阅读设置').click();await btn('暂存箱（已移出）').click();await has('.bin-list article')
    await btn('彻底清除').click();await dismiss('.archive-confirm','escape')
    await btn('恢复').click();await absent('.bin-list article')
    await has('.settings-panel .save-toast')
    phase='原段边界与续读'
    await btn('关闭设置').click();await absent('.settings-panel[open]')
    // Model data created before the client began trimming new input.
    const ruleSamples=['虚构句尾。——————————','前半句。——————————后半句','——————————']
    const oldRows=rows.map((row,i)=>ruleSamples[i-3]??row).concat(['','   '])
    const created=await page.evaluate(async({oldRows})=>{
      const session=await (await fetch('session')).json()
      async function save(route,key,payload){
        const r=await fetch(route,{method:'POST',headers:{'Content-Type':'application/json','X-LA-Session-Token':session.session_token},
          body:JSON.stringify({idempotency_key:key,payload:{...payload,label:'虚构测试资料'}})})
        if(!r.ok)throw Error('fixture setup')
        return (await r.json()).id
      }
      const entry=await save('imports','old-format',{kind:'entry',entry_date:'2026-01-01',title_raw:'虚构旧篇界',paragraphs:oldRows})
      const reply=await save('curation','long-reply',{kind:'response',entry_ids:[entry],title_raw:'虚构长回应',
        blocks:Array.from({length:70},(_,i)=>({type:'paragraph',text:'虚构回应段 '+i}))})
      return {entry,reply}
    },{oldRows})
    await page.reload();await has('.fixture-label')
    if(!await btn('查阅').isVisible())await page.locator('.signature').click()
    await btn('整理').click();await btn('按篇整理').click()
    await pick('选择篇目',/虚构旧篇界/);await has('.quote-scroll');assert.equal(await page.locator('[data-para-body]').count(),35)
    await btn('查阅').click()
    const openOld=async()=>{await btn('虚构旧篇界').click();await has('#reader h1');await page.waitForTimeout(260)}
    await openOld();assert.equal(await page.locator('#reader [data-para]').count(),35)
    assert.deepEqual(await page.locator('#reader [data-para]').allTextContents(),oldRows.slice(0,35))
    const rules=await page.locator('#reader .prose-rule').evaluateAll(nodes=>nodes.map(node=>{
      function box(text){
        if(!text)return null
        const range=document.createRange()
        range.selectNode(text)
        return range.getBoundingClientRect()
      }
      const before=box(node.previousSibling),after=box(node.nextSibling)
      const rule=node.getBoundingClientRect(), css=getComputedStyle(node)
      return {text:node.textContent,top:rule.top,bottom:rule.bottom,
        before:before?.bottom??null,after:after?.top??null,
        marginTop:parseFloat(css.marginTop),marginBottom:parseFloat(css.marginBottom)}
    }))
    assert.deepEqual(rules.map(rule=>rule.text),Array(3).fill('——————————'))
    assert.ok(rules[0].before<rules[0].top && rules[0].marginTop>0 && rules[0].marginBottom===0)
    assert.ok(rules[1].before<rules[1].top && rules[1].bottom<rules[1].after)
    assert.equal(rules[2].marginTop,0);assert.equal(rules[2].marginBottom,0)
    assert.deepEqual((await api('entries/'+created.entry)).paragraphs.map(p=>p.text_raw),oldRows)
    assert.deepEqual((await api('entries/F009')).paragraphs.map(p=>p.text_raw),rows)
    const scrollTo=async(selector,n)=>{const actual=await page.locator(selector).evaluate((el,n)=>{el.scrollTop=n;return el.scrollTop},n);assert.ok(actual>=n);await page.waitForTimeout(80)}
    const position=selector=>page.locator(selector).evaluate(el=>el.scrollTop)
    await scrollTo('#reader',400);await page.locator('#reply-spine').click();await has('#reply-block-69')
    await scrollTo('#reply',700);await page.keyboard.press('Escape');await has('.page-entry')
    assert.ok(Math.abs(await position('#reader')-400)<2)
    await page.goForward();await has('.page-reply');await has('#reply-block-69')
    await page.waitForTimeout(240);assert.ok(Math.abs(await position('#reply')-700)<2,'reply history resume')
    await page.goBack();await has('.page-entry');await absent('#reply')
    await page.locator('#reply-spine').click();await has('#reply-block-69')
    assert.equal(await position('#reply'),0,'new reply visit')
    await page.keyboard.press('Escape');await has('.page-entry');await btn('返回查阅').first().click();await has('.page-lookup')
    await page.goForward();await has('#reader h1');await page.waitForTimeout(260)
    assert.ok(Math.abs(await position('#reader')-400)<2,'entry history resume')
    await page.goBack();await has('.page-lookup')
    await page.waitForTimeout(200);await openOld();assert.equal(await position('#reader'),0,'new entry visit')
    await btn('阅读设置').click();await page.getByRole('checkbox',{name:'短暂折返时续读原段'}).uncheck()
    await btn('关闭设置').click();await absent('.settings-panel[open]');await page.locator('#reply-spine').click();await has('#reply-block-69')
    assert.equal(await position('#reply'),0);await scrollTo('#reply',500);await page.keyboard.press('Escape');await has('.page-entry')
    assert.equal(await position('#reader'),0)
    await page.locator('#reply-spine').click();await has('.page-reply');await has('#reply-block-69')
    assert.equal(await position('#reply'),0);await page.keyboard.press('Escape');await has('.page-entry')
    await btn('阅读设置').click();await page.getByRole('checkbox',{name:'短暂折返时续读原段'}).check()
    phase='复原'
    await btn('重置虚构演练集').click();await btn('确认重置').click();await absent('.settings-panel[open]')
    assert.equal((await api('catalog')).length,8)
    assert.equal((await api('discovery')).filter(p=>p.kind==='photo').length,9)
    assert.deepEqual(await probe(),[]);await checkWidth()
    assert.deepEqual(errors,[]);assert.deepEqual(external,[])
    console.log(size.width+'x'+size.height,'reduce='+reduced,'PASS','frame interval p95='+measurements[0]+' ms','errors=0 external=0 reset=8/9')
  }catch(e){throw new Error(phase+' '+size.width+' '+JSON.stringify(await page.evaluate(()=>({page:document.querySelector('.studio')?.className,focus:document.activeElement?.tagName,members:document.querySelectorAll('.member-wall button').length})))+': '+e.stack+'; page errors '+errors.join('|'))}
  finally{await ctx.close()}
}
// Keep the random session prefix and search terms out of failure reports.
function httpFailure(r,url){
  const path=r.url().startsWith(url)?r.url().slice(url.length).split('?')[0]:'<outside fixture>'
  return r.status()+' '+r.request().method()+' /'+path
}
async function withFixture(suite,{lease=false}={}){
  const checks=workspace()
  const proc=spawn(python,['-E','-B','-X','utf8','-u','-c',service,'--scope','fixture',...(lease?['--lease']:[])],{stdio:['pipe','pipe','inherit'],windowsHide:true,cwd:root,env:{...process.env,LIFE_ARCHIVE_DATA_DIR:checks}})
  const lines=createInterface({input:proc.stdout})[Symbol.asyncIterator]()
  const stopped=new Promise(resolve=>proc.on('exit',resolve))
  let browser
  try{
    const url=(await lines.next()).value
    assert.match(url,/^http:\/\/127\.0\.0\.1:\d+\//)
    const probe=async()=>{proc.stdin.write('quotes\n');return JSON.parse((await lines.next()).value)}
    browser=await chromium.launch({executablePath,headless:true,args:['--disable-background-networking']})
    const issues=[],responses=[]
    browser.on('context',ctx=>{
      ctx.on('response',r=>{if(r.status()>=400)responses.push(httpFailure(r,url))})
      ctx.on('weberror',event=>issues.push(event.error().message))
      ctx.on('request',req=>{
        if(/^https?:/.test(req.url()) && new URL(req.url()).origin!==new URL(url).origin)issues.push(req.url())
      })
    })
    try{await suite(browser,url,probe,checks)}
    catch(e){
      if(responses.length)e.stack+='\nFixture HTTP responses >=400 (including intentional failures): '+responses.join(' | ')
      throw e
    }
    assert.deepEqual(issues,[])
  }finally{await browser?.close();proc.stdin.end()
    const code=await stopped
    await fs.rm(checks,{recursive:true,force:true,maxRetries:5})
    assert.equal(code,0)
  }
}
// Exercise the personal presentation with a fixture-only server and synthetic files.
async function coldStart(browser,url){
  const ctx=await browser.newContext({reducedMotion:'reduce'})
  const page=await ctx.newPage()
  const get=async route=>(await ctx.request.get(url+route)).json()
  const session=await get('session')
  assert.equal(session.scope,'fixture')
  async function post(route,data){
    const response=await ctx.request.post(url+route,{data,headers:{Origin:new URL(url).origin,'X-LA-Session-Token':session.session_token}})
    assert.equal(response.status(),200,route)
  }
  try{
    const items=[...(await get('catalog')).map(e=>({kind:'entry',id:e.entry_id})),...(await get('photos')).map(p=>({kind:'photo',id:p.photo_id}))]
    await post('trash/move-batch',{items})
    await page.route(url+'session',route=>route.fulfill({json:{...session,scope:'personal',label:null}}))
    // Presentation reports personal, while the real fixture write validator requires its label.
    for(const endpoint of ['imports','curation'])await page.route(url+endpoint,route=>{
      if(route.request().method()!=='POST')return route.continue()
      const body=route.request().postDataJSON()
      body.payload.label='虚构测试资料'
      return route.continue({postData:JSON.stringify(body)})
    })
    const button=name=>page.getByRole('button',{name,exact:true})
    await page.route(url+'entry-count',route=>route.fulfill({status:503,json:{}}),{times:1})
    await page.goto(url)
    const retry=button('读取失败，重试')
    await retry.waitFor()
    assert.ok(await retry.evaluate(el=>{
      const stage=el.closest('.stage').getBoundingClientRect(),box=el.getBoundingClientRect()
      return Math.abs((box.left+box.right-stage.left-stage.right)/2)<2 &&
        Math.abs((box.top+box.bottom-stage.top-stage.bottom)/2)<2
    }))
    await retry.click();await page.getByRole('heading',{name:'静候第一篇'}).waitFor()
    await button('查阅').click()
    await button('收下第一篇日记').click()
    await page.getByRole('heading',{name:'收一篇日记'}).waitFor()
    await button('按篇整理').click();await button('收下第一篇日记').click()
    await button('Life Archive').click();await button('导入照片').click()
    const pixels=await page.evaluate(()=>document.createElement('canvas').toDataURL().split(',')[1])
    await page.locator('input[type=file]').setInputFiles({name:'fixture.png',mimeType:'image/png',buffer:Buffer.from(pixels,'base64')})
    const [refresh]=await Promise.all([page.waitForResponse(url+'discovery'),button('确认导入').click()])
    assert.equal(refresh.status(),200,'post-import discovery')
    await page.locator('.import-dialog').waitFor({state:'hidden'})
    await page.locator('.singles-wall').waitFor()
    await page.locator('.singles-wall .gallery-print button').first().click()
    await page.locator('.mounted-photo').waitFor()
    await page.goBack();await page.locator('.singles-wall .gallery-print').first().waitFor()
    assert.equal(await page.locator('.import-dialog[open]').count(),0)
    await button('Life Archive').click()
    await button('收下第一篇日记 →').click()
    await page.getByLabel('原题（可选）',{exact:true}).fill('虚构测试资料')
    await page.getByLabel('篇目日期',{exact:true}).fill('2026-11-29')
    await page.getByLabel('原文',{exact:true}).fill('虚构测试资料')
    await button('收下日记').click()
    await page.locator('.quote-invitation').waitFor()
    await button('Life Archive').click();await button('去挑选第一句 →').waitFor()
    // Also exercise the branch with a manuscript and an empty discovery pool.
    const emptyPool=url+'discovery'
    await page.route(emptyPool,route=>route.fulfill({json:[]}))
    await page.reload();await page.getByRole('heading',{name:'静候第一句'}).waitFor()
    await page.getByText('已收纳 1 篇手稿，等你亲手摘下一句。').waitFor()
    await page.unroute(emptyPool);await page.reload()
    await button('去挑选第一句 →').click()
    await button('选择篇目').click()
    await page.getByRole('option',{name:/虚构测试资料/}).click()
    await page.locator('[data-para-body]').first().evaluate(el=>{
      const r=document.createRange();r.selectNodeContents(el);getSelection().removeAllRanges();getSelection().addRange(r)
    })
    await button('确认摘句').click();await page.locator('.collected-list').waitFor()
    await button('Life Archive').click();assert.equal(await page.locator('.first-quote-guide').count(),0)
    await checkCover(page,'first quote in personal presentation')
  }finally{
    await post('fixture/reset',{confirm:'reset-fixture'})
    assert.equal((await get('catalog')).length,8);assert.equal((await get('photos')).length,9)
    await ctx.close()
  }
  console.log('fixture cold start: empty, photo, first entry, first quote PASS; reset=8/9')
}
const parts = ['.quotation','.clue-date','.date-ink','.stage-action','#stage-open','#stage-clue']
async function checkCover(page, phase, layers) {
  // Allow both the return page turn and the independently timed ink reveal to finish.
  await page.waitForFunction(() => document.querySelector('.page-stage .quote-spread') &&
    !document.querySelector('.paper-transition,dialog[open]'))
  await page.waitForTimeout(440)
  const state = await page.evaluate(selectors => selectors.map(selector => {
    const el = document.querySelector(selector), r = el.getBoundingClientRect()
    let opacity = 1
    const tracks = []
    for (let p = el; p; p = p.parentElement) {
      opacity *= Number(getComputedStyle(p).opacity)
      tracks.push(...p.getAnimations().map(a => a.playState))
    }
    const css = getComputedStyle(el)
    return {selector,opacity,visibility:css.visibility,tracks,
      box:[r.x,r.y,r.right,r.bottom],inView:r.width>0 && r.height>0 && r.left>=0 &&
        r.top>=0 && r.right<=innerWidth+1 && r.bottom<=innerHeight+1}
  }),parts)
  const screenshot = await page.screenshot({scale:'css'})
  const counts = await page.evaluate(async ({boxes, image}) => {
    const bitmap=await createImageBitmap(new Blob([Uint8Array.from(atob(image),c=>c.charCodeAt(0))],{type:'image/png'}))
    const canvas=new OffscreenCanvas(bitmap.width,bitmap.height), ctx=canvas.getContext('2d')
    ctx.drawImage(bitmap,0,0)
    return boxes.map(box=>{
      const [l,t,r,b]=box.map(Math.round)
      const {data}=ctx.getImageData(l,t,Math.max(1,r-l),Math.max(1,b-t))
      let ink=0
      for(let i=0;i<data.length;i+=4)if(Math.max(data[i],data[i+1],data[i+2])<190)ink++
      return ink
    })
  },{boxes:state.map(s=>s.box), image:screenshot.toString('base64')})
  state.forEach((s,i)=>{s.painted=counts[i]})
  if(state.some(s => !s.inView || s.opacity!==1 || s.visibility!=='visible' || s.tracks.length || s.painted<5)) {
    const ancestry=await page.locator('.quotation').evaluate(el=>{
      const nodes=[]
      for(let n=el;n;n=n.parentElement){
        const s=getComputedStyle(n)
        nodes.push([n.className,n.getAttribute('style'),s.visibility,s.opacity,n.hasAttribute('inert')])
      }
      return nodes
    })
    const anim = await page.locator('.cover-stage').evaluate(el=>el.getAnimations({subtree:true}).map(a=>
      [a.effect?.target?.className?.toString(),a.playState]))
    throw Error(phase+' '+JSON.stringify({state,ancestry,anim,layers:layers?.()}))
  }
}

function entryWithReply(page) {
  // Catalog entries and independent replies load separately. F001 has a linked reply.
  return page.locator('.work-row').filter({has:page.locator('small').filter({hasText:/· F001$/})})
    .getByRole('button')
}

async function coverReturns(page) {
  const button = name => page.getByRole('button',{name,exact:true})
  const slot = page.locator('.stage-slot[data-scope]') // Session metadata arrives after the initial render.
  assert.equal(await slot.getAttribute('data-scope'),'fixture')
  const session = await page.context().newCDPSession(page)
  let layers = []
  session.on('LayerTree.layerTreeDidChange', e => {layers = e.layers || []})
  await session.send('LayerTree.enable')
  const check = phase => checkCover(page,phase,()=>layers.map(l=>[l.backendNodeId,l.drawsContent,l.paintCount]))
  async function seekQuote() {
    for(let i=0;i<5;i++){
      // AnimatePresence briefly keeps the outgoing quote mounted on a switch to a photo.
      await page.waitForTimeout(430)
      if(await page.locator('.quote-spread').count())return
      const id=await page.locator('.stage-spread').getAttribute('data-clue-id')
      await button('下一条').click()
      await page.waitForFunction(id=>{
        const next=document.querySelector('.stage-spread')
        return next && next.dataset.clueId!==id
      },id)
    }
    throw Error('fixture quote unavailable')
  }
  async function interruptWithSettings(){
    // Find two consecutive quotes in the actual encounter history.
    let previous
    for(let i=0;i<80;i++){
      const spread=page.locator('.stage-spread')
      const id=await spread.getAttribute('data-clue-id')
      const quote=await spread.evaluate(el=>el.classList.contains('quote-spread'))
      if(previous && quote)break
      previous=quote
      await button('下一条').click()
      await page.waitForFunction(id=>{
        const el=document.querySelector('.stage-spread')
        return el && el.dataset.clueId!==id
      },id)
      assert.ok(i<79,'two consecutive fixture quotes')
    }
    const tracks=await page.evaluate(async()=>{
      document.querySelector('[aria-label="上一条"]').click()
      await new Promise(requestAnimationFrame)
      document.querySelector('#settings').click()
      await new Promise(requestAnimationFrame)
      return document.querySelector('.cover-copy').getAnimations({subtree:true})
        .map(a=>[a.effect.target.className,a.effect.getTiming().fill,getComputedStyle(a.effect.target).opacity])
    })
    assert.deepEqual(tracks,[],'quote tracks running behind the modal')
    await button('关闭设置').click()
    await check('dialog interrupted a quote turn')
  }
  try {
    await page.locator('.stage-spread').waitFor()
    await seekQuote()
    for(const scope of ['fixture','personal']){
      // Only change the CSS selector. The service, data and writes remain fixture.
      await slot.evaluate((el,scope)=>{el.dataset.scope=scope},scope)
      for(const route of ['查阅','照片','整理','settings','entry','reply','rapid']){
        if(route==='settings'){
          await button('阅读设置').click()
          await button('关闭设置').click()
        }else if(route==='entry'){
          await page.locator('#stage-open').click()
          await page.locator('#reader').waitFor()
          await button('Life Archive').click()
        }else if(route==='reply'){
          await button('查阅').click()
          await entryWithReply(page).click()
          await page.locator('#reply-spine').click()
          await page.locator('#reply').waitFor()
          await button('Life Archive').click()
        }else if(route==='rapid'){
          await button('下一条').click()
          await button('整理').click()
          for(let i=0;i<5;i++){
            await button('Life Archive').dispatchEvent('click')
            await button('查阅').dispatchEvent('click')
          }
          await button('Life Archive').click()
          await seekQuote()
        }else{
          await button(route).click()
          await slot.waitFor({state:'hidden'})
          await button('Life Archive').click()
        }
        await check(scope+'/'+route)
      }
      // Vary when the page is hidden relative to the FLIP/ink swap, including
      // the delayed hidden state of the old stage and the dialog top layer.
      for(const ms of [0,40,108,149,151,221,380]){
        await button('下一条').dispatchEvent('click')
        if(ms)await page.waitForTimeout(ms)
        await button('整理').dispatchEvent('click')
        await slot.waitFor({state:'hidden'})
        await button('阅读设置').click()
        await button('关闭设置').click()
        await button('Life Archive').click()
        await seekQuote()
        await check(scope+'/interrupt-'+ms)
      }
    }
    await interruptWithSettings()
    await button('整理').click()
    await button('按篇整理').click()
    await button('选择篇目').click()
    await page.getByRole('option').last().click()
    const body=page.locator('[data-para-body]').first()
    await body.waitFor()
    await body.evaluate(el=>{
      const range=document.createRange()
      range.selectNodeContents(el)
      const selection=getSelection()
      selection.removeAllRanges()
      selection.addRange(range)
    })
    const saved=page.waitForResponse(r=>r.url().endsWith('/curation') && r.request().method()==='POST')
    await button('确认摘句').click()
    const response=await saved
    assert.equal(response.status(),200)
    const {id}=await response.json()
    await button('Life Archive').click()
    await page.locator('.quote-spread[data-clue-id="'+id+'"]').waitFor()
    await check('saved quote after pool refresh')
    await button('阅读设置').click()
    await button('重置虚构演练集').click()
    await button('确认重置').click()
    await page.locator('dialog[open]').waitFor({state:'hidden'})
    console.log('cover returns: 30 route/scope/timing cases, 6 layout and raster checks per case PASS')
  }finally{
    await slot.evaluate(el=>{el.dataset.scope='fixture'})
    await session.detach()
  }
}

module.exports={withFixture,entryWithReply}
if(require.main===module)withFixture(async(browser,url,probe)=>{
  const page=await browser.newPage()
  try {
    await page.goto(url)
    await coverReturns(page)
  } finally {await page.close()}
  await coldStart(browser,url)
  for(const [width,height,reduced] of [[1440,900,false],[900,700,false],[390,844,false],[900,700,true]])
    await exercise(browser,url,{width,height},reduced,probe)
}).catch(e=>{console.error(e.stack);process.exitCode=1})
