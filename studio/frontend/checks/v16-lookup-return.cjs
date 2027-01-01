// Production bundles, disposable 虚构测试资料 only.
const assert = require('node:assert/strict')
const {execFileSync} = require('node:child_process')
const {pathToFileURL} = require('node:url')
const {artifact, python, root} = require('./runtime.cjs')
const {withFixture} = require('./v11-fixture.cjs')

const target = 'F003-P85'
const quoteId = 'B2-Q85'
const sentence = '纸样😀纸样————————纸样'
const button = (p, name) => p.getByRole('button', {name, exact:true})
const tab = (p, name) => p.getByRole('tab', {name, exact:true})
const click = (p, name) => button(p,name).click()
const sheet = '.route-layer:not([inert]) .work-sheet'
const search = p => p.locator(sheet+' input[type=search]')
const quote = (p,id=quoteId) => p.locator(sheet+' [data-quote-id="'+id+'"]')
const active = el => document.activeElement === el
const offset = el => el.getBoundingClientRect().top-el.closest('.work-sheet').getBoundingClientRect().top
const top = p => p.locator('#reader').evaluate(el=>el.scrollTop)
const back = p => p.keyboard.press('Alt+ArrowLeft')
const headBack = p => p.locator('.masthead .return').click()
const entryTitle = '虚构测试资料 · 纸样'

function extraRows() {
  const paragraphs=[], quotes=[], entry_photo_links=[]
  for(let n=50;n<110;n++) {
    const para_id='F003-P'+n, text_raw=sentence+'，第'+n+'张。'+'虚构测试资料的纸面朝上。'.repeat(4)
    paragraphs.push({entry_id:'F003',para_id,seq_no:n,text_raw})
    quotes.push({entry_id:'F003',para_id,quote_id:'B2-Q'+n,char_start:0,char_end:2,
      quote_text:'纸样',created_at:'2020-01-'+String(1+Math.floor((n-50)/5)).padStart(2,'0')+'T00:00:00Z',
      status:'user_confirmed'})
  }
  for(const photo_id of ['FP01','FP02'])entry_photo_links.push({entry_id:'F003',photo_id,placement:'hero_before_text',
    confirmed_by_user:1,confirmed_at:'2020-01-01',link_id:'B2-'+photo_id})
  return {paragraphs,quotes,entry_photo_links}
}
function seedHTTP(checks) {
  execFileSync(python,['-B','-X','utf8','-c',
    "import json,sqlite3,sys\nfrom pathlib import Path\nfrom contextlib import closing\n"+
    "base=Path(sys.argv[1]).resolve()\nf,=base.glob('checks/ui-v11-*/fixture/fixture.sqlite')\n"+
    "assert base.name.startswith('la-checks-') and f.resolve().is_relative_to(base)\n"+
    "with closing(sqlite3.connect(f.as_uri()+'?mode=rw',uri=True)) as c,c:\n"+
    " assert c.execute('SELECT DISTINCT dataset_scope FROM entries').fetchall()==[('fixture',)]\n"+
    " for table,rows in json.loads(sys.stdin.read()).items():\n"+
    "  assert table in ('paragraphs','quotes','entry_photo_links')\n"+
    "  cols=list(rows[0]); c.executemany('INSERT INTO '+table+'('+','.join(cols)+') VALUES('+','.join(':'+k for k in cols)+')',rows)\n"+
    " c.execute(\"UPDATE photos SET taken_date_raw='2026-09-24',date_precision='exact' WHERE photo_id='FP09'\")\n"+
    " c.execute(\"UPDATE entries SET title_raw=? WHERE entry_id='F003'\",(sys.argv[2],))",
    checks,entryTitle],{cwd:root,input:JSON.stringify(extraRows()),env:{...process.env,PYTHONIOENCODING:'utf-8'}})
}
async function seedFile(p) {
  await p.evaluate(({rows,title})=>{
    const seed=document.querySelector('#portable-seed')
    if(seed.dataset.version!=='b7ad62f539912dd6')throw Error('portable seed version')
    const data={...JSON.parse(seed.textContent),bin:[],receipts:{},sequences:{}}
    for(const [table,items] of Object.entries(rows))data[table].push(...items)
    Object.assign(data.photos.find(row=>row.photo_id==='FP09'),{taken_date_raw:'2026-09-24',date_precision:'exact'})
    data.entries.find(row=>row.entry_id==='F003').title_raw=title
    localStorage.setItem('la.portable.1.'+seed.dataset.version+'.'+location.pathname,JSON.stringify(data))
  },{rows:extraRows(),title:entryTitle})
}

