import {useRef,useState,type FormEvent} from 'react'
import type {DataAdapter} from './api/adapter'
import type {Preview,Confirmation} from './core/batchImport'
import {newId} from './core/newId'
import {PaperPills} from './PaperControls'
import {PaperDatePicker,PaperMonthPicker} from './PaperFields'
import type {DatePrecision} from './core/displayDate'

const precisionOptions=[['exact','年月日'],['month','年月'],['year','年'],['unknown','未注明']] as const
export function BatchImport({api,notify,changed,organize}:{api:DataAdapter;notify:(s:string)=>void;changed:()=>void;organize:(id:string)=>void}){
  const files=useRef<HTMLInputElement>(null),folder=useRef<HTMLInputElement>(null)
  const lock=useRef(false),job=useRef({signature:'',key:''})
  const [busy,setBusy]=useState(false),[preview,setPreview]=useState<Preview>(),[message,say]=useState('')
  const [selected,select]=useState<string[]>([]),[precision,setPrecision]=useState<Record<string,DatePrecision>>({})
  const [chosenReplies,setChosenReplies]=useState<string[]>([])
  const [first,setFirst]=useState(''),[over,setOver]=useState(false)
  async function choose(input:FileList|null){
    if(!input?.length||lock.current)return
    const batch=Array.from(input)
    lock.current=true;setBusy(true);say('');setFirst('')
    try{
      const p=await api.previewBatch(batch)
      setChosenReplies(p.responses.filter(r=>r.selected_default).map(r=>r.id));setPreview(p);select(p.items.filter(i=>i.selected_default).map(i=>i.id));setPrecision({})
    }catch(error){say(error instanceof Error?error.message:'批次文件格式无效')}
    finally{lock.current=false;setBusy(false)}
  }
  async function submit(e:FormEvent<HTMLFormElement>){
    e.preventDefault()
    if(!preview||lock.current||!(selected.length||chosenReplies.length))return
    const form=new FormData(e.currentTarget)
    const items=preview.items.filter(i=>selected.includes(i.id)).map(i=>{
      const change:Confirmation['items'][number]={id:i.id}
      const title=String(form.get('title'+i.id)??''),date=String(form.get('date'+i.id)??'')
      const note=String(form.get('note'+i.id)??''),p=precision[i.id]??i.date_precision
      if(title!==i.title_raw)change.title_raw=title
      if(date!==i.entry_date)change.entry_date=date
      if(p!==i.date_precision)change.date_precision=p
      if(note!==i.backfill_note)change.backfill_note=note
      return change
    })
    const responses=preview.responses.filter(r=>chosenReplies.includes(r.id)).map(({id,response_date})=>{
      const date=String(form.get('reply-date-'+id)??'')
      return date===response_date?{id}:{id,response_date:date}
    })
    const signature=JSON.stringify([preview.preview_token,items,responses])
    if(job.current.signature!==signature)job.current={signature,key:newId()}
    const payload={preview_token:preview.preview_token,items,responses,idempotency_key:job.current.key}
    if(new TextEncoder().encode(JSON.stringify(payload)).byteLength>256*1024){
      say('确认数据超过 256 KiB，请减少本次修改或分批勾选导入。')
      return
    }
    lock.current=true;setBusy(true);say('')
    try{
      const r=await api.commitBatch(payload)
      const msg='已导入 '+r.imported_entries+' 篇日记、'+r.imported_photos+' 张照片、'+r.imported_responses+' 篇历史回应'
      setFirst(r.entry_ids[0]??'');setPreview(undefined);say(msg);changed();notify(msg)
    }catch(error){say(error instanceof Error?error.message:'导入失败，请重新预览')}
    finally{lock.current=false;setBusy(false)}
  }
  return <section className="batch-import"><h2>批量导入</h2><p role="status" className="batch-hint">{message}</p>
    {first && <button onClick={()=>organize(first)}>前往按篇整理</button>}
    {!preview?<fieldset disabled={busy}>
      <p className="batch-hint">选择本机文本、Notion 或十年可读包，预览后确认收下。</p>
      <p className="batch-hint">十年可读包用于长期跨软件阅读和提取原件。回导仅恢复日记原文、正文内符合要求的图片和历史 AI 回应，不含摘句锚点、独立相册与历史原件保护。要无损恢复全部档案结构，请使用完整备份（SQLite 灾备）。</p>
      <input hidden ref={files} type="file" multiple accept=".md,.txt,.csv,.zip" aria-label="批量文件" onChange={e=>{void choose(e.currentTarget.files);e.currentTarget.value=''}}/>
      <input hidden ref={folder} type="file" multiple {...{webkitdirectory:''}} aria-label="批量文件夹" onChange={e=>{void choose(e.currentTarget.files);e.currentTarget.value=''}}/>
      <div className="batch-actions">
        <button className="drop-zone" data-over={over||undefined} onDragOver={e=>{e.preventDefault();setOver(true)}} onDragLeave={()=>setOver(false)}
          onDrop={e=>{e.preventDefault();setOver(false);void choose(e.dataTransfer.files)}} onClick={()=>files.current?.click()}>选择文件（.md / .txt / .csv / .zip）</button>
        <button onClick={()=>folder.current?.click()}>选择文件夹</button>
      </div>
    </fieldset>:<form onSubmit={submit}><fieldset disabled={busy}>
      <p className="batch-hint">{preview.responses.length
        ? <>日记 共 {preview.items.length} 篇（已选 {selected.length}、重复 {preview.summary.duplicates}） · 历史回应 共 {preview.responses.length} 篇（已选 {chosenReplies.length}、重复 {preview.responses.filter(r=>r.duplicate_of).length}）</>
        : <>共 {preview.items.length} 篇 · 已选 {selected.length} 篇 · 重复 {preview.summary.duplicates} 篇</>}</p>
      <div className="batch-actions">
        <button type="button" onClick={()=>{select(preview.items.filter(i=>!i.duplicate_of).map(i=>i.id));setChosenReplies(preview.responses.filter(i=>!i.duplicate_of).map(i=>i.id))}}>全选可导入</button>
        <button type="button" onClick={()=>{select([]);setChosenReplies([])}}>取消全选</button>
        <button type="button" onClick={()=>{setPreview(undefined);say('')}}>重新选择</button>
      </div>
      {!!preview.items.length && <h3>原始日记</h3>}
      {preview.items.map(i=>{
        const p=precision[i.id]??i.date_precision,checked=selected.includes(i.id),initial=p===i.date_precision?i.entry_date:''
        return <article className="work-row" key={i.id}><div>
          <label className="batch-check"><input type="checkbox" checked={checked} onChange={()=>select(checked?selected.filter(k=>k!==i.id):[...selected,i.id])}/>{i.path}</label>
          {i.duplicate_of && <p className="batch-warning">{i.duplicate_reason==='title_date'?'同日期同题候选':i.duplicate_of==='batch'?'本批已有相同内容':'档案中已有相同内容'} · {i.duplicate_of==='batch'?'本批':i.duplicate_of}</p>}
          <small>{i.paragraph_count} 段 · {i.photo_count} 张图片</small><p className="batch-excerpt">{i.excerpt}</p>
          {!!i.stripped_properties.length && <small>已剥离属性：{i.stripped_properties.join('、')}</small>}
          {i.warnings.map((w,n)=><p className="batch-warning" key={n}>{w}</p>)}
          <fieldset disabled={!checked}><label>原题（可选）<input name={'title'+i.id} maxLength={2000} defaultValue={i.title_raw}/></label>
          <PaperPills label="日期精度" options={precisionOptions} buttons value={p} change={v=>setPrecision({...precision,[i.id]:v})}/>
          {p==='exact'?<PaperDatePicker name={'date'+i.id} label="篇目日期" required initialValue={initial}/>:
           p==='month'?<PaperMonthPicker name={'date'+i.id} label="篇目日期" required initialValue={initial}/>:
           p==='year' && <label>篇目年份<input name={'date'+i.id} required pattern="[0-9]{4}" placeholder="YYYY" defaultValue={initial}/></label>}
          <label>补录说明<input name={'note'+i.id} defaultValue={i.backfill_note}/></label></fieldset>
        </div></article>
      })}
      {!!preview.responses.length && <h3>历史 AI 回应</h3>}
      {preview.responses.map(r=><article className="work-row batch-response" key={r.id}><div>
        <label className="batch-check"><input type="checkbox" checked={chosenReplies.includes(r.id)} onChange={e=>setChosenReplies(e.target.checked?[...chosenReplies,r.id]:chosenReplies.filter(id=>id!==r.id))}/>{r.title_raw||r.path}</label>
        <small>{r.path} · {r.block_count} 个正文块</small>
        {r.duplicate_of && <p className="batch-warning">已有相同回应 · {r.duplicate_of}</p>}
        <fieldset disabled={!chosenReplies.includes(r.id)}>
          <label>回应日期<input name={'reply-date-'+r.id} maxLength={200} defaultValue={r.response_date}/></label>
        </fieldset>
        {!!r.stripped_properties.length && <small>已剥离属性：{r.stripped_properties.join('、')}</small>}
        <p className="batch-hint">{(()=>{
          const targets=r.targets.filter(t=>selected.includes(t.id)||t.entry_id)
          return targets.length?'将关联至 '+targets.length+' 篇日记：'+targets.map(t=>(t.title_raw||'无题')+(t.entry_id&&!selected.includes(t.id)?' · '+t.entry_id:'')).join('、'):'暂未匹配日记，将作为独立历史回应导入'
        })()}</p>
      </div></article>)}
      {!!preview.skipped.length && <details className="batch-skipped"><summary>已跳过 {preview.skipped.length} 项</summary>{preview.skipped.map((s,i)=><p key={i}>{s.path} · {s.reason}</p>)}</details>}
      <button disabled={!selected.length&&!chosenReplies.length}>确认导入 {selected.length} 篇日记、{preview.items.filter(i=>selected.includes(i.id)).reduce((n,i)=>n+i.photo_count,0)} 张照片、{chosenReplies.length} 篇历史回应</button>
    </fieldset></form>}
  </section>
}
