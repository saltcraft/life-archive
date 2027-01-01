import {PaperTabs,DelayedStatus} from './PaperControls'
import {quoteGroups,quoteDateUtc8,type QuoteSort} from './core/quoteCatalog'
import type {DiscoveryResource} from './entrances/types'
import {storedEntryTitle,displayEntryTitle,displayEntryDate} from './core/displayDate'
import {Fragment,useContext,useMemo,useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject} from 'react'
import type {DataAdapter} from './api/adapter'
import {lookupEntryKey,type LookupState,type Page,type Exploration} from './core/navigation'
import {PaperDialog} from './PaperDialog'
import {NearbyPaper,invitations,type OpenPhoto} from './reader/NearbyPaper'
import {parseCivilDate,parseMaterialDate} from './core/nearby'
import {ArchiveRevision,useResource} from './core/resource'
export {useResource,ArchiveRevision} from './core/resource'

import {PaperSelect} from './PaperFields'
import {AnimatePresence,motion,useIsPresent} from 'framer-motion'
import {enterPaper,exitPaper,paperCurve} from './motion/motionTokens'
import {useReducedMotionPreference} from './entrances/stage/paperMotion'

export function RouteLayer({children}:{children:ReactNode}){
  const present=useIsPresent(),reduced=useReducedMotionPreference()
  return <motion.div className="route-layer" data-leaving={!present || undefined} inert={!present} aria-hidden={!present}
    initial={reduced?false:{opacity:0}} animate={{opacity:1}} transition={reduced?{duration:0}:enterPaper}
    exit={{opacity:0,transition:reduced?{duration:0}:exitPaper}}>{children}</motion.div>
}
export function Sheet({title,children}:{title:string; children:ReactNode}) {
  return <main className="work-sheet"><div className="work-column"><h1>{title}</h1>{children}</div></main>
}

function monthOf(date?:string){
  if(date && /^[0-9]{4}$/.test(date))return date+'年'
  const m=date?.match(/(\d{4})\D+(\d{1,2})/)
  return m?m[1]+'-'+m[2].padStart(2,'0'):'日期未详'
}
const lookupTabs=['手稿','摘句'] as const
const quoteSorts=[['entry_date','按原文日期'],['quoted_at','按摘录日期']] as const

function DateDots({text}:{text:string}){
  return <span className="date-text">{text.split(' · ').map((part,i)=>
    <Fragment key={i}>{i>0 && <span className="date-sep">·</span>}{part}</Fragment>)}</span>
}

function QuoteList({discovery,retry,font,read,sort,setSort}:{sort:QuoteSort;setSort:(sort:QuoteSort)=>void;discovery:DiscoveryResource;retry:()=>void;font:number;read:(id:string,para?:string)=>void}){
  const revision=useContext(ArchiveRevision)
  const ready=discovery.revision===revision && discovery.status==='ready'
  const groups=useMemo(()=>ready?quoteGroups(discovery.items,sort):[],[ready,discovery.items,sort])
  return <div className="quote-catalog">
    <div className="quote-sort" role="group" aria-label="摘句顺序">{quoteSorts.map(([value,label])=>
      <button key={value} aria-pressed={sort===value} onClick={()=>setSort(value)}>{label}</button>)}</div>
    {sort==='quoted_at' && <small>摘录日期按北京时间归日</small>}
    {discovery.revision!==revision || discovery.status==='pending'?<DelayedStatus>正在翻开摘句…</DelayedStatus>:
      discovery.status==='error'?<p role="status">摘句暂时无法读取。 <button onClick={retry}>重试</button></p>:
      groups.length===0?<p className="quote-empty">这里还没有摘句。</p>:groups.map(({label,rows})=>
        <section key={label} data-group={label}><h2><DateDots text={label.replace(/^(\d{4})-(\d{2})$/,'$1 · $2')}/></h2>{rows.map(q=>{
          const date=quoteDateUtc8(q.createdAt)
          const original=parseCivilDate(q.entryDate,q.datePrecision)?displayEntryDate(q.entryDate,q.datePrecision):'日期未详'
          return <button className="catalog-row" data-quote-id={q.quoteId} data-row={lookupEntryKey(q.entryId)+'quote/'+q.quoteId}
            key={q.quoteId} onClick={()=>read(q.entryId,q.paraSeq===null?undefined:q.paraId)}>
            <span className={'catalog-text font-'+font}>{q.quoteText}</span>
            <span className="catalog-source">
              原文记于 <DateDots text={original}/><span className="meta-sep" aria-hidden="true">·</span>
              <span className={storedEntryTitle(q.entryTitle)?undefined:'untitled'}>{displayEntryTitle(q.entryTitle)}</span>
              {date && <><span className="meta-sep" aria-hidden="true">·</span>摘于 <DateDots text={date.replaceAll('-',' · ')}/></>}
            </span>
          </button>
        })}</section>)}
  </div>
}

