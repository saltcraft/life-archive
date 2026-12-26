import {blankEntry,entryDirty,type Intake,type ResponseDraft} from './core/intake'
import {paragraphText} from './reader/Reader'
import {BatchImport} from './BatchImport'
import {displayEntryDate,displayEntryTitle,entryLabel,storedEntryTitle} from './core/displayDate'
import {useId,useRef,useState} from 'react'
import {AnimatePresence,motion} from 'framer-motion'
import {EntryDateField,FieldHint,invalidField,PaperSelect,useFieldError} from './PaperFields'
import {QuoteWindow,type CollectedQuote,type EntryNavigation} from './QuoteWindow'
import {enterPaper,exitPaper} from './motion/motionTokens'
import {useReducedMotionPreference} from './entrances/stage/paperMotion'
import {newId} from './core/newId'
import type {DataAdapter,Queue,OnArchiveChange} from './api/adapter'
import type {DiscoveryItem} from './entrances/types'
import type {Entry} from './types/archive'
import {PaperPills,PanelSwap,Disclosure} from './PaperControls'
import {ActionConfirm,MoveOut} from './ArchiveTrash'
import {Sheet,useResource} from './workspace'

import {trimTrailingBlankParagraphs} from './core/paragraphs'

type Save=(payload:Record<string,unknown>,confirmation?:string,key?:string)=>Promise<string|undefined>
const sections=[['提醒','提醒'],['收日记','收日记'],['按篇整理','按篇整理']] as const
const reminders=['待摘句','未关联回应'] as const

