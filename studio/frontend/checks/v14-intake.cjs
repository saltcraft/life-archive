/* 虚构测试资料. Exercise public adapter contracts, then the actual built applications. */
const assert=require('node:assert/strict')
const path=require('node:path')
const {execFileSync}=require('node:child_process')
const {pathToFileURL}=require('node:url')
const {python,artifact}=require('./runtime.cjs')
const {withFixture,entryWithReply}=require('./v11-fixture.cjs')

async function bundle(){
  const {build}=await import('vite')
  const [result]=await build({configFile:false,logLevel:'error',build:{write:false,minify:false,
    lib:{entry:path.resolve(__dirname,'../src/api/localDemoAdapter.ts'),name:'BatchTest',formats:['iife']}}})
  return result.output[0].code
}

async function contract(page,code){
  await page.evaluate(code+'\nwindow.TestAdapter=BatchTest.LocalDemoAdapter')
  const result=await page.evaluate(async()=>{
    const api=new window.TestAdapter(),writer=new window.TestAdapter()
    const file=(s,name)=>new File([s],name)
    const preview=()=>api.previewBatch([file('fiction entry','a.txt'),file('---\nresponse_id: r\n---\nfiction reply','r.md')])
    const p=await preview(),request={items:[{id:'0'}],responses:[{id:'r0'}],preview_token:p.preview_token,idempotency_key:'test'}
    async function fail(req,status,code){
      const before=JSON.stringify(localStorage)
      try{await api.commitBatch(req)}catch(e){
        if(e.status!==status||e.code!==code||JSON.stringify(localStorage)!==before)throw Error('contract '+code+' '+e.code)
        return e
      }
      throw Error('unexpected write instead of '+code)
    }
    async function insert(n){
      const {id}=await writer.save({kind:'entry',paragraphs:['fiction entry'],date_precision:'unknown'},'diary'+n)
      await writer.save({kind:'response',title_raw:'test',entry_ids:[id],blocks:[{type:'paragraph',text:'fiction reply'}]},'reply'+n)
    }
    await insert(1)
    const first=await fail(request,409,'duplicate_changed')
    await insert(2)
    request.conflict_token=first.conflict_token
    request.idempotency_key='retry'
    const second=await fail(request,409,'duplicate_changed')
    request.conflict_token=second.conflict_token
    request.idempotency_key='confirmed'
    const saved=await api.commitBatch(request)
    const next=await preview()
    const clock=Date.now
    Date.now=()=>clock()+900001
    try{
      const retry=await api.commitBatch(request)
      await fail({...request,responses:[]},409,'idempotency_conflict')
      await fail({...request,idempotency_key:'expired',preview_token:next.preview_token},410,'preview_expired')
      await fail({...request,items:[] ,responses:[]},400,'invalid_confirmation')
      await fail({...request,items:[{id:'0',backfill_note:'纸'.repeat(90000)}]},413,'payload_too_large')
      await api.resetFixture()
      return {saved,retry,first:first.conflicts,second:second.conflicts,same:p.items[0].identity===next.items[0].identity}
    }finally{Date.now=clock}
  })
  assert.deepEqual(result.saved,result.retry)
  assert.deepEqual(result.first.map(x=>x.target_ids.length),[1,1])
  assert.deepEqual(result.second.map(x=>x.target_ids.length),[2,2])
  assert.ok(result.same)
}