const rowSelector='button[data-row]'
const groupOf=(row:HTMLElement)=>row.closest<HTMLElement>('[data-group]')
const relativeTop=(el:HTMLElement,pane:HTMLElement)=>el.getBoundingClientRect().top-pane.getBoundingClientRect().top

function restoreLookup(pane:HTMLElement,state:LookupState){
  const rows=Array.from(pane.querySelectorAll<HTMLButtonElement>(rowSelector))
  if(!rows.length){
    pane.scrollTop=0
    pane.querySelector<HTMLElement>('[role=tab][aria-selected=true]')?.focus({preventScroll:true})
    return
  }
  let target=rows.find(row=>row.dataset.row===state.focusKey)
  if(!target && state.groupKey){
    const members=rows.filter(row=>groupOf(row)?.dataset.group===state.groupKey)
    target=members.find(row=>row.dataset.row===state.anchorKey)
    if(!target){
      const oldTop=state.scroll+(state.anchorOffset??0)
      let nearest=Infinity
      for(const row of members){
        const distance=Math.abs(pane.scrollTop+relativeTop(row,pane)-oldTop)
        if(distance<nearest){nearest=distance;target=row}
      }
    }
    if(!target){
      // Dated groups are newest first. Unknown dates and orphans follow them.
      const groups=Array.from(pane.querySelectorAll<HTMLElement>('[data-group]'))
      const dateKey=(key:string)=>key.replace(/[^0-9]/g,'')
      const old=dateKey(state.groupKey)
      const neighbor=groups.find(group=>dateKey(group.dataset.group!)<old)??groups.at(-1)
      target=neighbor?.querySelector<HTMLButtonElement>(rowSelector)??undefined
    }
  }
  if(target){
    pane.scrollTop+=relativeTop(target,pane)-(state.anchorOffset??0)
    target.focus({preventScroll:true})
  }else pane.scrollTop=Math.max(0,Math.min(state.scroll,pane.scrollHeight-pane.clientHeight))
}

const clearAnchor={focusKey:undefined,anchorKey:undefined,groupKey:undefined,anchorOffset:undefined}
type LookupFilters=Pick<LookupState,'query'|'month'|'mode'|'sort'>