export function Curation({intake,font,api,items,changed,notify,initialSection='提醒'}:{intake:Intake;font:number;initialSection?:'提醒'|'收日记'|'按篇整理';api:DataAdapter;items:DiscoveryItem[];changed:OnArchiveChange;notify:(s:string)=>void}) {
  const [selected,select]=useState(''), [message,say]=useState('')
  const [busy,setBusy]=useState(false), [section,setSection]=useState<string>(initialSection)
  const request=useRef({signature:'',key:'',busy:false})
  const queue=useResource(()=>api.queue(),[])
  const lists=queue.value??queue.lastValue
  const entry=useResource(()=>selected?api.entry(selected):Promise.resolve(null),[selected])
  const visible=selected?(entry.value??(entry.pending?entry.lastValue:null)):null
  const entries=lists?.entries??[]
  const position=entries.findIndex(e=>e.entry_id===visible?.entry_id)
  const switchEntry=(id:string)=>{select(id);say('')}
  const save:Save=async (payload,confirmation,key)=>{
    const job=request.current
    if(job.busy)return
    job.busy=true;setBusy(true);say('')
    const signature=JSON.stringify(payload)
    if(job.signature!==signature){job.signature=signature;job.key=newId()}
    try {
      const result=await api.save(payload,key??job.key)
      job.signature=''
      const clue=payload.kind==='quote'||payload.kind==='confirm_quote'?result.id:payload.kind==='photo_link'?String(payload.photo_id):undefined
      changed(clue)
      if(confirmation) notify(confirmation)
      else if(api.storageStatus?.().writeFailed)notify('日记已在本页收下')
      else say('已保存')
      return result.id
    }catch{say('保存失败，可再次提交。')}
    finally{job.busy=false;setBusy(false)}
  }
  return <Sheet title="整理"><PaperPills label="整理项目" options={sections} value={section} buttons change={s=>{setSection(s);say('')}}/>
    <p role="status">{message}</p>{queue.error}
    <fieldset disabled={busy} className="work-form"><PanelSwap identity={section}>
      {section==='收日记' && <IntakePanel intake={intake} api={api} font={font} notify={notify} changed={changed}
        organize={id=>{select(id);setSection('按篇整理')}}/>}
      {section==='提醒' && lists && <Reminders queue={lists} save={save} edit={id=>{select(id);setSection('按篇整理')}}/>}
      {section==='按篇整理' && <><PaperSelect label="选择篇目" searchable value={selected} change={id=>{select(id);say('')}}
        options={[['','请选择'],...(lists?.entries??[]).map(e=>[e.entry_id,entryLabel(e)] as const)]}/>{entry.error}
        {lists && !entries.length && <div className="empty-manuscripts"><p>收下手稿后，就可以在这里挑选摘句。</p><button onClick={()=>setSection('收日记')}>收下第一篇日记</button></div>}
        {visible && <fieldset className="entry-tools" disabled={visible.entry_id!==selected} aria-busy={visible.entry_id!==selected}>
          <EntryTools intake={intake} prevEntry={position > 0 ? entries[position - 1] : undefined} nextEntry={position >= 0 ? entries[position + 1] : undefined} switchEntry={switchEntry} key={visible.entry_id} entry={visible} api={api} items={items} save={save} candidates={lists?.candidates??[]}/>
          <span style={{marginInlineStart:18}}><MoveOut item={{kind:'entry',id:visible.entry_id,title:visible.title_raw,entry_date:visible.entry_date,date_precision:visible.date_precision}} done={()=>select('')}/></span></fieldset>}</>}
    </PanelSwap></fieldset>
    </Sheet>
}
type IntakeProps={intake:Intake;api:DataAdapter;font:number;notify:(message:string)=>void;changed:OnArchiveChange;organize:(id:string)=>void}
const modes=['手写一篇','批量导入'] as const
function PaperTabs<T extends string>({label,options,tab,setTab,children}:{
  label:string;options:readonly [T,T];tab:T;setTab:(name:T)=>void;children:React.ReactNode
}){
  const prefix=useId()
  return <>
    <div className="intake-tabs" role="tablist" aria-label={label}>
      {options.map((name,i)=><button key={name} type="button" role="tab" id={prefix+i} aria-selected={tab===name}
        tabIndex={tab===name?0:-1} aria-controls={prefix+'panel'+i} onClick={()=>setTab(name)} onKeyDown={e=>{
          if(e.altKey||e.ctrlKey||e.metaKey)return
          const next=({ArrowRight:1-i,ArrowLeft:1-i,Home:0,End:1} as Record<string,number>)[e.key]
          if(next===undefined)return
          e.preventDefault();setTab(options[next]);document.getElementById(prefix+next)?.focus()
        }}>{name}</button>)}
    </div>
    {options.map((name,i)=><div key={name} id={prefix+'panel'+i} role="tabpanel" aria-labelledby={prefix+i} hidden={name!==tab}>
      {tab===name&&children}
    </div>)}
  </>
}

function IntakePanel(props:IntakeProps){
  const {tab,setTab}=props.intake
  return <PaperTabs label="收日记方式" options={modes} tab={tab} setTab={setTab}>
    {tab==='手写一篇'?<NewEntry {...props}/>:<BatchImport {...props}/>}
  </PaperTabs>
}