// Gate the resolved production adapter values on both transports. The test
// controls delivery to React, leaving the real request, parsing and UI intact.
function observe(memory) {
  window.writes=[]
  for(const key of ['pushState','replaceState']){
    const original=history[key]
    history[key]=function(state,...args){
      if(memory && key==='pushState')throw new DOMException('disabled','SecurityError')
      const result=original.call(this,state,...args)
      window.writes.push({method:key,state,href:location.href})
      return result
    }
  }
  const then=Promise.prototype.then
  Promise.prototype.then=function(ok,fail){
    if(typeof ok!=='function')return then.call(this,ok,fail)
    return then.call(this,value=>{
      const kind=value?.entry_id==='F003' && value.paragraphs?'entry':
        Array.isArray(value) && value[0]?.response_id && 'note' in value[0]?'orphans':
        Array.isArray(value) && value[0]?.para_id && 'text_raw' in value[0]?'hits':
        Array.isArray(value) && value.some(i=>i?.kind==='quote' && i.quoteId)?'discovery':''
      if(kind==='discovery'){
        // Simulate legacy rows at the adapter boundary, including a valid ID
        // with no sequence and a stale ID with a positive sequence.
        value=value.map(item=>item.quoteId==='B2-Q50'?{...item,paraSeq:null}:
          item.quoteId==='B2-Q51'?{...item,paraId:'B2-absent-paragraph'}:item)
        window.catalog=value
      }
      if(!kind || window.gate!==kind)return ok(value)
      window.gate=null
      return new Promise((resolve,reject)=>{
        window.deliver=(error=false)=>{
          window.deliver=null
          if(error){if(fail)resolve(fail(new Error('fixture read')));else reject(new Error('fixture read'))}
          else resolve(ok(value))
        }
      })
    },fail)
  }
  window.flashes=[]
  const animate=Element.prototype.animate
  Element.prototype.animate=function(frames,timing){
    const animation=animate.call(this,frames,timing)
    if(this.matches('p[data-para], [data-line]') && frames.some(f=>'backgroundColor' in f)){
      window.flashes.push({el:this,animation,frames})
      if(window.freezeFlash)animation.pause()
    }
    return animation
  }
  // Hold actual image source assignment until release, including file data URIs.
  const src=Object.getOwnPropertyDescriptor(HTMLImageElement.prototype,'src')
  const complete=Object.getOwnPropertyDescriptor(HTMLImageElement.prototype,'complete')
  const pending=new Map()
  Object.defineProperty(HTMLImageElement.prototype,'src',{...src,set(url){
    if(window.holdImages && this.alt.includes('已确认关联'))pending.set(this,url)
    else src.set.call(this,url)
  }})
  Object.defineProperty(HTMLImageElement.prototype,'complete',{...complete,get(){
    return !pending.has(this) && complete.get.call(this)
  }})
  window.releaseImages=(broken=false)=>{
    window.holdImages=false
    const jobs=Array.from(pending,([el,url],index)=>new Promise(resolve=>{
      el.addEventListener(broken && index===0?'error':'load',()=>resolve(),{once:true})
      src.set.call(el,broken && index===0?'data:image/png;base64,AA==':url)
    }))
    pending.clear()
    return Promise.all(jobs).then(()=>jobs.length)
  }
}
async function checkFocus(row,oldOffset) {
  await row.page().waitForFunction(()=>document.activeElement?.closest('.work-sheet') && document.activeElement.matches('button'))
  assert.equal(await row.evaluate(active),true)
  if(oldOffset!==undefined){
    const y=await row.evaluate(offset)
    assert.ok(Math.abs(y-oldOffset)<2,'return offset '+y+' expected '+oldOffset)
  }
}
async function center(row) {
  await row.evaluate(async el=>{
    await Promise.allSettled(el.closest('.work-column').getAnimations().map(animation=>animation.finished))
    el.scrollIntoView({block:'center'})
  })
  return row.evaluate(offset)
}
async function lookup(p) {
  await click(p,'查阅')
  await tab(p,'摘句').click()
  await click(p,'按摘录日期')
}
async function direct(p) {
  await quote(p).click()
  await p.locator('#reader #'+target).waitFor()
}
async function checkTheme(p,selector){
  const colors=await p.locator(selector).evaluate(async el=>{
    const flash=window.flashes.findLast(f=>f.el===el)
    if(!flash)throw Error('missing paragraph animation')
    const previous=document.documentElement.dataset.theme
    flash.animation.pause()
    flash.animation.currentTime=flash.animation.effect.getTiming().duration/2
    const actual=[]
    try{
      for(const theme of ['light','dark','light']){
        document.documentElement.dataset.theme=theme
        const probe=document.createElement('i')
        probe.style.backgroundColor='var(--selected)'
        probe.style.position='absolute'
        el.parentElement.appendChild(probe)
        const reference=probe.animate([{backgroundColor:getComputedStyle(probe).backgroundColor},{backgroundColor:'transparent'}],{duration:1000})
        reference.pause();reference.currentTime=500
        actual.push([getComputedStyle(el).backgroundColor,getComputedStyle(probe).backgroundColor])
        reference.cancel()
        probe.remove()
      }
    }finally{document.documentElement.dataset.theme=previous;flash.animation.play()}
    return actual
  })
  for(const [actual,expected] of colors)assert.equal(actual,expected)
  assert.notEqual(colors[0][0],colors[1][0])
}
async function selectSentence(p) {
  const para=p.locator('#reader #'+target)
  const before=await top(p)
  await para.evaluate(el=>{
    // Start after the emoji and span the existing long-dash element.
    getSelection().setBaseAndExtent(el.firstChild,4,el.lastChild,2)
  })
  assert.equal(await p.evaluate(()=>getSelection().getRangeAt(0).toString()),'纸样————————纸样')
  const save=button(p,'留下这句话')
  await save.waitFor()
  const box=await save.boundingBox()
  assert.ok(box && box.y>=0 && box.y+box.height<=p.viewportSize().height)
  await save.click()
  await save.waitFor({state:'detached'})
  assert.equal(await top(p),before)
}
async function geometry(p) {
  return p.locator('#reader').evaluate(el=>[el.scrollHeight,...[...el.querySelectorAll('.reading-sheet,.mini-spine,.spine-dot,.progress')].map(node=>{
    const r=node.getBoundingClientRect();return [r.x,r.y,r.width,r.height].map(Math.round)
  })])
}
async function flashAndCover(p){
  const cover=p.locator('.stage-spread[data-clue-id]')
  const first=await cover.getAttribute('data-clue-id')
  await click(p,'下一条')
  await p.waitForFunction(id=>document.querySelector('.stage-spread')?.dataset.clueId!==id,first)
  const next=await cover.getAttribute('data-clue-id')
  await click(p,'上一条')
  await p.locator('.stage-spread[data-clue-id="'+first+'"]').waitFor()
  await lookup(p)
  const pos=await center(quote(p))
  await p.evaluate(()=>{window.freezeFlash=true;window.holdImages=true})
  await direct(p)
  assert.ok(await top(p)>1000)
  const alignment=await p.locator('#reader #'+target).evaluate(el=>{
    const pane=el.closest('#reader'),content=el.closest('.reading-content')
    const transform=getComputedStyle(content).transform
    return el.getBoundingClientRect().top-pane.getBoundingClientRect().top-(transform==='none'?0:new DOMMatrixReadOnly(transform).m42)
  })
  assert.ok(Math.abs(alignment-64)<2,'original paragraph alignment '+alignment)
  const para=p.locator('#reader #'+target)
  assert.deepEqual(await para.evaluate(el=>[el.querySelectorAll('mark').length,...[...el.children].map(n=>n.className)]),[0,'prose-rule'])
  assert.equal(await p.evaluate(()=>window.flashes.length),1)
  assert.equal(await p.evaluate(()=>window.releaseImages()),2)
  await checkTheme(p,'#reader #'+target)
  await p.locator('#reader .mini-spine button').first().waitFor()
  await p.waitForFunction(()=>document.querySelector('#reader .reading-content').getAnimations().every(a=>a.playState!=='running'))
  const before=await geometry(p)
  await p.evaluate(async()=>{await window.flashes[0].animation.finished})
  assert.deepEqual(await geometry(p),before)
  assert.equal(await para.evaluate(el=>getComputedStyle(el).backgroundColor),'rgba(0, 0, 0, 0)')
  assert.equal(await p.evaluate(()=>window.flashes.length),1)
  await p.evaluate(()=>window.freezeFlash=false)
  await selectSentence(p)
  await p.waitForFunction(id=>window.catalog?.some(q=>q.paraId===id && q.charStart===3 && q.charEnd===15 &&
    q.quoteText==='纸样————————纸样'),target)
  await p.locator('#reader[data-quiet] [data-center]').waitFor({timeout:11000})
  await p.keyboard.press('f')
  await p.locator('#reader:not([data-quiet])').waitFor()
  await headBack(p)
  await checkFocus(quote(p),pos)
  await click(p,'Life Archive')
  await p.locator('.stage-spread[data-clue-id="'+first+'"]').waitFor()
  await click(p,'下一条');await p.locator('.stage-spread[data-clue-id="'+next+'"]').waitFor()
}
async function deep(p,memory){
  await lookup(p)
  const pos=await center(quote(p))
  const A=await p.evaluate(()=>history.state)
  await direct(p)
  await p.locator('#reply-end').click()
  await p.locator('.page-reply').waitFor()
  await headBack(p)
  await p.locator('#reader .nearby-open').click()
  await p.locator('.nearby-row[data-photo=FP09]').click()
  await p.locator('.page-photo .photo-view .nearby-open').click()
  await click(p,'转到查阅')
  const B=await p.evaluate(()=>history.state)
  if(!memory)assert.notEqual(A.laPage.visitId,B.laPage.visitId)
  assert.equal(await tab(p,'手稿').getAttribute('aria-selected'),'true')
  await search(p).fill('第')
  const hit=p.locator(sheet+' .hit').filter({hasText:'第14件是'}).first()
  const posB=await center(hit)
  await hit.click()
  await p.locator('#reader h1').filter({hasText:'沿河布景清点册'}).waitFor()
  await headBack(p)
  async function checkB(){
    await checkFocus(hit,posB);assert.equal(await search(p).inputValue(),'第')
  }
  await checkB()
  async function toA(papersOpen){
    for(const kind of ['photo','entry']){
      await back(p);await p.locator('.page-'+kind).waitFor()
      if(papersOpen){
        await p.locator('.page-'+kind+' .nearby-paper[open]').waitFor()
        await back(p);await p.locator('.nearby-paper[open]').waitFor({state:'hidden'})
      }
    }
    await back(p);await checkFocus(quote(p),pos)
    assert.equal(await button(p,'按摘录日期').getAttribute('aria-pressed'),'true')
  }
  await toA(true)
  for(const kind of ['entry','photo','lookup']){
    await p.keyboard.press('Alt+ArrowRight')
    await p.locator('.page-'+kind).waitFor()
  }
  await checkB();await toA(false)
  await click(p,'整理')
  const branch=await p.evaluate(()=>history.state)
  await p.keyboard.press('Alt+ArrowRight')
  assert.equal(await p.locator('.page-curate').count(),1)
  assert.deepEqual(await p.evaluate(()=>history.state),branch)
  if(!memory){
    const cdp=await p.context().newCDPSession(p)
    try{
      const history=await cdp.send('Page.getNavigationHistory')
      assert.equal(history.currentIndex,history.entries.length-1)
    }finally{await cdp.detach()}
  }
  if(memory)assert.equal(await p.evaluate(()=>window.flashes.length),0)
  await click(p,'Life Archive')
}
async function chooseMonth(p,month){
  await click(p,'年月');await p.getByRole('option',{name:month,exact:true}).click()
}
async function returnBy(p,method){
  if(method==='native')await p.evaluate(()=>history.back())
  else if(method==='side'){
    const cdp=await p.context().newCDPSession(p)
    try{
      for(const type of ['mousePressed','mouseReleased'])await cdp.send('Input.dispatchMouseEvent',{
        type,button:'back',buttons:type==='mousePressed'?8:0,x:20,y:200,clickCount:1})
    }finally{await cdp.detach()}
  }
  else if(method==='escape')await p.keyboard.press('Escape')
  else if(method==='alt')await back(p)
  else await headBack(p)
}
async function manuscript(p) {
  await click(p,'查阅')
  await chooseMonth(p,'2026-09');await search(p).fill('纸样')
  const hit=p.locator(sheet+' .hit').filter({hasText:'第85张'})
  const pos=await center(hit)
  assert.ok(await p.locator(sheet).evaluate(el=>el.scrollTop)>0)
  for(const method of ['button','alt','escape','side','native']){
    await hit.click();await p.locator('#reader #'+target).waitFor()
    await p.locator('.route-layer .work-sheet').waitFor({state:'detached'})
    await p.evaluate(()=>window.gate='orphans')
    await returnBy(p,method);await checkFocus(hit,pos)
    assert.equal(await search(p).inputValue(),'纸样')
    assert.match(await button(p,'年月').innerText(),/2026-09/)
    await p.waitForFunction(()=>!!window.deliver);await p.evaluate(()=>window.deliver())
  }
  await p.keyboard.press('Control+k')
  const quick=p.getByRole('searchbox',{name:'搜索原文'})
  await quick.waitFor()
  assert.equal(await quick.evaluate(active),true)
  await quick.fill('河')
  await click(p,'关闭');await p.locator('dialog[open]').waitFor({state:'hidden'})
  assert.equal(await search(p).inputValue(),'纸样')
  await search(p).fill('');await chooseMonth(p,'全部年月')
  const orphan=button(p,'只留下的回信')
  const y=await center(orphan)
  for(const method of ['button','alt','escape','side','native']){
    await orphan.click();await p.locator('.page-reply').waitFor()
    await p.locator('.route-layer .work-sheet').waitFor({state:'detached'})
    await p.evaluate(()=>window.gate='orphans')
    await returnBy(p,method);await p.waitForFunction(()=>!!window.deliver)
    assert.equal(await search(p).evaluate(active),false)
    await p.evaluate(()=>window.deliver(true))
    await click(p,'读取失败，重试')
    await checkFocus(orphan,y)
  }
  // Changing the filter while a return is waiting relinquishes its focus.
  await orphan.click();await p.locator('.page-reply').waitFor()
  await p.locator('.route-layer .work-sheet').waitFor({state:'detached'})
  await p.evaluate(()=>window.gate='orphans')
  await headBack(p);await p.waitForFunction(()=>!!window.deliver)
  await search(p).fill('纸样');await p.evaluate(()=>window.deliver())
  await hit.waitFor()
  assert.equal(await search(p).evaluate(active),true)
  await click(p,'Life Archive')
}
async function missingParagraph(p){
  await lookup(p)
  const flashes=await p.evaluate(()=>window.flashes.length)
  for(const id of ['B2-Q50','B2-Q51']){
    await quote(p,id).click()
    await p.locator('#reader #'+target).waitFor()
    assert.equal(await top(p),0)
    assert.equal(await p.evaluate(()=>window.flashes.length),flashes)
    await headBack(p);await checkFocus(quote(p,id))
  }
  await click(p,'Life Archive')
}
async function fallbackPositions(p){
  const viewport=p.viewportSize()
  await p.setViewportSize({width:700,height:230})
  try{
    await click(p,'查阅')
    const pane=p.locator(sheet)
    await pane.locator('.work-row').first().waitFor()
    await center(button(p,'只留下的回信'))
    await p.waitForFunction(()=>document.querySelector('.page-lookup .work-sheet')?.scrollTop>300)
    const old=await pane.evaluate(async el=>{
      await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))
      // Only filters are in view here. There is no material anchor to save.
      el.scrollTop=25
      await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))
      if([...el.querySelectorAll('.work-row button')].some(b=>b.getBoundingClientRect().top<el.getBoundingClientRect().bottom))throw Error('expected viewport above the first row')
      return el.scrollTop
    })
    assert.equal(old,25)
    await click(p,'整理');await back(p)
    await button(p,'只留下的回信').waitFor()
    assert.equal(await pane.evaluate(el=>el.scrollTop),old,'a row scrolled out of view must not override the pixel fallback')
    // Leave in the same task, before the final scroll event is delivered.
    await pane.evaluate(el=>{
      el.scrollTop=46
      document.querySelector('.signature').click()
    })
    await p.locator('.page-stage').waitFor()
    await back(p)
    await button(p,'只留下的回信').waitFor()
    assert.equal(await pane.evaluate(el=>el.scrollTop),46)
    await search(p).fill('虚构测试资料无匹配段甲乙丙')
    await p.getByText('没有找到匹配的原段。').waitFor()
    await click(p,'整理');await back(p)
    await p.waitForFunction(()=>document.activeElement?.matches('[role=tab][aria-selected=true]'))
    assert.equal(await pane.evaluate(el=>el.scrollTop),0)
    await click(p,'Life Archive')
  }finally{await p.setViewportSize(viewport)}
}
async function interruptedReturn(p){
  await click(p,'查阅')
  const orphan=button(p,'只留下的回信')
  for(const action of ['wheel','keyboard','tab','sort']){
    await orphan.click()
    await p.waitForFunction(()=>!document.querySelector('.work-sheet'))
    await p.evaluate(()=>window.gate='orphans')
    await headBack(p);await p.waitForFunction(()=>!!window.deliver)
    if(action==='wheel')await p.locator(sheet).dispatchEvent('wheel',{deltaY:100})
    else if(action==='keyboard')await p.keyboard.press('PageDown')
    else{
      await tab(p,'摘句').click()
      if(action==='sort')await click(p,'按摘录日期')
    }
    await p.evaluate(async()=>{
      window.deliver()
      await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))
    })
    assert.equal(await p.evaluate(()=>document.activeElement?.textContent==='只留下的回信'),false)
    if(action==='tab' || action==='sort')await tab(p,'手稿').click()
    await orphan.waitFor()
  }
  await click(p,'Life Archive')
}
async function reorderedQuotes(p){
  await lookup(p)
  for(const [i,method] of ['button','alt','escape','side','native'].entries()){
    const row=quote(p), y=await center(row)
    const index=()=>row.evaluate(el=>Array.from(el.closest('.quote-catalog').querySelectorAll('.catalog-row')).indexOf(el))
    const before=await index()
    await direct(p)
    const para=p.locator('#reader #F003-P'+(86+i))
    await para.evaluate(el=>{
      el.scrollIntoView({block:'center'})
      getSelection().setBaseAndExtent(el.firstChild,0,el.firstChild,4)
    })
    await p.evaluate(()=>window.gate='discovery')
    await click(p,'留下这句话')
    await p.waitForFunction(()=>!!window.deliver)
    await returnBy(p,method)
    await p.getByText('正在翻开摘句…').waitFor()
    assert.equal(await row.count(),0)
    await p.evaluate(reject=>window.deliver(reject),i===0)
    if(i===0)await click(p,'重试')
    await checkFocus(row,y)
    assert.equal(await index(),before+1)
  }
  await click(p,'Life Archive')
}
async function resumeModes(p){
  for(const resume of [true,false]){
    await click(p,'阅读设置')
    await p.getByRole('checkbox',{name:'短暂折返时续读原段'}).setChecked(resume)
    await click(p,'关闭设置')
    await lookup(p)
    const pos=await center(quote(p))
    const count=await p.evaluate(()=>window.flashes.length)
    await direct(p)
    assert.ok(await top(p)>1000)
    const end=await p.locator('#reader').evaluate(el=>{el.scrollTop=el.scrollHeight;return el.scrollTop})
    await p.locator('#reply-end').click()
    await headBack(p)
    await p.locator('#reader:not([inert])').waitFor()
    assert.ok(Math.abs(await top(p)-(resume?end:0))<2)
    assert.equal(await p.evaluate(()=>window.flashes.length),count+1)
    await headBack(p);await checkFocus(quote(p),pos)
    await click(p,'Life Archive')
  }
}
async function delays(p){
  await lookup(p)
  const earlyActions=['wheel','touchmove','pointerdown','PageDown','End']
  for(const action of [...earlyActions,'post-wheel','failed-image','multiple']){
    const late=earlyActions.includes(action)
    await p.evaluate(late=>{window.gate=late?'entry':null;window.holdImages=true},late)
    const count=await p.evaluate(()=>window.flashes.length)
    await quote(p).click()
    if(late){
      await p.waitForFunction(()=>!!window.deliver)
      if(action==='wheel')await p.evaluate(()=>window.dispatchEvent(new WheelEvent('wheel',{deltaY:80})))
      else if(action==='touchmove' || action==='pointerdown'){
        await p.evaluate(type=>window.dispatchEvent(new Event(type)),action)
      }else await p.keyboard.press(action)
      await p.evaluate(()=>window.deliver())
    }
    await p.locator('#reader #'+target).waitFor()
    if(!late && action!=='failed-image'){
      await p.locator('#reader').dispatchEvent('wheel',{deltaY:-200})
      await p.locator('#reader').evaluate(el=>el.scrollTop=100)
    }
    const pos=await top(p)
    if(late)assert.equal(pos,0)
    assert.equal(await p.evaluate(broken=>window.releaseImages(broken),action==='failed-image'),2)
    const after=await top(p)
    if(action==='failed-image'){
      assert.ok(after>1000)
      assert.equal(await p.locator('#reader .entry-hero img').first().evaluate(el=>el.naturalWidth),0)
    }else assert.ok(Math.abs(after-pos)<2,action+' scroll '+after+' expected '+pos)
    assert.equal(await p.evaluate(()=>window.flashes.length),count+(late?0:1))
    if(action==='post-wheel'||action==='multiple')assert.equal(await p.evaluate(()=>window.flashes.at(-1).animation.playState),'idle')
    await headBack(p);await checkFocus(quote(p))
  }
  await click(p,'Life Archive')
}
async function organize(p,title){
  await p.locator('dialog[open]').waitFor({state:'hidden'})
  if(await p.locator('.page-lookup').count())await click(p,'整理')
  else{
    await p.keyboard.press('Control+k')
    await click(p.locator('dialog[open]'),'整理')
  }
  await click(p,'按篇整理');await click(p,'选择篇目')
  await p.getByRole('option',{name:new RegExp(title)}).click()
  await p.locator('.quote-window').waitFor()
}
async function invalidation(p){
  await lookup(p);await direct(p)
  const epoch=await p.evaluate(()=>history.state.laEpoch)
  await organize(p,entryTitle)
  await p.evaluate(()=>window.freezeFlash=true)
  await click(p,'段号快跳');await p.getByRole('option',{name:/第 2 段/}).click()
  await checkTheme(p,'.quote-line:nth-child(2)')
  await p.evaluate(()=>window.freezeFlash=false)
  // The quote ID identifies the exact paragraph even with identical quote text.
  const seq=await p.locator('.quote-line').evaluateAll((lines,id)=>lines.findIndex(line=>line.dataset.line===id)+1,target)
  const removal=p.locator('.collected-list article').filter({has:p.getByText('第 '+seq+' 段',{exact:true})})
    .filter({hasText:new RegExp('第 '+seq+' 段纸样移出$')})
  await click(removal,'移出');await click(p,'确认移出')
  await removal.waitFor({state:'hidden'})
  await back(p);await p.locator('#reader #'+target).waitFor()
  await headBack(p)
  await p.waitForFunction(()=>document.activeElement?.matches('[data-quote-id]'))
  assert.equal(await quote(p).count(),0)
  assert.equal(await p.evaluate(()=>document.activeElement.closest('section').querySelector('h2').textContent.includes('08')),true)
  assert.equal(await p.evaluate(()=>history.state.laEpoch),epoch)

  await tab(p,'手稿').click()
  await chooseMonth(p,'2026-07')
  const item=p.locator(sheet+' .work-row button').first()
  const title=await item.innerText()
  await item.click();await p.locator('#reader h1').waitFor()
  const deleted=await p.evaluate(()=>history.state.laPage.visitId)
  const origin=await p.evaluate(()=>history.state.laPosition-1)
  await p.keyboard.press('Control+k');await click(p.locator('dialog[open]'),'查阅')
  await p.locator('dialog[open]').waitFor({state:'hidden'})
  await search(p).fill('河')
  const B=await p.evaluate(()=>history.state.laPage.visitId)
  await organize(p,title)
  await click(p,'移出档案 · F002');await click(p,'确认移入暂存箱')
  await p.locator('.archive-confirm[open]').waitFor({state:'detached'})
  await back(p);await search(p).waitFor()
  assert.equal(await search(p).inputValue(),'河')
  assert.equal(await p.evaluate(()=>history.state.laPage.visitId),B)
  await back(p);await p.waitForFunction(pos=>history.state.laPosition===pos,origin)
  await p.waitForFunction(()=>document.activeElement?.dataset.row==='entry/F001/')
  assert.equal(await search(p).inputValue(),'')
  assert.match(await button(p,'年月').innerText(),/全部年月/)
  assert.equal(await p.evaluate(()=>history.state.laEpoch),epoch)
  await click(p,'阅读设置');await click(p,'暂存箱（已移出）')
  await click(p.locator('.archive-bin article').filter({hasText:title}),'恢复')
  await click(p,'关闭设置')
  await p.locator('dialog[open]').waitFor({state:'hidden'})
  await p.keyboard.press('Alt+ArrowRight');await p.waitForFunction(id=>history.state.laPage.visitId===id,B)
  assert.equal(await search(p).inputValue(),'河')
  assert.notEqual(await p.evaluate(()=>history.state.laPage.visitId),deleted)
  await back(p);await p.waitForFunction(pos=>history.state.laPosition===pos,origin)
  await search(p).waitFor()
  // Permanent removal uses the same epoch and cannot revive the old entry visit.
  await organize(p,title)
  await click(p,'移出档案 · F002');await click(p,'确认移入暂存箱')
  await p.locator('.archive-confirm[open]').waitFor({state:'detached'})
  await click(p,'阅读设置')
  const disclosure=button(p,'暂存箱（已移出）')
  if(await disclosure.getAttribute('aria-expanded')!=='true')await disclosure.click()
  const bin=p.locator('.archive-bin [data-bin-id=F002]')
  await click(bin,'彻底清除');await click(p,'确认彻底清除')
  await bin.waitFor({state:'detached'})
  assert.equal(await p.evaluate(()=>history.state.laEpoch),epoch)
  await click(p,'关闭设置');await p.locator('dialog[open]').waitFor({state:'hidden'})
  await back(p);await click(p,'只留下的回信')
  await p.waitForFunction(()=>!document.querySelector('.work-sheet'))
  await p.evaluate(()=>window.gate='orphans')
  await headBack(p);await p.waitForFunction(()=>!!window.deliver)
  await click(p,'阅读设置');await click(p,'重置虚构演练集');await click(p,'确认重置')
  await p.locator('.page-stage').waitFor()
  await p.evaluate(async()=>{
    window.deliver()
    await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))
  })
  assert.equal(await p.locator('.page-stage').count(),1)
  assert.notEqual(await p.evaluate(()=>history.state.laEpoch),epoch)
  const resetEpoch=await p.evaluate(()=>history.state.laEpoch)
  await p.evaluate(()=>history.back());await p.waitForFunction(epoch=>history.state?.laPage.kind==='stage' && history.state.laEpoch!==epoch,resetEpoch)
  await click(p,'查阅')
  assert.equal(await search(p).inputValue(),'')
  assert.equal(await tab(p,'手稿').getAttribute('aria-selected'),'true')
}
async function exercise(browser,url,checks){
  const portable=url.startsWith('file:')
  if(!portable)seedHTTP(checks)
  const errors=[],external=[]
  async function page(memory){
    const p=await browser.newPage({viewport:{width:940,height:610},reducedMotion:memory?'reduce':'no-preference'})
    p.setDefaultTimeout(6500)
    p.on('pageerror',e=>errors.push(e.message))
    await p.route('**/*',route=>{
      const u=route.request().url()
      if(u===url || (!portable && u.startsWith(url)) || /^(data|blob):/.test(u))return route.continue()
      external.push(u);return route.abort()
    })
    if(portable){await p.goto(url);await seedFile(p)}
    await p.addInitScript(observe,memory);await p.goto(url)
    await p.locator('.stage-spread').waitFor()
    return p
  }
  const label=portable?'file':'HTTP'
  const memory=await page(true)
  try{await deep(memory,true);console.log(label,'B2-11 PASS')}finally{await memory.close()}
  const p=await page(false)
  try{
    const failed=[]
    for(const [name,test] of [
      ['B2-01/02/04c/09/10 and Reader theme',flashAndCover],
      ['B2-03',p=>deep(p,false)],['B2-04a/b/05/09',manuscript],
      ['B2-04c',reorderedQuotes],['missing paragraph',missingParagraph],['B2-06',resumeModes],
      ['B2-07',delays],['B2-08 pixel/empty',fallbackPositions],
      ['B2-09 interruption',interruptedReturn],['B2-08/12',invalidation]]){
      try{await test(p);console.log(label,name,'PASS')}
      catch(error){console.error(label,name,error);failed.push(error);await p.reload();await p.locator('.stage-spread').waitFor()}
    }
    if(failed.length)throw new Error(failed.length+' failed test groups')
    const writes=await p.evaluate(()=>window.writes)
    assert.deepEqual([...new Set(writes.filter(w=>w.state.laPage.kind==='lookup').map(w=>w.method))].sort(),['pushState','replaceState'])
    for(const {state:{laPage},href} of writes){
      if(laPage.kind==='lookup'){assert.deepEqual(Object.keys(laPage).sort(),['kind','visitId']);assert.ok(laPage.visitId)}
      if(laPage.kind==='entry')assert.equal('para' in laPage,false)
      assert.equal(href,url)
    }
    assert.deepEqual(errors,[]);assert.deepEqual(external,[])
    console.log(label,'errors=0 external=0')
  }finally{await p.close()}
}
withFixture(async(browser,url,_probe,checks)=>{
  const failures=[]
  for(const target of [url,pathToFileURL(artifact).href]){
    try{await exercise(browser,target,checks)}
    catch(error){console.error(target.startsWith('file:')?'file':'HTTP',error);failures.push(error)}
  }
  if(failures.length)throw new AggregateError(failures,'Lookup return checks failed')
}).catch(error=>{console.error(error);process.exitCode=1})