export function Lookup({collect,api,state,save,flushLookup,returning,arrivalId,read,readOrphan,font,discovery,retry}:{
  flushLookup:RefObject<(()=>void)|null>
  state:LookupState;save:(patch:Partial<LookupState>)=>void;returning:boolean;arrivalId:number
  font:number;discovery:DiscoveryResource;retry:()=>void;collect:()=>void;api:DataAdapter
  readOrphan:(id:string)=>void;read:(id:string,para?:string)=>void
}) {
  const pane=useRef<HTMLElement>(null),present=useIsPresent(),revision=useContext(ArchiveRevision)
  const handled=useRef<number>(-1)
  const [filters,setFilters]=useState<LookupFilters>(()=>({
    query:state.query,month:state.month,mode:state.mode,sort:state.sort
  }))
  const {query,month,mode,sort}=filters, tab=mode==='quotes'?'摘句':'手稿'
  const pendingReturn=()=>returning && handled.current!==arrivalId
  function cancel(){if(present)handled.current=arrivalId}
  function change(patch:Partial<LookupFilters>){
    if(!present)return
    cancel()
    save({...patch,...clearAnchor,scroll:0})
    setFilters(previous=>({...previous,...patch}))
    if(pane.current)pane.current.scrollTop=0
  }
  function snapshot(trigger?:Element|null){
    const el=pane.current
    if(!present || !el || pendingReturn())return
    const clicked=trigger?.closest<HTMLElement>(rowSelector)
    let row=clicked
    if(!row){
      const rows=Array.from(el.querySelectorAll<HTMLElement>(rowSelector))
      const bounds=el.getBoundingClientRect()
      const visible=(item:HTMLElement)=>{
        const rect=item.getBoundingClientRect()
        return rect.bottom>bounds.top && rect.top<bounds.bottom
      }
      row=rows.find(item=>item.dataset.row===state.focusKey && visible(item))??rows.find(visible)
    }
    if(!row){
      save({...clearAnchor,scroll:el.scrollTop})
      return
    }
    const group=groupOf(row)
    const members=Array.from(group?.querySelectorAll<HTMLElement>(rowSelector)??[])
    const i=members.indexOf(row)
    save({scroll:el.scrollTop,focusKey:row.dataset.row,groupKey:group?.dataset.group,
      anchorOffset:relativeTop(row,el),anchorKey:(members[i+1]??members[i-1])?.dataset.row})
  }
  useLayoutEffect(()=>{
    if(!present)return
    const flush=()=>{
      if(pane.current && pane.current.scrollTop!==state.scroll)snapshot()
    }
    flushLookup.current=flush
    return ()=>{if(flushLookup.current===flush)flushLookup.current=null}
  })
  useLayoutEffect(()=>{
    if(!present || !returning)return
    function scrolledByKey(e:KeyboardEvent){
      if(e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || document.querySelector('dialog[open]'))return
      if(!['ArrowUp','ArrowDown','Home','End','PageUp','PageDown',' '].includes(e.key))return
      if((e.target as Element)?.closest?.('input,textarea,select,[contenteditable=true],[role=option]'))return
      if(e.key===' ' && (e.target as Element)?.closest?.('button'))return
      handled.current=arrivalId
    }
    window.addEventListener('keydown',scrolledByKey)
    return ()=>window.removeEventListener('keydown',scrolledByKey)
  },[arrivalId,present,returning])
  const orphans=useResource(()=>api.orphans(),[])
  const list=useResource(()=>api.entries(),[])
  const hits=useResource(()=>query?api.search(query):Promise.resolve([]),[query])
  const entries=list.value??[]
  const months=[...new Set(entries.map(e=>monthOf(e.entry_date)))].sort((a,b)=>a==='日期未详'?1:b==='日期未详'?-1:b.replace('年','').localeCompare(a.replace('年','')))
  useLayoutEffect(()=>{
    if(!present || !pane.current)return
    if(mode==='entries' && !list.pending && !list.error && month && !months.includes(month)){
      save({month:''})
      setFilters(previous=>({...previous,month:''}))
      return
    }
    const ready=mode==='quotes'?discovery.status==='ready' && discovery.revision===revision:
      !list.pending && !list.error && (!query || (!hits.pending && !hits.error)) &&
      (!!query || !!month || (!orphans.pending && !orphans.error))
    if(pendingReturn() && ready){
      handled.current=arrivalId
      restoreLookup(pane.current,state)
    }
  })
  return <main className="work-sheet" data-returning={returning||undefined} ref={pane} onScroll={()=>snapshot()}
    onWheel={cancel} onTouchMove={cancel}
    onPointerDown={e=>{if(e.target===pane.current && e.clientX>=e.currentTarget.getBoundingClientRect().left+e.currentTarget.clientWidth)cancel()}}
    onFocusCapture={e=>{if(e.target.closest(rowSelector))snapshot(e.target)}}
    onClickCapture={e=>{const row=(e.target as Element).closest(rowSelector);if(row){cancel();snapshot(row)}}}>
    <div className="work-column"><h1>查阅</h1><PaperTabs label="查阅内容" options={lookupTabs} tab={tab}
      setTab={next=>{if(next!==tab)change({mode:next==='摘句'?'quotes':'entries'})}}>
    {tab==='摘句'?<QuoteList discovery={discovery} retry={retry} read={read} font={font} sort={sort} setSort={next=>change({sort:next})}/>:<><div className="work-fields"><label>原文字句<span className="lookup-input"><input autoComplete="off" spellCheck={false} type="search" value={query} onChange={e=>change({query:e.target.value})}/></span></label>
    <PaperSelect label="年月" value={month} change={next=>change({month:next})} options={[['','全部年月'],...months.map(m=>[m,m] as const)]}/></div>
    {list.error || hits.error}
    {!list.pending && !list.error && !entries.length && !query && !month && <div className="empty-manuscripts"><p>档案里还没有手稿。</p><button onClick={collect}>收下第一篇日记</button></div>}
    {months.filter(m=>!month||month===m).map(m=>{
      const rows=entries.filter(e=>monthOf(e.entry_date)===m && (!query||hits.value?.some(h=>h.entry_id===e.entry_id)))
        .sort((a,b)=>(m==='日期未详'?0:(b.entry_date??'').localeCompare(a.entry_date??'')) || b.entry_id.localeCompare(a.entry_id))
      return rows.length>0 && <section key={m} data-group={m}><h2>{m}</h2>{rows.map(e=><article className="work-row" key={e.entry_id}>
        <small>{displayEntryDate(e.entry_date,e.date_precision,'日期未详')} · {e.entry_id}</small><button data-row={lookupEntryKey(e.entry_id)} className={storedEntryTitle(e.title_raw)?undefined:'untitled'} onClick={()=>read(e.entry_id)}>{displayEntryTitle(e.title_raw)}</button>
        {e.written_time_raw && <small>{e.written_time_raw}</small>}{e.backfill_note && <small>补录 · {e.backfill_note}</small>}
        {query && hits.value?.filter(h=>h.entry_id===e.entry_id).map(h=><button className="hit" data-row={lookupEntryKey(e.entry_id)+'hit/'+h.para_id} key={h.para_id} onClick={()=>read(e.entry_id,h.para_id)}>第 {h.seq_no} 段　{h.text_raw}</button>)}
      </article>)}</section>
    })}
    {query && hits.value && !hits.value.some(h=>!month||entries.some(e=>e.entry_id===h.entry_id&&monthOf(e.entry_date)===month)) && <p>没有找到匹配的原段。</p>}
    {!month && !query && orphans.value?.length ? <section data-group="orphans"><h2>独立历史回应</h2>{orphans.value.map(r=><article key={r.response_id} className="work-row"><small>{r.response_id} · {r.note}</small><button data-row={'orphan/'+r.response_id} onClick={()=>readOrphan(r.response_id)}>{r.title_raw}</button></article>)}</section>:null}
    {!month && !query && orphans.error}</>}
  </PaperTabs></div></main>
}