function NewEntry({api,intake,font,changed,organize,notify}:IntakeProps){
  const fields=useFieldError()
  const {entry,setEntry,generation}=intake
  const {title,date,precision,body,note,preview,busy}=entry
  const update=(patch:Partial<typeof entry>)=>setEntry(old=>{
    const next={...old,...patch,message:''}
    if(!entryDirty(next))next.pending=undefined
    return next
  })
  const paragraphs=trimTrailingBlankParagraphs(body.split('\n'))
  async function save(){
    if(busy)return
    const version=generation.current
    const payload={kind:'entry',title_raw:title,date_precision:precision,entry_date:date,paragraphs,backfill_note:note||null}
    const signature=JSON.stringify(payload)
    const job=entry.pending?.signature===signature?entry.pending:{signature,key:newId(),payload}
    update({pending:job,busy:true})
    try{
      const {id}=await api.save(job.payload,job.key)
      if(version!==generation.current)return
      setEntry(blankEntry())
      changed()
      if(api.storageStatus?.().writeFailed)notify('日记已在本页收下')
      organize(id)
    }catch{
      if(version===generation.current)setEntry(old=>({...old,busy:false,message:'收纳未确认，请按原内容重试。'}))
    }
  }
  return <fieldset disabled={busy}>
    {entry.message&&<p role="status">{entry.message}</p>}
    {preview?<section>
      <p className="intake-notice">收纳前预览 · 确认收下后原文将受保护不可改写</p>
      <div className={'draft-preview font-'+font}><article className="reading-sheet">
        <div className="entry-date">{displayEntryDate(date,precision,'日期未详')}</div>
        <h1 className={storedEntryTitle(title)?undefined:'untitled'}>{displayEntryTitle(title)}</h1>
        <div className="prose">{paragraphs.map((line,i)=><p data-para key={i}>{paragraphText(line)}</p>)}</div>
      </article></div>
      <div className="batch-actions"><button type="button" onClick={()=>update({preview:false})}>返回修改</button>
        <button type="button" onClick={save}>确认收下</button></div>
    </section>:<form noValidate autoComplete="off" onSubmit={e=>{
      e.preventDefault()
      if(!fields.validate(e.currentTarget,{body:'请先填写日记原文。'}))return
      if((e.nativeEvent as SubmitEvent).submitter?.getAttribute('value')==='preview')update({preview:true})
      else void save()
    }}><h2>收一篇日记</h2><label>原题（可选）<input name="title" maxLength={2000} value={title} onChange={e=>update({title:e.target.value})}/></label>
      <PaperPills label="日期精度" options={[['exact','年月日'],['month','年月'],['year','年'],['unknown','未注明']] as const}
        value={precision} change={precision=>{fields.clear('date');update({precision,date:''})}}/>
      <PanelSwap identity={precision}><EntryDateField name="date" precision={precision} value={date} error={fields.at('date')}
        change={date=>{fields.clear('date');update({date})}}/></PanelSwap>
      <label>原文<textarea {...invalidField(fields.at('body'))} required name="body" rows={7} value={body}
        onChange={e=>{fields.clear('body');update({body:e.target.value})}}/></label>
      <FieldHint error={fields.at('body')}/>
      <label>补录说明（可选）<input name="note" value={note} onChange={e=>update({note:e.target.value})}/></label>
      <div className="batch-actions"><button value="preview">预览排版</button><button>收下日记</button></div>
    </form>}
  </fieldset>
}

