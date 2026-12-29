// Production bundles, isolated 虚构测试资料 only. Run after both offline builds.
const assert=require('node:assert/strict')
const {pathToFileURL}=require('node:url')
const {artifact}=require('./runtime.cjs')
const {withFixture}=require('./v11-fixture.cjs')
const btn=(p,name)=>p.getByRole('button',{name,exact:true})
const issues=[]
const sheet='.nearby-paper[open]'
const row='.nearby-row'
const reader='#reader:not([data-leaving])'
const show=async p=>{await p.locator(reader+' .nearby-open').click();await p.locator(sheet).waitFor()}
const hide=async p=>{
  await p.locator(sheet).waitFor({state:'hidden'})
  await p.waitForFunction(()=>document.activeElement?.matches('#reader .nearby-open'))
}
const at=async(p,title)=>p.locator(reader+' h1').filter({hasText:title}).waitFor()
const position=p=>p.locator(reader).evaluate(el=>el.scrollTop)
const state=p=>p.evaluate(()=>history.state)
const back=p=>p.keyboard.press('Alt+ArrowLeft')
const ruler=p=>p.getByRole('group',{name:'时间范围',exact:true})
async function selectedRadius(p,radius){
  for(const days of [7,30]){
    const button=btn(ruler(p),'前后 '+days+' 天')
    assert.equal(await button.getAttribute('aria-pressed'),String(radius===days))
  }
}
async function switchRadius(p,radius){
  const before=await state(p),length=await p.evaluate(()=>history.length)
  await btn(ruler(p),'前后 '+radius+' 天').click()
  await selectedRadius(p,radius)
  assert.equal(await p.locator('.nearby-list').evaluate(el=>el.scrollTop),0)
  assert.deepEqual(await state(p),before)
  assert.equal(await p.evaluate(()=>history.length),length)
}
const expand=p=>switchRadius(p,30)
async function emptyRanges(p){
  const empty=p.locator(sheet+' .nearby-empty')
  await empty.waitFor()
  await selectedRadius(p,7)
  for(const radius of [7,30,7]){
    if(await btn(ruler(p),'前后 '+radius+' 天').getAttribute('aria-pressed')!=='true')await switchRadius(p,radius)
    await selectedRadius(p,radius)
    assert.equal(await empty.innerText(),radius===7?'这几天，没有找到其他注明具体日期的记录。':
      '前后 30 天内，没有找到其他注明具体日期的记录。')
    assert.equal(await empty.locator('button').count(),0)
    assert.equal(await btn(p,'放宽到前后 30 天看看').count(),0)
    assert.deepEqual(await rows(p),[])
    await cardLayout(p)
  }
}
async function cardLayout(p){
  const result=await p.locator(sheet).evaluate(el=>{
    const rect=el.getBoundingClientRect(),list=el.querySelector('.nearby-list')
    const rem=parseFloat(getComputedStyle(document.documentElement).fontSize)
    const nodes=[el,...el.querySelectorAll('*')]
    const dark=getComputedStyle(el).colorScheme==='dark'
    return {
      centered:Math.abs(rect.left+rect.right-innerWidth)<1 && Math.abs(rect.top+rect.bottom-innerHeight)<1,
      width:Math.abs(rect.width-Math.min(innerWidth*.92,35*rem))<1,
      noHandle:getComputedStyle(el,'::before').content==='none',
      fits:el.scrollHeight<=el.clientHeight+1 && rect.top>3 && rect.bottom<innerHeight,
      capped:rect.height<=Math.min(620,innerHeight*.74)+1,
      contained:getComputedStyle(list).overscrollBehaviorY==='contain',
      overflow:nodes.filter(n=>n.clientWidth && n.scrollWidth>n.clientWidth+1).map(n=>n.className),
      leaks:dark?nodes.filter(n=>{
        const [r,g,b,a=1]=getComputedStyle(n).backgroundColor.match(/[\d.]+/g)?.map(Number)??[]
        return a>.7 && Math.min(r,g,b)>175
      }).map(n=>n.className):[]
    }
  })
  assert.deepEqual(result,{centered:true,width:true,noHandle:true,fits:true,capped:true,contained:true,overflow:[],leaks:[]})
}
const pick=(p,id)=>p.locator(sheet+' [data-entry="'+id+'"]')
const rows=async p=>p.locator(sheet+' '+row).evaluateAll(list=>list.map(el=>[el.dataset.entry,el.querySelector('.nearby-distance').textContent,el.querySelector('.nearby-title').textContent]))
async function lookup(p,id){
  if(!await p.locator('.page-lookup').count())await btn(p,'查阅').click()
  await p.locator('.work-row').filter({has:p.locator('small').filter({hasText:new RegExp(' · '+id+'$')})}).first().locator('button').first().click()
  await p.locator(reader+' h1').waitFor()
}
async function end(p,offset=0){
  return p.locator(reader).evaluate(async(el,d)=>{
    // Reader updates the progress transform and reading mark on scroll.
    const before=el.scrollTop
    el.scrollTop=el.scrollHeight-el.clientHeight-d
    if(el.scrollTop!==before)await new Promise(resolve=>el.addEventListener('scroll',resolve,{once:true}))
    return el.scrollTop
  },offset)
}
async function geometry(p){
  return p.locator(reader).evaluate(el=>{
    const nodes=[...el.querySelectorAll('.mini-spine,.mini-spine button,.spine-dot')]
    window.spine??=nodes
    return [el.scrollHeight,el.scrollTop,el.querySelector('.progress').style.transform,
      nodes.map((n,i)=>[n===window.spine[i],...['x','y','height','width'].map(k=>n.getBoundingClientRect()[k])])]
  })
}
async function select(p,selector){
  await p.locator(selector).evaluate(el=>{
    const s=getSelection()
    s.removeAllRanges()
    s.setBaseAndExtent(el.firstChild,0,el.firstChild,5)
  })
}
async function openPage(browser,url,memory=false,reduced=true){
  const p=await browser.newPage({viewport:{width:980,height:640},hasTouch:true,reducedMotion:reduced?'reduce':'no-preference'})
  p.setDefaultTimeout(5000)
  p.on('pageerror',e=>issues.push(e.message))
  p.on('request',request=>{
    const target=request.url()
    if(!target.startsWith(url) && !/^(data|blob):/.test(target))issues.push(new URL(target).protocol)
  })
  if(memory)await p.addInitScript(()=>{
    for(const k of ['pushState','replaceState'])History.prototype[k]=()=>{throw new DOMException('disabled','SecurityError')}
  })
  await p.goto(url)
  await p.locator('.fixture-label').waitFor()
  return p
}
async function fixture(p,memory,dark){
  if(dark){await btn(p,'阅读设置').click();await btn(p,'暗纸').click();await btn(p,'关闭设置').click()}
  await lookup(p,'F003')
  await p.locator('.mini-spine button').first().waitFor()
  await end(p)
  const before=await geometry(p),start=await state(p),length=await p.evaluate(()=>history.length)
  assert.ok(before[3].length>3)
  await select(p,reader+' .prose p:last-child')
  await p.locator('.reader-quote').waitFor()
  await p.keyboard.press('f')
  await p.locator('#reader[data-quiet]').waitFor()
  await p.locator('.nearby-open').evaluate(el=>el.click())
  await pick(p,'F004').waitFor()
  await cardLayout(p);await selectedRadius(p,7)
  assert.equal(await p.locator(sheet+' h2').innerText(),'那几天')
  assert.equal(await p.locator('.nearby-anchor').innerText(),'2026 · 09 · 23')
  assert.equal(await pick(p,'F005').locator('.nearby-date').innerText(),'09 · 25')
  assert.equal(await p.locator(sheet+' footer').innerText(),'转到查阅')
  assert.deepEqual(await rows(p),[['F004','同一天','侧门听雨'],['F005','2 天后','给浮标选色'],
    ['F006','3 天后','空船架'],['F007','5 天后','桥的第六节'],['F008','7 天后','沿河布景清点册']])
  assert.equal(await p.locator('#reader dialog,.nearby-paper [data-para],.reader-quote,[data-quiet]').count(),0)
  assert.equal(await p.locator(sheet).evaluate(el=>getComputedStyle(el).colorScheme),dark?'dark':'light')
  assert.deepEqual(await geometry(p),before)
  await expand(p);await switchRadius(p,7);await expand(p)
  assert.deepEqual(await geometry(p),before)
  await p.keyboard.press('Tab')
  assert.ok(await p.evaluate(()=>!!document.activeElement.closest('dialog')))
  await p.keyboard.press('f')
  await p.mouse.move(10,150);await p.mouse.wheel(0,-900)
  const cdp=await p.context().newCDPSession(p)
  for(const [type,y] of [['touchStart',160],['touchMove',480],['touchEnd',0]])
    await cdp.send('Input.dispatchTouchEvent',{type,touchPoints:y?[{x:12,y}]:[]})
  await cdp.detach()
  await pick(p,'F004').locator('.nearby-title').evaluate(el=>getSelection().selectAllChildren(el))
  if(!memory)await p.waitForTimeout(7200)
  assert.equal(await p.locator('[data-quiet],.reader-quote').count(),0)
  assert.deepEqual(await geometry(p),before)
  await p.keyboard.press('Escape');await hide(p)
  for(const close of [()=>btn(p,'关闭时间探索').click(),()=>p.mouse.click(3,3),()=>back(p),
    ()=>p.evaluate(()=>dispatchEvent(new MouseEvent('mouseup',{button:3,bubbles:true,cancelable:true}))),
    ...(memory?[()=>p.evaluate(()=>dispatchEvent(new KeyboardEvent('keydown',{key:'BrowserBack',cancelable:true})))]:[()=>p.goBack()])]){
    await show(p);await close();await hide(p)
    assert.deepEqual(await geometry(p),before)
    assert.deepEqual(await state(p),start)
  }
  assert.equal(await p.evaluate(()=>history.length),length)
  await show(p);await pick(p,'F004').click();await at(p,'侧门听雨')
  await back(p);await pick(p,'F004').waitFor()
  await p.waitForFunction(()=>document.activeElement.dataset.entry==='F004')
  await back(p);await hide(p);await back(p);await p.locator('.page-lookup').waitFor()
  await lookup(p,'F001');await show(p)
  // B3 adds a same-day independent photo. EMPTY below still tests both empty ranges.
  await p.locator(sheet+' [data-photo="FP07"]').waitFor()
  assert.equal(await p.locator(sheet+' [data-entry]').count(),0)
  await cardLayout(p)
  await back(p);await hide(p)
  console.log('B2-01/02a/06/07/12 modal, back, position, identity PASS',memory?'memory':'native',dark?'dark':'light')
}