// Keep nested containers entirely in memory. A flattened path or first-match
// policy would make the two CSV records or renamed ZIP members indistinguishable.
let expectedKeys
async function identities(page,portable){
  const samples=JSON.parse(execFileSync(python,['-E','-B','-X','utf8','-c',String.raw`
import base64, json
from studio.tests.test_v13_batch_import import zipped
def sample(name, body):
    raw=zipped([(name,zipped([("Data.csv",b"body\nfiction\nfiction\n"+body)]))])
    return base64.b64encode(raw).decode()
print(json.dumps([sample("Part.zip",b""),sample("Part.zip",b""),sample("part.zip",b""),sample("Part.zip",b"new\n")]))
`],{encoding:'utf8'}))
  const keys=await page.evaluate(async({samples,portable})=>{
    const result=[]
    const api=portable?new window.TestAdapter():undefined
    const session=portable?null:await (await fetch('session')).json()
    for(const sample of samples){
      const file=new File([Uint8Array.from(atob(sample),c=>c.charCodeAt(0))],'Outer.zip')
      let preview
      if(portable)preview=await api.previewBatch([file])
      else{
        const body=new FormData()
        body.append('manifest',JSON.stringify([file.name]));body.append('files',file)
        const headers={'X-LA-Session-Token':session.session_token}
        preview=await (await fetch('imports/batch-preview',{method:'POST',headers,body})).json()
        await fetch('imports/batch-cancel',{method:'POST',headers:{...headers,'Content-Type':'application/json'},
          body:JSON.stringify({preview_token:preview.preview_token})})
      }
      result.push(preview.items.map(i=>i.identity))
    }
    return result
  },{samples,portable})
  assert.equal(new Set(keys[0]).size,2)
  assert.match(keys[0][0],/^[a-f0-9]{64}$/)
  assert.deepEqual(keys[0],keys[1])
  assert.notDeepEqual(keys[0],keys[2])
  assert.notDeepEqual(keys[0],keys[3])
  if(portable)assert.deepEqual(keys,expectedKeys)
  else expectedKeys=keys
}

