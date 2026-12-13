/* Run the same reading and curation sequence against two disposable archives. */
const assert=require('node:assert/strict')
const fs=require('node:fs/promises')
const path=require('node:path')
const {pathToFileURL}=require('node:url')
const {artifact}=require('./runtime.cjs')
const {withFixture}=require('./v11-fixture.cjs')

async function checkDateTurns(page){
  await page.emulateMedia({reducedMotion:'no-preference'})
  assert.equal(await page.evaluate(()=>matchMedia('(prefers-reduced-motion: no-preference)').matches),true)
  const dated='虚构测试资料 · F010', undated='虚构测试资料 · F011'

  async function settled(text,hasDate){
    await page.waitForFunction(({text,hasDate})=>{
      const copy=document.querySelector('.quote-spread .cover-copy')
      const ink=copy?.querySelector('#stage-clue')
      if(ink?.textContent!==text || copy.getAnimations({subtree:true}).length) return false
      const dates=copy.querySelectorAll('.clue-date')
      if(dates.length!==Number(hasDate))return false
      const fullyVisible=el=>{
        if(!el || el.getBoundingClientRect().height===0)return false
        for(let node=el;node;node=node.parentElement){
          const style=getComputedStyle(node)
          if(Number(style.opacity)!==1 || style.visibility!=='visible' || style.display==='none')return false
        }
        return true
      }
      return fullyVisible(ink) && (!hasDate || fullyVisible(dates[0].querySelector('.date-ink')))
    },{text,hasDate},{timeout:6000})
  }

  // Confirming the three quotes adds them to the trail in order. Walk back and
  // forward between the two newest quotes without depending on a random draw.
  await settled(undated,false)
  for(const [key,text,hasDate] of [
    ['ArrowUp',dated,true], ['ArrowDown',undated,false],
    ['ArrowUp',dated,true], ['ArrowDown',undated,false],
  ]){
    await page.keyboard.press(key)
    await settled(text,hasDate)
  }

  // Reverse while the newly mounted date is still fading in. Dispatch in the
  // same frame that observes the animation so the interruption is guaranteed.
  await page.keyboard.press('ArrowUp')
  await page.waitForFunction(dated=>{
    const copy=document.querySelector('.quote-spread .cover-copy')
    if(copy?.querySelector('#stage-clue')?.textContent!==dated)return false
    const date=copy.querySelector('.date-ink')
    const fadingIn=date?.getAnimations().some(animation=>
      animation.playState==='running' && Number(animation.effect.getKeyframes()[0]?.opacity)===0)
    if(!fadingIn)return false
    window.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowDown',bubbles:true,cancelable:true}))
    return true
  },dated,{timeout:6000})
  await settled(undated,false)
}

async function exercise(browser,url,portable){
  const context=await browser.newContext({reducedMotion:'reduce',offline:portable})
  const page=await context.newPage()
  const btn=name=>page.getByRole('button',{name,exact:true})
  const errors=[]
  page.on('pageerror',error=>errors.push(error.message))
  try{
    await page.goto(url)
    const cases=[
      ['年','2031','2031年','2031','F009'],
      ['年月','2031-06','2031-06','2031 · 06','F010'],
      ['未注明','','日期未详','日期未详','F011'],
    ]
    for(const [precision,day,group,label,id] of cases){
      await btn('整理').click()
      await btn('收日记').click()
      assert.ok(await page.getByRole('radio',{name:'年月日',exact:true}).isChecked())
      await page.getByRole('radio',{name:precision,exact:true}).check()
      if(day)await page.locator('input[name=date]').fill(day)
      else await page.locator('input[name=date]').waitFor({state:'detached'})
      const body='虚构测试资料 · '+id
      await page.getByLabel('原文',{exact:true}).fill(body)
      await btn('收下日记').click()
      await btn('移出档案 · '+id).waitFor()
      await page.locator('[data-para-body]').first().evaluate(el=>{
        const range=document.createRange()
        range.selectNodeContents(el)
        const selection=getSelection()
        selection.removeAllRanges()
        selection.addRange(range)
      })
      await btn('确认摘句').click()
      await btn('Life Archive').click()
      await page.locator('#stage-clue').filter({hasText:body}).waitFor()
      const date=page.locator('.clue-date')
      if(day)assert.equal(await date.innerText(),label)
      else assert.equal(await date.count(),0)
      assert.equal(await page.locator('.cover-imprint').first().textContent(),
        precision==='年月'?'31 · 06':day)
      await btn('查阅').click()
      await page.locator('section').filter({has:page.getByRole('heading',{name:group,exact:true})})
        .getByRole('button',{name:'无题',exact:true}).click()
      await page.locator('#reader h1.untitled').waitFor()
      assert.equal(await page.locator('#reader h1').innerText(),'无题')
      assert.equal(await page.locator('#reader .entry-date').innerText(),label)
      await btn('Life Archive').click()
    }
    await checkDateTurns(page)
    await btn('查阅').click()
    await btn('无题').first().waitFor()
    const groups=await page.locator('section').filter({has:page.locator('.work-row')}).locator('h2').allTextContents()
    assert.deepEqual(groups.filter(g=>g!=='独立历史回应').slice(0,2),['2031-06','2031年'])
    assert.equal(groups.filter(g=>g!=='独立历史回应').at(-1),'日期未详')
    await btn('整理').click()
    await btn('按篇整理').click()
    await btn('选择篇目').click()
    await page.getByRole('option',{name:'日期未详 · 无题',exact:true}).click()
    await btn('移出档案 · F011').click()
    await btn('确认移入暂存箱').click()
    await btn('阅读设置').click()
    await btn('暂存箱（已移出）').click()
    const bin=page.locator('[data-bin-id="F011"]')
    await bin.waitFor()
    assert.match(await bin.innerText(),/无题 · 日期未详/)
    await btn('重置虚构演练集').click()
    await btn('确认重置').click()
    await page.locator('.page-stage .stage-spread').waitFor()
    const counts=await page.evaluate(async portable=>{
      if(!portable)return Promise.all(['catalog','photos'].map(async route=>(await(await fetch(route)).json()).length))
      const seed=document.getElementById('portable-seed')
      const state=JSON.parse(localStorage.getItem('la.portable.1.'+seed.dataset.version+'.'+location.pathname))
      return [state.entries.length,state.photos.length]
    },portable)
    assert.deepEqual(counts,[8,9])
    assert.deepEqual(errors,[])
    console.log(portable?'portable':'HTTP','year/month/unknown, reader, quote, imprint, grouping, trash and normal-motion date turns with interruption PASS; pageerrors=0 reset=8/9')
  }catch(error){
    if(errors.length)throw new Error('Browser page errors: '+errors.join(' | '),{cause:error})
    throw error
  }finally{await context.close()}
}
withFixture(async(browser,url,probe,checks)=>{
  await exercise(browser,url,false)
  const area=await fs.mkdtemp(path.join(checks,'v13-portable-'))
  const demo=path.join(area,'demo.html')
  try{
    await fs.copyFile(artifact,demo)
    await exercise(browser,pathToFileURL(demo).href,true)
  }finally{await fs.rm(demo,{force:true});await fs.rmdir(area)}
}).catch(error=>{console.error(error);process.exitCode=1})