export function PhotoView({api,page,replace,read,paper,setPaper,nearbyEntry,openPhoto,lookup}:{
  api:DataAdapter;page:Extract<Page,{kind:'photo'}>;replace:(next:Page)=>void;read:(id:string)=>void
  paper?:Exploration;setPaper:(paper?:Exploration)=>void;nearbyEntry:(id:string)=>void;openPhoto:OpenPhoto;lookup:()=>void
}) {
  const data=useResource(()=>api.photo(page.photo),[page.photo])
  const group=useResource(()=>page.setId?api.album(page.setId):Promise.resolve(null),[page.setId])
  const present=useIsPresent(),reduced=useReducedMotionPreference(),direction=useRef(1)
  const photo=data.value
  const pane=useRef<HTMLElement>(null)
  const pendingTurn=useRef<{photo:string;setId:string;step:number}|null>(null)
  const wheelGesture=useRef({last:-Infinity,distance:0,turned:false})
  const holder=useRef<HTMLSpanElement>(null)
  const frames=useRef(new Map<string,Promise<HTMLImageElement|undefined>>())
  const [frameId,setFrameId]=useState(''),[imageFailed,setImageFailed]=useState(false)
  const [imageAttempt,retryImage]=useState(0)
  const shown=!data.pending && !imageFailed && frameId===page.photo && photo?.photo_id===frameId?photo:undefined
  const precision=shown && parseMaterialDate(shown)?.precision
  const trigger=useRef<HTMLButtonElement>(null)
  const [lastPaper,keepPaper]=useState(paper)
  useLayoutEffect(()=>{if(paper)keepPaper(paper)},[paper])
  const displayedPaper=paper??lastPaper
  const ids=group.value?.items.map(p=>p.photo_id)??[page.photo]
  const index=ids.indexOf(page.photo), previous=ids[index-1], next=ids[index+1]
  useEffect(()=>{
    let active=true
    const cache=frames.current, current=page.photo
    const wanted=[current,previous,next].filter((id):id is string=>!!id)
    for(const id of cache.keys())if(!wanted.includes(id))cache.delete(id)
    function decode(id:string){
      const existing=cache.get(id)
      if(existing)return existing
      const image=new Image()
      image.className='mounted-photo';image.alt='照片 '+id
      image.decoding='async';image.fetchPriority=id===current?'high':'low'
      image.src=api.image(id)
      const ready=image.decode().then(()=>image,()=>{
        if(cache.get(id)===ready)cache.delete(id)
        return undefined
      })
      cache.set(id,ready)
      return ready
    }
    setImageFailed(false)
    decode(current).then(image=>{
      if(!active || !holder.current)return
      if(!image){setImageFailed(true);return}
      // Display precisely the decoded node. Keep the previous print on the board until it is ready.
      if(holder.current.firstChild!==image){
        const turning=!!holder.current.firstChild
        holder.current.replaceChildren(image)
        if(turning&&!reduced)image.animate([{opacity:.55,transform:'translateX('+direction.current*12+'px)'},{opacity:1,transform:'none'}],{duration:180,easing:paperCurve})
      }
      setFrameId(current)
    })
    for(const id of wanted.slice(1))void decode(id)
    return ()=>{active=false}
  },[api,page.photo,previous,next,imageAttempt,reduced])
  function turn(step:number){
    if(page.setId && !group.value){
      if(!group.error)pendingTurn.current={photo:page.photo,setId:page.setId,step}
      return
    }
    const target=index<0?undefined:ids[index+step]
    if(target){direction.current=Math.sign(step);replace({...page,photo:target})}
  }
  useLayoutEffect(()=>{
    const queued=pendingTurn.current
    if(!queued)return
    if(queued.photo!==page.photo || queued.setId!==page.setId || group.error){pendingTurn.current=null;return}
    if(group.value){pendingTurn.current=null;turn(queued.step)}
  },[page,group.value,group.error])
  useLayoutEffect(()=>{
    if(!present)return
    function key(e:KeyboardEvent){if(document.querySelector('dialog[open]'))return
      if(e.key==='ArrowRight'||e.key==='ArrowLeft'){e.preventDefault();turn(e.key==='ArrowRight'?1:-1)}}
    const el=pane.current
    function wheel(e:WheelEvent){
      if(!page.setId || (group.value && ids.length<2) || e.ctrlKey || e.shiftKey || !e.deltaY || Math.abs(e.deltaX)>Math.abs(e.deltaY) || document.querySelector('dialog[open]')) return
      e.preventDefault()
      const gesture=wheelGesture.current, now=performance.now()
      if(now-gesture.last>200){gesture.distance=0;gesture.turned=false}
      gesture.last=now
      if(gesture.turned) return
      gesture.distance+=e.deltaY*(e.deltaMode===1?16:e.deltaMode===2?innerHeight:1)
      if(Math.abs(gesture.distance)>=24){gesture.turned=true;turn(Math.sign(gesture.distance))}
    }
    window.addEventListener('keydown',key);el?.addEventListener('wheel',wheel,{passive:false})
    return ()=>{window.removeEventListener('keydown',key);el?.removeEventListener('wheel',wheel)}
  },[group.value,group.error,page,present])
  const touch=useRef<{x:number;y:number}|null>(null)
  return <><main ref={pane} className="photo-view" aria-label="照片浏览" data-photo={page.photo}>
    {group.error || data.error}
    <div className="viewer-board" onTouchStart={e=>{touch.current={x:e.touches[0].clientX,y:e.touches[0].clientY}}} onTouchEnd={e=>{
      if(!touch.current)return
      const dx=e.changedTouches[0].clientX-touch.current.x,dy=e.changedTouches[0].clientY-touch.current.y
      if(Math.abs(dx)>40 && Math.abs(dx)>Math.abs(dy))turn(dx<0?1:-1)
      touch.current=null
    }}><span ref={holder} className="photo-print"/>
      {imageFailed && <button onClick={()=>retryImage(n=>n+1)}>重新打开这张照片</button>}</div>
    <div className="viewer-controls"><button disabled={index<=0} onClick={()=>turn(-1)} aria-label="上一张">←</button>
      <span className="viewer-folio"><span className="folio-current"><AnimatePresence initial={false} mode="popLayout"><motion.span key={page.photo}
        initial={reduced?false:{opacity:0,y:direction.current*4}} animate={{opacity:1,y:0}} exit={{opacity:0}} transition={{duration:reduced?0:.15}}>{index+1}</motion.span></AnimatePresence></span> / {ids.length}</span><button disabled={index>=ids.length-1} onClick={()=>turn(1)} aria-label="下一张">→</button></div>
      <div className="viewer-links">
        {shown && [...new Set(shown.links.map(l=>l.entry_id))].map(id=>
          <button key={id} onClick={()=>read(id)}>读当时写的那篇 · {id} ↗</button>)}
        {precision && <button className="nearby-open" ref={trigger} aria-haspopup="dialog" aria-expanded={!!paper}
          onClick={()=>setPaper({radius:7,scroll:0})}>{invitations[precision]}</button>}
      </div>
    </main>
    {present && shown && precision && <PaperDialog className="nearby-paper" title={invitations[precision]} open={!!paper}
      onDismiss={()=>setPaper()} onClosed={()=>{keepPaper(undefined);trigger.current?.focus({preventScroll:true})}}>
      {displayedPaper && <NearbyPaper api={api} anchor={shown} precision={precision} paper={displayedPaper}
        change={setPaper} read={nearbyEntry} openPhoto={openPhoto} lookup={lookup} close={()=>setPaper()}/>}
    </PaperDialog>}
  </>
}
