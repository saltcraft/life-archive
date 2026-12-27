/* Production bundle, disposable HTTP fixture. Run from the repository root. */
const assert=require('node:assert/strict')
const {withFixture}=require('./v11-fixture.cjs')

async function seed(page){
  return page.evaluate(async()=>{
    const get=async path=>{
      const response=await fetch(path,{cache:'no-store'})
      if(!response.ok)throw Error(path+' '+response.status)
      return response.json()
    }
    const s=await get('session')
    if(s.scope!=='fixture'||s.allow_scope_switch)throw Error('expected isolated fixture')
    const post=async(path,payload)=>{
      const r=await fetch(path,{method:'POST',headers:{'Content-Type':'application/json','X-LA-Session-Token':s.session_token},body:JSON.stringify(payload)})
      if(!r.ok)throw Error(path+' '+r.status)
      return r.json()
    }
    const items=[...(await get('catalog')).map(e=>({kind:'entry',id:e.entry_id})),...(await get('photos')).map(p=>({kind:'photo',id:p.photo_id}))]
    await post('trash/move-batch',{items})
    const long='这是一段用来观察纸页行距的虚构样句。'.repeat(5),short='纸角。'
    const save=(route,key,payload)=>post(route,{idempotency_key:key,payload:{...payload,label:'虚构测试资料'}})
    const {id}=await save('imports','stage-2c-entry',{kind:'entry',title_raw:'虚构翻句样本',entry_date:'2026-11-26',paragraphs:[short,long,short]})
    const ids=[]
    for(const [index,text] of [short,long,short].entries()){
      const q=await save('curation','stage-2c-'+index,{kind:'quote',entry_id:id,para_id:id+'-P'+(index+1),char_start:0,char_end:text.length,status:'user_confirmed'})
      ids.push(q.id)
    }
    return ids
  })
}
// Compare coordinates on either side of the synchronous FLIP layout change.
function beginTrace(){
  const copy=document.querySelector('.cover-copy'),measure=copy.querySelector('.quote-measure')
  const anchors=['.quotation','.clue-date','.stage-action'].map(selector=>copy.querySelector(selector))
  const ink=copy.querySelector('#stage-clue'), stack=document.querySelector('.anchor-stack')
  const sample=new Map(), gaps=[]
  const rect=Element.prototype.getBoundingClientRect
  Element.prototype.getBoundingClientRect=function(){
    const box=rect.call(this)
    if(anchors.includes(this))sample.set(this,box.top)
    return box
  }
  const setText=Object.getOwnPropertyDescriptor(Node.prototype,'textContent').set
  let before
  Object.defineProperty(measure,'textContent',{configurable:true,set(value){
    before=anchors.map(el=>sample.get(el));setText.call(this,value)
  }})
  const observer=new MutationObserver(()=>{
    if(before)gaps.push(Math.max(...anchors.map((el,i)=>Math.abs(rect.call(el).top-before[i]))))
    before=undefined
  })
  observer.observe(measure,{childList:true})
  const initialTop=rect.call(anchors[2]).top,initialId=copy.parentElement.dataset.clueId
  let frame,firstMove,swap,travel=0,breath=0,lines=0,clipped=false,animated=false
  function tick(t){
    const action=rect.call(anchors[2]),distance=Math.abs(action.top-initialTop)
    travel=Math.max(travel,distance)
    if(distance>1)firstMove??=t
    if(copy.parentElement.dataset.clueId!==initialId)swap??=t
    const matrix=getComputedStyle(stack).transform
    if(matrix!=='none')breath=Math.max(breath,Math.abs(new DOMMatrixReadOnly(matrix).m42))
    lines=Math.max(lines,Math.round(rect.call(ink).height/parseFloat(getComputedStyle(ink).lineHeight)))
    clipped||=action.bottom>document.querySelector('.stage-footer').getBoundingClientRect().top+1 || document.documentElement.scrollWidth>innerWidth
    animated||=copy.getAnimations({subtree:true}).length>0
    frame=requestAnimationFrame(tick)
  }
  frame=requestAnimationFrame(tick)
  window.stopTrace=()=>{
    cancelAnimationFrame(frame);observer.disconnect();delete measure.textContent;Element.prototype.getBoundingClientRect=rect
    return {gaps,travel,breath,lines,clipped,animated,lead:swap-firstMove}
  }
}
async function run(browser,url){
  const setup=await browser.newPage()
  await setup.goto(url)
  const ids=await seed(setup)
  for(const [width,height,reduced] of [[1440,900,false],[900,700,false],[390,844,false],[900,700,true]]){
    const ctx=await browser.newContext({viewport:{width,height},hasTouch:width===390,reducedMotion:reduced?'reduce':'no-preference'})
    try{
      const page=await ctx.newPage(),errors=[],external=[]
      page.on('pageerror',e=>errors.push(e.message))
      page.on('console',m=>{if(m.type()==='error')errors.push(m.text())})
      page.on('request',r=>{if(!r.url().startsWith(url)&&!r.url().startsWith('data:'))external.push(r.url())})
      const waitId=id=>page.locator('[data-clue-id="'+id+'"]').waitFor()
      const stop=()=>page.evaluate(()=>window.stopTrace())
      await page.goto(url);await page.locator('.quote-spread[data-clue-id]').waitFor()
      await page.getByRole('button',{name:'阅读设置'}).click()
      const dialog=page.getByRole('dialog')
      assert.equal(await dialog.getByText('封面翻句动效',{exact:true}).count(),0)
      assert.equal(await dialog.getByText('翻句时右侧书本联动轻呼吸',{exact:true}).count(),0)
      assert.equal(await dialog.getByRole('checkbox',{name:'短暂折返时续读原段'}).count(),1)
      assert.deepEqual(await page.evaluate(async()=>(await fetch('prefs')).json()),{font:0,resume:true,theme:'light'})
      await page.getByRole('button',{name:'关闭设置'}).click();await dialog.waitFor({state:'hidden'})
      await page.mouse.move(50,240)
      // Closing the dialog can briefly uncover the book under the pointer. Let
      // that independent hover spring settle before measuring the turn pulse.
      await page.waitForFunction(()=>{
        const transform=getComputedStyle(document.querySelector('.anchor-stack')).transform
        return transform==='none' || new DOMMatrixReadOnly(transform).isIdentity
      })
      const id=()=>page.locator('.quote-spread').getAttribute('data-clue-id')
      const trail=[await id()],moves=[]
      for(let i=0;i<3;i++){
        const previous=await id()
        await page.evaluate(beginTrace)
        await page.keyboard.press('ArrowDown')
        await page.waitForFunction(from=>document.querySelector('.quote-spread')?.dataset.clueId!==from,previous)
        await page.waitForTimeout(580)
        trail.push(await id())
        moves.push(await stop())
      }
      assert.equal(new Set(trail.slice(0,3)).size,3)
      const down=trail.findIndex((item,i)=>i>0 && item===ids[1])
      const up=trail.findIndex((item,i)=>i>0 && trail[i-1]===ids[1] && item!==ids[1])
      const same=trail.findIndex((item,i)=>i>0 && item!==ids[1] && trail[i-1]!==ids[1])
      assert.ok(down>0 && up>0 && same>0)
      const [long,short,equal]=[moves[down-1],moves[up-1],moves[same-1]]
      assert.ok(long.lines>=4 && short.travel>=2 && !long.clipped && !short.clipped)
      for(const turn of [long,short]){
        assert.equal(turn.animated,!reduced)
        if(reduced)assert.equal(turn.breath,0)
        else {assert.ok(turn.breath>.5 && turn.breath<=2.8 && turn.lead>0);assert.deepEqual(turn.gaps,[0])}
      }
      assert.equal(equal.travel,0);assert.ok(equal.breath<.05)
      for(let cursor=3;cursor>down;cursor--){
        await page.keyboard.press('ArrowUp');await waitId(trail[cursor-1])
      }
      await page.waitForTimeout(580)
      await page.evaluate(beginTrace)
      const start=Date.now()
      for(let i=0;i<6;i++){await page.mouse.wheel(0,i%2?120:-120);if(i<5)await page.waitForTimeout(150)}
      const elapsed=Date.now()-start
      await waitId(trail[down]);await page.waitForTimeout(550)
      const burst=await stop()
      assert.equal(burst.gaps.length,6);assert.ok(elapsed<1000 && !burst.clipped)
      if(reduced)assert.ok(!burst.animated && burst.breath===0)
      else assert.equal(Math.max(...burst.gaps),0)
      assert.equal(await page.locator('.cover-copy').evaluate(el=>el.getAnimations({subtree:true}).length),0)
      assert.deepEqual(errors,[]);assert.deepEqual(external,[])
      console.log(JSON.stringify({width,height,reduced,leadMs:reduced?null:Math.round(long.lead),wheelMs:elapsed,
        redirectError:reduced?null:Math.max(...burst.gaps),bookPeak:Number(long.breath.toFixed(2)),errors:0,external:0}))
    }finally{await ctx.close()}
  }
  await setup.reload();await setup.getByRole('button',{name:'阅读设置'}).click()
  await setup.getByRole('button',{name:'重置虚构演练集'}).click();await setup.getByRole('button',{name:'确认重置'}).click()
  await setup.waitForFunction(async()=>(await(await fetch('catalog')).json()).length===8 && (await(await fetch('photos')).json()).length===9)
  await setup.close();console.log('fixture reset 8/9')
}
withFixture(run).catch(e=>{console.error(e.stack);process.exitCode=1})
