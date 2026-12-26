// Disposable 虚构测试资料 only. Run from the repository root after both builds.
const assert=require('node:assert/strict')
const {pathToFileURL}=require('node:url')
const {execFileSync}=require('node:child_process')
const {python,artifact}=require('./runtime.cjs')
const {withFixture}=require('./v11-fixture.cjs')
const phrase='纸钟', middle='🌿  '+phrase+phrase+'😀e\u0301————————回声'
const title='虚构测试资料 · 直摘', cover='虚构测试资料 · 封面原句'
const key='la.portable.1.b7ad62f539912dd6.'
const select=async(page,selector,a,b)=>page.locator(selector).evaluate((p,[a,b])=>{
  function point(i){
    const walk=document.createTreeWalker(p,NodeFilter.SHOW_TEXT)
    let n=Array.from(p.textContent).slice(0,i).join('').length
    for(let t=walk.nextNode();t;t=walk.nextNode()){
      if(n<=t.length)return [t,n]
      n-=t.length
    }
    throw Error('endpoint')
  }
  p.scrollIntoView({block:'center'})
  getSelection().setBaseAndExtent(...point(a),...point(b))
},[a,b])
const button=(page,name)=>page.getByRole('button',{name,exact:true})
const pick='#F009-P15'
const saved='这句话已留下', action='留下这句话'
async function exercise(browser,url,portable){
  const ctx=await browser.newContext({viewport:{width:900,height:600},timezoneId:'America/Los_Angeles',reducedMotion:'reduce',offline:portable})
  const errors=[],external=[]
  let reads=0,writes=0
  ctx.on('page',p=>p.on('pageerror',e=>errors.push(e.message)))
  await ctx.route('**/*',route=>{
    const req=route.request(),u=req.url()
    if(!u.startsWith(url)&&!u.startsWith('data:')&&!u.startsWith('blob:')){external.push(new URL(u).origin);return route.abort()}
    if(u.endsWith('/entries/F009'))reads++
    if(req.method()==='POST'&&u.endsWith('/curation'))writes++
    return route.continue()
  })
  ctx.setDefaultTimeout(5500)
  const page=await ctx.newPage()
  const btn=name=>button(page,name)
  const stage=page.locator('.page-stage .stage-spread')
  const clue=()=>stage.getAttribute('data-clue-id')
  const state=()=>page.evaluate(k=>JSON.parse(localStorage.getItem(k+location.pathname)),key)
  const quotes=async()=> (portable?(await state()).quotes:await page.evaluate(async()=> (await fetch('discovery')).json()))
    .filter(q=>q.entry_id==='F009')
  const reset=async()=>{
    await btn('阅读设置').click()
    await btn('重置虚构演练集').click()
    await btn('确认重置').click()
    await page.locator('.settings-panel[open]').waitFor({state:'hidden'})
    await stage.waitFor()
    const counts=portable?[(await state()).entries.length,(await state()).photos.length]:
      await page.evaluate(()=>Promise.all(['catalog','photos'].map(async r=>(await (await fetch(r)).json()).length)))
    assert.deepEqual(counts,[8,9])
  }
  const frames=()=>page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done(true)))))
  const silent=async()=>{
    await frames()
    assert.equal(await page.locator('.reader-quote,dialog[open],.notice').count(),0)
    assert.ok(await page.evaluate(()=>!getSelection().isCollapsed))
  }
  try{
    await page.goto(url)
    await stage.waitFor()
    if(portable)assert.equal(await page.locator('#portable-seed').getAttribute('data-version'),'b7ad62f539912dd6')
    await btn('整理').click()
    await btn('收日记').click()
    await page.getByLabel('原题（可选）',{exact:true}).fill(title)
    await page.getByLabel('篇目日期',{exact:true}).fill('2030-01-01')
    const lines=Array(30).fill('虚构测试资料 · 长页留白')
    lines[0]=cover;lines[14]=middle
    await page.getByLabel('原文',{exact:true}).fill(lines.join('\n'))
    await btn('收下日记').click()
    await select(page,'[data-para-body="F009-P1"]',0,cover.length)
    await btn('确认摘句').click()
    await btn('Life Archive').click()
    const A=page.locator('.page-stage #stage-clue').filter({hasText:cover})
    await A.waitFor()
    const id=await clue()
    await btn('下一条').click()
    await page.waitForFunction(id=>document.querySelector('.stage-spread')?.dataset.clueId!==id,id)
    const forward=await clue()
    await btn('上一条').click()
    await A.click()
    await page.locator(pick+' .prose-rule').waitFor()
    assert.equal(await page.locator('.quotation').first().evaluate(el=>getComputedStyle(el).userSelect),'none')
    const point=await page.locator(pick).evaluate(p=>{
      p.scrollIntoView({block:'center'})
      const r=new Range()
      r.selectNodeContents(p.firstChild)
      const b=r.getBoundingClientRect()
      return [b.left+1,b.top+b.height/2,b.right-1]
    })
    await page.mouse.move(point[0],point[1])
    await page.mouse.down()
    await page.mouse.move(point[2],point[1],{steps:8})
    await silent()
    await page.mouse.up()
    await btn(action).waitFor()
    await page.mouse.click(point[0],point[1])
    await btn(action).waitFor({state:'detached'})
    await select(page,pick,3,Array.from(middle).length)
    await page.locator(pick).evaluate(p=>p.scrollIntoView({block:'start'}))
    await frames()
    assert.ok(await btn(action).evaluate(el=>{
      const rects=Array.from(getSelection().getRangeAt(0).getClientRects())
      return rects.length>=3 && Math.abs(el.getBoundingClientRect().top-rects.at(-1).bottom-8)<1
    }),'multiline selection clears the final line')
    const dot=page.locator('[data-target="F009-P15"] .spine-dot')
    assert.equal(await dot.evaluate(el=>getComputedStyle(el).transitionDuration),'0s')
    await page.emulateMedia({reducedMotion:'no-preference'})
    assert.ok(await dot.evaluate(el=>getComputedStyle(el).transitionDuration.includes('0.32s')))
    await page.emulateMedia({reducedMotion:'reduce'})
    for(const from of ['#reader h1','#reader .entry-date','#F009-P14']){
      await page.evaluate(([from,to])=>getSelection().setBaseAndExtent(document.querySelector(from).firstChild,0,document.querySelector(to).firstChild,2),[from,pick])
      await silent()
    }
    await select(page,pick,1,3);await silent()
    const end=Array.from(middle).length
    await select(page,pick,end,7)
    await btn(action).waitFor()
    assert.ok(await btn(action).evaluate(el=>{
      const b=el.getBoundingClientRect()
      return b.x>=0&&b.y>=0&&b.right<=innerWidth&&b.bottom<=innerHeight
    }))
    for(const ctrlKey of [true,false])assert.ok(await page.evaluate(ctrlKey=>document.dispatchEvent(
      new KeyboardEvent('keydown',{key:'c',ctrlKey,metaKey:!ctrlKey,cancelable:true,bubbles:true})),ctrlKey))
    await page.keyboard.press('Escape')
    await btn(action).waitFor({state:'detached'})
    assert.ok(await page.evaluate(()=>getSelection().isCollapsed&&!!document.querySelector('.page-entry')))
    await page.keyboard.press('Escape')
    await A.waitFor()
    const focus=()=>A.evaluate(el=>[document.querySelector('.studio').dataset.input,
      document.activeElement===el,getComputedStyle(el).outlineStyle!=='none'])
    assert.deepEqual(await focus(),['pointer',true,false])
    await page.keyboard.press('Enter')
    await page.locator(pick).waitFor()
    await page.keyboard.press('Escape')
    await A.waitFor()
    assert.deepEqual(await focus(),['keyboard',true,true])
    if(!portable){
      // Leave a curation target behind by failing just its pool refresh.
      await A.waitFor()
      await btn('整理').click();await btn('按篇整理').click();await btn('选择篇目').click()
      await page.getByRole('option',{name:/直摘/}).click()
      await select(page,'[data-para-body="F009-P3"]',0,4)
      await page.route(url+'discovery',r=>r.fulfill({status:200,body:'invalid fixture response'}),{times:1})
      await btn('确认摘句').click()
      await page.locator('.notice').filter({hasText:'工作区暂时无法读取'}).waitFor()
      await btn('Life Archive').click()
    }
    await A.click()
    await select(page,pick,end,7)
    await btn(action).waitFor()
    const before=await page.locator('#reader').evaluate(el=>el.scrollTop),requests=reads
    assert.equal(await btn(action).evaluate(el=>getComputedStyle(el).fontSize),'12px')
    assert.ok(before>0)
    await page.keyboard.press('Tab')
    assert.ok(await btn(action).evaluate(el=>el===document.activeElement))
    await page.keyboard.press('Enter')
    await page.locator('.mini-spine [data-target="F009-P15"][data-kind="摘句"]').waitFor()
    await page.locator('.save-toast').filter({hasText:saved}).waitFor()
    await frames()
    assert.equal(await page.locator('#reader').evaluate(el=>el.scrollTop),before)
    assert.equal(reads,requests)
    assert.equal(await page.locator('#reader mark').count(),0)
    await select(page,pick,7,end)
    assert.ok(await btn(saved).isDisabled())
    const stale=await ctx.newPage()
    await stale.goto(url)
    await button(stale,'查阅').click()
    await button(stale,title).click()
    await select(stale,pick,3,5)
    await button(stale,action).waitFor()
    for(const i of [3,5]){
      await select(page,pick,i,i+2)
      await btn(action).click()
      await btn(action).waitFor({state:'detached'})
    }
    await button(stale,action).click()
    await button(stale,action).waitFor({state:'detached'})
    await stale.close()
    const rows=await quotes()
    assert.deepEqual(rows.filter(q=>q.para_id==='F009-P15').sort((a,b)=>a.char_start-b.char_start)
      .map(q=>[q.char_start,q.char_end,q.quote_text]),[[3,5,phrase],[5,7,phrase],[7,end,Array.from(middle).slice(7).join('')]])
    for(const q of rows)assert.match(q.created_at,/T\d\d:\d\d:\d\d(\.\d+)?(Z|\+00:00)$/)
    await page.keyboard.press('Escape')
    await A.waitFor()
    await btn('下一条').click()
    await page.locator('.stage-spread[data-clue-id="'+forward+'"]').waitFor()
    await btn('上一条').click()
    await A.waitFor()
    if(portable){
      const s=await state(),q=s.quotes.filter(q=>q.entry_id==='F009')
      delete q[0].created_at
      q[1].created_at='2030-02-28T16:00:00Z'
      q[2].created_at='2030-02-28T15:59:59.999999+00:00'
      q[3].created_at='2030-02-30T16:00:00Z'
      await page.evaluate(([k,s])=>localStorage.setItem(k+location.pathname,JSON.stringify(s)),[key,s])
      await page.reload()
      await btn('查阅').click();await btn(title).click()
      await select(page,'#F009-P1',0,cover.length)
      await btn(saved).waitFor()
      await page.keyboard.press('Escape')
      await select(page,'#F009-P2',0,2);await btn(action).click()
      await btn(action).waitFor({state:'detached'})
      assert.ok(!('created_at' in (await quotes())[0]))
      await btn('阅读设置').click();await btn('备份与导出').click()
      const file=page.waitForEvent('download')
      await btn('导出十年可读包（Markdown + 原图）').click()
      const md=execFileSync(python,['-B','-X','utf8','-c',
        'import sys,zipfile;z=zipfile.ZipFile(sys.argv[1]);sys.stdout.buffer.write(z.read(next(n for n in z.namelist() if n.endswith("/quotes.md"))))',
        await (await file).path()],{encoding:'utf8'})
      assert.ok(md.includes('第 1 段\n\n'+cover))
      assert.ok(md.includes('第 15 段 · 摘于 2030-03-01\n\n😀'))
      assert.ok(md.includes('第 15 段 · 摘于 2030-02-28\n\n纸钟'))
      assert.ok(md.includes('第 15 段\n\n纸钟'))
      await btn('关闭设置').click()
    }
    await reset()
    for(const photo of [true,false]){
      if(portable){
        const s=await state()
        s.quotes=[]
        if(photo)s.entry_ai_links.push({entry_id:'F001',link_status:'confirmed_none',note:'虚构测试资料'})
        if(!photo){s.photos=[];s.entry_photo_links=[];s.photo_set_items=[]}
        await page.evaluate(([k,s])=>localStorage.setItem(k+location.pathname,JSON.stringify(s)),[key,s])
      }else{
        if(photo)await page.route(url+'entries/F001',async route=>{
          const entry=await (await route.fetch()).json()
          entry.links.push({link_status:'confirmed_none',note:'虚构测试资料'})
          await route.fulfill({json:entry})
        })
        const old=await page.evaluate(async()=> (await fetch('discovery')).json())
        const hide=new Set(old.map(i=>i.quote_id))
        await page.route(url+'discovery',async route=>{
          const items=await (await route.fetch()).json()
          await route.fulfill({json:items.filter(i=>i.kind==='photo'?photo:!hide.has(i.quote_id))})
        })
      }
      await page.reload()
      if(!photo)await page.getByText(/暂无可偶遇/).waitFor()
      const original=photo?await clue():null
      await btn('查阅').click();await btn('候船室的纸钟').click()
      if(photo){
        await btn('来源说明').click()
        await page.locator('.source-detail p').waitFor()
        for(const edge of ['.entry-hero','.source-detail p']){
          await page.evaluate(selector=>getSelection().setBaseAndExtent(document.querySelector('#F001-P1').firstChild,3,
            document.querySelector(selector),0),edge)
          await silent()
        }
        if(!portable)await page.unroute(url+'entries/F001')
      }
      await select(page,'#F001-P1',2,5)
      await btn(action).click()
      await btn(action).waitFor({state:'detached'})
      await page.locator('[data-target="F001-P1"][data-kind="摘句"]').waitFor()
      await btn('Life Archive').click()
      if(photo)assert.equal(await clue(),original)
      else await page.locator('.quote-spread #stage-clue').filter({hasText:'门口那'}).waitFor()
      if(!portable)await page.unroute(url+'discovery')
      await reset()
    }
    if(!portable){
      const session=await (await ctx.request.get(url+'session')).json(),before=writes
      await page.route(url+'session',r=>r.fulfill({json:{...session,writable:false}}))
      await page.reload()
      await btn('查阅').click();await btn('候船室的纸钟').click()
      await select(page,'#F001-P1',2,5);await silent()
      await page.keyboard.press('Escape')
      await page.locator('.page-lookup').waitFor()
      assert.equal(writes,before)
    }
    assert.deepEqual(errors,[]);assert.deepEqual(external,[])
    console.log(portable?'portable':'HTTP','reader, Unicode, Esc, scrollDelta=0, stale writer, trail, photo/empty PASS reset=8/9 errors=0 external=0')
  }finally{await ctx.close()}
}
withFixture(async(browser,url)=>{
  await exercise(browser,url,false)
  await exercise(browser,pathToFileURL(artifact).href,true)
}).catch(e=>{console.error(e);process.exitCode=1})
