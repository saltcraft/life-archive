// Both production builds. Only the disposable 虚构测试资料 owned by withFixture.
const assert=require('node:assert/strict')
const {execFileSync}=require('node:child_process')
const {pathToFileURL}=require('node:url')
const {artifact,python,root}=require('./runtime.cjs')
const {withFixture}=require('./v11-fixture.cjs')
const button=(p,name)=>p.getByRole('button',{name,exact:true})
const click=(p,name)=>button(p,name).click()
const back=p=>p.keyboard.press('Alt+ArrowLeft')
const state=p=>p.evaluate(()=>history.state)
const card='.nearby-paper[open]'
const list=card+' .nearby-list'
const picture=(p,id)=>p.locator(list+' [data-photo="'+id+'"]')
const entry=(p,id)=>p.locator(list+' [data-entry="'+id+'"]')
const toggle=p=>p.locator(card+' .nearby-month')
async function ready(p,expectFailure=false){
  const settled=p.locator(list+'[aria-busy=false]')
  await settled.waitFor()
  assert.equal(await settled.getByRole('button',{name:'读取失败，重试',exact:true}).count(),expectFailure?1:0,
    'unexpected nearby catalog result')
}
const show=async p=>{await p.locator('.nearby-open').click();await ready(p)}
const close=async p=>{await click(p,'关闭时间探索');await p.locator(card).waitFor({state:'hidden'})}
const frame=async(p,id)=>{
  await p.locator('.photo-view[data-photo="'+id+'"] img[alt="照片 '+id+'"]').waitFor()
  if(id!=='FP09')await p.locator('.photo-view .nearby-open').waitFor()
}
async function lookup(p,id){
  await click(p,'查阅')
  await p.locator('.work-row').filter({has:p.locator('small').filter({hasText:new RegExp(' · '+id+'$')})}).locator('button').first().click()
  await p.locator('#reader h1').waitFor()
}
async function home(p){
  await p.reload()
  await p.locator('.fixture-label').waitFor()
}
async function restorePaper(p,kind,id){
  await back(p);await ready(p)
  await p.waitForFunction(([kind,id])=>document.activeElement.dataset[kind]===id,[kind,id])
}
const dates=[['AUG15','2026-08-15','exact'],['AUG','2026-08','month'],['JUL','2026-07-29','exact'],['OLD','2024','year']]
const prints=[['FP10','2026-09-25'],['FP11','2026-09-24'],['FP12','2026-09-26'],
  ['FP13','2030-02-10'],['FP14','2030-02']]
async function supplement(p,file,checks){
  if(file){
    await p.locator('#portable-seed').evaluate((el,{dates,prints})=>{
      const s=JSON.parse(el.textContent)
      if(s.entries.length!==8||s.photos.length!==9)throw Error('unexpected seed')
      for(const [entry_id,entry_date,date_precision] of dates)
        s.entries.push({entry_id,entry_date,date_precision,title_raw:'虚构测试资料 '+entry_id})
      for(const [photo_id,taken_date_raw] of prints)
        s.photos.push({...s.photos[0],photo_id,taken_date_raw,date_precision:taken_date_raw.length===7?'month':'exact'})
      // A malformed browser save must not promote a raw date to exact.
      s.photos.push({...s.photos[0],photo_id:'BAD',taken_date_raw:'2026-07-29',date_precision:'invalid'})
      s.photo_sets.push({set_id:'FS02',title_raw:'虚构测试资料'})
      s.photo_set_items.push({set_id:'FS01',photo_id:'FP10',item_order:7},{set_id:'FS02',photo_id:'FP02',item_order:1})
      Object.assign(s,{bin:[],sequences:{},receipts:{}})
      localStorage.setItem('la.portable.1.'+el.dataset.version+'.'+location.pathname,JSON.stringify(s))
    },{dates,prints})
  }else{
    execFileSync(python,['-E','-B','-X','utf8','-c',`
from pathlib import Path
from contextlib import closing
import sys,json,sqlite3
base=Path(sys.argv[1]).resolve()
path,=base.glob("checks/ui-v11-*/fixture/fixture.sqlite")
assert path.resolve().is_relative_to(base) and base.name.startswith("la-checks-")
dates,prints=json.loads(sys.argv[2])
with closing(sqlite3.connect(path.as_uri()+"?mode=rw",uri=True)) as c, c:
    assert c.execute("SELECT DISTINCT dataset_scope FROM photos").fetchall()==[("fixture",)]
    c.executemany("""INSERT INTO entries(entry_id,entry_date,date_precision,title_raw,dataset_scope,created_at)
                     VALUES(?,?,?,?,'fixture','now')""",[(i,d,k,'虚构测试资料 '+i) for i,d,k in dates])
    c.executemany("""INSERT INTO photos(photo_id,taken_date_raw,date_precision,dataset_scope,orig_source_id,
                     derived_rel_path,width,height) SELECT ?,?,?,'fixture',orig_source_id,derived_rel_path,
                     width,height FROM photos WHERE photo_id='FP01'""",[(i,d,'month' if len(d)==7 else 'exact') for i,d in prints])
    c.execute("INSERT INTO photo_sets(set_id,dataset_scope,title_raw,created_at) VALUES('FS02','fixture','虚构测试资料','now')")
    c.execute("INSERT INTO photo_set_items VALUES('FS01','FP10',7),('FS02','FP02',1)")
`,checks,JSON.stringify([dates,prints])],{cwd:root})
  }
  await home(p)
}