// Supply the same legacy and malformed rows to both adapters, bypassing intake validation.
function cases(){
  const make=(entry_id,entry_date,date_precision='exact',title_raw=entry_id)=>({
    entry_id,entry_date,date_precision,title_raw,written_time_raw:'2036-09-23',created_at:'2036-09-23',backfill_note:'虚构测试资料'
  })
  return [make('ANCH','2036-09-23（说明）'),make('ANON1','2036-09-23','exact',''),make('ANON2','2036-09-23','exact',''),
    make('EMPTY','1188-01-01'),make('MONTH','2036-09','month'),make('M2','2036-09','month'),make('M3','2036-10','month'),
    make('YEAR','2036','year'),make('Y2','2036','year'),make('NONE','','unknown'),make('BAD','2036-09-31'),
    make('WRONG','2036-09-23','month'),make('LEAP','2000-02-29'),make('NEXT','2000-03-01'),make('BAD1','1900-02-29'),
    make('BAD2','2026-02-29'),make('OLD','0099-12-31'),make('OLD2','0100-01-01'),make('FIRST','0001-01-01'),
    make('FIRST2','0001-01-02'),make('DEC','2026-12-29'),make('JAN','2027-01-03'),
    ...['08-23','08-24','09-15','09-16','09-30','10-01','10-23','10-24'].map((d,i)=>make('E'+i,'2036-'+d))]
}
async function calendar(p,url){
  const entries=cases()
  if(url.startsWith('file:')){
    await p.locator('#portable-seed').evaluate((el,entries)=>{
      const seed=JSON.parse(el.textContent)
      Object.assign(seed,{entries,bin:[],sequences:{},receipts:{},quotes:[],photos:[],photo_sets:[],photo_set_items:[],entry_photo_links:[],entry_ai_links:[]})
      localStorage.setItem('la.portable.1.'+el.dataset.version+'.'+location.pathname,JSON.stringify(seed))
    },entries)
    await p.reload()
  }else{
    await p.route(url+'catalog',r=>r.fulfill({json:entries}))
    await p.route(url+'entries/*',r=>r.fulfill({json:{...entries.find(e=>r.request().url().endsWith('/'+e.entry_id)),paragraphs:[],photos:[],links:[]}}))
  }
  const exit=async()=>{await back(p);await hide(p);await back(p);await p.locator('.page-lookup').waitFor()}
  await lookup(p,'EMPTY');await show(p)
  await emptyRanges(p)
  await btn(p,'转到查阅').click();await p.locator('.page-lookup').waitFor()
  for(const [id,peer,label] of [['LEAP','NEXT','1 天后'],['OLD','OLD2','1 天后'],['FIRST','FIRST2','1 天后'],['DEC','JAN','5 天后']]){
    await lookup(p,id);await show(p);await pick(p,peer).waitFor()
    assert.deepEqual(await rows(p),[[peer,label,peer]])
    const dates={LEAP:'03 · 01',OLD:'0100 · 01 · 01',FIRST:'01 · 02',DEC:'2027 · 01 · 03'}
    assert.equal(await pick(p,peer).locator('.nearby-date').innerText(),dates[id])
    await exit()
  }
  for(const id of ['BAD1','BAD2','BAD','WRONG','NONE']){
    await lookup(p,id);assert.equal(await p.locator('.nearby-open').count(),0);await back(p);await p.locator('.page-lookup').waitFor()
  }
  for(const [id,label,groups] of [['MONTH','看看这个月',[['E2','E3','ANCH','ANON1','ANON2','E4'],['M2']]],
    ['YEAR','看看这一年',[['E0','E1','E2','E3','ANCH','ANON1','ANON2','E4','E5','E6','E7'],['M2','MONTH','M3'],['Y2']]]]){
    await lookup(p,id);assert.equal(await p.locator('.nearby-open').innerText(),label)
    await show(p);await pick(p,'ANCH').waitFor()
    assert.equal(await ruler(p).count(),0)
    assert.equal(await p.locator(sheet+' h2').innerText(),label.slice(2))
    assert.equal(await pick(p,'ANCH').locator('.nearby-date').innerText(),'2036 · 09 · 23（说明）')
    assert.equal(await pick(p,'M2').locator('.nearby-date').innerText(),'2036 · 09')
    await cardLayout(p)
    assert.deepEqual(await p.locator(sheet+' section').evaluateAll(gs=>gs.map(g=>[...g.querySelectorAll('button')].map(b=>b.dataset.entry))),groups)
    await exit()
  }
  await lookup(p,'ANCH');await show(p);await pick(p,'ANON1').waitFor()
  assert.deepEqual(await rows(p),[['E3','7 天前','E3'],['ANON1','同一天','无题'],['ANON2','同一天','无题'],['E4','7 天后','E4']])
  await expand(p)
  assert.deepEqual((await rows(p)).map(r=>r[1]),['30 天前','8 天前','7 天前','同一天','同一天','7 天后','8 天后','30 天后'])
  assert.equal(await p.locator('.nearby-title.untitled').count(),2)
  await switchRadius(p,7);assert.equal((await rows(p)).length,4)
  await expand(p);assert.equal((await rows(p)).length,8)
  for(const [id,other] of [['ANON1','ANON2'],['ANON2','ANON1']]){
    await pick(p,id).click();await at(p,'无题');await show(p);await pick(p,other).waitFor()
    assert.deepEqual((await rows(p)).filter(r=>r[1]==='同一天').map(r=>r[0]),['ANCH',other])
    await back(p);await hide(p);await back(p);await pick(p,id).waitFor()
  }
  console.log('B2-02b/03/04/05 date matrix PASS',new URL(url).protocol)
}

