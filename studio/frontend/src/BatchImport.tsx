import {memo,useCallback,useRef,useState} from 'react'
import type {DataAdapter} from './api/adapter'
import {BatchError,type Item,type Conflict,type Confirmation} from './core/batchImport'
import {newId} from './core/newId'
import {PaperPills} from './PaperControls'
import {EntryDateField,useFieldError,type FieldError} from './PaperFields'
import {changes,emptyBatch,review,type Edit,type Intake} from './core/intake'

const precisionOptions=[['exact','年月日'],['month','年月'],['year','年'],['unknown','未注明']] as const
function Warning({conflict}:{conflict?:Conflict}){
  if(!conflict)return null
  return <div className="batch-warning">
    {!!conflict.target_ids.length&&<p>最新同文记录 · {conflict.target_ids.join('、')}</p>}
    {conflict.links.map(link=><p key={link.id}>日记关联已变化 · {link.target_ids.join('、')||'原记录已移出'}，不自动关联旧篇</p>)}
  </div>
}

const EntryRow=memo(function EntryRow({i,number,error,checked,edit,conflict,modify,toggle}:{
  number:number;error?:FieldError
  i:Item;checked:boolean;edit?:Edit;conflict?:Conflict;modify:(id:string,patch:Edit)=>void;toggle:(id:string)=>void
}){
  const p=edit?.date_precision??i.date_precision
  const date=edit?.entry_date??i.entry_date
  const update=(patch:Edit)=>modify(i.id,patch)
  return <article className="work-row" data-entry-number={number} data-conflict={!!conflict||undefined}><div>
    <label className="batch-check"><input type="checkbox" checked={checked} onChange={()=>toggle(i.id)}/>{i.path}</label>
    <Warning conflict={conflict}/>
    {i.duplicate_of && <p className="batch-warning">{i.duplicate_reason==='title_date'?'同日期同题候选':i.duplicate_of==='batch'?'本批已有相同内容':'档案中已有相同内容'} · {i.duplicate_of==='batch'?'本批':i.duplicate_of}</p>}
    <small>{i.paragraph_count} 段 · {i.photo_count} 张图片</small><p className="batch-excerpt">{i.excerpt}</p>
    {!!i.stripped_properties.length && <small>已剥离属性：{i.stripped_properties.join('、')}</small>}
    {i.warnings.map((w,n)=><p className="batch-warning" key={n}>{w}</p>)}
    <fieldset disabled={!checked}><label>原题（可选）<input name={'title'+i.id} maxLength={2000} value={edit?.title_raw??i.title_raw} onChange={e=>update({title_raw:e.target.value})}/></label>
    <PaperPills label="日期精度" options={precisionOptions} buttons value={p} change={v=>update({date_precision:v,entry_date:v===i.date_precision?i.entry_date:''})}/>
    <EntryDateField name={'date'+i.id} precision={p} value={date} error={error} change={entry_date=>update({entry_date})}/>
    <label>补录说明<input name={'note'+i.id} value={edit?.backfill_note??i.backfill_note} onChange={e=>update({backfill_note:e.target.value})}/></label></fieldset>
  </div></article>
})

