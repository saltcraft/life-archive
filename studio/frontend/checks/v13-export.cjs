/* Real downloads from isolated HTTP, file:// and desktop WebView2 fixtures. */
const fs=require('node:fs/promises')
const {watch,readFileSync}=require('node:fs')
const path=require('node:path')
const {createHash}=require('node:crypto')
const {execFileSync}=require('node:child_process')
const {pathToFileURL}=require('node:url')
const assert=require('node:assert/strict')
const {artifact,python,workspace}=require('./runtime.cjs')
const {withFixture}=require('./v11-fixture.cjs')
const zipCheck=[
'import sys,json,zipfile,hashlib,io',
'raw=sys.stdin.buffer.read()',
'assert hashlib.sha256(raw).hexdigest()==sys.argv[1]',
'with zipfile.ZipFile(io.BytesIO(raw)) as z:',
' assert z.testzip() is None',
' names=z.namelist()',
' if sys.argv[2]=="backup":',
'  manifest=json.loads(z.read("manifest.json")); assert manifest["database"]=="fixture.sqlite" and "external_readonly_pointer" not in manifest',
'  assert all(hashlib.sha256(z.read(n)).hexdigest()==v for n,v in manifest["files"].items())',
' else:',
'  assert sum("/entries/" in n for n in names)==8 and sum(n.endswith(".svg") for n in names)==9',
'  assert any(n.endswith("/quotes.md") for n in names) and any("/ai_responses/" in n for n in names)',
'  if sys.argv[3]=="portable": assert all(i.flag_bits & 0x0800 for i in z.infolist())'
].join('\n')

// The native host may move a completed download before the next polling tick.
// Observe only final fixture ZIPs in the test's newly created download directory.
async function nativeDownload(dir,click,wire){
  const files=new Map()
  const capture=name=>{
    if(!/^LifeArchive-(Readable|Backup)-fixture-\d{8}-\d{6}\.zip$/.test(name))return
    try{files.set(name,readFileSync(path.join(dir,name)))}
    catch(e){if(!['ENOENT','EBUSY','EPERM'].includes(e.code))throw e}
  }
  const watcher=watch(dir,(_,name)=>capture(name))
  try{
    await click()
    const receipt=await (await wire).json()
    const until=Date.now()+20000
    while(files.get(receipt.filename)?.length!==receipt.size){
      capture(receipt.filename)
      if(Date.now()>until)throw Error('Native download incomplete: '+receipt.filename)
      await new Promise(resolve=>setTimeout(resolve,50))
    }
    return {receipt,bytes:files.get(receipt.filename)}
  }finally{watcher.close()}
}

