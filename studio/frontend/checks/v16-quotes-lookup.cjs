// Both production builds use disposable 虚构测试资料.
const assert=require('node:assert/strict')
const {pathToFileURL}=require('node:url')
const {artifact}=require('./runtime.cjs')
const {withFixture}=require('./v11-fixture.cjs')
const button=(page,name)=>page.getByRole('button',{name,exact:true})
const tab=(page,name)=>page.getByRole('tab',{name,exact:true})
const {execFileSync}=require('node:child_process')
const {python,root}=require('./runtime.cjs')
const entryTitle='虚构测试资料 · 纸页'
const body='虚构纸页纸页纸页纸页纸页纸页纸页纸页'
const early='2026-12-30T00:00:00.123001Z'
function material(){
  const entries=[
    ['T1','2036-09-23（说明）','exact',entryTitle],
    ['T2','2036-09','month',' '],['T3','2036','year','无题'],
    ['T4','2099-99','unknown',''],['T5','2036-09-23','exact','虚构测试资料 · 暂存']
  ].map(([entry_id,entry_date,date_precision,title_raw])=>({entry_id,entry_date,date_precision,title_raw}))
  const paragraphs=entries.flatMap(e=>Array.from({length:e.entry_id==='T1'?8:1},(_,i)=>({
    entry_id:e.entry_id,para_id:e.entry_id+'-P'+(i+1),seq_no:i+1,text_raw:body
  })))
  const quotes=[
    ['eight','T1',8,2,6,'2026-12-30T00:00:00.123999Z'],
    ['long','T1',5,2,12,early],['short','T1',5,2,6,'2026-12-30T08:00:00.123001+08:00'],
    ['two','T1',2,2,6,early],['repeat','T1',2,6,10,early],
    ['month','T2',1,2,6,'2026-12-30T16:30:00Z'],['year','T3',1,2,6,'2026-12-30T15:59:59Z'],
    ['bad','T4',1,2,6,'2026-02-30T00:00:00Z'],['bare','T4',1,6,10,'2026-12-30'],
    ['absent','T4',1,10,14,''],['archived','T1',1,2,6,early,'archived'],['bin','T5',1,2,6,early]
  ].map(([quote_id,entry_id,n,char_start,char_end,created_at,status='user_confirmed'])=>({
    quote_id,entry_id,para_id:entry_id+'-P'+n,char_start,char_end,quote_text:body.slice(char_start,char_end),created_at,status
  }))
  return {entries,paragraphs,quotes}
}
// Open only the temporary fixture made by withFixture, never a configured archive.
function database(checks,mode){
  execFileSync(python,['-E','-B','-X','utf8','-c',`
import json,sqlite3,sys
from pathlib import Path
from contextlib import closing
base=Path(sys.argv[1]).resolve()
path,=base.glob('checks/ui-v11-*/fixture/fixture.sqlite')
assert base.name.startswith('la-checks-') and path.resolve().is_relative_to(base)
with closing(sqlite3.connect(path.as_uri()+'?mode=rw',uri=True)) as c,c:
    assert c.execute('SELECT DISTINCT dataset_scope FROM entries').fetchall()==[('fixture',)]
    mode=sys.argv[2]
    if mode=='seed':
        s=json.loads(sys.argv[3])
        c.executemany("INSERT INTO entries(entry_id,entry_date,date_precision,title_raw,dataset_scope,created_at) VALUES(:entry_id,:entry_date,:date_precision,:title_raw,'fixture','now')",s['entries'])
        c.executemany("INSERT INTO paragraphs(entry_id,para_id,seq_no,text_raw) VALUES(:entry_id,:para_id,:seq_no,:text_raw)",s['paragraphs'])
        c.executemany("INSERT INTO quotes(quote_id,entry_id,para_id,char_start,char_end,quote_text,created_at,status) VALUES(:quote_id,:entry_id,:para_id,:char_start,:char_end,:quote_text,:created_at,:status)",s['quotes'])
        c.execute("UPDATE entries SET deleted_at='now' WHERE entry_id='T5'")
    elif mode=='zero-quotes':
        c.execute("UPDATE quotes SET status='archived'")
    elif mode=='zero-entries':
        c.execute("UPDATE entries SET deleted_at='now'")
    else:
        raise ValueError(mode)
`,checks,mode,JSON.stringify(material())],{cwd:root})
}
async function localState(p,mode){
  return p.evaluate(({mode,extra})=>{
    const el=document.querySelector('#portable-seed')
    const key='la.portable.1.'+el.dataset.version+'.'+location.pathname
    const state=JSON.parse(localStorage.getItem(key))??{...JSON.parse(el.textContent),bin:[],receipts:{},sequences:{}}
    if(mode==='seed'){
      for(const key of ['entries','paragraphs','quotes'])state[key].push(...extra[key])
      state.bin.push({kind:'entry',id:'T5',deleted_at:'now'})
      delete state.quotes.find(q=>q.quote_id==='absent').created_at
      const q=state.quotes.find(q=>q.quote_id==='two')
      for(const [quote_id,entry_id,para_id] of [['no-entry','gone','T1-P2'],['no-para','T1','T2-P1'],['bad-seq','T1','broken']])
        state.quotes.push({...q,quote_id,entry_id,para_id})
      state.paragraphs.push({entry_id:'T1',para_id:'broken',seq_no:-1,text_raw:'虚构测试资料'})
    }else if(mode==='zero-quotes')state.quotes=[]
    else if(mode==='zero-entries')state.entries=[]
    else return localStorage.getItem(key)
    const raw=JSON.stringify(state)
    localStorage.setItem(key,raw)
    return raw
  },{mode,extra:material()})
}