function Reminders({queue,edit,save}:{queue:Queue;edit:(id:string)=>void;save:Save}){
  const [tab,setTab]=useState<typeof reminders[number]>('待摘句')
  const reduced=useReducedMotionPreference()
  const fact=tab==='待摘句'?'no_quote_ok':'no_ai_ok'
  const deferred=new Set(queue.dismissed.filter(d=>d.dismiss_kind===fact).map(d=>d.entry_id))
  const missing=queue.entries.filter(e=>fact==='no_quote_ok'?!e.has_quote:!e.has_ai&&!e.confirmed_none)
  const active=missing.filter(e=>!deferred.has(e.entry_id)),aside=missing.filter(e=>deferred.has(e.entry_id))
  function list(rows:Queue['entries'],dismissed:boolean){
    return <div className="reminders"><AnimatePresence initial={false} mode="popLayout">{rows.map(e=>{
      const action=dismissed?'恢复提醒':fact==='no_quote_ok'?'暂不摘句':'暂不关联'
      return <motion.article layout={reduced?false:'position'} key={e.entry_id} className="work-row reminder-row"
        initial={reduced?false:{opacity:0}} animate={{opacity:1}} exit={{opacity:0,transition:reduced?{duration:0}:exitPaper}}
        transition={reduced?{duration:0}:enterPaper}><div><button className="reminder-title" onClick={()=>edit(e.entry_id)}>{displayEntryTitle(e.title_raw)}</button>
          <small>{displayEntryDate(e.entry_date,e.date_precision,'日期未详')} · {e.entry_id}{dismissed?(fact==='no_quote_ok'?' · 暂不摘句':' · 暂不关联'):''}{fact==='no_ai_ok'&&e.confirmed_none?' · 已确认无回应':''}</small></div>
        <button className="reminder-action" onClick={()=>save({kind:'reminder',entry_id:e.entry_id,dismiss_kind:fact,dismissed:!dismissed},
          dismissed?'已恢复提醒':'已设为'+action)}><i aria-hidden="true">{dismissed?'↶':'✓'}</i>{action}</button></motion.article>
    })}</AnimatePresence></div>
  }
  return <PaperTabs label="提醒类别" options={reminders} tab={tab} setTab={setTab}>
    {list(active,false)}
    {!active.length && <p>{!queue.entries.length?'先去「收日记」收下第一篇手稿。':
      tab==='未关联回应'?'眼下没有待关联回应的手稿。':aside.length?'眼下没有待摘句的手稿。':'眼下每篇手稿都已有摘句。'}</p>}
    {aside.length>0 && <Disclosure className="reminder-aside" label={'暂不处理（'+aside.length+'）'}>
      {list(aside,true)}
    </Disclosure>}
  </PaperTabs>
}
function EntryTools({intake,entry,api,items,save,candidates,...navigation}:EntryNavigation & {intake:Intake;entry:Entry;api:DataAdapter;items:DiscoveryItem[];save:Save;candidates:Queue['candidates']}){
  const rows=trimTrailingBlankParagraphs(entry.paragraphs)
  const [para,setPara]=useState(rows[0]?.para_id||'')
  const [photo,setPhoto]=useState(''),[placement,setPlacement]=useState('entry_level')
  const p=rows.find(p=>p.para_id===para)
  const paraNo=rows.findIndex(p=>p.para_id===para)+1
  const where=placement==='after_paragraph'?'第 '+paraNo+' 段后':placement==='hero_before_text'?'正文首图':'篇目关联'
  const quotes=items.filter((q):q is CollectedQuote=>q.kind==='quote'&&q.entryId===entry.entry_id)
  const [removing,setRemoving]=useState<CollectedQuote>(),reduced=useReducedMotionPreference()
  const photos=[...new Map(items.filter(i=>i.kind==='photo').map(i=>[i.photoId,i])).values()]
  return <><h2>划选摘句</h2>{!quotes.length && <p className="quote-invitation">在文中划下一句，它便会落在封面等你。</p>}<QuoteWindow {...navigation} entry={entry} items={items} para={para} activate={setPara} remove={setRemoving}
      confirm={(slice,n)=>save({kind:'quote',entry_id:entry.entry_id,para_id:slice.id,char_start:slice.start,char_end:slice.end,status:'user_confirmed'},
        '已确认摘句 · 第 '+n+' 段，第 '+(slice.start+1)+'–'+slice.end+' 字「'+Array.from(slice.text).slice(0,20).join('')+'」 · '+entryLabel(entry))}/>
    {!!quotes.length && <section className="collected-list"><h2>本篇已收摘句（{quotes.length}）</h2><AnimatePresence initial={false} mode="popLayout">
      {quotes.map(q=><motion.article key={q.quoteId} className="work-row reminder-row" layout={reduced?false:'position'}
        exit={{opacity:0,transition:reduced?{duration:0}:exitPaper}} transition={reduced?{duration:0}:enterPaper}>
        <div><small>第 {entry.paragraphs.findIndex(p=>p.para_id===q.paraId)+1} 段</small>{q.quoteText}</div>
        <button type="button" className="reminder-action" onClick={()=>setRemoving(q)}>移出</button></motion.article>)}</AnimatePresence></section>}
    {removing && <ActionConfirm title="移出这条摘句？" label="确认移出" close={()=>setRemoving(undefined)} commit={async()=>{
      if(!await save({kind:'archive_quote',quote_id:removing.quoteId},'已移出摘句 · '+Array.from(removing.quoteText).slice(0,20).join('')))throw Error('archive quote')
    }}><p>{removing.quoteText}</p><p>移出后不再出现在封面偶遇，日记原文完全保留。</p></ActionConfirm>}
    {candidates.filter(c=>c.entry_id===entry.entry_id).map(c=><div key={c.quote_id}>候选 · {c.quote_text} <button onClick={()=>save({kind:'confirm_quote',quote_id:c.quote_id},'已确认候选摘句「'+c.quote_text+'」 · '+entryLabel(entry))}>确认候选</button></div>)}
    <Disclosure className="response-intake" label="历史回应">
      <NewResponse intake={intake} entry={entry} save={save}/>
    </Disclosure>
    <h2>确认图文关联</h2><PaperSelect label="选择照片" value={photo} change={setPhoto} options={[['','请选择'],...photos.map(p=>[p.photoId,p.photoId] as const)]}/>
    {photo && <img className="curate-preview" src={api.image(photo)} alt="待确认照片"/>}
    <PaperSelect label="呈现位置" value={placement} change={setPlacement} options={[[ 'entry_level','篇目关联'],['hero_before_text','正文首图'],['after_paragraph','所选原段之后']]}/>
    {placement==='after_paragraph' && <p>关联至第 {paraNo} 段后 · {Array.from(p?.text_raw??'').slice(0,24).join('')||'空段'}</p>}
    <button disabled={!photo} onClick={()=>save({kind:'photo_link',entry_id:entry.entry_id,photo_id:photo,placement,anchor_para_id:placement==='after_paragraph'?para:null,confirmed_by_user:true},'已确认 '+photo+' · '+where+' · '+entryLabel(entry))}>确认照片及位置</button></>
}