async function downloadChecks(page,dir,mode){
  if(mode==='native'){
    const session=await page.context().newCDPSession(page)
    await session.send('Browser.setDownloadBehavior',{behavior:'allow',downloadPath:dir})
  }
  const errors=[],outside=[]
  const btn=name=>page.getByRole('button',{name,exact:true})
  page.on('pageerror',e=>errors.push(e.message))
  page.on('request',r=>{if(mode==='portable' && /^https?:/.test(r.url()))outside.push(r.url())})
  await btn('阅读设置').click()
  await btn('备份与导出').click()
  for(const kind of mode==='portable'?['readable']:['readable','backup']){
    const wire=mode==='portable'?null:page.waitForResponse(r=>r.url().endsWith('/exports/'+kind) && r.request().method()==='POST')
    const download=mode==='native'?null:page.waitForEvent('download')
    const fetched=mode==='http'?page.waitForResponse(r=>new URL(r.url()).pathname.includes('/exports/download/')):null
    const click=()=>btn(kind==='readable'?'导出十年可读包（Markdown + 原图）':'导出完整备份（SQLite 可恢复包）').click()
    let receipt,bytes
    if(download){
      await click()
      receipt=wire?await (await wire).json():null
      const file=path.join(dir,kind+'.zip')
      const d=await download
      await d.saveAs(file)
      if(receipt)assert.equal(d.suggestedFilename(),receipt.filename)
      assert.ok(d.url().startsWith('blob:'),'browser download must use a Blob URL')
      bytes=await fs.readFile(file)
    }else{
      const result=await nativeDownload(dir,click,wire)
      receipt=result.receipt
      bytes=result.bytes
    }
    const sha=createHash('sha256').update(bytes).digest('hex')
    if(receipt){
      console.log('created',receipt.filename,receipt.size)
      assert.equal(receipt.sha256,sha);assert.equal(receipt.size,bytes.length)
      assert.equal(receipt.counts.entries,8);assert.equal(receipt.counts.photos,9)
    }
    if(fetched){
      const response=await fetched
      assert.equal(response.status(),200)
      assert.equal(response.request().resourceType(),'fetch')
      assert.equal(response.headers()['content-type'],'application/octet-stream')
      assert.equal(response.headers()['content-disposition'],undefined)
    }
    const status=page.locator('.archive-export').getByRole('status')
    const quotes=receipt?.counts.quotes??'[0-9]+'
    await status.filter({hasText:new RegExp('8 篇日记、9 张照片、'+quotes+' 条摘句 · SHA-256 '+sha.slice(0,12))}).waitFor()
    execFileSync(python,['-B','-X','utf8','-c',zipCheck,sha,kind,mode],{input:bytes})
    console.log(mode,kind,'download verified',bytes.length,sha)
  }
  await btn('关闭设置').click()
  await btn('阅读设置').click()
  await btn('备份与导出').click()
  assert.equal(await page.locator('.archive-export').getByRole('status').textContent(),'')
  await btn('关闭设置').click()
  assert.deepEqual(errors,[]);assert.deepEqual(outside,[])
}
async function failedDownloadChecks(page){
  const button=name=>page.getByRole('button',{name,exact:true})
  const status=page.locator('.archive-export').getByRole('status')
  let downloads=0
  page.on('download',()=>downloads++)
  await button('阅读设置').click()
  await button('备份与导出').click()
  for(const code of [404,204]){
    const match='**/exports/download/*'
    await page.route(match,route=>route.fulfill({status:code}))
    try{
      await button('导出十年可读包（Markdown + 原图）').click()
      await status.filter({hasText:/^导出失败/}).waitFor()
      assert.equal(downloads,0)
    }finally{await page.unroute(match)}
  }
  await button('关闭设置').click()
  console.log('HTTP 404 and empty 204 show failure without creating downloads')
}
async function run(){
  const dir=workspace()
  try{
    await withFixture(async(browser,url)=>{
      for(const [mode,disableSubtle] of [['portable',false],['portable',true],['http',false]]){
        const ctx=await browser.newContext({acceptDownloads:true,offline:mode==='portable',reducedMotion:'reduce'})
        try{
          if(disableSubtle)await ctx.addInitScript(()=>Object.defineProperty(globalThis.crypto,'subtle',{value:undefined}))
          const page=await ctx.newPage()
          let target=url
          if(mode==='portable'){
            const html=path.join(dir,'demo.html')
            await fs.copyFile(artifact,html)
            target=pathToFileURL(html).href
          }
          await page.goto(target)
          if(disableSubtle)assert.equal(await page.evaluate(()=>globalThis.crypto.subtle),undefined)
          await downloadChecks(page,dir,mode)
          if(disableSubtle)console.log('file:// without crypto.subtle: download and SHA-256 prefix verified against disk')
          if(mode==='http')await failedDownloadChecks(page)
        }finally{await ctx.close()}
      }
    })
  }finally{
    for(const name of ['demo.html','readable.zip','backup.zip'])await fs.rm(path.join(dir,name),{force:true})
    await fs.rmdir(dir)
  }
}
module.exports={downloadChecks}
if(require.main===module)run().catch(e=>{console.error(e);process.exitCode=1})
