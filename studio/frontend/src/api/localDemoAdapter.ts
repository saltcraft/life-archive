import {BatchError,canonical,recheck,validateConfirmation,prepare,bodyKey,titleKey,validateChoice,type Confirmation,type Result} from '../core/batchImport'
import {exportReadable,sha256Hex} from '../core/exportReadable'
import {storedEntryTitle} from '../core/displayDate'
import {defaultReadingPrefs as defaults,validReadingPrefs} from './adapter'
import type {Album, ArchiveItem, ArchiveKind, ArchiveOperation, BinItem, DataAdapter, Photo, PhotoSummary, PhotoMetadata, StorageStatus, StorageDegradedReason, ReadingPrefs, Simulation} from './adapter'
import type {DiscoveryItem} from '../entrances/types'
import type {Entry, Reply, Session} from '../types/archive'

type Diary = Omit<Entry,'photos'|'links'|'paragraphs'> & {created_at?:string;source_id?:string}
type Paragraph = Entry['paragraphs'][number] & {entry_id:string; seq_no:number}
type Quote = {entry_id:string; quote_id:string; para_id:string; char_start:number; char_end:number; quote_text:string; status:string; weight_override?:number; created_at?:string}
type Print = {photo_id:string;orig_source_id?:string; width:number; height:number; url:string; has_inner_margin:number; taken_date_raw:string|null; date_precision:string; caption_raw:string|null}
function photoDate(p:Print):Pick<Photo,'taken_date_raw'|'date_precision'>{
  const precision=p.date_precision
  return {taken_date_raw:typeof p.taken_date_raw==='string'?p.taken_date_raw:null,
    date_precision:precision==='exact'||precision==='month'||precision==='year'?precision:'unknown'}
}
type Link = Entry['links'][number] & {entry_id:string|null}
type Placement = {entry_id:string; photo_id:string; placement:string; anchor_para_id?:string; confirmed_by_user:number; link_id:string}
type Seed = {
  sources?:{source_id:string;kind:string;sha256:string}[];entries:Diary[]; paragraphs:Paragraph[]; quotes:Quote[]; ai_responses:(Reply & {response_date?:string})[]; entry_ai_links:Link[]
  photos:Print[]; photo_sets:Omit<Album,'items'>[]; photo_set_items:{set_id:string; photo_id:string; item_order:number}[]
  entry_photo_links:Placement[]; curation_dismissals:{entry_id:string; dismiss_kind:string}[]
}
type Batch = {photo_ids:string[];set_id:string|null}
export type State = Seed & {bin:BinItem[]; sequences:Record<string,number>; receipts:Record<string,({id:string;signature?:string}|Batch|(Batch & {batchResult:Result;signature:string})) & {retired?:boolean}>}
function required<T>(value:T|undefined):T {
  if(value===undefined) throw Error('记录不存在')
  return value
}
function valid(ok:unknown):asserts ok {if(!ok)throw Error('演示数据无效')}

function storageReason(error:unknown):StorageDegradedReason {
  const e=error as {name?:string;code?:number}|null
  if(e?.name==='SecurityError')return 'blocked'
  if(e?.name==='QuotaExceededError'||e?.name==='NS_ERROR_DOM_QUOTA_REACHED'||e?.code===22||e?.code===1014)return 'quota'
  return 'failed'
}

async function readPhoto(file:File):Promise<Omit<Print,'photo_id'|'taken_date_raw'|'date_precision'|'caption_raw'>> {
  const bytes=new Uint8Array(await file.slice(0,12).arrayBuffer())
  const match=(start:number,signature:number[])=>signature.every((v,i)=>bytes[start+i]===v)
  let type:string
  if(match(0,[255,216,255])) type='image/jpeg'
  else if(match(0,[137,80,78,71,13,10,26,10])) type='image/png'
  else if(match(0,[82,73,70,70]) && match(8,[87,69,66,80])) type='image/webp'
  else throw Error('图片格式')
  const url=await new Promise<string>((resolve,reject)=>{
    const reader=new FileReader()
    reader.onload=()=>resolve(String(reader.result))
    reader.onerror=reader.onabort=()=>reject(Error('图片读取失败'))
    reader.readAsDataURL(file.slice(0,file.size,type))
  })
  const image=new Image()
  image.src=url
  await image.decode()
  valid(image.naturalWidth*image.naturalHeight<=40000000 && Math.max(image.naturalWidth,image.naturalHeight)<=32768)
  return {url,width:image.naturalWidth,height:image.naturalHeight,has_inner_margin:0}
}

