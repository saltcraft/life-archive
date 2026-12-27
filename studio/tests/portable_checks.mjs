/* Exercise the exported file in a new Chrome context, without a backend. */
import {createRequire} from 'node:module'

const require=createRequire(import.meta.url)
const assert=require('node:assert/strict')
const fs=require('node:fs/promises'), os=require('node:os'), path=require('node:path')
const {pathToFileURL,fileURLToPath}=require('node:url')
const {chromium}=require(process.env.LA_PLAYWRIGHT || 'playwright')
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const {version}=require('../frontend/package.json')
const artifact=process.env.LA_PORTABLE_FILE ? path.resolve(process.env.LA_PORTABLE_FILE)
  : path.join(root,'portable_demo','life-archive-demo-v'+version+'.html')

export async function exercise(browser,file,restricted){
  const url=pathToFileURL(file).href,ctx=await browser.newContext({offline:true,serviceWorkers:'block'})
  try{
    if(restricted)await ctx.addInitScript(mode=>{
      for(const method of ['pushState','replaceState'])History.prototype[method]=()=>{throw new DOMException('disabled','SecurityError')}
      Object.defineProperty(Crypto.prototype,'randomUUID',{value:undefined})
      const originalGet=Object.getOwnPropertyDescriptor(window,'localStorage')
      const originalSet=Storage.prototype.setItem
      window.restoreTestStorage=()=>{
        if(mode==='blocked')Object.defineProperty(window,'localStorage',originalGet)
        else Storage.prototype.setItem=originalSet
      }
      if(mode==='blocked')Object.defineProperty(window,'localStorage',{get(){throw new DOMException('disabled','SecurityError')}})
      else Storage.prototype.setItem=()=>{throw new DOMException('full','QuotaExceededError')}
    },restricted)
    const page=await ctx.newPage()
    page.setDefaultTimeout(7000)
    const errors=[],requests=[]
    page.on('pageerror',e=>errors.push(e.message))
    page.on('console',m=>{if(m.type()==='error')errors.push(m.text())})
    page.on('request',r=>{if(r.url()!==url && !/^(data|blob):/.test(r.url()))requests.push(r.url())})
    await page.goto(url)
    await page.waitForSelector('.masthead')
    assert.equal(await page.locator('.window-controls,meta[name="la-desktop-frame"]').count(),0)
    if(!restricted){
      await page.locator('#portable-seed').evaluate(seed=>{
        const key='la.portable.1.'+seed.dataset.version+'.'+location.pathname+'.prefs'
        localStorage.setItem(key,JSON.stringify({font:3,resume:false,stage_motion:2,book_breath:false}))
      })
      await page.reload()
    }
    const btn=n=>page.getByRole('button',{name:n,exact:true}), home=()=>page.locator('.signature').click()
    const pick=async id=>{await btn('整理').click();await btn('按篇整理').click();await btn('选择篇目').click()
      const e=seed.entries.find(e=>e.entry_id===id)
      await page.getByRole('option',{name:e?e.entry_date.replaceAll('-',' · ')+' · '+e.title_raw:'2026 · 11 · 25 · 虚构测试资料',exact:true}).click()}
    const settings=()=>btn('阅读设置').click(),close=()=>btn('关闭设置').click()
    await page.locator('.fixture-label').waitFor()
    assert.equal(await page.locator('.workspace-switch,script[src],link[rel=stylesheet]').count(),0)
    const seed=await page.locator('#portable-seed').evaluate(el=>JSON.parse(el.textContent))
    assert.equal(seed.entries.length,8);assert.equal(seed.photos.length,9)
    const warned=async()=>{
      if(!restricted)return
      const alert=page.locator('[data-storage-degraded="'+restricted+'"]')
      await alert.waitFor()
      assert.match(await alert.textContent(),/仅本次打开有效、刷新后会丢失，请勿在此存放真实日记/)
      await page.locator('[data-tone="warn"]').filter({hasText:'仅本次打开有效（未写入本地存储）'}).waitFor()
      assert.equal(await page.getByText('已保存',{exact:true}).count(),0)
    }
    assert.equal(await page.locator('[data-storage-degraded]').count(),0)
    for(const [width,height] of [[1280,720],[390,844],[360,568]]){
      await page.setViewportSize({width,height})
      assert.equal(await page.locator('.fixture-label').evaluate(el=>{
        const a=el.getBoundingClientRect()
        if(Math.abs((a.left+a.right)/2-innerWidth/2)>1 || Math.abs(innerHeight-a.bottom-6)>1)return true
        return ['.steps'].some(selector=>{
          const b=document.querySelector(selector).getBoundingClientRect()
          return a.left<b.right && a.right>b.left && a.top<b.bottom+4 && a.bottom>b.top-4
        })
      }),false)
    }
    await page.setViewportSize({width:1280,height:720})
    const stage=page.locator('.stage-spread[data-clue-id]')
    const stageId=()=>stage.getAttribute('data-clue-id')
    await stage.waitFor()
    assert.ok(await btn('上一条').isDisabled())
    assert.equal(await page.locator('[data-storage-degraded]').count(),0)
    assert.doesNotMatch(await page.locator('.stage-footer').textContent(), /\d|[／/]/)
    const firstClue=await stageId()
    await btn('下一条').click()
    await page.waitForFunction(id=>{
      const item=document.querySelector('.stage-spread')
      return item && item.dataset.clueId!==id
    },firstClue)
    const secondClue=await stageId()
    await btn('上一条').click()
    await page.waitForFunction(id=>document.querySelector('.stage-spread')?.dataset.clueId===id,firstClue)
    assert.ok(await btn('上一条').isDisabled())
    await btn('下一条').click()
    await page.waitForFunction(id=>document.querySelector('.stage-spread')?.dataset.clueId===id,secondClue)
    if(!restricted){
      const key=await page.evaluate(()=>localStorage.getItem('la.lastFirstClue.fixture'))
      assert.match(key,/^[qp]:/)
      await page.reload();await stage.waitFor()
      assert.notEqual(await page.evaluate(()=>localStorage.getItem('la.lastFirstClue.fixture')),key)
    }
    for(let i=0;i<80 && !(await stageId()).startsWith('F001-');i++){
      const before=await stageId()
      await btn('下一条').click()
      await page.waitForFunction(id=>{const item=document.querySelector('.stage-spread[data-clue-id]');return item && item.dataset.clueId!==id},before)
    }
    assert.match(await stageId(),/^F001-/)
    assert.match(await page.locator('.clue-date').textContent(), /\d{4}/)
    if(!restricted){
      const button=page.locator('#stage-open')
      await button.evaluate(el=>Promise.allSettled([
        ...el.closest('.cover-copy').getAnimations({subtree:true}),
        ...el.closest('.stage-spread').getAnimations(),
      ].map(animation=>animation.finished)))
      const rect=await button.boundingBox()
      for(const [x,y,dx,dy] of [[-1,0,'-100%','0%'],[1,0,'100%','0%'],[0,-1,'0%','-100%'],[0,1,'0%','100%']]){
        const cx=rect.x+rect.width/2,cy=rect.y+rect.height/2
        await page.mouse.move(cx+x*(rect.width/2+5),cy+y*(rect.height/2+5))
        // DirectionalButton only samples the next edge once the previous ink has withdrawn.
        await page.waitForFunction(()=>{
          const el=document.querySelector('#stage-open')
          return el&&!el.hasAttribute('data-filled')&&!el.querySelector('.button-inverse').getAnimations().length
        })
        await page.mouse.move(cx+x*(rect.width/2-4),cy+y*(rect.height/2-4))
        assert.deepEqual(await button.evaluate(el=>[el.style.getPropertyValue('--fill-x'),el.style.getPropertyValue('--fill-y')]),[dx,dy])
      }
      await page.locator('.slip-target').hover()
      await page.locator('.preview-slip[data-open=true]').waitFor()
    }
    await page.locator('#stage-anchor').hover({position:{x:25,y:25}})
    await page.waitForFunction(()=>!document.querySelector('[data-opening]') && Math.abs(new DOMMatrixReadOnly(getComputedStyle(document.querySelector('.anchor-stack')).transform).m41)>1)
    await page.locator('#stage-open').click()
    await page.locator('#reader [data-para]').first().waitFor()
    const hero=page.locator('#reader .entry-hero img')
    await hero.evaluate(img=>img.decode())
    assert.ok(await hero.evaluate(img=>img.getBoundingClientRect().height<=Math.min(innerHeight*.46,420)+.01))
    assert.ok(await page.locator('#reader h1').evaluate(el=>{const r=el.getBoundingClientRect();return r.top>=0 && r.bottom<=innerHeight}))
    const firstParagraph=await page.locator('#reader .prose p').first().boundingBox()
    assert.ok(firstParagraph.y>=0 && firstParagraph.y+firstParagraph.height<=720,JSON.stringify(firstParagraph))
    await page.locator('#reply-spine').click()
    await page.locator('#reply table').waitFor()
    assert.equal(await page.locator('#reply blockquote').count(),2)
    await page.keyboard.press('Escape');await page.locator('.page-entry').waitFor()
    if(restricted){
      await page.keyboard.press('Alt+ArrowRight');await page.locator('#reply table').waitFor()
      await page.keyboard.press('Alt+ArrowLeft');await page.locator('.page-entry').waitFor()
    }
    await home();await settings()
    if(!restricted){
      assert.equal(await page.locator('.font-options button').nth(3).getAttribute('aria-pressed'),'true')
      assert.equal(await page.getByRole('checkbox',{name:'短暂折返时续读原段'}).isChecked(),false)
      assert.equal(await page.getByText('封面翻句动效',{exact:true}).count(),0)
    }
    const prefWarning=page.getByRole('dialog').getByText('当前修改仅本次打开有效、刷新后会丢失。')
    assert.equal(await prefWarning.count(),restricted==='blocked'?1:0)
    await page.locator('.font-options button').nth(2).click();await warned()
    if(restricted){
      await prefWarning.waitFor()
      const bounds=await page.locator('dialog[open] .save-toast').evaluate(el=>{
        const dialog=el.closest('dialog'),box=dialog.getBoundingClientRect(),toast=el.getBoundingClientRect()
        return [toast.left>=box.left,toast.right<=box.right,dialog.scrollWidth<=dialog.clientWidth+1]
      })
      assert.deepEqual(bounds,[true,true,true])
    }
    await close()
    await btn('查阅').click()
    await page.getByLabel('原文字句').fill(seed.paragraphs[0].text_raw.trim().slice(0,8))
    await page.locator('.hit').first().waitFor()
    await page.getByLabel('原文字句').fill('')
    await page.locator('.work-row').filter({has:page.locator('small',{hasText:'FO01'})}).getByRole('button').click()
    await page.locator('#reply aside').waitFor()
    await home();await btn('照片').click()
    await page.locator('.album-open').first().click()
    await page.locator('.mounted-photo').waitFor();await btn('下一张').click()
    await page.getByText('2 / 6',{exact:true}).waitFor()
    await btn('返回照片页').click();await btn('散照').click()
    await page.locator('.singles-wall .gallery-print').first().waitFor()
    assert.equal(await page.locator('.singles-wall .gallery-print').count(),3)
    await btn('打开 FP07').click();await page.locator('.mounted-photo').waitFor()
    await btn('返回照片页').click()
    await btn('导入照片').click()
    const files=await page.evaluate(()=>{
      const c=document.createElement('canvas');c.width=7;c.height=5
      return ['image/png','image/jpeg','image/webp'].map(mime=>c.toDataURL(mime).split(',')[1])
    })
    await page.locator('input[type=file]').setInputFiles(files.map((v,i)=>({
      name:'sample.'+['png','jpg','webp'][i],mimeType:['image/png','image/jpeg','image/webp'][i],buffer:Buffer.from(v,'base64')})))
    await btn('确认导入').click()
    await warned();await page.locator('[data-album-id=FS02] .album-open').click()
    await page.locator('.mounted-photo').waitFor()
    assert.equal(await page.locator('.mounted-photo').evaluate(im=>im.naturalWidth),7)
    await home();await pick('F002')
    const nextEntry=btn('下一篇 ›')
    const entryAfter=await nextEntry.getAttribute('title')
    assert.ok(entryAfter)
    await nextEntry.click()
    const neighbor=seed.entries.find(e=>e.entry_date.replaceAll('-',' · ')+' · '+e.title_raw===entryAfter)
    assert.ok(neighbor)
    await btn('移出档案 · '+neighbor.entry_id).waitFor()
    await btn('‹ 上一篇').click()
    await btn('移出档案 · F002').waitFor()
    await page.locator('[data-para-body]').first().evaluate(el=>{
      const r=document.createRange();r.selectNodeContents(el);getSelection().removeAllRanges();getSelection().addRange(r)
    })
    await btn('确认摘句').click();await warned()
    await page.locator('[data-clue-id="FQ009"]').waitFor({state:'attached'})
    await home();await page.locator('[data-clue-id="FQ009"]').waitFor()
    await pick('F002')
    await page.locator('.collected-list article').last().hover()
    await page.locator('.collected-list button').last().click();await btn('确认移出').click()
    await page.waitForFunction(()=>document.querySelectorAll('.collected-list article').length===1)
    await btn('移出档案 · F002').click();await btn('确认移入暂存箱').click()
    await settings();await page.getByText('暂存箱（已移出）',{exact:true}).click()
    await page.locator('[data-bin-id=F002]').getByRole('button',{name:'恢复',exact:true}).click()
    await page.getByText('暂存箱是空的。',{exact:true}).waitFor()
    await close()
    await btn('照片').click();await btn('散照').click();await btn('管理').click();await btn('全选当前').click()
    await btn('移出所选（3）').click();await btn('确认移入暂存箱').click()
    await settings();await btn('暂存箱（已移出）').click();await btn('恢复全部').click();await btn('确认恢复全部').click()
    await page.getByText('暂存箱是空的。',{exact:true}).waitFor();await close()
    await btn('勾选 FP08').click();await btn('移出所选（1）').click();await btn('确认移入暂存箱').click()
    await settings();await btn('暂存箱（已移出）').click();await btn('清空暂存箱').click();await btn('确认清空').click()
    await page.getByText('暂存箱是空的。',{exact:true}).waitFor();await close()
    if(!restricted){
      await page.reload();await page.locator('.fixture-label').waitFor();await settings()
      assert.equal(await page.locator('.font-options button').nth(2).getAttribute('aria-pressed'),'true')
      assert.equal(await page.getByRole('checkbox',{name:'短暂折返时续读原段'}).isChecked(),false)
      assert.deepEqual(await page.locator('#portable-seed').evaluate(seed=>JSON.parse(
        localStorage.getItem('la.portable.1.'+seed.dataset.version+'.'+location.pathname+'.prefs'))),{font:2,resume:false,theme:'light'})
      await close();await btn('照片').click();await page.locator('[data-album-id=FS02]').waitFor()
    }
    if(restricted){
      await btn('整理').click();await btn('收日记').click()
      await page.getByLabel('原题（可选）',{exact:true}).fill('虚构存储测试')
      await page.getByLabel('篇目日期',{exact:true}).fill('2026-11-29')
      await page.getByLabel('原文',{exact:true}).fill('虚构测试资料')
      await btn('收下日记').click();await page.locator('.quote-invitation').waitFor();await warned()
    }
    if(!restricted){
      await pick('F005');await btn('确认候选').click()
      await page.locator('[data-clue-id="F005-Q1"]').waitFor({state:'attached'})
      await btn('提醒').click()
      const reminders=page.getByRole('tablist',{name:'提醒类别'})
      await reminders.waitFor()
      assert.deepEqual(await reminders.getByRole('tab').allTextContents(),['待摘句','未关联回应'])
      await reminders.getByRole('tab',{name:'未关联回应'}).click()
      await btn('暂不关联').first().waitFor()
      await reminders.getByRole('tab',{name:'待摘句'}).click()
      await btn('暂不摘句').first().click()
      await btn('暂不处理（1）').click()
      await btn('恢复提醒').first().click()
      await btn('收日记').click()
      await page.getByLabel('原题（可选）',{exact:true}).fill('虚构测试资料')
      await page.getByLabel('篇目日期',{exact:true}).fill('2026-11-25')
      await page.getByLabel('原文',{exact:true}).fill('虚构暂存箱清除验证段落\n\n先读这行————————再读这行')
      await btn('收下日记').click()
      await btn('历史回应').click()
      await page.getByLabel('回应原题').fill('虚构测试资料')
      await page.getByLabel('回应全文').fill('虚构测试资料')
      await btn('保存回应').click()
      await btn('选择照片').click();await page.getByRole('option',{name:'FP10',exact:true}).click()
      await btn('确认照片及位置').click()
      await btn('查阅').click()
      await page.locator('.work-row').filter({has:page.locator('small',{hasText:'F009'})}).getByRole('button').click()
      await page.locator('#reader .source-detail').waitFor()
      const rule=page.locator('#reader .prose-rule')
      assert.equal(await rule.textContent(),'————————')
      const onOwnLine=await rule.evaluate(el=>{
        const line=document.createRange()
        const box=el.getBoundingClientRect()
        line.selectNode(el.previousSibling)
        const before=line.getBoundingClientRect()
        line.selectNode(el.nextSibling)
        const after=line.getBoundingClientRect()
        return before.bottom<=box.top && box.bottom<=after.top
      })
      assert.ok(onOwnLine)
      await page.locator('#reply-spine').click()
      await page.locator('#reply .prose').waitFor();await home()
      await pick('F009');await btn('移出档案 · F009').click();await btn('确认移入暂存箱').click()
      await settings();await page.getByText('暂存箱（已移出）',{exact:true}).click()
      await page.locator('[data-bin-id=F009]').getByRole('button',{name:'彻底清除'}).click()
      await btn('确认彻底清除').click();await page.getByText('暂存箱是空的。',{exact:true}).waitFor()
      assert.equal(await page.evaluate(()=>Object.entries(localStorage)
        .some(([key,value])=>key.startsWith('la.portable.') && value.includes('虚构暂存箱清除验证段落'))),false)
      assert.equal(await page.locator('.settings-panel').getByText('偶遇权重与抽样预览').count(),0)
      await close()
    }
    await settings();await btn('重置虚构演练集').click();await btn('确认重置').click()
    await stage.waitFor()
    assert.ok(await btn('上一条').isDisabled())
    const first=await stageId()
    assert.ok(seed.photos.some(p=>p.photo_id===first)||seed.quotes.some(q=>q.quote_id===first && q.status==='user_confirmed'))
    await btn('查阅').click();await page.locator('.work-row').first().waitFor()
    assert.equal(await page.locator('.work-row').count(),9)
    await btn('照片').click();await page.locator('.album-open').waitFor()
    assert.equal(await page.locator('.gallery-album').count(),1)
    if(restricted){
      await warned()
      await page.evaluate(()=>window.restoreTestStorage())
      await settings();await btn('重置虚构演练集').click();await btn('确认重置').click()
      await page.locator('[data-storage-degraded]').waitFor({state:'detached'})
      await page.locator('.save-toast[data-tone=ok]').waitFor()
      assert.deepEqual(await page.locator('#portable-seed').evaluate(seed=>{
        const key='la.portable.1.'+seed.dataset.version+'.'+location.pathname
        const data=JSON.parse(localStorage.getItem(key))
        return [data.entries.length,data.photos.length,JSON.parse(localStorage.getItem(key+'.prefs')).font]
      }),[8,9,2])
    }
    assert.deepEqual(errors,[]);assert.deepEqual(requests,[])
    console.log(restricted||'normal','file:// PASS; console/page errors=0; external/sibling requests=0')
  }finally{await ctx.close()}
}
async function checkLegacy(browser,file){
  const ctx=await browser.newContext({offline:true,serviceWorkers:'block'})
  try{
    const page=await ctx.newPage()
    await page.goto(pathToFileURL(file).href)
    const version=await page.locator('#portable-seed').getAttribute('data-version')
    assert.equal(version,'b7ad62f539912dd6') // Public v1.2.0 seed
    await page.evaluate(()=>{
      const seed=JSON.parse(document.getElementById('portable-seed').textContent)
      for(const entry of seed.entries)delete entry.date_precision
      seed.entries[0].title_raw='虚构测试资料 · 旧版存档'
      const key='la.portable.1.b7ad62f539912dd6.'+location.pathname
      localStorage.setItem(key,JSON.stringify({...seed,bin:[],sequences:{},receipts:{}}))
      localStorage.setItem(key+'.prefs',JSON.stringify({font:2,resume:false}))
    })
    await page.reload()
    await page.getByRole('button',{name:'查阅',exact:true}).click()
    await page.getByRole('button',{name:'虚构测试资料 · 旧版存档',exact:true}).click()
    await page.locator('#reader h1').filter({hasText:'旧版存档'}).waitFor()
    await page.getByRole('button',{name:'阅读设置',exact:true}).click()
    assert.equal(await page.locator('.font-options button').nth(2).getAttribute('aria-pressed'),'true')
    console.log('v1.2.0 storage key, pre-v4 entry and reading preferences PASS')
  }finally{await ctx.close()}
}
async function run(){
  const temp=await fs.mkdtemp(path.join(os.tmpdir(),'la-portable-'))
  const copy=path.join(temp,'demo.html')
  const browser=await chromium.launch({executablePath:process.env.LA_TEST_BROWSER || undefined,
    headless:true,args:['--disable-background-networking','--disable-crash-reporter']})
  try{
    await checkLegacy(browser,artifact)
    await exercise(browser,artifact,null)
    await fs.copyFile(artifact,copy)
    assert.deepEqual(await fs.readdir(temp),['demo.html'])
    await exercise(browser,copy,'blocked');await exercise(browser,copy,'quota')
  }finally{
    await browser.close();await fs.rm(copy,{force:true});await fs.rmdir(temp)
  }
}
if (process.argv[1] && import.meta.url===pathToFileURL(path.resolve(process.argv[1])).href) {
  run().catch(e=>{console.error(e);process.exitCode=1})
}
