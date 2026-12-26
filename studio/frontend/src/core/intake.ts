import {useLayoutEffect,useRef,useState} from 'react'
import {BatchError,type Preview,type Confirmation,type Item,type ReplyItem,type Choice,type ReplyChoice} from './batchImport'
import type {DatePrecision} from './displayDate'

export type Edit=Partial<Omit<Choice & ReplyChoice,'id'>>
export type BatchDraft={
  files:File[];preview?:Preview;selected:Set<string>;edits:Record<string,Edit>
  pending?:{signature:string;payload:Confirmation}
  failure?:BatchError;busy:boolean;message:string;first?:string
}
export function emptyBatch():BatchDraft{
  return {files:[],selected:new Set(),edits:{},message:'',busy:false}
}

function byIdentity(preview:Preview){
  const rows=new Map<string,Item|ReplyItem|null>()
  for(const row of [...preview.items,...preview.responses])rows.set(row.identity,rows.has(row.identity)?null:row)
  return rows
}

export function review(files:File[],preview:Preview,prior?:BatchDraft){
  const draft={...emptyBatch(),preview,files}
  const before=prior?.preview&&byIdentity(prior.preview),after=byIdentity(preview)
  let changed=0,duplicates=0
  for(const row of [...preview.items,...preview.responses]){
    if(!prior||!before){
      if(row.selected_default)draft.selected.add(row.id)
      continue
    }
    const old=before.get(row.identity)
    if(!row.identity||!old||!after.get(row.identity)){changed++;continue}
    if(prior.edits[old.id])draft.edits[row.id]=prior.edits[old.id]
    if(row.match_ids.some(id=>!old.match_ids.includes(id)) || (row.duplicate_of && row.duplicate_of!==old.duplicate_of)){
      duplicates++
    }else if(prior.selected.has(old.id))draft.selected.add(row.id)
  }
  if(before)for(const key of before.keys())if(!after.has(key))changed++
  if(changed)draft.message='原文件或关联已变化，或无法唯一匹配。仅回填一致项，请重新核对或重新选择文件。'
  if(duplicates)draft.message+=' 新发现重复项已取消勾选，请重新核对。'
  if(prior&&!draft.message)draft.message='已重新校验，保留了勾选与修改。'
  return draft
}

export function changes<T extends Choice|ReplyChoice>(row:T,edit:Edit={}){
  const fields=Object.entries(edit).filter(([k,v])=>v!==row[k as keyof T])
  return {id:row.id,...Object.fromEntries(fields)}
}

type Pending={signature:string;key:string;payload:Record<string,unknown>}
export type ResponseDraft={title:string;body:string;pending?:Pending;busy?:boolean}

export function blankEntry(){
  return {title:'',date:'',precision:'exact' as DatePrecision,body:'',note:'',preview:false,busy:false,message:'',
    pending:undefined as Pending|undefined}
}

export function entryDirty(entry:ReturnType<typeof blankEntry>){
  return !!(entry.title||entry.date||entry.body||entry.note||entry.precision!=='exact'||entry.busy)
}

function useCloseGuard(dirty:boolean){
  const [prompt,setPrompt]=useState<number>()
  const seq=useRef(Math.floor(performance.timeOrigin*1000))
  useLayoutEffect(()=>{
    let active=true
    function warn(e:BeforeUnloadEvent){e.preventDefault();e.returnValue=true}
    async function request(event:MessageEvent){
      const api=window.pywebview?.api
      const {type,token}=event.data??{}
      if(!api||type!=='close_request'||!Number.isSafeInteger(token)||token<=0)return
      try{
        if(!dirty)await api.close_prompt_result(token,true)
        else if(await api.close_prompt_ack(token) && active)setPrompt(token)
      }catch{/* Unacknowledged requests fall back to the owned native dialog. */}
    }
    const channel=window.chrome?.webview
    function sync(){
      window.removeEventListener('beforeunload',warn)
      if(window.pywebview||channel){
        void window.pywebview?.api?.set_dirty?.(dirty,++seq.current).catch(()=>{})
      }else if(dirty)window.addEventListener('beforeunload',warn)
    }
    if(!dirty)setPrompt(undefined)
    channel?.addEventListener('message',request)
    sync()
    window.addEventListener('pywebviewready',sync)
    return ()=>{
      active=false
      channel?.removeEventListener('message',request)
      window.removeEventListener('pywebviewready',sync)
      window.removeEventListener('beforeunload',warn)
    }
  },[dirty])
  function answer(leave:boolean){
    if(prompt===undefined)return
    setPrompt(undefined)
    void window.pywebview?.api?.close_prompt_result(prompt,leave).catch(()=>{})
  }
  return {prompt,answer}
}

// Owned exclusively by Studio. Nothing here is part of prefs, navigation or saved archive data.
export function useIntake(){
  const [tab,setTab]=useState<'手写一篇'|'批量导入'>('手写一篇')
  const [entry,setEntry]=useState(blankEntry)
  const [batch,setBatch]=useState(emptyBatch)
  const [responses,setResponses]=useState<Record<string,ResponseDraft>>({})
  const generation=useRef(0)
  const closeGuard=useCloseGuard(entryDirty(entry)||batch.files.length>0||Object.keys(responses).length>0)
  function dropResponse(id:string){
    setResponses(previous=>{
      const next={...previous}
      delete next[id]
      return next
    })
  }
  function clear(){
    generation.current++
    setEntry(blankEntry());setBatch(emptyBatch());setResponses({});setTab('手写一篇')
  }
  const saving=entry.busy||batch.busy||Object.values(responses).some(r=>r.busy)
  return {closeGuard,dropResponse,saving,entry,setEntry,responses,setResponses,batch,setBatch,generation,tab,setTab,clear}
}
export type Intake=ReturnType<typeof useIntake>