export class LocalDemoAdapter implements DataAdapter {
  readonly supportsHeic = false
  readonly exportKinds=['readable'] as const
  async exportArchive(kind:'readable'|'backup'){
    if(kind!=='readable')throw Error('便携版仅支持可读包')
    return exportReadable(this.volatile.has(this.key)?this.state:this.loadState(this.state))
  }
  private readonly seed=required(document.getElementById('portable-seed')??undefined)
  private readonly key='la.portable.1.'+this.seed.dataset.version+'.'+location.pathname
  private readonly volatile=new Map<string,StorageDegradedReason>()
  private status:StorageStatus={degraded:false,writeFailed:false}
  private listeners=new Set<(status:StorageStatus)=>void>()
  storageStatus(){return this.status}
  onStorageStatusChange(listener:(status:StorageStatus)=>void){
    this.listeners.add(listener)
    return ()=>{this.listeners.delete(listener)}
  }
  private publish(status:StorageStatus){
    this.status=status
    this.listeners.forEach(listener=>listener(status))
  }
  private readStore<T>(key:string,fallback:T):T {
    let text:string|null
    try {text=localStorage.getItem(key)}
    catch(error){
      const reason=storageReason(error)
      this.volatile.set(key,reason)
      this.publish({degraded:true,reason,writeFailed:this.status.writeFailed})
      return fallback
    }
    try{return text?JSON.parse(text):fallback}catch{return fallback}
  }
  private state:State
  private preferences:ReadingPrefs
  constructor(){
    this.state=this.loadState(this.initial())
    const stored=this.readStore<Partial<ReadingPrefs> & {stage_motion?:unknown;book_breath?:unknown}>(this.key+'.prefs',defaults)
    if(!stored || typeof stored!=='object' || Array.isArray(stored)){
      this.preferences=defaults
      return
    }
    const prefs='theme' in stored?{...stored}:{...defaults,...stored}
    delete prefs.stage_motion
    delete prefs.book_breath
    this.preferences=validReadingPrefs(prefs)?prefs:defaults
  }
  private loadState(fallback:State):State{
    const saved=this.readStore(this.key,fallback)
    if(!saved || typeof saved!=='object')return fallback
    for(const key of Object.keys(fallback) as (keyof State)[]){
      if(!saved[key] || typeof saved[key]!=='object' || Array.isArray(saved[key])!==Array.isArray(fallback[key]))return fallback
    }
    const entries=saved.entries.map(e=>({...e,date_precision:e.date_precision??'exact'}))
    const bin=saved.bin.map(item=>{
      const entry=item.kind==='entry' && entries.find(e=>e.entry_id===item.id)
      return entry?{...item,title:entry.title_raw,entry_date:entry.entry_date,date_precision:entry.date_precision}:item
    })
    return {...saved,entries,bin}
  }
  private initial():State {
    return {...JSON.parse(this.seed.textContent!),bin:[],sequences:{},receipts:{}}
  }
  private persist(key:string,value:unknown){
    let reason=this.volatile.get(key)
    if(!reason){
      try {localStorage.setItem(key,JSON.stringify(value))}
      catch(error){reason=storageReason(error);this.volatile.set(key,reason)}
    }
    if(reason)this.publish({degraded:true,reason,writeFailed:true})
  }
  private async edit<T>(operation:()=>T):Promise<T>{
    const run=()=>{
      if(!this.volatile.has(this.key))this.state=this.loadState(this.state)
      return operation()
    }
    // Without Web Locks (including denied file origins), a synchronous read/check/write
    // is exclusive only within this page. Two tabs cannot be serialized in that case.
    // Never retry an operation that already entered the lock callback.
    let started=false
    try{
      if(navigator.locks)return await navigator.locks.request(this.key,()=>{started=true;return run()})
    }catch(error){if(started)throw error}
    return run()
  }
  private commit(next:State){this.state=next;this.persist(this.key,next)}
  private active(kind:ArchiveKind,id:string){return !this.state.bin.some(v=>v.kind===kind && v.id===id)}
  private diaries(){return this.state.entries.filter(e=>this.active('entry',e.entry_id))}
  private prints(){return this.state.photos.filter(p=>this.active('photo',p.photo_id))}
  private sets(){return this.state.photo_sets.filter(a=>this.active('photo_set',a.set_id))}
  private linked(entry:string){return this.state.entry_ai_links.filter(l=>l.entry_id===entry)}
  private members(id:string){return this.state.photo_set_items.filter(m=>m.set_id===id && this.active('photo',m.photo_id)).sort((a,b)=>a.item_order-b.item_order)}
  private confirmed(){return this.state.quotes.filter(q=>q.status==='user_confirmed' && this.active('entry',q.entry_id))}
  async session():Promise<Session>{return {scope:'fixture',writable:true,allow_scope_switch:false,session_token:'portable-demo',label:'虚构测试资料'}}
  async prefs(){return {...this.preferences}}
  async savePrefs(p:ReadingPrefs){
    valid(validReadingPrefs(p))
    this.preferences={...p};this.persist(this.key+'.prefs',p);return this.prefs()
  }
  async entryCount(){return this.diaries().length}
  async entries(){return this.diaries().sort((a,b)=>Number(!a.entry_date)-Number(!b.entry_date)||a.entry_date.localeCompare(b.entry_date)||a.entry_id.localeCompare(b.entry_id))}
  async entry(id:string):Promise<Entry>{
    const e=required(this.diaries().find(v=>v.entry_id===id))
    const photos=this.state.entry_photo_links.filter(l=>l.entry_id===id && l.confirmed_by_user && this.active('photo',l.photo_id))
      .map(l=>({...l,...required(this.state.photos.find(p=>p.photo_id===l.photo_id))}))
    return {...e,paragraphs:this.state.paragraphs.filter(p=>p.entry_id===id).sort((a,b)=>a.seq_no-b.seq_no),photos,links:this.linked(id)}
  }
  async search(q:string){return q?this.state.paragraphs.filter(p=>this.active('entry',p.entry_id)&&p.text_raw.includes(q)):[]}
  async reply(id:string){
    const links=this.state.entry_ai_links.filter(l=>l.response_id===id)
    valid(!links.length || links.some(l=>!l.entry_id || this.active('entry',l.entry_id)))
    return required(this.state.ai_responses.find(r=>r.response_id===id))
  }
  async orphans(){
    return this.state.ai_responses.filter(r=>!this.state.entry_ai_links.some(l=>l.response_id===r.response_id && l.entry_id))
      .map(r=>({response_id:r.response_id,title_raw:r.title_raw||r.response_id,note:this.state.entry_ai_links.find(l=>l.response_id===r.response_id)?.note||'当前未关联篇目'}))
  }
  image(id:string){return required(this.state.photos.find(p=>p.photo_id===id)).url}
  async photoSummaries():Promise<PhotoSummary[]>{
    const sets=new Set(this.sets().map(s=>s.set_id))
    const entries=new Set(this.diaries().map(e=>e.entry_id))
    const members=new Map<string,Set<string>>(),links=new Map<string,Set<string>>()
    function add(index:Map<string,Set<string>>,photo:string,id:string){
      if(!index.has(photo))index.set(photo,new Set())
      index.get(photo)!.add(id)
    }
    for(const item of this.state.photo_set_items){
      if(sets.has(item.set_id))add(members,item.photo_id,item.set_id)
    }
    for(const link of this.state.entry_photo_links){
      if(link.confirmed_by_user===1 && entries.has(link.entry_id))add(links,link.photo_id,link.entry_id)
    }
    const photos=new Map(this.prints().map(p=>[p.photo_id,p]))
    return [...photos.keys()].sort().map(photo_id=>{
      const p=photos.get(photo_id)!
      return {photo_id,...photoDate(p),width:p.width,height:p.height,has_inner_margin:!!p.has_inner_margin,
        set_ids:[...members.get(photo_id)??[]].sort(),confirmed_entry_ids:[...links.get(photo_id)??[]].sort()}
    })
  }
  async photo(id:string):Promise<Photo>{
    const p=required(this.prints().find(v=>v.photo_id===id))
    return {...p,...photoDate(p),links:this.state.entry_photo_links.filter(l=>l.photo_id===id && l.confirmed_by_user===1 && this.active('entry',l.entry_id))}
  }
  async albums(){return this.sets().map(a=>{
    const items=this.members(a.set_id)
    return {...a,first_photo_id:items[0]?.photo_id??null,photo_count:items.length}
  })}
  async album(id:string){return {...required(this.sets().find(a=>a.set_id===id)),items:this.members(id)}}
  async discovery(){
    const entries=this.diaries()
    const byEntry=new Map(entries.map(entry=>[entry.entry_id,entry]))
    const sequences=new Map<string,Map<string,number>>()
    for(const p of this.state.paragraphs){
      let paragraphs=sequences.get(p.entry_id)
      if(!paragraphs)sequences.set(p.entry_id,paragraphs=new Map())
      paragraphs.set(p.para_id,p.seq_no)
    }
    const quotes:DiscoveryItem[]=[]
    for(const q of this.state.quotes){
      const entry=byEntry.get(q.entry_id)
      if(!entry || q.status!=='user_confirmed')continue
      const seq=sequences.get(q.entry_id)?.get(q.para_id)
      quotes.push({kind:'quote',entryId:q.entry_id,quoteId:q.quote_id,entryTitle:entry.title_raw,
      paraSeq:seq!==undefined && Number.isInteger(seq) && seq>0?seq:null,
      paraId:q.para_id,quoteText:q.quote_text,charStart:q.char_start,charEnd:q.char_end,createdAt:q.created_at,
      entryCount:entries.length,weightOverride:q.weight_override??1,
      linked:this.linked(q.entry_id).some(l=>l.link_status==='linked'),datePrecision:entry.date_precision,entryDate:entry.entry_date})
    }
    const photos:DiscoveryItem[]=this.prints().flatMap(p=>{
      const sets=this.state.photo_set_items.filter(m=>m.photo_id===p.photo_id && this.active('photo_set',m.set_id)).map(m=>m.set_id)
      return (sets.length?sets:[null]).map(setId=>({kind:'photo' as const,photoId:p.photo_id,setId,width:p.width,height:p.height,
        imageUrl:p.url,hasInnerMargin:!!p.has_inner_margin,dateHint:p.taken_date_raw}))
    })
    return [...quotes,...photos]
  }
  async queue(){
    return {entries:(await this.entries()).map(e=>({...e,has_quote:Number(this.confirmed().some(q=>q.entry_id===e.entry_id)),
      has_ai:Number(this.linked(e.entry_id).some(l=>l.link_status==='linked')),
      confirmed_none:Number(this.linked(e.entry_id).some(l=>l.link_status==='confirmed_none'))})),
      dismissed:this.state.curation_dismissals.filter(d=>this.active('entry',d.entry_id)),
      candidates:this.state.quotes.filter(q=>q.status==='ai_candidate' && this.active('entry',q.entry_id))}
  }
  async simulate(mode:string):Promise<Simulation>{
    valid(mode==='equal_entry'||mode==='mild')
    const groups=new Map<string,Quote[]>()
    for(const q of this.confirmed()){
      if(!groups.has(q.entry_id))groups.set(q.entry_id,[])
      groups.get(q.entry_id)!.push(q)
    }
    let seed=24
    const random=()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed/4294967296}
    const pick=<T,>(items:T[],weight:(v:T)=>number)=>{
      let sample=random()*items.reduce((sum,item)=>sum+weight(item),0)
      return items.find(v=>(sample-=weight(v))<0)??items[items.length-1]
    }
    const result:Simulation={count:0,entries:{},quotes:{}}, lists=[...groups.values()]
    for(const list of lists){result.entries[list[0].entry_id]=0;for(const q of list)result.quotes[q.quote_id]=0}
    while(lists.length && result.count<1000){
      const list=pick(lists,g=>mode==='mild'?Math.sqrt(g.length):1)
      const q=pick(list,q=>q.weight_override||1)
      result.entries[q.entry_id]++;result.quotes[q.quote_id]++;result.count++
    }
    return result
  }
  private allocate(s:State,prefix:string,ids:string[],width:number){
    const floor=s.sequences[prefix]??Math.max(0,...ids.filter(k=>new RegExp('^'+prefix+'[0-9]+$').test(k)).map(k=>Number(k.slice(prefix.length))),
      prefix==='FQ'?ids.filter(k=>/^F\d+-Q\d+$/.test(k)).length:0)
    s.sequences[prefix]=floor+1
    return prefix+String(floor+1).padStart(width,'0')
  }
  async save(p:Record<string,unknown>,key:string){
    // Receipt comparison must survive field reordering without retaining another copy of the diary.
    const canonical=JSON.stringify(p,(_key,value)=>value && typeof value==='object' && !Array.isArray(value)
      ? Object.fromEntries(Object.keys(value).sort().map(k=>[k,value[k]])) : value)
    const bytes=new TextEncoder().encode(canonical)
    let signature:string
    if(globalThis.crypto?.subtle){
      const digest=await crypto.subtle.digest('SHA-256',bytes)
      signature=Array.from(new Uint8Array(digest),n=>n.toString(16).padStart(2,'0')).join('')
    }else{
      // This is only a replay check in browsers without Web Crypto.
      let hash=2166136261
      for(const byte of bytes)hash=Math.imul(hash^byte,16777619)
      signature=bytes.length+'-'+(hash>>>0)
    }
    return this.edit(()=>this.saveRecord(p,key,signature))
  }
  private saveRecord(p:Record<string,unknown>,key:string,signature:string){
    const prior=this.state.receipts[key]
    valid(!prior?.retired)
    if(prior){
      valid('id' in prior && (!prior.signature || prior.signature===signature))
      return {id:prior.id}
    }
    const s=structuredClone(this.state)
    const entryId=String(p.entry_id??'')
    const checkEntry=(id:string)=>valid(this.diaries().some(e=>e.entry_id===id))
    const confirmedAt=(entry:string,para:string,start:number,end:number)=>s.quotes.find(q=>
      q.status==='user_confirmed' && q.entry_id===entry && q.para_id===para && q.char_start===start && q.char_end===end)
    let id:string
    switch(p.kind){
      case 'entry': {
        const title=p.title_raw??''
        valid(typeof title==='string' && Array.from(title).length<=2000)
        const precision=p.date_precision===undefined?'exact':p.date_precision
        const day=p.entry_date??''
        valid(typeof day==='string')
        if(precision==='unknown')valid(day==='')
        else {
          valid(precision==='year'||precision==='month'||precision==='exact')
          const pattern=precision==='year'?/^[0-9]{4}$/:precision==='month'?/^[0-9]{4}-[0-9]{2}$/:/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/
          valid(pattern.test(day) && !day.startsWith('0000'))
          const iso=day+(precision==='year'?'-01-01':precision==='month'?'-01':'')
          const parsed=new Date(iso+'T00:00:00Z')
          valid(Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0,10)===iso)
        }
        valid(Array.isArray(p.paragraphs) && p.paragraphs.every(t=>typeof t==='string') && p.paragraphs.some(t=>t.trim()))
        id=this.allocate(s,'F',s.entries.map(e=>e.entry_id),3)
        s.entries.push({entry_id:id,created_at:new Date().toISOString(),title_raw:storedEntryTitle(title),entry_date:day,date_precision:precision,backfill_note:String(p.backfill_note||'')})
        p.paragraphs.forEach((text,i)=>s.paragraphs.push({entry_id:id,para_id:id+'-P'+(i+1),seq_no:i+1,text_raw:text}))
        s.entry_ai_links.push({entry_id:id,response_id:null,link_status:'unverified'})
        break
      }
      case 'quote': {
        checkEntry(entryId)
        const para=required(s.paragraphs.find(v=>v.para_id===p.para_id && v.entry_id===entryId))
        const chars=Array.from(para.text_raw),a=Number(p.char_start),b=Number(p.char_end)
        valid(Number.isInteger(a)&&Number.isInteger(b)&&a>=0&&a<b&&b<=chars.length)
        const existing=confirmedAt(entryId,para.para_id,a,b)
        if(existing){id=existing.quote_id;break}
        id=this.allocate(s,'FQ',s.quotes.map(q=>q.quote_id),3)
        s.quotes.push({entry_id:entryId,quote_id:id,para_id:para.para_id,char_start:a,char_end:b,
          quote_text:chars.slice(a,b).join(''),status:'user_confirmed',created_at:new Date().toISOString()})
        break
      }
      case 'archive_quote': {
        const q=required(s.quotes.find(q=>q.quote_id===p.quote_id && q.status==='user_confirmed'))
        checkEntry(q.entry_id);q.status='archived';id=q.quote_id;break
      }
      case 'confirm_quote': {
        const q=required(s.quotes.find(q=>q.quote_id===p.quote_id))
        checkEntry(q.entry_id);valid(q.status!=='archived')
        const existing=confirmedAt(q.entry_id,q.para_id,q.char_start,q.char_end)
        if(existing){id=existing.quote_id;break}
        q.status='user_confirmed';q.created_at=new Date().toISOString();id=q.quote_id;break
      }
      case 'response': {
        valid(Array.isArray(p.entry_ids)&&p.entry_ids.length && typeof p.title_raw==='string' && Array.isArray(p.blocks) && p.blocks.length)
        p.entry_ids.forEach(checkEntry)
        id=this.allocate(s,'FA',s.ai_responses.map(r=>r.response_id),2)
        s.ai_responses.push({response_id:id,title_raw:p.title_raw,blocks:p.blocks})
        for(const entry of new Set(p.entry_ids)){
          s.entry_ai_links=s.entry_ai_links.filter(l=>l.entry_id!==entry||l.response_id)
          s.entry_ai_links.push({entry_id:entry,response_id:id,link_status:'linked'})
        }
        break
      }
      case 'photo_link': {
        checkEntry(entryId)
        const photo=required(this.prints().find(v=>v.photo_id===p.photo_id))
        const placement=String(p.placement),anchor=typeof p.anchor_para_id==='string'?p.anchor_para_id:undefined
        valid(['entry_level','after_paragraph','hero_before_text'].includes(placement)&&p.confirmed_by_user===true)
        if(placement==='after_paragraph')valid(s.paragraphs.some(v=>v.entry_id===entryId && v.para_id===anchor))
        const link=s.entry_photo_links.find(l=>l.entry_id===entryId && l.photo_id===photo.photo_id && l.placement===placement && (l.anchor_para_id??undefined)===anchor)
        if(link){link.confirmed_by_user=1;id=link.link_id}
        else{
          id=this.allocate(s,'FL',s.entry_photo_links.map(l=>l.link_id),2)
          s.entry_photo_links.push({link_id:id,entry_id:entryId,photo_id:photo.photo_id,placement,anchor_para_id:anchor,confirmed_by_user:1})
        }
        break
      }
      case 'reminder': {
        checkEntry(entryId);id=entryId
        const kind=String(p.dismiss_kind)
        valid(['no_ai_ok','no_quote_ok'].includes(kind))
        s.curation_dismissals=s.curation_dismissals.filter(d=>d.entry_id!==id||d.dismiss_kind!==kind)
        if(p.dismissed)s.curation_dismissals.push({entry_id:id,dismiss_kind:kind})
        break
      }
      default:throw Error('未知整理操作')
    }
    const result={id}
    s.receipts[key]={...result,signature};this.commit(s);return result
  }
  private staged?:Awaited<ReturnType<typeof prepare>> & {expires:number}
  private batchIndex(s:State){
    const seen=new Map<string,string>(),titles=new Map<string,string>(),ambiguous=new Set<string>()
    const entryHits=new Map<string,string[]>(),replyHits=new Map<string,string[]>()
    for(const reply of s.ai_responses){
      const sig=canonical(reply.blocks)
      if(!replyHits.has(sig))replyHits.set(sig,[])
      replyHits.get(sig)!.push(reply.response_id)
    }
    const paragraphs=new Map<string,Paragraph[]>()
    for(const p of s.paragraphs){
      if(!paragraphs.has(p.entry_id))paragraphs.set(p.entry_id,[])
      paragraphs.get(p.entry_id)!.push(p)
    }
    const inactive=new Set(s.bin.filter(b=>b.kind==='entry').map(b=>b.id))
    const active=s.entries.filter(e=>!inactive.has(e.entry_id))
    for(const e of active.sort((a,b)=>a.entry_id<b.entry_id?-1:a.entry_id>b.entry_id?1:0)){
      const lines=(paragraphs.get(e.entry_id)??[]).sort((a,b)=>a.seq_no-b.seq_no)
      const sig=bodyKey(lines.map(p=>p.text_raw))
      if(!entryHits.has(sig))entryHits.set(sig,[])
      entryHits.get(sig)!.push(e.entry_id)
      if(seen.has(sig))ambiguous.add(sig)
      else seen.set(sig,e.entry_id)
      const title=titleKey(e.title_raw),key=JSON.stringify([e.entry_date,title])
      if(e.entry_date && title && !titles.has(key))titles.set(key,e.entry_id)
    }
    return {seen,titles,ambiguous,entryHits,replyHits}
  }
  async previewBatch(files:File[]){
    if(!this.volatile.has(this.key))this.state=this.loadState(this.state)
    const {seen,titles,entryHits}=this.batchIndex(this.state)
    const batch=await prepare(files,seen,titles,readPhoto,this.state.ai_responses,entryHits)
    this.staged={...batch,expires:Date.now()+900000}
    return structuredClone(batch.preview)
  }
  async cancelBatch(token:string){
    if(this.staged?.preview.preview_token===token)this.staged=undefined
  }
  async commitBatch(payload:Confirmation){
    payload=structuredClone(payload)
    validateConfirmation(payload)
    const fingerprint=await sha256Hex(new TextEncoder().encode(JSON.stringify(payload)))
    return this.edit(()=>{
      const s=structuredClone(this.state),key=payload.idempotency_key
      valid(typeof key==='string' && key.length && Array.from(key).length<=200)
      const prior=s.receipts[key]
      if(prior){
        if(prior.retired || !('batchResult' in prior) || prior.signature!==fingerprint)
          throw new BatchError(409,'idempotency_conflict','提交编号已用于另一份确认，请重新核对')
        return prior.batchResult
      }
      const stage=this.staged
      const responses=payload.responses??[]
      if(!stage || stage.expires<=Date.now() || stage.preview.preview_token!==payload.preview_token)
        throw new BatchError(410,'preview_expired','预览已过期，请重新校验原批次')
      const {entryHits,replyHits}=this.batchIndex(s)
      recheck(stage,payload,entryHits,replyHits)
      const mapped=new Map<string,string>()
      const entry_ids:string[]=[],photo_ids:string[]=[]
      for(const change of payload.items){
        const index=Number(change.id),document=stage.documents[index],item=stage.preview.items[index]
        valid(document && item.id===change.id)
        const choice={...item,...change}
        validateChoice(choice)
        const entry_id=this.allocate(s,'F',s.entries.map(e=>e.entry_id),3),source_id=entry_id+'-source'
        entry_ids.push(entry_id)
        mapped.set(choice.id,entry_id)
        ;(s.sources??=[]).push({source_id,kind:'markdown_import',sha256:fingerprint})
        s.entries.push({entry_id,source_id,title_raw:storedEntryTitle(choice.title_raw),entry_date:choice.entry_date,date_precision:choice.date_precision,
          created_at:new Date().toISOString(),backfill_note:choice.backfill_note,written_time_raw:document.written_time_raw})
        document.paragraphs.forEach((text_raw,i)=>s.paragraphs.push({entry_id,text_raw,para_id:entry_id+'-P'+(i+1),seq_no:i+1}))
        s.entry_ai_links.push({entry_id,response_id:null,link_status:document.status??'unverified',note:document.note})
        for(const {image,placement,seq,taken_date_raw,date_precision} of document.images){
          const photo_id=this.allocate(s,'FP',s.photos.map(p=>p.photo_id),2)
          photo_ids.push(photo_id)
          s.photos.push({...image,photo_id,taken_date_raw,date_precision,caption_raw:null})
          s.entry_photo_links.push({entry_id,photo_id,placement,anchor_para_id:seq?entry_id+'-P'+seq:undefined,confirmed_by_user:1,
            link_id:this.allocate(s,'FL',s.entry_photo_links.map(l=>l.link_id),2)})
        }
      }
      // Recheck old targets against the state loaded under the edit lock.
      const current=responses.length?this.batchIndex(s):undefined
      const response_ids:string[]=[]
      for(const choice of responses){
        const i=stage.preview.responses.findIndex(r=>r.id===choice.id),reply=stage.preview.responses[i]
        const response_date=choice.response_date===undefined?reply?.response_date:choice.response_date
        valid(reply && typeof response_date==='string' && Array.from(response_date).length<=200)
        const response_id=this.allocate(s,'FA',s.ai_responses.map(r=>r.response_id),2),source_id=response_id+'-source'
        ;(s.sources??=[]).push({source_id,kind:'markdown_import',sha256:fingerprint})
        s.ai_responses.push({response_id,source_id,title_raw:reply.title_raw,response_date,blocks:stage.replyBlocks[i]})
        for(const t of reply.targets){
          if(!t.entry_id || mapped.has(t.id) || !current)continue
          const sig=bodyKey(stage.documents[Number(t.id)].paragraphs)
          if(!current.ambiguous.has(sig) && current.seen.get(sig)===t.entry_id)mapped.set(t.id,t.entry_id)
        }
        const ids=new Set(reply.targets.map(t=>mapped.get(t.id)).filter((id):id is string=>!!id))
        for(const entry_id of ids){
          valid(s.entries.some(e=>e.entry_id===entry_id)&&!s.bin.some(b=>b.kind==='entry'&&b.id===entry_id))
          s.entry_ai_links=s.entry_ai_links.filter(l=>l.entry_id!==entry_id||l.response_id)
          s.entry_ai_links.push({entry_id,response_id,link_status:'linked',note:reply.targets.find(t=>mapped.get(t.id)===entry_id)?.note})
        }
        if(!ids.size)s.entry_ai_links.push({entry_id:null,response_id,link_status:'orphan_missing_input',note:reply.orphan_note??'导入时未匹配日记'})
        response_ids.push(response_id)
      }
      const result={response_ids,imported_responses:response_ids.length,entry_ids,photo_ids,imported_entries:entry_ids.length,imported_photos:photo_ids.length}
      s.receipts[key]={batchResult:result,signature:fingerprint,photo_ids,set_id:null}
      this.commit(s);this.staged=undefined;return result
    })
  }
  async importPhotos(files:File[],meta:PhotoMetadata){
    valid(files.length>0 && files.length<=12 && files.every(f=>f.size>0 && f.size<=12*1024**2) && files.reduce((n,f)=>n+f.size,0)<=24*1024**2)
    const decoded=await Promise.all(files.map(readPhoto))
    return this.edit(()=>this.addPhotos(decoded,meta))
  }
  private addPhotos(decoded:Awaited<ReturnType<typeof readPhoto>>[],meta:PhotoMetadata){
    const prior=this.state.receipts[meta.key]
    valid(!prior?.retired)
    if(prior){valid('photo_ids' in prior);return prior}
    const s=structuredClone(this.state)
    let set_id:string|null=null
    if(meta.mode==='existing')set_id=required(this.sets().find(a=>a.set_id===meta.set_id)).set_id
    if(meta.mode==='new'){
      set_id=this.allocate(s,'FS',s.photo_sets.map(a=>a.set_id),2)
      s.photo_sets.push({set_id,title_raw:meta.title||'',date_hint:meta.date||'',set_note_raw:meta.note,set_note_written_at:meta.note?new Date().toISOString().slice(0,10):undefined})
    }
    const photo_ids:string[]=[]
    let order=Math.max(0,...s.photo_set_items.filter(m=>m.set_id===set_id).map(m=>m.item_order))
    for(const image of decoded){
      const photo_id=this.allocate(s,'FP',s.photos.map(p=>p.photo_id),2)
      s.photos.push({...image,photo_id,taken_date_raw:meta.date||null,date_precision:meta.precision,caption_raw:meta.note||null})
      if(set_id)s.photo_set_items.push({set_id,photo_id,item_order:++order})
      photo_ids.push(photo_id)
    }
    const result={photo_ids,set_id}
    s.receipts[meta.key]=result;this.commit(s);return result
  }
  async trash(){return [...this.state.bin].sort((a,b)=>b.deleted_at.localeCompare(a.deleted_at))}
  async changeArchive(op:ArchiveOperation){
    return this.edit(()=>{
      const draft=structuredClone(this.state)
      this.applyArchive(draft,op);this.commit(draft);return {id:op.item.id}
    })
  }
  async moveBatch(items:ArchiveItem[]){
    return this.edit(()=>{
      const draft=structuredClone(this.state),seen=new Set<string>()
      valid(items.length)
      for(const item of items){
        const key=item.kind+'/'+item.id
        valid(['entry','photo','photo_set'].includes(item.kind) && !seen.has(key))
        seen.add(key);this.applyArchive(draft,{action:'move',item})
      }
      this.commit(draft);return {moved:seen.size}
    })
  }
  async restoreAll(){
    return this.edit(()=>{
      const draft=structuredClone(this.state),count=draft.bin.length
      draft.bin=draft.bin.filter(item=>item.purging)
      this.commit(draft);return {restored:count-draft.bin.length,skipped:draft.bin.length}
    })
  }
  async purgeAll(){
    return this.edit(()=>{
      const draft=structuredClone(this.state),items=[...draft.bin]
      for(const item of items)this.applyArchive(draft,{action:'purge',item})
      this.commit(draft);return {purged:items.length}
    })
  }
  private applyArchive(s:State,op:ArchiveOperation){
    const {kind,id}=op.item,existing=s.bin.find(v=>v.id===id && v.kind===kind)
    if(op.action==='move'){
      if(existing)return {id}
      const item=kind==='entry'?s.entries.find(e=>e.entry_id===id):kind==='photo'?s.photos.find(p=>p.photo_id===id):s.photo_sets.find(a=>a.set_id===id)
      valid(item)
      s.bin.push({...op.item,...("entry_id" in item?{title:item.title_raw,entry_date:item.entry_date,date_precision:item.date_precision}:{}),deleted_at:new Date().toISOString(),purging:0})
    }else{
      valid(existing && existing.deleted_at===op.item.deleted_at)
      s.bin=s.bin.filter(v=>v!==existing)
      if(op.action==='purge'){
        const removed=new Set([id])
        if(kind==='entry')for(const q of s.quotes.filter(q=>q.entry_id===id))removed.add(q.quote_id)
        for(const l of s.entry_photo_links)if((kind==='entry'&&l.entry_id===id)||(kind==='photo'&&l.photo_id===id))removed.add(l.link_id)
        for(const receipt of Object.values(s.receipts)){
          if(('batchResult' in receipt && (receipt.batchResult.entry_ids.includes(id)||receipt.batchResult.response_ids?.includes(id))) ||
             ('id' in receipt?removed.has(receipt.id):receipt.photo_ids.includes(id)||receipt.set_id===id))receipt.retired=true
        }
        // Reserve the pre-purge floor even when removing a seeded ID before the first import.
        const preserve=(prefix:string,ids:string[],width:number)=>{this.allocate(s,prefix,ids,width);s.sequences[prefix]--}
        if(kind!=='photo_set')preserve('FL',s.entry_photo_links.map(l=>l.link_id),2)
        if(kind==='entry'){
          preserve('F',s.entries.map(e=>e.entry_id),3);preserve('FQ',s.quotes.map(q=>q.quote_id),3)
          s.entries=s.entries.filter(e=>e.entry_id!==id);s.quotes=s.quotes.filter(q=>q.entry_id!==id)
          s.paragraphs=s.paragraphs.filter(p=>p.entry_id!==id);s.entry_ai_links=s.entry_ai_links.filter(l=>l.entry_id!==id)
          s.entry_photo_links=s.entry_photo_links.filter(l=>l.entry_id!==id);s.curation_dismissals=s.curation_dismissals.filter(d=>d.entry_id!==id)
        }else if(kind==='photo'){
          preserve('FP',s.photos.map(p=>p.photo_id),2)
          s.photos=s.photos.filter(p=>p.photo_id!==id);s.entry_photo_links=s.entry_photo_links.filter(l=>l.photo_id!==id)
          s.photo_set_items=s.photo_set_items.filter(m=>m.photo_id!==id)
        }else{
          preserve('FS',s.photo_sets.map(a=>a.set_id),2)
          s.photo_sets=s.photo_sets.filter(a=>a.set_id!==id);s.photo_set_items=s.photo_set_items.filter(m=>m.set_id!==id)
        }
      }
    }
  }
  async resetFixture(){await this.edit(()=>{this.volatile.clear()
    this.staged=undefined
    this.commit(this.initial())
    this.persist(this.key+'.prefs',this.preferences)
    if(!this.volatile.size)this.publish({degraded:false,writeFailed:false})})}
}