async function longFixture(p){
  return p.evaluate(async()=>{
    const session=await (await fetch('session')).json()
    if(session.scope!=='fixture')throw Error('fixture required')
    async function save(path,key,payload){
      const response=await fetch(path,{method:'POST',headers:{'Content-Type':'application/json','X-LA-Session-Token':session.session_token},
        body:JSON.stringify({idempotency_key:'nearby-'+key,payload:{...payload,label:'虚构测试资料'}})})
      if(!response.ok)throw Error(key+' '+response.status)
      return (await response.json()).id
    }
    const add=(key,day)=>save('imports',key,{kind:'entry',title_raw:'虚构长篇'+key,entry_date:day,
      paragraphs:Array.from({length:60},(_,i)=>'虚构测试资料 '+key+' 第 '+i+' 段。'+(i===18?'指定检索-'+key:'纸页'))})
    const a=await add('甲','2032-03-01')
    for(let i=0;i<15;i++)await add('邻'+i,'2032-03-05')
    const b=await add('乙','2032-03-21')
    await save('curation','reply',{kind:'response',entry_ids:[b],title_raw:'虚构回应',blocks:[{type:'paragraph',text:'虚构测试资料'}]})
    const quotes=[]
    for(const n of [58,59])quotes.push(await save('curation','clue'+n,{kind:'quote',entry_id:a,para_id:a+'-P'+n,
      char_start:0,char_end:14,status:'user_confirmed'}))
    return {a,b,quotes}
  })
}
const entryId=async p=>(await state(p)).laPage.visitId
async function jump(p,b){
  await show(p);await expand(p)
  const target=pick(p,b)
  await target.scrollIntoViewIfNeeded()
  const pos=await p.locator('.nearby-list').evaluate(el=>el.scrollTop)
  const top=await position(p)
  await switchRadius(p,7);await expand(p)
  await target.scrollIntoViewIfNeeded()
  await target.hover();await p.mouse.wheel(0,800);await p.waitForTimeout(110)
  assert.equal(await position(p),top)
  assert.ok(pos>0)
  const actual=await p.locator('.nearby-list').evaluate(el=>el.scrollTop)
  await target.click();await at(p,'虚构长篇乙')
  return actual
}
async function restored(p,b,top,scroll){
  await p.waitForFunction(b=>document.activeElement.dataset.entry===b,b)
  assert.equal(await position(p),top)
  assert.equal(await p.locator('.nearby-list').evaluate(el=>el.scrollTop),scroll)
  await selectedRadius(p,30)
}
async function journeys(p,url){
  const {a,b,quotes}=await longFixture(p)
  await p.route(url+'discovery',async route=>{
    const all=await (await route.fetch()).json()
    await route.fulfill({json:all.filter(r=>[a,b].includes(r.entry_id))})
  })
  await p.reload()
  const clue=()=>p.locator('.stage-spread').getAttribute('data-clue-id')
  const first=await clue()
  await btn(p,'下一条').click()
  await p.waitForFunction(id=>document.querySelector('.stage-spread')?.dataset.clueId!==id,first)
  await p.waitForTimeout(550)
  const x=await clue()
  assert.ok(quotes.includes(x)&&x!==first)
  await p.locator('#stage-clue').click();await at(p,'虚构长篇甲')
  const a1=await entryId(p)
  assert.ok(a1)
  const top=await end(p,12),scroll=await jump(p,b)
  assert.ok(top>1000)
  const b1=await entryId(p),bt=await end(p)
  await p.locator('#reply-end').click();await p.locator('#reply-block-0').waitFor()
  const reply=(await state(p)).laPage
  assert.equal(reply.parentVisitId,b1);assert.notEqual(reply.visitId,b1)
  await back(p);await p.waitForFunction(()=>document.activeElement.id==='reply-end')
  assert.equal(await position(p),bt);assert.equal(await entryId(p),b1)
  await p.goBack();await restored(p,b,top,scroll);assert.equal(await entryId(p),a1)
  await p.keyboard.press('Escape');await hide(p);await p.goBack()
  await p.locator('[data-paper-turn=return]').waitFor()
  await p.locator('.paper-transition').waitFor({state:'detached'})
  assert.equal(await clue(),x)
  await btn(p,'上一条').click();await p.waitForFunction(id=>document.querySelector('.stage-spread')?.dataset.clueId===id,first)
  await btn(p,'下一条').click();await p.waitForFunction(id=>document.querySelector('.stage-spread')?.dataset.clueId===id,x)
  console.log('B2-08 cover trail, retained turn, reply focus PASS')
  await p.emulateMedia({reducedMotion:'reduce'})
  await p.goForward();await at(p,'虚构长篇甲');assert.equal(await position(p),top)
  // The bottom edge can round differently after the motion preference changes.
  // Compare each return to the position captured on that departure.
  const secondScroll=await jump(p,b)
  await end(p,30);await show(p);await expand(p);await pick(p,a).click();await at(p,'虚构长篇甲')
  const a2=await entryId(p)
  assert.notEqual(a2,a1);assert.equal(await position(p),0)
  await p.locator(reader).evaluate(el=>el.scrollTop=523);await p.waitForTimeout(60)
  await back(p);await pick(p,a).waitFor();await back(p);await hide(p)
  await back(p);await restored(p,b,top,secondScroll)
  await p.goForward();await at(p,'虚构长篇乙');await p.goForward();await at(p,'虚构长篇甲')
  assert.equal(await entryId(p),a2);assert.equal(await position(p),523)
  await p.goBack();await at(p,'虚构长篇乙');await p.goBack();await restored(p,b,top,secondScroll)
  const branchScroll=await p.locator('.nearby-list').evaluate(el=>el.scrollTop)
  await pick(p,b).click();await at(p,'虚构长篇乙')
  const branch=await entryId(p)
  assert.equal(await position(p),0)
  await p.goForward();await p.waitForTimeout(100)
  assert.equal(await entryId(p),branch)
  assert.notEqual(branch,b1)
  await back(p);await restored(p,b,top,branchScroll);await back(p);await hide(p);await back(p);await p.locator('.page-stage').waitFor()
  console.log('B2-09 A/B/A, forward and new branch PASS')
  const search=async quick=>{
    if(quick)await p.keyboard.press('Control+k')
    else if(!await p.locator('.page-lookup').count())await btn(p,'查阅').click()
    await p.getByRole('searchbox').fill('指定检索-甲')
    await p.locator('.hit').first().click();await at(p,'虚构长篇甲')
    const diff=await p.locator('#'+a+'-P19').evaluate(el=>el.getBoundingClientRect().top-el.closest('main').getBoundingClientRect().top-64)
    assert.ok(Math.abs(diff)<1)
    assert.doesNotMatch(JSON.stringify(await state(p)),/指定检索|虚构长篇|虚构测试资料|scroll|offset|range/)
    return entryId(p)
  }
  for(const resume of [true,false]){
    if(!resume){
      await btn(p,'阅读设置').click();await p.locator('.resume-option input').uncheck();await btn(p,'关闭设置').click()
    }
    for(const quick of [false,true]){
      const hit=await search(quick)
      const here=await end(p),list=await jump(p,b)
      if(!resume && quick){
        await select(p,'#'+b+'-P1');await btn(p,'留下这句话').click()
        await p.locator('.save-toast').filter({hasText:'这句话已留下'}).waitFor()
      }
      await back(p);await restored(p,b,resume?here:0,list)
      await back(p);await hide(p);assert.equal(await position(p),resume?here:0)
      await back(p);await p.locator(quick?'.page-stage':'.page-lookup').waitFor()
      assert.notEqual(await search(quick),hit)
      await back(p)
      if(!quick){await p.locator('.page-lookup').waitFor();await back(p)}
      await p.locator('.page-stage').waitFor()
      assert.equal(await clue(),x)
    }
  }
  console.log('B2-10/11 both searches, both preferences, new quote PASS')
  // A wheel gesture before the delayed paragraph arrives cancels the search jump.
  await btn(p,'查阅').click()
  let deliver
  const held=new Promise(done=>deliver=done)
  await p.route(url+'entries/'+a,async r=>{await held;await r.continue()},{times:1})
  await p.getByRole('searchbox').fill('指定检索-甲')
  await p.locator('.hit').first().click()
  await p.locator(reader).dispatchEvent('wheel',{deltaY:30})
  deliver();await at(p,'虚构长篇甲')
  assert.equal(await position(p),0)
  let release
  const gate=new Promise(done=>release=done)
  await p.route(url+'catalog',async r=>{await gate;await r.fulfill({status:503,json:{}})},{times:1})
  await show(p);await p.getByText('正在查阅日记与照片…').waitFor()
  release();await btn(p,'读取失败，重试').waitFor()
  assert.doesNotMatch(await p.locator(sheet).innerText(),/没有找到/)
  await btn(p,'读取失败，重试').click();await p.locator(row).first().waitFor()
  assert.equal(await p.locator(sheet).evaluate(el=>el.getAnimations().length),0)
  await expand(p);await pick(p,b).click();await at(p,'虚构长篇乙')
  await p.keyboard.press('Control+k');await btn(p,'整理').click()
  await btn(p,'按篇整理').click();await btn(p,'选择篇目').click()
  await p.getByRole('option',{name:/虚构长篇乙/}).click()
  await btn(p,'移出档案 · '+b).click();await btn(p,'确认移入暂存箱').click()
  await p.locator('.archive-confirm[open]').waitFor({state:'hidden'})
  await back(p);await at(p,'虚构长篇甲');await p.locator(row).first().waitFor()
  assert.equal(await pick(p,b).count(),0)
  await back(p);await hide(p)
  await p.unroute(url+'discovery')
  const epoch=(await state(p)).laEpoch
  await btn(p,'阅读设置').click();await btn(p,'重置虚构演练集').click();await btn(p,'确认重置').click()
  await p.locator('.page-stage').waitFor()
  assert.notEqual((await state(p)).laEpoch,epoch)
  await back(p);await p.waitForTimeout(160)
  assert.equal(await p.locator('#reader,dialog[open]').count(),0)
  await btn(p,'照片').click();await btn(p,'影集').click();await p.locator('.album-open').click()
  await p.locator('.mounted-photo').waitFor()
  const photo=(await state(p)).laPage
  assert.ok(photo.visitId)
  await btn(p,'下一张').click()
  await p.waitForFunction(id=>history.state.laPage.photo!==id,photo.photo)
  assert.equal(await entryId(p),photo.visitId)
  await back(p);await p.locator('.page-albums').waitFor()
  await lookup(p,'F003');await show(p);await p.reload();await p.locator('.fixture-label').waitFor()
  assert.equal(await p.locator(sheet).count(),0)
  console.log('B2-12 trash skip, reset epoch, reduced motion, reload and retry PASS')
}
withFixture(async(browser,url)=>{
  const file=pathToFileURL(artifact).href
  for(const [source,memory,dark] of [[url,false,false],[file,false,true],[file,true,false]]){
    const p=await openPage(browser,source,memory)
    if(dark)await p.setViewportSize({width:390,height:740})
    await fixture(p,memory,dark);await p.close()
    if(!memory){
      const cal=await openPage(browser,source)
      await calendar(cal,source);await cal.close()
    }
  }
  const p=await openPage(browser,url,false,false)
  await journeys(p,url);await p.close()
  assert.deepEqual(issues,[])
}).then(()=>console.log('B2 PASS errors=0 external=0')).catch(e=>{console.error(e.stack);process.exitCode=1})
