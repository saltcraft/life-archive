/* Fictional Notion export, tested through both real application entry points. */
const fs=require('node:fs/promises')
const path=require('node:path')
const {pathToFileURL}=require('node:url')
const {execFileSync}=require('node:child_process')
const assert=require('node:assert/strict')
const {artifact,python,root}=require('./runtime.cjs')
const {withFixture}=require('./v11-fixture.cjs')

const contract=require('../../tests/v131_contract.json')
const sample=String.raw`
from io import BytesIO
from pathlib import Path
import sys
from zipfile import ZipFile,ZIP_DEFLATED
from PIL import Image
from studio.backend import fixture_seed
image=BytesIO()
Image.new("RGB",(7,4),(30,94,52)).save(image,"PNG")
part=BytesIO()
with ZipFile(part,"w",ZIP_DEFLATED) as z:
    z.writestr("pages/Leaf "+"a"*32+".md","# 虚构手册\n\nCategory: 日常\nCreated: May 1, 2030\nDate: June 2, 2030\nTags: 苏州\n\n![封面](paper%20leaf.png)\n  虚构测试资料 · 第一段\n")
    z.writestr("pages/旧编码.txt","虚构资料".encode("gbk"))
    z.writestr("pages/paper leaf.png",image.getvalue())
    z.writestr("pages/另一篇.md","独立的第二篇虚构资料\n![略过](https://example.invalid/private.png)")
    z.writestr("pages/已有虚构日记.md","\n".join(fixture_seed.lines_for(1)))
with ZipFile(sys.argv[1],"w",ZIP_DEFLATED) as z:z.writestr("Part-1.zip",part.getvalue())
`
async function exercise(browser,url,zip,portable,heic){
  const ctx=await browser.newContext({offline:portable,reducedMotion:'reduce',serviceWorkers:'block'})
  const page=await ctx.newPage(),errors=[],external=[]
  page.on('pageerror',e=>errors.push(e.message))
  page.on('request',r=>{if(/^https?:/.test(r.url()) && (portable||new URL(r.url()).origin!==new URL(url).origin))external.push(r.url())})
  const btn=name=>page.getByRole('button',{name,exact:true})
  async function openBatch(){
    await btn('整理').click()
    await btn('收日记').click()
    await page.getByRole('tab',{name:'批量导入',exact:true}).click()
  }
  async function upload(){
    await openBatch()
    assert.equal(await page.locator('.batch-actions').evaluate(el=>getComputedStyle(el).flexWrap),'wrap')
    await page.getByLabel('批量文件',{exact:true}).setInputFiles(zip)
  }
  async function reset(){
    await btn('阅读设置').click();await btn('重置虚构演练集').click();await btn('确认重置').click()
    await page.locator('.page-stage .stage-spread').waitFor()
  }
  async function checkLookupOrder(){
    const samples=[
      ['01','较早的纸页','2041-08-02'],['02','同日纸页甲','2041-08-27'],
      ['03','整月纸页','2041-08'],['04','同日纸页乙','2041-08-27'],
      ['05','未详纸页甲',''],['06','未详纸页乙',''],['07','次月纸页','2041-09-01']
    ]
    await openBatch()
    await page.getByLabel('批量文件',{exact:true}).setInputFiles(samples.map(([id,title,date])=>({
      name:id+'.md',mimeType:'text/markdown',buffer:Buffer.from(
        '---\nentry_date: '+JSON.stringify(date)+'\ndate_precision: '+(date.length===10?'exact':date?'month':'unknown')
        +'\n---\n\n# '+title+'\n\n虚构测试资料 '+id)
    })))
    await btn('确认导入 7 篇日记、0 张照片、0 篇历史回应').click()
    await btn('前往按篇整理').waitFor()
    await btn('查阅').click()
    await btn('整月纸页').waitFor()
    const group=heading=>page.locator('.work-sheet section').filter({has:page.getByRole('heading',{name:heading,exact:true})})
    const august=group('2041-08')
    const labels=await august.locator('article > button').allTextContents()
    assert.deepEqual(new Set(labels.slice(0,2)),new Set(['同日纸页甲','同日纸页乙']))
    assert.deepEqual(labels.slice(2),['较早的纸页','整月纸页'])
    const ids=async rows=>(await rows.locator('small:first-child').allTextContents()).map(s=>s.split(' · ').at(-1))
    for(const pair of [await ids(august.locator('article').filter({hasText:'同日纸页'})),
                       await ids(group('日期未详').locator('article').filter({hasText:'未详纸页'}))]){
      assert.equal(pair.length,2)
      assert.ok(pair[0].localeCompare(pair[1])>0)
    }
    const headings=await page.locator('.work-sheet section h2').filter({hasText:/^(?:\d{4}(?:-\d{2}|年)|日期未详)$/}).allTextContents()
    assert.ok(headings.indexOf('2041-09')>=0&&headings.indexOf('2041-09')<headings.indexOf('2041-08'))
    assert.equal(headings.at(-1),'日期未详')
    await reset()
  }
  try{
    await page.goto(url)
    if(!portable)assert.equal(await page.evaluate(async()=> (await (await fetch('session')).json()).heif_supported),heic)
    await btn('阅读设置').click()
    await btn('备份与导出').click()
    const settings=await page.locator('.archive-export').innerText()
    await page.keyboard.press('Escape')
    await openBatch()
    const instructions=await page.locator('.batch-import').innerText()
    const boundary=/摘句锚点.*独立相册.*历史原件保护.*完整备份（SQLite 灾备）/s
    for(const text of [settings,instructions])assert.match(text,boundary)
    const load=async files=>{
      await page.getByLabel('批量文件',{exact:true}).setInputFiles(Object.entries(files).map(([name,text])=>({
        name,mimeType:'text/markdown',buffer:Buffer.from(text)
      })))
      await btn('重新选择').waitFor()
    }
    const titles=Object.values(contract.titles).map(([,title])=>title)
    if(!portable){
      const title='虚构测试资料'.repeat(3).slice(0,16)
      await load({'many.csv':'标题,正文\n'+Array.from({length:2000},(_,i)=>title+',虚构纸张'+i).join('\n')})
      const submit=btn('确认导入 2000 篇日记、0 张照片、0 篇历史回应')
      const commits=[]
      page.on('request',r=>{if(r.url().endsWith('/imports/batch-commit'))commits.push(r.postDataBuffer().length)})
      const editMany=text=>page.locator('.batch-import input[name^=title]').evaluateAll((rows,value)=>{
        const set=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set
        for(const row of rows.slice(0,50)){
          set.call(row,value)
          row.dispatchEvent(new Event('input',{bubbles:true}))
        }
      },text)
      await editMany('虚'.repeat(2000))
      await submit.click({timeout:90000})
      const status=page.locator('.batch-import [role=status]')
      await status.filter({hasText:/超|256 KiB/}).waitFor()
      assert.deepEqual(commits,[])
      assert.match(await status.innerText(),/256 KiB.*分批/)
      await editMany(title)
      // Join both operations so a slow 2,000-row reflow cannot mask a click
      // failure with a pending response listener during context teardown.
      const [wire]=await Promise.all([
        page.waitForResponse(r=>r.url().endsWith('/imports/batch-commit'),{timeout:90000}),
        submit.click({timeout:90000})
      ])
      console.log('2000 × 16',commits[0],wire.status())
      assert.equal(wire.status(),200)
      assert.ok(commits[0]<256*1024)
      const payload=wire.request().postDataJSON()
      assert.ok(payload.items.every(i=>Object.keys(i).join()==='id'))
      assert.equal((await wire.json()).imported_entries,2000)
      await btn('前往按篇整理').waitFor()
      await reset()
      await openBatch()
    }
    await load({...Object.fromEntries(Object.entries(contract.titles).map(([name,[text]])=>[path.basename(name),text])), 'conflict.md':contract.conflict})
    assert.deepEqual(await page.locator('.batch-import input[name^=title]').evaluateAll(rows=>rows.map(r=>r.value)),titles)
    assert.match(await page.locator('.batch-skipped').textContent(),/身份冲突/)
    await btn('确认导入 4 篇日记、0 张照片、0 篇历史回应').click()
    await btn('前往按篇整理').waitFor()
    if(portable){
      const state=()=>page.evaluate(()=>{
        const seed=document.getElementById('portable-seed')
        const s=JSON.parse(localStorage.getItem('la.portable.1.'+seed.dataset.version+'.'+location.pathname))
        return {titles:s.entries.slice(8).map(e=>e.title_raw),dates:s.photos.slice(9).map(p=>[p.taken_date_raw,p.date_precision])}
      })
      assert.deepEqual((await state()).titles,titles)
      await load({...contract.photos,'p.png':await fs.readFile(path.join(path.dirname(zip),'folder/leaf.png'))})
      await btn('确认导入 2 篇日记、2 张照片、0 篇历史回应').click()
      await btn('前往按篇整理').waitFor()
      const externalDates=(await state()).dates
      await page.getByLabel('批量文件',{exact:true}).setInputFiles(path.join(path.dirname(zip),'photo-package.zip'))
      await btn('重新选择').waitFor()
      const warning=await page.locator('.batch-import article').innerText()
      assert.match(warning,/HEIC.*无法保留.*JPEG.*补挂/,JSON.stringify({warning,externalDates}))
      assert.deepEqual(externalDates,[contract.dates[1],contract.dates[1]])
      await btn('确认导入 1 篇日记、2 张照片、0 篇历史回应').click()
      await btn('前往按篇整理').waitFor()
      assert.deepEqual((await state()).dates.slice(2),contract.dates)
      await btn('阅读设置').click()
      await btn('备份与导出').click()
      const download=page.waitForEvent('download')
      await btn('导出十年可读包（Markdown + 原图）').click()
      const copy=await (await download).path()
      await page.keyboard.press('Escape')
      await reset()
      await openBatch()
      await page.getByLabel('批量文件',{exact:true}).setInputFiles({name:'roundtrip.zip',mimeType:'application/zip',buffer:await fs.readFile(copy)})
      await btn('确认导入 7 篇日记、4 张照片、0 篇历史回应').click()
      await btn('前往按篇整理').waitFor()
      const again=await state()
      assert.deepEqual(again.dates,[...externalDates,...contract.dates])
      assert.deepEqual(again.titles.filter(t=>titles.includes(t)).sort(),[...titles].sort())
    }
    await reset()
    await openBatch()
    await load(contract.seed)
    for(const box of await page.locator('.batch-check input').all())await box.check()
    await btn('确认导入 3 篇日记、0 张照片、2 篇历史回应').click()
    await btn('前往按篇整理').waitFor()
    await load(contract.review)
    const replies=page.locator('.batch-response')
    const links=await replies.locator('.batch-hint').allTextContents()
    const matches=await replies.locator('.batch-check input').evaluateAll(rows=>rows.map(r=>!r.checked))
    const warnings=await page.locator('.batch-import article:not(.batch-response)').allTextContents()
    assert.deepEqual(links.slice(0,3).map(s=>s.includes('将关联至')),contract.autolink)
    assert.deepEqual(matches,contract.replyDuplicate)
    assert.ok(warnings[0].includes('歧义')&&warnings[1].includes('歧义'))
    const firstIds=await page.locator('.batch-import article:not(.batch-response) .batch-warning:first-of-type').allTextContents()
    assert.deepEqual(firstIds.slice(0,2).map(w=>w.split(' · ').at(-1)),['F009','F009'])
    await btn('确认导入 0 篇日记、0 张照片、4 篇历史回应').click()
    await page.locator('.batch-import [role=status]').filter({hasText:'已导入'}).waitFor()
    if(portable){
      const stored=await page.evaluate(()=>{
        const seed=document.getElementById('portable-seed')
        const s=JSON.parse(localStorage.getItem('la.portable.1.'+seed.dataset.version+'.'+location.pathname))
        return s.ai_responses.slice(-4).map(r=>s.entry_ai_links.find(l=>l.response_id===r.response_id).entry_id)
      })
      assert.deepEqual(stored,[null,null,'F011',null])
    }
    await reset()
    if(heic){
      await btn('照片').click();await btn('导入照片').click()
      const input=page.getByLabel('本机图片文件')
      assert.match(await input.getAttribute('accept'),/\.heic/)
      await input.setInputFiles(path.join(path.dirname(zip),'fiction.heic'))
      await page.locator('.heic-preview[title="fiction.heic"]').waitFor()
      assert.equal(await page.locator('.file-previews img').count(),0)
      await btn('确认导入').click()
      const photo=page.locator('img[width="20"]').first()
      assert.equal(await photo.evaluate(async el=>{await el.decode();return el.naturalWidth}),20)
      await reset()
    }
    await upload()
    const rows=page.locator('.batch-import article')
    await page.getByText('共 3 篇 · 已选 2 篇 · 重复 1 篇',{exact:true}).waitFor()
    assert.equal(await rows.nth(0).getByLabel('篇目日期',{exact:true}).inputValue(),'2030-06-02')
    await rows.nth(0).getByText('1 段 · 1 张图片',{exact:true}).waitFor()
    assert.equal(await rows.nth(0).getByText(/Category:|Tags:/).count(),0)
    assert.equal(await rows.nth(0).locator('fieldset').evaluate(el=>getComputedStyle(el).borderTopWidth),'0px')
    await page.getByText('已跳过 1 项',{exact:true}).click()
    await page.getByText('pages/旧编码.txt · 非 UTF-8 编码，已跳过',{exact:true}).waitFor()
    assert.equal(await rows.nth(2).getByRole('checkbox').isChecked(),false)
    assert.equal(await rows.nth(0).getByRole('checkbox').isChecked(),true)
    await rows.nth(1).getByRole('button',{name:'年月',exact:true}).click()
    await rows.nth(1).getByLabel('篇目日期',{exact:true}).fill('2030-07')
    await btn('确认导入 2 篇日记、1 张照片、0 篇历史回应').click()
    await btn('前往按篇整理').waitFor()
    await btn('查阅').click()
    await btn('另一篇').click()
    await page.locator('#reader .entry-date').filter({hasText:'2030 · 07'}).waitFor()
    await btn('Life Archive').click()
    await btn('查阅').click()
    await btn('虚构手册').click()
    await page.locator('#reader').getByText('虚构测试资料 · 第一段',{exact:true}).waitFor()
    const img=page.locator('#reader img').first()
    await img.waitFor()
    assert.equal(await img.evaluate(async el=>{await el.decode();return el.naturalWidth}),7)
    await btn('Life Archive').click()
    await btn('照片').click()
    await btn('散照').click()
    await page.locator('img[width="7"]').first().waitFor({state:'attached'})
    await upload()
    await page.getByText('共 3 篇 · 已选 0 篇 · 重复 3 篇',{exact:true}).waitFor()
    await btn('重新选择').click()
    await page.getByLabel('批量文件夹',{exact:true}).setInputFiles(path.join(path.dirname(zip),'folder'))
    await page.getByText('共 1 篇 · 已选 1 篇 · 重复 0 篇',{exact:true}).waitFor()
    await page.getByText('1 段 · 1 张图片',{exact:true}).waitFor()
    await btn('重新选择').click()
    await page.getByLabel('批量文件',{exact:true}).setInputFiles([
      {name:'table.csv',mimeType:'text/csv',buffer:Buffer.from('标题,日期,正文\n表格,2032年,虚构表格行')},
      {name:'2033-05_纸页.txt',mimeType:'text/plain',buffer:Buffer.from('  虚构文本')}
    ])
    await page.getByText('共 2 篇 · 已选 2 篇 · 重复 0 篇',{exact:true}).waitFor()
    await btn('重新选择').click()
    await page.getByLabel('批量文件',{exact:true}).setInputFiles([
      {name:'bad-date.md',mimeType:'text/markdown',buffer:Buffer.from('---\nentry_date: 2030-02-30\ndate_precision: exact\n---\n虚构日期练习')},
      {name:'readable.md',mimeType:'text/markdown',buffer:Buffer.from('---\nentry_id: F123\ntitle_raw: 纸签\nentry_date: 2032\ndate_precision: year\n---\n\n# 纸签\n\nDate: June 2, 2026')}
    ])
    await page.getByText('共 2 篇 · 已选 2 篇 · 重复 0 篇',{exact:true}).waitFor()
    await rows.nth(0).getByText('未识别日期，已暂标日期未详',{exact:true}).waitFor()
    await rows.nth(1).getByText('Date: June 2, 2026',{exact:true}).waitFor()
    assert.equal(await rows.nth(1).getByLabel('篇目年份').getAttribute('placeholder'),'YYYY')
    await reset()
    await checkLookupOrder()
    await openBatch()
    const replyZip=path.join(path.dirname(zip),'reply.zip')
    const response=page.locator('.batch-response')
    const replyDate=response.getByLabel('回应日期',{exact:true})
    const replySummary=(selected,duplicate)=>page.getByText(
      '日记 共 0 篇（已选 0、重复 0） · 历史回应 共 1 篇（已选 '+selected+'、重复 '+duplicate+'）',{exact:true})
    await page.getByLabel('批量文件',{exact:true}).setInputFiles(replyZip)
    await replySummary(1,0).waitFor()
    assert.equal(await replyDate.isEnabled(),true)
    await response.getByRole('checkbox').uncheck()
    await replySummary(0,0).waitFor()
    assert.equal(await replyDate.isDisabled(),true)
    await response.getByRole('checkbox').check()
    await replyDate.fill('2026-12-07')
    await btn('确认导入 0 篇日记、0 张照片、1 篇历史回应').click()
    await page.locator('.batch-import [role=status]').filter({hasText:'已导入 0 篇日记、0 张照片、1 篇历史回应'}).waitFor()
    await page.getByLabel('批量文件',{exact:true}).setInputFiles(replyZip)
    await replySummary(0,1).waitFor()
    assert.equal(await replyDate.isDisabled(),true)
    await reset()
    for(const whole of [false,true]){
      const inputs=(whole?['whole.zip']:['diary.zip','reply.zip']).map(name=>path.join(path.dirname(zip),name))
      await openBatch()
      await page.getByLabel('批量文件',{exact:true}).setInputFiles(inputs)
      const replies=page.locator('.batch-response')
      await replies.first().getByText('合成评注',{exact:true}).waitFor()
      assert.equal(await replies.count(),whole?2:1)
      if(whole)await page.getByText('日记 共 2 篇（已选 2、重复 0） · 历史回应 共 2 篇（已选 2、重复 0）',{exact:true}).waitFor()
      const first=page.locator('.batch-import article:not(.batch-response)').first()
      await first.getByText('已剥离属性：日记日期、当年 AI 回应',{exact:true}).waitFor()
      await first.getByText('3 段 · 2 张图片',{exact:true}).waitFor()
      assert.equal(await first.getByLabel('篇目日期',{exact:true}).inputValue(),'2026-12-05')
      await replies.first().getByText(new RegExp('将关联至 '+(whole?2:1)+' 篇日记')).waitFor()
      if(whole){
        if(!heic)await page.getByText(/跳过暂不支持的 HEIC 图片/).waitFor()
        await page.locator('.batch-skipped summary').click()
        await page.getByText('主页.md · Notion 导航主页，已跳过',{exact:true}).waitFor()
        await page.getByText(/没有正文/).waitFor()
      }
      await btn('确认导入 '+(whole?2:1)+' 篇日记、'+(whole&&heic?3:2)+' 张照片、'+(whole?2:1)+' 篇历史回应').click()
      await btn('前往按篇整理').waitFor()
      for(const title of whole?['合成纸页','第二纸页']:['合成纸页']){
        await btn('查阅').click();await btn(title).click()
        if(title==='合成纸页'){
          await page.locator('#reader p[data-para]').first().waitFor()
          assert.deepEqual(await page.locator('#reader p[data-para]').allTextContents(),['我：你好','第二句','第三句'])
          assert.equal(await page.locator('#reader .prose figure').count(),2)
        }
        if(title==='第二纸页'&&heic){
          const heic=page.locator('#reader img').first()
          assert.equal(await heic.evaluate(async el=>{await el.decode();return el.naturalWidth}),20)
        }
        await page.locator('#reply-spine').click()
        await page.locator('#reply h2').filter({hasText:'纸张'}).waitFor()
        await page.locator('#reply strong').filter({hasText:'墨色'}).waitFor()
        const body=page.locator('#reply .prose')
        assert.equal(await body.locator('[data-para]').first().textContent(),'纸张')
        assert.equal(await body.getByText(/仍清晰/).textContent(),'墨色仍清晰，见前篇、包外注与[外部页面](https://example.invalid/other.md)。')
        assert.doesNotMatch(await body.textContent(),/原日记跳页卡|原日记 ID 卡|%20|notion\.so/)
        assert.equal(await page.locator('#reply .reply-quote').evaluate(el=>
          [...el.childNodes].map(node=>node.nodeName==='BR'?'\n':node.textContent).join('')),'第一行\n\n第二行\n第三行')
        await page.locator('#reply table th strong').filter({hasText:/^项$/}).waitFor()
        await page.locator('#reply table td strong').filter({hasText:/^折\|线$/}).waitFor()
        assert.deepEqual(await page.locator('#reply table th, #reply table td').allTextContents(),['项','值','纸','折|线\n第二格'])
        assert.match(await page.locator('#reply blockquote small').textContent(),/Q1/)
        await page.locator('#reply li').filter({hasText:'纸边'}).waitFor()
        await btn('Life Archive').click()
      }
      await openBatch()
      await page.getByLabel('批量文件',{exact:true}).setInputFiles(inputs)
      await replies.first().waitFor()
      assert.equal(await page.locator('.batch-import article input:checked').count(),0)
      await reset()
    }
    await openBatch()
    await page.getByLabel('批量文件',{exact:true}).setInputFiles(path.join(path.dirname(zip),'readable.zip'))
    await page.getByText('日记 共 8 篇（已选 0、重复 8） · 历史回应 共 3 篇（已选 0、重复 3）',{exact:true}).waitFor()
    assert.equal(await page.locator('.batch-response').count(),3)
    assert.equal(await page.locator('.batch-response input:checked').count(),0)
    await btn('重新选择').click()
    await page.getByLabel('批量文件',{exact:true}).setInputFiles({name:'bad.zip',mimeType:'application/zip',buffer:Buffer.from('fixture')})
    await page.locator('.batch-import [role=status]').filter({hasText:/格式|文件/}).waitFor()
    await page.getByLabel('批量文件',{exact:true}).evaluate((input,portable)=>{
      const transfer=new DataTransfer(), count=portable?501:2001
      for(let i=0;i<count;i++)transfer.items.add(new File(['x'],'fixture-'+i+'.txt'))
      input.files=transfer.files
      input.dispatchEvent(new Event('change',{bubbles:true}))
    },portable)
    await page.locator('.batch-import [role=status]').filter({hasText:portable?'每批最多 500 个文件':'单批超过 2000 个文件'}).waitFor()
    const counts=await page.evaluate(async portable=>{
      if(!portable)return Promise.all(['catalog','photos'].map(async route=>(await(await fetch(route)).json()).length))
      const seed=document.getElementById('portable-seed')
      const s=JSON.parse(localStorage.getItem('la.portable.1.'+seed.dataset.version+'.'+location.pathname))
      return [s.entries.length,s.photos.length]
    },portable)
    assert.deepEqual(counts,[8,9]);assert.deepEqual(errors,[]);assert.deepEqual(external,[])
    console.log(portable?'portable':'HTTP','收日记中的批量导入入口、查阅倒序、Notion 卡片与引用折叠、表格粗体、可读包判重和限额提示通过；reset=8/9 errors=0 external=0')
  }finally{await ctx.close()}
}
withFixture(async(browser,url,probe,checks)=>{
  const env={...process.env,LIFE_ARCHIVE_DATA_DIR:checks}
  const run=(code,...args)=>execFileSync(python,['-B','-X','utf8','-c',code,...args],{cwd:root,env,encoding:'utf8'})
  const dir=await fs.mkdtemp(path.join(checks,'batch-ui-'))
  const zip=path.join(dir,'Export.zip'),html=path.join(dir,'demo.html')
  try{
    run(sample,zip)
    const heic=run(`
from pathlib import Path
from tempfile import TemporaryDirectory
from studio.backend import fixture_seed, archive_export
import sys
root=Path(sys.argv[1])
with TemporaryDirectory(dir=root) as area:
    source=Path(area)/"fixture"
    fixture_seed.seed(source)
    archive_export.build_readable_zip(source,root/"readable.zip")
from studio.tests.test_v13_batch_import import photo_package, notion_samples, synthetic_heic, synthetic_pair
from studio.backend.photo_import import HEIF_AVAILABLE
for whole in (False,True):
    for name,data in notion_samples(whole,heic=True):
        (root/name).write_bytes(data)
if HEIF_AVAILABLE:
    (root/"fiction.heic").write_bytes(synthetic_heic()[0])
    with TemporaryDirectory(dir=root) as area:
        photo_package(Path(area)).rename(root/'photo-package.zip')
else:
    (root/'photo-package.zip').write_bytes(synthetic_pair())
print(int(HEIF_AVAILABLE))
`,dir).trim()==='1'
    const folder=path.join(dir,'folder')
    await fs.mkdir(folder)
    await fs.writeFile(path.join(folder,'sample.md'),'# 文件夹试样\n\n![图](leaf.png)\n虚构文件夹正文')
    execFileSync(python,['-B','-c','from PIL import Image; import sys; Image.new("RGB",(2,3)).save(sys.argv[1])',path.join(folder,'leaf.png')])
    await fs.copyFile(artifact,html)
    await exercise(browser,pathToFileURL(html).href,zip,true)
    await exercise(browser,url,zip,false,heic)
  }finally{
    for(const name of ['fiction.heic','folder/sample.md','folder/leaf.png','demo.html','Export.zip','diary.zip','reply.zip','whole.zip','readable.zip','photo-package.zip'])await fs.rm(path.join(dir,name),{force:true})
    await fs.rmdir(path.join(dir,'folder')).catch(e=>{if(e.code!=='ENOENT')throw e})
    await fs.rmdir(dir)
  }
}).catch(e=>{console.error(e);process.exitCode=1})