async function colors(p,file){
  const img=picture(p,'FP01').locator('img')
  await img.scrollIntoViewIfNeeded()
  await img.evaluate(el=>el.decode())
  const scroll=()=>p.locator(list).evaluate(el=>el.scrollTop)
  const before=await scroll()
  let first,src
  for(const colorScheme of ['light','dark']){
    await p.emulateMedia({colorScheme})
    await p.locator('html[data-theme="'+colorScheme+'"]').waitFor()
    await p.waitForTimeout(350)
    assert.deepEqual(await p.locator(card).evaluate(el=>{
      const r=el.getBoundingClientRect()
      const bad=[el,...el.querySelectorAll('*')].filter(n=>{
        const s=getComputedStyle(n)
        const [r,g,b,a=1]=s.backgroundColor.match(/[\d.]+/g)?.map(Number)??[]
        return n.scrollWidth>n.clientWidth+1 && n.clientWidth ||
          s.colorScheme==='dark' && a>.72 && Math.min(r,g,b)>175
      })
      return [Math.abs(r.left+r.right-innerWidth)<1,Math.abs(r.top+r.bottom-innerHeight)<1,
        el.scrollHeight<=el.clientHeight+1,r.bottom<=innerHeight,bad.map(n=>n.className)]
    }),[true,true,true,true,[]])
    // B1-06: compare the rendered interior too, including any ancestor effects.
    const sample=await img.evaluate(el=>[el.currentSrc,...['filter','opacity','mixBlendMode'].map(k=>getComputedStyle(el)[k])])
    src??=sample[0]
    assert.deepEqual(sample,[src,'none','1','normal'])
    const b=await img.boundingBox()
    const clip={x:Math.floor(b.x+b.width/2)-8,y:Math.floor(b.y+b.height/2)-8,width:16,height:16}
    const pixels=await p.screenshot({clip})
    first??=pixels
    assert.ok(pixels.equals(first))
    assert.equal(await scroll(),before)
    if(process.env.LA_B3_PREVIEW)await p.locator(card).screenshot({path:process.env.LA_B3_PREVIEW+'-'+(file?'file':'http')+'-'+colorScheme+'.png'})
  }
}
async function defaultPhotos(p){
  const stage=await state(p)
  await lookup(p,'F001')
  const hero=p.locator('#reader .entry-hero img')
  await hero.evaluate(el=>el.decode())
  const original=await hero.getAttribute('src')
  if(p.url().startsWith('file:')){
    assert.equal(original,await p.locator('#portable-seed').evaluate(el=>JSON.parse(el.textContent).photos.find(v=>v.photo_id==='FP05').url))
  }else{
    assert.match(original,/images\/FP05$/)
    const closed=[]
    const watch=r=>{if(/images\/|photo-summaries/.test(r.url()))closed.push(r.url())}
    p.on('request',watch);await p.waitForTimeout(180);p.off('request',watch)
    assert.deepEqual(closed,[])
  }
  assert.equal(await p.locator('#reader img').count(),1)
  assert.equal(await p.locator('.nearby-paper img').count(),0)
  assert.equal(await p.evaluate(()=>window.reads.length),0)
  await show(p)
  const row=picture(p,'FP07')
  await row.waitFor()
  const summaries=await p.evaluate(()=>window.reads.at(-1))
  assert.equal(summaries.length,9)
  for(const photo of summaries){
    assert.deepEqual(Object.keys(photo).sort(),['confirmed_entry_ids','date_precision','has_inner_margin',
      'height','photo_id','set_ids','taken_date_raw','width'])
    assert.equal(typeof photo.has_inner_margin,'boolean')
  }
  assert.match(await row.innerText(),/同一时期 · 独立照片/)
  assert.equal(await row.locator('img').getAttribute('loading'),'lazy')
  assert.notEqual(await hero.getAttribute('src'),await row.locator('img').getAttribute('src'))
  assert.equal(await p.locator(list+' img').count(),1)
  await row.click();await frame(p,'FP07')
  assert.equal(await p.locator('.photo-view').getByText(/读当时/).count(),0)
  await show(p);await entry(p,'F001').waitFor()
  assert.equal(await p.locator(list+' img').count(),0)
  await entry(p,'F001').click();await p.locator('#reader h1').waitFor()
  await restorePaper(p,'entry','F001');await frame(p,'FP07')
  await close(p);await restorePaper(p,'photo','FP07')
  assert.equal(await p.locator('#reader img').count(),1)
  await close(p);await back(p);await p.locator('.page-lookup').waitFor()
  await back(p);await p.locator('.page-stage').waitFor()
  assert.deepEqual(await state(p),stage)
  console.log('B3-01/07a default PASS')
}
async function calendar(p){
  await click(p,'照片');await click(p,'散照')
  await click(p,'打开 FP09');await frame(p,'FP09')
  await p.waitForFunction(()=>!document.querySelector('.photo-view [role=status]'))
  assert.equal(await p.locator('.nearby-open').count(),0)
  await back(p);await click(p,'打开 FP08');await frame(p,'FP08')
  assert.equal(await p.evaluate(()=>window.reads.length),0)
  await click(p,'看看这一年');await entry(p,'OLD').waitFor()
  assert.equal(await p.locator(list+' .nearby-row').count(),1)
  await home(p);await lookup(p,'JUL');await show(p)
  for(const radius of [7,30]){
    await click(p,'前后 '+radius+' 天')
    assert.equal(await toggle(p).count(),0)
    assert.equal(await p.locator(list+' img').count(),0)
    assert.equal(await entry(p,'AUG').count(),0)
  }
  if(p.url().startsWith('file:')){
    assert.equal(await p.evaluate(()=>window.reads.at(-1).find(r=>r.photo_id==='BAD').date_precision),'unknown')
    await home(p);await click(p,'照片');await click(p,'散照');await click(p,'打开 BAD')
    await p.locator('.mounted-photo').waitFor()
    assert.equal(await p.locator('.nearby-open').count(),0)
  }
  await home(p);await lookup(p,'F005');await show(p)
  await picture(p,'FP10').waitFor()
  assert.match(await picture(p,'FP10').innerText(),/同一天/)
  await picture(p,'FP11').click();await frame(p,'FP11')
  await show(p);await click(p,'前后 30 天')
  assert.equal(await picture(p,'FP11').count(),0)
  await picture(p,'FP12').click();await frame(p,'FP12')
  await restorePaper(p,'photo','FP12');await frame(p,'FP11')
  await entry(p,'F005').click();await p.locator('#reader h1').waitFor()
  await restorePaper(p,'entry','F005');await frame(p,'FP11')
  assert.equal(await button(p,'前后 30 天').getAttribute('aria-pressed'),'true')
  console.log('B3-02/04/06/07b PASS')
}
async function august(p){
  await home(p);await lookup(p,'AUG15');await show(p)
  assert.equal(await p.locator('.nearby-empty').innerText(),'这几天，没有找到其他注明具体日期的记录。')
  assert.equal(await toggle(p).getAttribute('aria-expanded'),'false')
  assert.match(await toggle(p).innerText(),/2026 年 8 月 · 未注明具体日期的记录/)
  assert.equal(await p.locator(list+' img').count(),0)
  await toggle(p).click()
  assert.deepEqual(await p.locator(list+' [data-photo]').evaluateAll(ns=>ns.map(n=>n.dataset.photo)),
    ['FP01','FP02','FP03','FP04','FP05','FP06'])
  assert.equal(await entry(p,'AUG').count(),1)
  assert.equal(await p.locator(list+' .nearby-distance').count(),0)
}
async function move(p,name){
  await p.keyboard.press('Control+k');await click(p,'照片')
  await click(p,name.startsWith('FS')?'影集':'散照')
  await click(p,'管理')
  await click(p,(name.startsWith('FS')?'选择 ':'勾选 ')+name)
  await click(p,'移出所选（1）');await click(p,'确认移入暂存箱')
  await p.locator('.archive-confirm[open]').waitFor({state:'hidden'})
  await back(p)
}
async function turns(p,file){
  await home(p);await click(p,'阅读设置');await click(p,'跟随系统');await click(p,'关闭设置')
  await august(p);await colors(p,file)
  assert.deepEqual(await p.evaluate(()=>window.reads.at(-1).find(r=>r.photo_id==='FP02').set_ids),['FS01','FS02'])
  const parent=await state(p)
  await picture(p,'FP02').click();await frame(p,'FP02')
  assert.equal((await state(p)).laPage.setId,null)
  await move(p,'FS02');await frame(p,'FP02')
  await restorePaper(p,'photo','FP02')
  assert.deepEqual(await p.evaluate(()=>window.reads.at(-1).find(r=>r.photo_id==='FP02').set_ids),['FS01'])
  await picture(p,'FP02').click();await frame(p,'FP02')
  assert.equal((await state(p)).laPage.setId,'FS01')
  await restorePaper(p,'photo','FP02')
  await click(p,'前后 30 天')
  if(await toggle(p).getAttribute('aria-expanded')==='false')await toggle(p).click()
  const first=picture(p,'FP01')
  await first.scrollIntoViewIfNeeded()
  const top=await p.locator(list).evaluate(el=>{el.scrollTop=el.querySelector('[data-photo]').getBoundingClientRect().top-el.getBoundingClientRect().top+el.scrollTop-8;return el.scrollTop})
  assert.ok(top>0)
  await first.click();await frame(p,'FP01')
  const a=await state(p)
  assert.equal(a.laPage.parentVisitId,parent.laPage.visitId)
  assert.equal(a.laPage.via,'nearby')
  assert.equal(a.laPage.setId,'FS01')
  assert.doesNotMatch(await p.locator('.masthead').innerText(),/返回照片页/)
  await p.keyboard.press('ArrowRight');await p.keyboard.press('ArrowRight');await frame(p,'FP03')
  const b=await state(p)
  assert.equal(b.laPosition,a.laPosition);assert.equal(b.laPage.visitId,a.laPage.visitId)
  await restorePaper(p,'photo','FP01')
  assert.equal(await p.locator(list).evaluate(el=>el.scrollTop),top)
  assert.equal(await toggle(p).getAttribute('aria-expanded'),'true')
  assert.equal(await button(p,'前后 30 天').getAttribute('aria-pressed'),'true')
  assert.deepEqual(await state(p),parent)
  await close(p);await back(p);await p.locator('.page-lookup').waitFor()
  await back(p);await p.locator('.page-stage').waitFor()
  assert.equal((await state(p)).laPage.photoAnchor,undefined)
  await lookup(p,'AUG15');await show(p)
  assert.equal(await toggle(p).getAttribute('aria-expanded'),'false')
  await toggle(p).click()
  await picture(p,'FP05').click();await frame(p,'FP05')
  await p.locator('.photo-view').getByText(/读当时写的那篇 · F001/).waitFor()
  await click(p,'看看这个月');await entry(p,'AUG').waitFor()
  assert.equal(await picture(p,'FP05').count(),0)
  await close(p)
  await p.evaluate(()=>{
    const decode=HTMLImageElement.prototype.decode
    HTMLImageElement.prototype.decode=function(){
      if(this.alt==='照片 FP10'&&!window.retried){
        window.retried=true
        return new Promise((_,reject)=>window.failDecode=()=>reject(Error('test')))
      }
      return decode.call(this)
    }
    window.mismatches=[]
    new MutationObserver(()=>{
      const view=document.querySelector('.photo-view')
      if(!view)return
      const id=view.dataset.photo,shown=view.querySelector('img')?.alt
      const label=view.querySelector('.nearby-open')?.textContent,linked=view.innerText.includes('读当时')
      if((label||linked)&&(shown!=='照片 '+id||linked!==(id==='FP05')||
          label!==(id==='FP10'?'看看那几天':'看看这个月')))window.mismatches.push([id,shown,label,linked])
    }).observe(document.querySelector('.photo-view'),{subtree:true,childList:true,attributes:true,characterData:true})
  })
  await p.keyboard.press('ArrowRight');await p.keyboard.press('ArrowRight')
  await p.waitForFunction(()=>window.failDecode && document.querySelector('.photo-view').dataset.photo==='FP10')
  assert.equal(await p.locator('.photo-view .nearby-open').count(),0)
  await p.evaluate(()=>window.failDecode())
  await button(p,'重新打开这张照片').waitFor()
  assert.doesNotMatch(await p.locator('.photo-view').innerText(),/看看|读当时/)
  await click(p,'重新打开这张照片');await frame(p,'FP10')
  assert.equal(await p.locator('.photo-view .nearby-open').innerText(),'看看那几天')
  assert.deepEqual(await p.evaluate(()=>window.mismatches),[])
  await move(p,'FS01');await frame(p,'FP10')
  await p.locator('.viewer-folio').filter({hasText:/\/ 1/}).waitFor()
  assert.ok(await button(p,'下一张').isDisabled())
  console.log('B3-03/05/08/10/11 PASS')
}
// Observe the actual pair returned by both adapters. Gate only a matching metadata read.
async function observe(p){
  await p.addInitScript(()=>{
    window.reads=[]
    const all=Promise.all.bind(Promise)
    Promise.all=function(values){
      const result=all(values)
      if(!Array.isArray(values)||values.length!==2)return result
      return result.then(pair=>{
        const [entries,photos]=pair
        if(!entries?.[0]?.entry_id||!photos?.[0]?.photo_id)return pair
        window.reads.push(photos)
        const mode=window.holdRead
        window.holdRead=null
        if(mode==='delay')return new Promise(resolve=>window.releaseRead=()=>resolve([entries,[]]))
        if(mode==='fail')throw Error('fixture read failed')
        return pair
      })
    }
  })
}
async function ordinaryMotion(p,file){
  await p.emulateMedia({reducedMotion:'no-preference'})
  await home(p);await lookup(p,'AUG15');await show(p)
  await toggle(p).waitFor()
  for(const colorScheme of ['light','dark']){
    await p.emulateMedia({colorScheme})
    await p.locator('html[data-theme="'+colorScheme+'"]').waitFor()
    await p.waitForTimeout(350)
    assert.equal(await toggle(p).getAttribute('aria-expanded'),'false')
    assert.equal(await p.locator(list+' img').count(),0)
    assert.ok(await p.locator(card).evaluate(el=>el.scrollHeight<=el.clientHeight+1 && el.scrollWidth<=el.clientWidth+1))
    if(process.env.LA_B3_PREVIEW)await p.locator(card).screenshot({path:process.env.LA_B3_PREVIEW+'-closed-'+(file?'file':'http')+'-'+colorScheme+'.png'})
  }
  await toggle(p).click()
  await picture(p,'FP01').click();await frame(p,'FP01')
  await p.locator('.photo-view .nearby-open').click()
  await picture(p,'FP02').waitFor()
  await p.keyboard.press('ArrowRight')
  assert.equal((await state(p)).laPage.photo,'FP01')
  await picture(p,'FP02').click();await frame(p,'FP02')
  await click(p,'返回时间探索');await ready(p)
  await p.waitForFunction(()=>document.activeElement.dataset.photo==='FP02')
  await p.keyboard.press('Escape')
  await p.waitForFunction(()=>document.activeElement.matches('.photo-view .nearby-open'))
  await click(p,'返回时间探索');await ready(p)
  await p.waitForFunction(()=>document.activeElement.dataset.photo==='FP01')
  assert.equal(await toggle(p).getAttribute('aria-expanded'),'true')
  await p.emulateMedia({reducedMotion:'reduce'})
  console.log('B3-08/10 ordinary motion, nested photo visits, keyboard and return buttons PASS')
}
async function lastMonthItem(p){
  await home(p);await click(p,'照片');await click(p,'散照');await click(p,'打开 FP13')
  await frame(p,'FP13');await show(p)
  assert.equal(await toggle(p).getAttribute('aria-expanded'),'false')
  await click(p,'前后 30 天');await toggle(p).click()
  await picture(p,'FP14').click();await frame(p,'FP14')
  await restorePaper(p,'photo','FP14')
  assert.equal(await toggle(p).getAttribute('aria-expanded'),'true')
  assert.equal(await button(p,'前后 30 天').getAttribute('aria-pressed'),'true')
  await picture(p,'FP14').click();await frame(p,'FP14')
  await move(p,'FP14');await ready(p);await frame(p,'FP13')
  assert.equal(await toggle(p).count(),0)
  assert.equal(await p.locator('.nearby-empty').count(),1)
  console.log('B3-09 photo month return and last item removal PASS')
}
async function changes(p){
  await home(p);await lookup(p,'F001')
  await p.evaluate(()=>window.holdRead='delay')
  await p.locator('.nearby-open').click()
  await p.waitForFunction(()=>!!window.releaseRead)
  assert.match(await p.locator(list).innerText(),/正在查阅/)
  await close(p);await p.evaluate(()=>window.holdRead='fail')
  await p.locator('.nearby-open').click();await ready(p,true)
  assert.doesNotMatch(await p.locator(list).innerText(),/没有找到/)
  await click(p,'读取失败，重试');await picture(p,'FP07').waitFor()
  await p.evaluate(()=>window.releaseRead());await p.waitForTimeout(120)
  assert.equal(await picture(p,'FP07').count(),1)
  const summary=id=>p.evaluate(id=>window.reads.at(-1).find(p=>p.photo_id===id),id)
  assert.deepEqual((await summary('FP05')).confirmed_entry_ids,['F001'])
  assert.deepEqual((await summary('FP05')).set_ids,[])
  assert.deepEqual((await summary('FP07')).confirmed_entry_ids,[])
  await picture(p,'FP07').click();await frame(p,'FP07')
  await move(p,'FP07');await p.locator('.nearby-empty').waitFor()
  assert.equal(await summary('FP07'),undefined)
  await close(p);await click(p,'阅读设置');await click(p,'暂存箱（已移出）')
  await click(p,'恢复全部');await click(p,'确认恢复全部')
  await p.locator('.archive-confirm[open]').waitFor({state:'hidden'})
  await click(p,'关闭设置');await show(p);await picture(p,'FP07').waitFor()
  await picture(p,'FP07').click();await frame(p,'FP07')
  await p.keyboard.press('Control+k');await click(p,'整理')
  await click(p,'按篇整理');await click(p,'选择篇目')
  await p.getByRole('option').filter({hasText:/2026 · 06 · 02/}).click()
  await click(p,'移出档案 · F001');await click(p,'确认移入暂存箱')
  await p.locator('.archive-confirm[open]').waitFor({state:'hidden'})
  await back(p);await frame(p,'FP07');await show(p)
  await p.locator('.nearby-empty').waitFor()
  assert.deepEqual((await summary('FP05')).confirmed_entry_ids,[])
  await close(p)
  const epoch=(await state(p)).laEpoch
  await click(p,'阅读设置');await click(p,'重置虚构演练集');await click(p,'确认重置')
  await p.locator('.page-stage').waitFor()
  assert.notEqual((await state(p)).laEpoch,epoch)
  await lookup(p,'F001');await show(p);await picture(p,'FP07').waitFor()
  assert.equal(await p.evaluate(()=>window.reads.at(-1).length),9)
  assert.deepEqual((await summary('FP05')).confirmed_entry_ids,['F001'])
  console.log('B3-09 PASS')
}
withFixture(async(browser,url,probe,checks)=>{
  for(const file of [false,true]){
    const source=file?pathToFileURL(artifact).href:url
    const p=await browser.newPage({viewport:file?{width:390,height:740}:{width:980,height:640},reducedMotion:'reduce'})
    p.setDefaultTimeout(5500)
    const issues=[]
    p.on('pageerror',e=>issues.push(e.message))
    p.on('request',r=>{if(!r.url().startsWith(source)&&!/^(data|blob):/.test(r.url()))issues.push(new URL(r.url()).protocol)})
    await observe(p);await p.goto(source);await p.locator('.fixture-label').waitFor()
    await defaultPhotos(p)
    await supplement(p,file,checks);await calendar(p);await turns(p,file);await ordinaryMotion(p,file)
    await lastMonthItem(p);await changes(p)
    assert.deepEqual(issues,[])
    await p.close()
    console.log(file?'portable':'HTTP','B3 PASS errors=0 external=0')
  }
}).catch(e=>{console.error(e.stack);process.exitCode=1})