export function BatchImport({api,intake,notify,changed,organize}:{api:DataAdapter;intake:Intake;notify:(s:string)=>void;changed:()=>void;organize:(id:string)=>void}){
  const form=useRef<HTMLFormElement>(null)
  const {validate,at,clear}=useFieldError()
  const files=useRef<HTMLInputElement>(null),folder=useRef<HTMLInputElement>(null)
  const [over,setOver]=useState(false)
  const {batch,setBatch,generation}=intake
  const {preview,selected:ids,busy,message,first,pending,edits,failure}=batch
  const expired=failure?.code==='preview_expired'
  const conflicts=new Map(failure?.conflicts.map(c=>[c.id,c]))
  const selected=preview?.items.filter(i=>ids.has(i.id))??[]
  const chosenReplies=preview?.responses.filter(r=>ids.has(r.id))??[]
  const modify=useCallback((id:string,patch:Edit)=>{
    if('entry_date' in patch)clear('date'+id)
    setBatch(b=>({...b,
      failure:b.failure?.code==='preview_expired'?b.failure:undefined,
      edits:{...b.edits,[id]:{...b.edits[id],...patch}}}))
  },[setBatch,clear])
  const toggle=useCallback((id:string)=>{
    clear('date'+id)
    setBatch(b=>{
      const selected=new Set(b.selected)
      if(selected.has(id))selected.delete(id);else selected.add(id)
      return {...b,selected,failure:b.failure?.code==='preview_expired'?b.failure:undefined}
    })
  },[setBatch,clear])
  function select(rows:{id:string}[]){
    clear()
    setBatch({...batch,selected:new Set(rows.map(r=>r.id)),failure:expired?failure:undefined})
  }
  function cancel(){
    clear()
    if(preview)void api.cancelBatch(preview.preview_token).catch(()=>{})
    setBatch(emptyBatch())
  }
  async function choose(input:FileList|File[]|null){
    if(!input?.length||busy||pending)return
    clear()
    const originals=Array.from(input),version=generation.current
    setBatch({...batch,files:originals,busy:true,message:'',first:undefined})
    try{
      const p=await api.previewBatch(originals)
      if(version!==generation.current)return
      setBatch(review(originals,p,preview?batch:undefined))
    }catch(error){
      if(version!==generation.current)return
      if(preview)setBatch({...batch,message:'无法读取原批次，请重新选择文件再核对。'})
      else setBatch({...emptyBatch(),message:error instanceof Error?error.message:'批次文件格式无效'})
    }
  }
  async function submit(allow=false){
    if(!preview||busy||expired||!ids.size)return
    if(!pending && (!form.current || !validate(form.current)))return
    const version=generation.current
    const request={preview_token:preview.preview_token,items:selected.map(i=>changes(i,edits[i.id])),
      responses:chosenReplies.map(r=>changes(r,edits[r.id])),...(allow?{conflict_token:failure?.conflict_token}:{})}
    const job=pending??{signature:JSON.stringify(request),payload:{...request,idempotency_key:newId()} as Confirmation}
    if(new TextEncoder().encode(JSON.stringify(job.payload)).byteLength>256*1024){
      setBatch({...batch,message:'确认数据超过 256 KiB，请减少本次修改或分批勾选导入。'})
      return
    }
    setBatch({...batch,busy:true,message:'',pending:job})
    try{
      const r=await api.commitBatch(job.payload)
      if(version!==generation.current)return
      const msg='已导入 '+r.imported_entries+' 篇日记、'+r.imported_photos+' 张照片、'+r.imported_responses+' 篇历史回应'
      setBatch({...emptyBatch(),first:r.entry_ids[0],message:msg})
      changed();notify(msg)
    }catch(error){
      if(version!==generation.current)return
      if(error instanceof BatchError && error.code && error.status<500)
        setBatch({...batch,pending:undefined,failure:error,message:error.message})
      else setBatch({...batch,pending:job,message:'尚未收到导入回执，请先按原请求重试，避免重复收纳。'})
    }
  }
  return <section className="batch-import"><h2>批量导入</h2><p role="status" className="batch-hint">{message}</p>
    {pending&&!busy&&<button type="button" onClick={()=>void submit()}>重试原请求</button>}
    {expired&&<button type="button" disabled={busy} onClick={()=>void choose(batch.files)}>重新校验原批次</button>}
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
    </fieldset>:<form noValidate ref={form} autoComplete="off" onSubmit={e=>{e.preventDefault();if(!conflicts.size)void submit()}}><fieldset disabled={busy||!!pending}>
      <p className="batch-hint">{preview.responses.length
        ? <>日记 共 {preview.items.length} 篇（已选 {selected.length}、重复 {preview.summary.duplicates}） · 历史回应 共 {preview.responses.length} 篇（已选 {chosenReplies.length}、重复 {preview.responses.filter(r=>r.duplicate_of).length}）</>
        : <>共 {preview.items.length} 篇 · 已选 {selected.length} 篇 · 重复 {preview.summary.duplicates} 篇</>}</p>
      <div className="batch-actions">
        <button type="button" onClick={()=>select([...preview.items,...preview.responses].filter(i=>!i.duplicate_of))}>全选可导入</button>
        <button type="button" onClick={()=>select([])}>取消全选</button>
        <button type="button" onClick={cancel}>重新选择</button>
        <button type="button" onClick={()=>{cancel();intake.setTab('手写一篇')}}>取消批次</button>
      </div>
      {!!preview.items.length && <h3>原始日记</h3>}
      {preview.items.map((i,n)=><EntryRow key={i.id} number={n+1} error={at('date'+i.id)} i={i} edit={edits[i.id]} checked={ids.has(i.id)}
        conflict={conflicts.get(i.id)} modify={modify} toggle={toggle}/>)}
      {!!preview.responses.length && <h3>历史 AI 回应</h3>}
      {preview.responses.map(r=><article className="work-row batch-response" key={r.id} data-conflict={conflicts.has(r.id)||undefined}><div>
        <Warning conflict={conflicts.get(r.id)}/>
        <label className="batch-check"><input type="checkbox" checked={ids.has(r.id)} onChange={()=>toggle(r.id)}/>{r.title_raw||r.path}</label>
        <small>{r.path} · {r.block_count} 个正文块</small>
        {r.duplicate_of && <p className="batch-warning">已有相同回应 · {r.duplicate_of}</p>}
        <fieldset disabled={!ids.has(r.id)}>
          <label>回应日期<input name={'reply-date-'+r.id} maxLength={200} value={edits[r.id]?.response_date??r.response_date} onChange={e=>modify(r.id,{response_date:e.target.value})}/></label>
        </fieldset>
        {!!r.stripped_properties.length && <small>已剥离属性：{r.stripped_properties.join('、')}</small>}
        <p className="batch-hint">{(()=>{
          const links=conflicts.get(r.id)?.links
          const targets=r.targets.filter(t=>ids.has(t.id)||(t.entry_id&&!links?.some(l=>l.id===t.id)))
          return targets.length?'将关联至 '+targets.length+' 篇日记：'+targets.map(t=>(t.title_raw||'无题')+(t.entry_id&&!ids.has(t.id)?' · '+t.entry_id:'')).join('、'):'暂未匹配日记，将作为独立历史回应导入'
        })()}</p>
      </div></article>)}
      {!!preview.skipped.length && <details className="batch-skipped"><summary>已跳过 {preview.skipped.length} 项</summary>{preview.skipped.map((s,i)=><p key={i}>{s.path} · {s.reason}</p>)}</details>}
      {conflicts.size>0?<div className="batch-actions"><p className="batch-warning">取消勾选可跳过冲突项。放行会保留同文副本，有歧义的旧篇不会自动关联。</p>
        <button type="button" onClick={()=>void submit(true)}>确认放行本次冲突</button></div>:
      <button disabled={!ids.size||expired}>确认导入 {selected.length} 篇日记、{preview.items.filter(i=>ids.has(i.id)).reduce((n,i)=>n+i.photo_count,0)} 张照片、{chosenReplies.length} 篇历史回应</button>}
    </fieldset></form>}
  </section>
}