// Observe the resolved adapter contract in the browser. A one-shot gate lets
// the file adapter exercise rejection and out-of-order completion without I/O.
async function observe(p,firstFault){
  await p.addInitScript(initial=>{
    const then=Promise.prototype.then
    const seen=new WeakSet()
    window.catalogReads=[]
    window.nextDiscovery=initial
    Promise.prototype.then=function(ok,fail){
      if(typeof ok!=='function')return then.call(this,ok,fail)
      return then.call(this,rows=>{
        if(Array.isArray(rows) && !seen.has(rows) && rows.some(r=>
          r?.kind==='photo' && typeof r.photoId==='string')){
          seen.add(rows)
          window.catalogReads.push(rows)
          const fault=window.nextDiscovery
          window.nextDiscovery=null
          if(fault==='fail' || (fault==='initial' && rows.some(q=>q.quoteId==='two')))throw Error('fixture discovery unavailable')
          if(fault==='delay')return new Promise(resolve=>{window.releaseDiscovery=()=>resolve(ok(rows))})
        }
        return ok(rows)
      },fail)
    }
  },firstFault)
}
const lookup=async p=>{await button(p,'查阅').click();await tab(p,'摘句').click()}
const row=(p,id)=>p.locator('[data-quote-id="'+id+'"]')
const click=(p,name)=>button(p,name).click()
const ids=p=>p.locator('[data-quote-id]').evaluateAll(nodes=>nodes.map(el=>el.dataset.quoteId))
const ordered=['two','repeat','short','long','eight']
async function failNext(p,url){
  if(url.startsWith('file:'))await p.evaluate(()=>window.nextDiscovery='fail')
  else await p.route(url+'discovery',r=>r.fulfill({status:503,body:'fixture unavailable'}),{times:1})
}
async function failed(p){
  await p.locator('.quote-catalog').getByRole('button',{name:'重试'}).waitFor()
  assert.deepEqual(await ids(p),[])
  assert.equal(await p.locator('.quote-empty').count(),0)
}
async function restoreList(p){await click(p,'重试');await row(p,'two').waitFor()}
async function organize(p){
  await click(p,'整理');await click(p,'按篇整理');await click(p,'选择篇目')
  await p.getByRole('option',{name:new RegExp(entryTitle)}).click()
  await p.locator('.quote-window').waitFor()
}
async function directQuote(p,n){
  const para=p.locator('#T1-P'+n)
  await para.evaluate(el=>{
    el.scrollIntoView()
    getSelection().setBaseAndExtent(el.firstChild,0,el.firstChild,4)
  })
  await click(p,'留下这句话')
  await button(p,'留下这句话').waitFor({state:'detached'})
}
async function backToQuotes(p){
  await p.locator('.masthead').getByRole('button',{name:'返回查阅',exact:true}).click()
  await tab(p,'摘句').click()
}
// Check the visible day against the actual quotes.md from each production exporter.
async function exportedDays(p){
  const session=await p.context().newCDPSession(p)
  let baseline
  try{
    for(const timezoneId of ['UTC','Asia/Shanghai','America/New_York']){
      await session.send('Emulation.setTimezoneOverride',{timezoneId})
      assert.equal(await p.evaluate(()=>Intl.DateTimeFormat().resolvedOptions().timeZone),timezoneId)
      await tab(p,'手稿').click();await tab(p,'摘句').click();await click(p,'按摘录日期')
      await click(p,'阅读设置');await click(p,'备份与导出')
      const pending=p.waitForEvent('download')
      await click(p,'导出十年可读包（Markdown + 原图）')
      const path=await (await pending).path()
      const md=execFileSync(python,['-B','-c',
        'import sys,zipfile; z=zipfile.ZipFile(sys.argv[1]); sys.stdout.buffer.write(z.read(next(n for n in z.namelist() if n.endswith("/quotes.md"))))',path],{encoding:'utf8'})
      baseline??=md
      assert.equal(md,baseline)
      await click(p,'关闭设置')
      for(const [id,entry,para,expected] of [['month','T2',1,'2026-12-31'],['year','T3',1,'2026-12-30'],['two','T1',2,'2026-12-30'],['bad','T4',1,null]]){
        const line=md.split('\n').find(s=>s.includes('['+entry+']') && s.includes('第 '+para+' 段'))
        assert.ok(line)
        const date=line.match(/摘于 (\d{4}-\d{2}-\d{2})/)?.[1]??null
        assert.equal(date,expected)
        const shown=(await row(p,id).innerText()).match(/摘于 (\d{4}·\d{2}·\d{2})/)?.[1].replaceAll('·','-')??null
        assert.equal(shown,date)
      }
    }
  }finally{await session.detach()}
}
async function matrix(p){
  const fontFamilies=new Set()
  await p.emulateMedia({colorScheme:'dark'})
  for(const theme of ['暖纸','暗纸','跟随系统']){
    for(let font=0;font<4;font++){
      await click(p,'阅读设置');await click(p,theme)
      await p.locator('.font-options button').nth(font).click();await click(p,'关闭设置')
      const sample=p.locator('.catalog-text.font-'+font).first()
      await sample.waitFor()
      fontFamilies.add(await sample.evaluate(el=>getComputedStyle(el).fontFamily))
      for(const [width,height] of [[1280,720],[390,844],[360,568]]){
        await p.setViewportSize({width,height})
        const computed=await p.locator('.quote-catalog').evaluate(el=>{
          const sort=el.querySelector('.quote-sort')
          const leaks=[el,...el.querySelectorAll('*')].filter(n=>{
            const [r,g,b,a=1]=getComputedStyle(n).backgroundColor.match(/[\d.]+/g).map(Number)
            return a>.8 && Math.min(r,g,b)>175
          })
          return {theme:document.documentElement.dataset.theme,
            columns:getComputedStyle(sort).gridTemplateColumns.split(' '),
            overflow:[document.documentElement,el.closest('main'),el,...el.children].some(n=>n.scrollWidth>n.clientWidth+1),
            leaks:leaks.length}
        })
        assert.equal(computed.theme,theme==='暖纸'?'light':'dark')
        assert.equal(computed.columns.length,2)
        assert.ok(Math.abs(parseFloat(computed.columns[0])-parseFloat(computed.columns[1]))<=1)
        assert.equal(computed.overflow,false);if(theme!=='暖纸')assert.equal(computed.leaks,0)
      }
    }
  }
  assert.equal(fontFamilies.size,4)
  await p.setViewportSize({width:1280,height:720})
}
async function exercise(browser,url,checks){
  const portable=url.startsWith('file:')
  const p=await browser.newPage({reducedMotion:'reduce',viewport:{width:1280,height:720}})
  p.setDefaultTimeout(7000)
  const errors=[],external=[]
  p.on('pageerror',error=>errors.push(error.message))
  await p.route('**/*',route=>{
    const target=route.request().url()
    if(target===url || (!portable && target.startsWith(url)) || /^(data|blob):/.test(target))return route.continue()
    external.push(target)
    return route.abort()
  })
  let fileBefore
  try{
    if(portable){
      await p.goto(url)
      fileBefore=await localState(p,'seed')
    }else database(checks,'seed')
    await observe(p,portable?'initial':null)
    if(!portable)await failNext(p,url)
    await p.goto(url)
    await lookup(p);await failed(p);await restoreList(p) // B1-12.1 and .5
    const reads=await p.evaluate(()=>window.catalogReads.at(-1))
    const sample=reads.find(q=>q.quoteId==='two')
    assert.deepEqual([sample.entryTitle,sample.paraSeq,sample.weightOverride],[entryTitle,2,1])
    const quotes=reads.filter(q=>q.kind==='quote')
    if(portable){
      const source=JSON.parse(fileBefore)
      const expected=source.quotes.filter(q=>q.status==='user_confirmed' &&
        source.entries.some(e=>e.entry_id===q.entry_id) && !source.bin.some(i=>i.id===q.entry_id))
      assert.deepEqual(quotes.map(q=>q.quoteId),expected.map(q=>q.quote_id))
      assert.deepEqual(quotes.map(q=>q.weightOverride),expected.map(q=>q.weight_override??1))
      const photoKeys=source.photos.flatMap(p=>{
        const sets=source.photo_set_items.filter(i=>i.photo_id===p.photo_id).map(i=>i.set_id)
        return (sets.length?sets:[null]).map(set=>[p.photo_id,set])
      })
      assert.deepEqual(reads.filter(q=>q.kind==='photo').map(q=>[q.photoId,q.setId]),photoKeys)
      assert.equal(quotes.find(q=>q.quoteId==='no-para').paraSeq,null)
      assert.equal(quotes.find(q=>q.quoteId==='bad-seq').paraSeq,null)
      assert.equal(await localState(p,'raw'),fileBefore)
      const same=await ids(p)
      for(const id of ['no-para','bad-seq'])assert.ok(same.indexOf(id)>same.indexOf('eight'))
      await row(p,'no-para').click()
      await p.locator('#T1-P1').waitFor()
      assert.equal(await p.locator('#reader').evaluate(el=>el.scrollTop),0)
      await backToQuotes(p)
    }else{
      const wire=await (await p.request.get(url+'discovery')).json()
      assert.deepEqual(quotes.map(q=>[q.quoteId,q.entryTitle,q.paraSeq,q.weightOverride]),
        wire.filter(q=>q.kind==='quote').map(q=>[q.quote_id,q.title_raw,q.seq_no,q.weight_override]))
      assert.deepEqual(quotes.map(q=>q.quoteId),quotes.map(q=>q.quoteId).sort())
    }
    assert.ok(!quotes.some(q=>['F005-Q1','bin','archived','no-entry'].includes(q.quoteId)))
    assert.deepEqual((await ids(p)).filter(k=>ordered.includes(k)),ordered)
    assert.equal(await row(p,'two').locator('.catalog-text').innerText(),await row(p,'repeat').locator('.catalog-text').innerText())
    assert.match(await row(p,'two').innerText(),/2036·09·23（说明）/)
    for(const [id,title,soft] of [['month','T2',1],['year','T3',0],['bad','T4',1]]){
      assert.equal(await row(p,id).locator('.untitled').count(),soft)
      await tab(p,'摘句').focus()
      await p.keyboard.press('ArrowLeft')
      assert.equal(await tab(p,'手稿').evaluate(el=>document.activeElement===el),true)
      const manuscript=p.locator('.work-row').filter({has:p.locator('small').filter({hasText:new RegExp(' · '+title+'$')})})
      assert.equal(await manuscript.getByRole('button').first().innerText(),'无题')
      assert.equal(await manuscript.locator('.untitled').count(),soft)
      await tab(p,'摘句').click()
    }
    const group=p.locator('.quote-catalog section')
    const groupOf=id=>group.filter({has:row(p,id)}).locator('h2').innerText()
    for(const [id,label] of [['month','2036·09'],['year','2036年'],['bad','日期未详']])assert.equal(await groupOf(id),label)
    await click(p,'按摘录日期')
    await p.getByText('摘录日期按北京时间归日',{exact:true}).waitFor()
    assert.deepEqual((await ids(p)).filter(k=>ordered.includes(k)),['eight','two','repeat','short','long'])
    assert.equal(await groupOf('month'),'2026·12·31')
    assert.equal(await groupOf('year'),'2026·12·30')
    for(const id of ['bad','bare','absent']){
      assert.equal(await groupOf(id),'摘录日期未详')
      assert.ok(!(await row(p,id).innerText()).includes('摘于'))
    }
    await exportedDays(p);await matrix(p)
    // B1-09: build a real forward branch and compare the two ends after reading.
    await click(p,'Life Archive')
    const cover=p.locator('.page-stage .stage-spread')
    const first=await cover.getAttribute('data-clue-id')
    await click(p,'下一条')
    await p.waitForFunction(id=>document.querySelector('.stage-spread')?.dataset.clueId!==id,first)
    const next=await cover.getAttribute('data-clue-id')
    await click(p,'上一条');await p.locator('.stage-spread[data-clue-id="'+first+'"]').waitFor()
    await lookup(p);await click(p,'按摘录日期');await row(p,'eight').click()
    await p.locator('#T1-P8').waitFor()
    await backToQuotes(p);await click(p,'Life Archive')
    assert.equal(await cover.getAttribute('data-clue-id'),first)
    await click(p,'下一条');await p.locator('.stage-spread[data-clue-id="'+next+'"]').waitFor()
    console.log(portable?'file':'HTTP','B1-01..07,09,11 PASS')

    // B1-12.2: retain a valid cover, hide the catalog on failed refresh after a real write.
    await lookup(p);await row(p,'two').click()
    await failNext(p,url);await directQuote(p,1);await backToQuotes(p)
    await failed(p);await restoreList(p)
    const created=(await ids(p)).find(id=>!quotes.some(q=>q.quoteId===id))
    assert.ok(created)
    // B1-12.3: remove the new quote while its following discovery fails.
    await organize(p)
    const collected=p.locator('.collected-list article').filter({hasText:body.slice(0,4)})
    await collected.getByRole('button',{name:'移出',exact:true}).click()
    await failNext(p,url);await click(p,'确认移出');await lookup(p)
    await failed(p);await restoreList(p);assert.ok(!(await ids(p)).includes(created))
    // A moved entry disappears with all its quotes, and restoring it republishes the group.
    await organize(p);await click(p,'移出档案 · T1');await failNext(p,url)
    await click(p,'确认移入暂存箱');await lookup(p);await failed(p)
    await click(p,'重试');await row(p,'month').waitFor();assert.equal(await row(p,'two').count(),0)
    await click(p,'阅读设置');await click(p,'暂存箱（已移出）')
    const bin=p.locator('.archive-bin article').filter({hasText:entryTitle})
    await bin.getByRole('button',{name:'恢复',exact:true}).click()
    await click(p,'关闭设置');await row(p,'two').waitFor()

    // B1-12.4: allow two successive writes before releasing the older snapshot.
    await row(p,'two').click();await p.evaluate(()=>window.nextDiscovery='delay')
    await directQuote(p,3)
    await p.waitForFunction(()=>typeof window.releaseDiscovery==='function')
    assert.equal(await p.locator('.mini-spine [data-target="T1-P2"][data-kind="摘句"]').count(),1,'pending refresh keeps the existing reader quote marker')
    await backToQuotes(p);await p.getByText('正在翻开摘句…').waitFor()
    assert.deepEqual(await ids(p),[])
    await tab(p,'手稿').click();await click(p,entryTitle);await directQuote(p,4)
    await backToQuotes(p);await row(p,'two').waitFor()
    const newest=await ids(p)
    assert.equal(newest.filter(id=>!quotes.some(q=>q.quoteId===id)).length,2)
    await p.evaluate(async()=>{window.releaseDiscovery();await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))})
    assert.deepEqual(await ids(p),newest)
    for(const mode of ['zero-quotes','zero-entries']){
      if(portable)await localState(p,mode)
      else database(checks,mode)
      await p.reload();await click(p,'查阅')
      if(mode==='zero-entries')await p.getByText('档案里还没有手稿。').waitFor()
      else await button(p,entryTitle).waitFor()
      await tab(p,'摘句').click();await p.locator('.quote-empty').waitFor()
      assert.deepEqual(await ids(p),[]);assert.equal(await button(p,'重试').count(),0)
    }
    assert.deepEqual(errors,[]);assert.deepEqual(external,[])
    console.log(portable?'file':'HTTP','B1-08,10,12 (all five) PASS errors=0 external=0')
  }finally{await p.close()}
}
withFixture(async(browser,url,probe,checks)=>{
  for(const target of [url,pathToFileURL(artifact).href])await exercise(browser,target,checks)
}).catch(error=>{console.error(error);process.exitCode=1})