async function exercise(browser,url,portable,code){
  const ctx=await browser.newContext({offline:portable,serviceWorkers:'block',reducedMotion:'reduce'})
  const page=await ctx.newPage(),errors=[],external=[]
  page.setDefaultTimeout(5000)
  page.on('pageerror',e=>errors.push(e.message))
  page.on('request',r=>{if(/^https?:/.test(r.url()) && (portable||new URL(r.url()).origin!==new URL(url).origin))external.push(r.url())})
  const btn=name=>page.getByRole('button',{name,exact:true})
  const tab=name=>page.getByRole('tab',{name,exact:true})
  const label=name=>page.getByLabel(name,{exact:true})
  const enter=async()=>{await btn('整理').click();await btn('收日记').click()}
  const dirty=()=>page.evaluate(()=>!window.dispatchEvent(new Event('beforeunload',{cancelable:true})))
  async function reset(){
    await btn('阅读设置').click();await btn('重置虚构演练集').click();await btn('确认重置').click()
    await page.locator('.settings-panel[open]').waitFor({state:'hidden'})
    await page.locator('.page-stage .stage-spread').waitFor()
    assert.equal(await dirty(),false)
  }
  async function bridge(){
    await page.addInitScript(()=>{
      const host=new EventTarget(),calls=[]
      // Headless Chromium may omit the chrome namespace entirely.
      window.chrome??={}
      Object.defineProperty(window.chrome,'webview',{value:host})
      window.calls=calls
      window.pywebview={api:{
        set_dirty:async(...args)=>calls.push(['dirty',...args]),
        close_prompt_ack:async(...args)=>{calls.push(['ack',...args]);return args[0]!==3},
        close_prompt_result:async(...args)=>calls.push(['result',...args]),
      }}
      window.askClose=token=>host.dispatchEvent(new MessageEvent('message',{data:{type:'close_request',token}}))
    })
    await page.reload()
    await enter()
    await page.evaluate(()=>window.askClose(1))
    await label('原文').fill('虚构测试资料 · 仅内存')
    assert.equal(await dirty(),false)
    await page.evaluate(()=>window.askClose(2))
    const prompt=page.getByRole('dialog',{name:'离开前确认'})
    await prompt.waitFor()
    assert.ok(await btn('继续编辑').evaluate(n=>n===document.activeElement))
    await page.keyboard.press('Escape')
    await prompt.waitFor({state:'hidden'})
    await page.evaluate(()=>window.askClose(3)) // expired token, fallback owns the decision
    assert.equal(await prompt.count(),0)
    await page.evaluate(()=>window.askClose(4))
    await btn('放弃并关闭').click()
    const calls=await page.evaluate(()=>window.calls)
    const reports=calls.filter(([name])=>name==='dirty')
    assert.ok(reports.every((row,i)=>row.length===3&&typeof row[1]==='boolean'&&Number.isSafeInteger(row[2])&&(!i||reports[i-1][2]<row[2])))
    assert.equal(reports.at(-1)[1],true)
    assert.deepEqual(calls.filter(([name])=>name!=='dirty'),[
      ['result',1,true],['ack',2],['result',2,false],['ack',3],['ack',4],['result',4,true]])
    await page.locator('.work-form textarea[name=body]').fill('')
    assert.equal(await page.evaluate(()=>window.calls.at(-1)[1]),false)
  }
  async function polish(){
    const failures=[]
    const expect=(ok,description)=>{if(!ok)failures.push(description)}
    const body=page.locator('.work-form textarea[name=body]'),date=label('篇目日期')
    const outline=el=>el.evaluate(n=>getComputedStyle(n).outlineStyle)
    const active=el=>el.evaluate(n=>document.activeElement===n)
    await enter()
    await body.click()
    for(const key of ['Enter','Space','ArrowLeft','ArrowRight','ArrowUp','ArrowDown']){
      await page.keyboard.press(key)
      expect(await page.locator('.studio').getAttribute('data-input')==='pointer',key+' changed focus mode')
    }
    expect(await outline(body)==='none','textarea outline')
    await page.keyboard.press('Tab')
    assert.equal(await page.locator('.studio').getAttribute('data-input'),'keyboard')
    expect(await outline(label('补录说明（可选）'))==='none','keyboard input outline')
    await tab('手写一篇').focus()
    await page.keyboard.press('End')
    expect(await outline(tab('批量导入'))==='none','tab outline')
    await page.keyboard.press('Home')
    expect(await body.evaluate(n=>n.form.noValidate),'native validation')
    await date.fill('2031-01-01')
    await body.fill('虚构测试资料 · 校验')
    await btn('预览排版').click()
    const style=await page.locator('.draft-preview h1.untitled').evaluate(el=>{
      const s=getComputedStyle(el),probe=document.createElement('span')
      probe.style.color='var(--muted)';el.append(probe)
      const matches=s.color===getComputedStyle(probe).color
      probe.remove()
      return [s.fontWeight,matches]
    })
    expect(style[0]==='400'&&style[1],'untitled '+JSON.stringify(style))
    await btn('返回修改').click()
    async function failSave(path,button,message){
      if(portable)await page.evaluate(()=>{
        const original=crypto.subtle.digest
        crypto.subtle.digest=async()=>{crypto.subtle.digest=original;throw Error('fixture')}
      })
      else await page.route('**/'+path,r=>r.abort(),{times:1})
      await btn(button).click()
      await page.getByText(message).waitFor()
      assert.ok(await dirty())
    }
    await failSave('imports','收下日记','收纳未确认，请按原内容重试。')
    await body.fill('');await date.fill('')
    expect(!await dirty(),'empty failed diary dirty')
    await reset()
    await btn('整理').click()
    await page.locator('.reminder-title').first().waitFor()
    expect(await tab('待摘句').count()===1,'missing reminder tabs')
    await page.locator('.reminder-title').first().click()
    await btn('历史回应').click()
    const title=label('回应原题'),reply=page.locator('.response-intake textarea')
    await title.fill('虚构测试资料');await reply.fill('虚构回应')
    await failSave('curation','保存回应','保存失败，可再次提交。')
    await title.fill('');await reply.fill('')
    expect(!await dirty(),'empty failed response dirty')
    await reply.fill('虚构草稿')
    await page.locator('.entry-tools .move-out').click();await btn('确认移入暂存箱').click()
    await page.locator('.archive-confirm[open]').waitFor({state:'hidden'})
    expect(!await dirty(),'archived response dirty')
    await reset()
    assert.deepEqual(failures,[])
    await btn('整理').click()
    await tab('待摘句').focus()
    for(const [key,name] of [['ArrowRight','未关联回应'],['ArrowLeft','待摘句'],['End','未关联回应'],['Home','待摘句']]){
      await page.keyboard.press(key)
      assert.ok(await active(tab(name)))
      assert.equal(await tab(name).getAttribute('aria-selected'),'true')
      assert.equal(await outline(tab(name)),'none')
    }
    assert.equal(await btn('暂不处理（0）').count(),0)
    await btn('暂不摘句').first().click()
    assert.equal(await btn('暂不处理（1）').getAttribute('aria-expanded'),'false')
    await tab('未关联回应').click()
    assert.equal(await btn('暂不处理（1）').count(),0)
    await tab('待摘句').click()
    await btn('暂不处理（1）').click();await btn('恢复提醒').click()
    await page.locator('.save-toast').filter({hasText:'已恢复提醒'}).waitFor()
    await btn('暂不处理（1）').waitFor({state:'hidden'})
    await btn('收日记').click()
    async function invalid(button,field,text){
      await button.click()
      await page.locator('.field-error').filter({hasText:text}).waitFor()
      assert.ok(await active(field))
      assert.equal(await field.getAttribute('aria-invalid'),'true')
    }
    const preview=btn('预览排版')
    await invalid(preview,date,'YYYY-MM-DD')
    await date.fill('2031-02-29')
    assert.equal(await page.locator('.field-error').count(),0)
    await invalid(btn('收下日记'),date,'YYYY-MM-DD')
    for(const [name,value,hint] of [['年月','2031-13','YYYY-MM'],['年','0000','四位']]){
      await page.getByRole('radio',{name,exact:true}).check()
      const field=page.locator('input[name=date]')
      await field.fill(value)
      await invalid(preview,field,hint)
    }
    await page.getByRole('radio',{name:'未注明',exact:true}).check()
    await invalid(preview,body,'请先填写日记原文')
    await body.fill('虚构测试资料')
    await btn('收下日记').click();await btn('历史回应').click()
    await invalid(btn('保存回应'),title,'请填写回应原题')
    await title.fill('虚构测试资料')
    await invalid(btn('保存回应'),reply,'请填写回应全文')
    await reply.fill('虚构回应')
    assert.equal(await page.locator('.field-error').count(),0)
    await reset()
  }
  try{
    await page.goto(url)
    if(process.argv[2]!=='contract')await polish()
    if(process.argv[2]==='polish')return
    if(portable && process.argv[2]!=='ui')await contract(page,code)
    if(process.argv[2]==='contract')return
    if(!process.argv[2])await identities(page,portable)
    await btn('阅读设置').click()
    await btn('华文仿宋 · 清癯').click()
    await btn('关闭设置').click()
    await enter()
    assert.deepEqual(await page.getByRole('group',{name:'整理项目'}).getByRole('button').allTextContents(),['提醒','收日记','按篇整理'])
    await tab('手写一篇').focus()
    await page.keyboard.press('ArrowRight')
    assert.equal(await tab('批量导入').getAttribute('aria-selected'),'true')
    assert.deepEqual(await tab('批量导入').evaluate(el=>{const s=getComputedStyle(el);return [s.backgroundColor,s.borderBottomWidth,s.boxShadow!=='none',s.transitionDuration]}),['rgba(0, 0, 0, 0)','1px',true,'0s'])
    await page.keyboard.press('Home')
    await label('原题（可选）').fill('虚构测试资料 · 纸船')
    await label('篇目日期').fill('2030-01-01')
    await label('原文').fill('虚构测试资料 · 桥\n\n————————\n\n ')
    await label('补录说明（可选）').fill('虚构补录')
    await btn('预览排版').click()
    await btn('查阅').click()
    await entryWithReply(page).click()
    await page.locator('#reader h1').waitFor()
    await btn('Life Archive').click();await enter()
    await page.getByText('收纳前预览 · 确认收下后原文将受保护不可改写').waitFor()
    assert.equal(await page.locator('.prose-rule').count(),1)
    assert.equal(await page.locator('.prose p').count(),3)
    assert.equal(await page.locator('.draft-preview.font-3 .entry-date').textContent(),'2030 · 01 · 01')
    assert.equal(await page.locator('.draft-preview h1').textContent(),'虚构测试资料 · 纸船')
    assert.ok(await dirty())
    await btn('返回修改').click()
    assert.equal(await label('补录说明（可选）').inputValue(),'虚构补录')
    assert.equal(await label('篇目日期').inputValue(),'2030-01-01')
    assert.ok(!await page.evaluate(()=>JSON.stringify(localStorage).includes('虚构补录')))
    await btn('预览排版').click();await btn('确认收下').click()
    assert.equal(await btn('历史回应').getAttribute('aria-expanded'),'false')
    assert.equal(await label('回应原题').count(),0)
    assert.equal(await dirty(),false)
    await btn('历史回应').click()
    await label('回应原题').fill('虚构暂录')
    await btn('历史回应').click();await btn('历史回应').click()
    assert.equal(await label('回应原题').inputValue(),'虚构暂录')
    assert.ok(await dirty())
    await label('回应原题').fill('')
    await btn('收日记').click()
    assert.equal(await label('原文').inputValue(),'')
    await reset()
    await enter();await tab('批量导入').click()
    const upload=()=>label('批量文件').setInputFiles([
      {name:'a.csv',mimeType:'text/csv',buffer:Buffer.from('标题,正文\n甲,虚构测试资料一\n乙,虚构测试资料二')},
      {name:'r.md',mimeType:'text/markdown',buffer:Buffer.from('---\nresponse_id: r\n---\n虚构测试回应')}])
    const title=page.locator('[name=title0]'),replyDate=label('回应日期')
    const tick=page.locator('.batch-check input')
    const commit=()=>page.getByRole('button',{name:/^确认导入 .*篇日记/}).click()
    let token
    page.on('response',async r=>{if(r.url().endsWith('/imports/batch-preview')&&r.ok())token=(await r.json()).preview_token})
    async function expire(){
      await page.evaluate(async({portable,token})=>{
        if(portable){
          const now=Date.now
          Date.now=()=>now()+900001
        }else{
          const s=await (await fetch('session')).json()
          const r=await fetch('imports/batch-cancel',{method:'POST',headers:{'Content-Type':'application/json','X-LA-Session-Token':s.session_token},body:JSON.stringify({preview_token:token})})
          if(!r.ok)throw Error('expire')
        }
      },{portable,token})
      await commit()
      await btn('重新校验原批次').waitFor()
    }
    await upload()
    await page.locator('.batch-import article').nth(1).getByRole('button',{name:'年',exact:true}).click()
    const secondDate=page.locator('[name=date1]')
    await secondDate.fill('0000');await commit()
    await page.locator('.field-error').filter({hasText:'第 2 篇'}).waitFor()
    assert.ok(await secondDate.evaluate(el=>document.activeElement===el&&el.getBoundingClientRect().top<innerHeight))
    await secondDate.fill('2031')
    assert.equal(await page.locator('.field-error').count(),0)
    await title.fill('虚构改题');await replyDate.fill('2031')
    await tick.nth(1).uncheck()
    await btn('照片').click();await btn('Life Archive').click();await enter();await tab('批量导入').click()
    assert.equal(await title.inputValue(),'虚构改题')
    assert.equal(await replyDate.inputValue(),'2031')
    assert.equal(await tick.nth(1).isChecked(),false)
    assert.ok(!await page.evaluate(()=>JSON.stringify(localStorage).includes('虚构改题')))
    await expire()
    await btn('重新校验原批次').click()
    await btn('重新校验原批次').waitFor({state:'hidden'})
    assert.equal(await title.inputValue(),'虚构改题')
    assert.equal(await tick.nth(1).isChecked(),false)
    await expire()
    // Change the bytes returned for the same selected filename, in memory only.
    await page.evaluate(()=>{
      const changed=new File(['标题,正文\n甲,变化的虚构资料\n乙,虚构测试资料二'],'a.csv')
      const read=File.prototype.arrayBuffer,append=FormData.prototype.append
      File.prototype.arrayBuffer=function(){return read.call(this.name==='a.csv'?changed:this)}
      FormData.prototype.append=function(name,value){return append.call(this,name,value?.name==='a.csv'?changed:value)}
      window.restoreFiles=()=>{File.prototype.arrayBuffer=read;FormData.prototype.append=append}
    })
    await btn('重新校验原批次').click()
    await page.locator('.batch-import [role=status]').filter({hasText:'重新核对'}).waitFor()
    assert.equal(await title.inputValue(),'甲')
    assert.equal(await tick.first().isChecked(),false)
    assert.equal(await replyDate.inputValue(),'2031')
    await page.evaluate(()=>window.restoreFiles())
    await btn('重新选择').click()
    assert.equal(await dirty(),false)
    await upload()
    await title.fill('保留修改')
    async function manual(){
      await tab('手写一篇').click()
      await label('篇目日期').fill('2032-01-02')
      await label('原文').fill('虚构测试资料一')
      await btn('收下日记').click()
      await btn('历史回应').click()
      await label('回应原题').fill('虚构测试资料');await label('回应全文').fill('虚构测试回应')
      await btn('保存回应').click()
      await page.locator('.save-toast').filter({hasText:'已保存历史回应'}).waitFor()
      await btn('收日记').click();await tab('批量导入').click()
    }
    await manual()
    await expire()
    await btn('重新校验原批次').click()
    await page.locator('.batch-import [role=status]').filter({hasText:'新发现重复'}).waitFor()
    assert.equal(await title.inputValue(),'保留修改')
    assert.deepEqual(await tick.evaluateAll(rows=>rows.map(i=>i.checked)),[false,true,false])
    await tick.first().check();await tick.last().check()
    await manual()
    await commit()
    await btn('确认放行本次冲突').waitFor()
    assert.equal(await page.locator('[data-conflict=true]').count(),2)
    assert.equal(await title.inputValue(),'保留修改')
    await manual()
    await btn('确认放行本次冲突').click()
    await page.locator('[data-conflict=true]').first().getByText(/F009.*F010.*F011/).waitFor()
    const posted=[]
    if(!portable)await page.route('**/imports/batch-commit',async route=>{
      posted.push(route.request().postData())
      if(posted.length===1){
        assert.equal((await route.fetch()).status(),200)
        await route.abort()
      }else await route.continue()
    })
    await btn('确认放行本次冲突').click()
    if(!portable){
      await btn('重试原请求').waitFor()
      await btn('查阅').click();await enter();await tab('批量导入').click()
      await btn('重试原请求').click()
    }
    await btn('前往按篇整理').waitFor()
    if(!portable){assert.equal(posted.length,2);assert.equal(posted[0],posted[1])}
    assert.equal(await dirty(),false)
    await upload()
    await tab('手写一篇').click()
    await label('原文').fill('虚构测试资料 · 重置')
    for(const [name,raw,display] of [['年','2031','2031'],['年月','2031-05','2031 · 05'],['未注明','','日期未详']]){
      await page.getByRole('radio',{name,exact:true}).check()
      if(raw)await page.locator('input[name=date]').fill(raw)
      await btn('预览排版').click()
      assert.equal(await page.locator('.draft-preview h1.untitled').textContent(),'无题')
      assert.equal(await page.locator('.draft-preview .entry-date').textContent(),display)
      await btn('返回修改').click()
    }
    await reset()
    await enter()
    assert.equal(await label('原文').inputValue(),'')
    await tab('批量导入').click()
    assert.equal(await tick.count(),0)
    await bridge()
    const counts=await page.evaluate(async portable=>{
      if(!portable)return [(await (await fetch('catalog')).json()).length,(await (await fetch('discovery')).json()).filter(i=>i.kind==='photo').length]
      const s=JSON.parse(localStorage[Object.keys(localStorage).find(k=>k.startsWith('la.portable.1.')&&!k.endsWith('.prefs'))])
      return [s.entries.length,s.photos.length]
    },portable)
    if(portable)assert.equal(await page.locator('#portable-seed').getAttribute('data-version'),'b7ad62f539912dd6')
    assert.deepEqual(counts,[8,9]);assert.deepEqual(errors,[]);assert.deepEqual(external,[])
    console.log(portable?'portable':'HTTP','intake PASS reset=8/9 errors=0 external=0')
  }finally{await ctx.close()}
}

withFixture(async(browser,url)=>{
  if(process.argv[2]!=='contract')await exercise(browser,url,false)
  await exercise(browser,pathToFileURL(artifact).href,true,await bundle())
}).catch(e=>{console.error(e);process.exitCode=1})