function NewResponse({intake,entry,save}:{intake:Intake;entry:Entry;save:Save}){
  const fields=useFieldError()
  const {responses,setResponses,generation}=intake
  const id=entry.entry_id
  const draft=responses[id]??{title:'',body:''}
  function keep(value?:ResponseDraft){
    setResponses(previous=>{
      const next={...previous}
      if(value&&(value.title||value.body||value.busy))next[id]=value
      else delete next[id]
      return next
    })
  }
  return <form noValidate autoComplete="off" onSubmit={async e=>{
    e.preventDefault()
    if(draft.busy||!fields.validate(e.currentTarget,{title:'请填写回应原题。',body:'请填写回应全文。'}))return
    const version=generation.current
    const payload={kind:'response',entry_ids:[id],title_raw:draft.title,blocks:draft.body.split('\n').map(text=>({type:'paragraph',text}))}
    const signature=JSON.stringify(payload)
    const pending=draft.pending?.signature===signature?draft.pending:{signature,key:newId(),payload}
    keep({...draft,pending,busy:true})
    const saved=await save(pending.payload,'已保存历史回应「'+draft.title+'」 · 已关联至「'+entryLabel(entry)+'」',pending.key)
    if(version===generation.current)keep(saved?undefined:{...draft,pending,busy:false})
  }}>
    <fieldset disabled={draft.busy}>
      <label>回应原题<input {...invalidField(fields.at('title'))} name="title" required value={draft.title}
        onChange={e=>{fields.clear('title');keep({...draft,title:e.target.value})}}/></label>
      <FieldHint error={fields.at('title')}/>
      <label>回应全文<textarea {...invalidField(fields.at('body'))} rows={4} name="body" required value={draft.body}
        onChange={e=>{fields.clear('body');keep({...draft,body:e.target.value})}}/></label>
      <FieldHint error={fields.at('body')}/>
      <button>保存回应</button>
    </fieldset>
  </form>
}
