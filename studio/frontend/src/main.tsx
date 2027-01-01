import {useIntake} from './core/intake'
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { AnimatePresence, motion, useIsPresent } from 'framer-motion'
import { createRoot } from 'react-dom/client'
import { LocalDemoAdapter } from './api/localDemoAdapter'
import { HttpAdapter } from './api/httpAdapter'
import {anchorEncounter,clueKey,emptyEncounter,encounterPool,findClue,photoKey,stepEncounter,syncEncounter,type Encounter} from './core/encounter'
import { SilentStage } from './entrances/stage/SilentStage'
import { openCover, turnPaper, useReducedMotionPreference } from './entrances/stage/paperMotion'
import type { DiscoveryResource } from './entrances/types'
import { Reader, fonts } from './reader/Reader'
import { ReplyView } from './reply/ReplyView'
import { readingTarget, usePage } from './core/navigation'
import type { Session } from './types/archive'
import {ArchiveRevision,Lookup,PhotoView,RouteLayer,useResource} from './workspace'
import {PhotoGallery,type GalleryPlace} from './PhotoGallery'
import {SaveToast} from './SaveToast'
import {TrashControls,BinList} from './ArchiveTrash'
import {firstPrefs,usePaperTheme,type CaptionTone} from './core/theme'
import {defaultReadingPrefs,PrefsReadError} from './api/adapter'
import type {ReadingPrefs,ArchiveOperation,DataAdapter,StorageStatus,PhotoSummary} from './api/adapter'
import {Curation} from './curation'
import type {Desk} from './core/navigation'
import './style.css'
import './workspace.css'
import './photo-gallery.css'
import './paper.css'
import {DelayedStatus,Disclosure,PanelSwap} from './PaperControls'
import {PaperDialog} from './PaperDialog'
import {PAPER_EASE,EXIT_EASE,TACTILE_SPRING,paperCurve} from './motion/motionTokens'
import type {ReactNode} from 'react'

function HeaderSlot({children,reduced}:{children:ReactNode;reduced:boolean}){
  const present=useIsPresent()
  return <motion.div inert={!present} aria-hidden={!present} initial={reduced?false:{opacity:0}} animate={{opacity:1}}
    exit={{opacity:0,transition:{duration:reduced?0:.15,ease:EXIT_EASE}}} transition={{duration:reduced?0:.15,ease:PAPER_EASE}}>{children}</motion.div>
}

const api:DataAdapter = import.meta.env.VITE_PORTABLE_DEMO === '1' ? new LocalDemoAdapter() : new HttpAdapter()
const loadEntry=(id:string)=>api.entry(id)
function previousFirstClue(scope:Session['scope']){
  try{return localStorage.getItem('la.lastFirstClue.'+scope)}
  catch{return null}
}
function rememberFirstClue(scope:Session['scope'],key:string){
  try{localStorage.setItem('la.lastFirstClue.'+scope,key)}catch{/* An optional browser hint. */}
}
const desks = [['lookup','查阅'],['albums','照片'],['curate','整理']] as const
type Destination = Desk|'stage'
function DeskNavigation({active,go,reduced}:{active?:Desk;go:(desk:Desk)=>void;reduced:boolean}) {
  const [hover,setHover]=useState<Desk>(),[focus,setFocus]=useState<Desk>()
  const selected=hover??focus??active
  return <nav className="waiting" aria-label="工作区" onPointerLeave={()=>setHover(undefined)} onBlur={e=>{
    if(!e.currentTarget.contains(e.relatedTarget))setFocus(undefined)
  }}>
    {desks.map(([key,label],i)=><span className="nav-item" key={key}>
      {i>0 && <i className="nav-dot" aria-hidden="true">·</i>}
      <button aria-label={label} data-ink={label} data-lit={active===key || selected===key} aria-current={active===key?'page':undefined}
        onPointerEnter={e=>{if(e.pointerType!=='touch'){setFocus(undefined);setHover(key)}}}
        onPointerDown={()=>setFocus(undefined)} onFocus={e=>{
          const keyboard=!!e.currentTarget.closest('[data-input=keyboard]')
          setFocus(keyboard?key:undefined);if(keyboard)setHover(undefined)
        }}
        onClick={()=>go(key)}>{label}{selected===key && (reduced?<span className="nav-line"/>:
          <motion.span aria-hidden="true" className="nav-line" layoutId="desk-underline" initial={{opacity:0}} animate={{opacity:1}}
            transition={{layout:TACTILE_SPRING,opacity:{duration:.14}}}/>)}</button>
    </span>)}
  </nav>
}
function Palette({go,read}:{go:(kind:Desk)=>void;read:(id:string,para:string)=>void}){
  const [query,setQuery]=useState('')
  const hits=useResource(()=>query?api.search(query):Promise.resolve([]),[query])
  return <><h2>快速查阅</h2><input aria-label="搜索原文" autoFocus autoComplete="off" spellCheck={false} type="search" value={query} onChange={e=>setQuery(e.target.value)}/>
    <div className="work-tabs">{desks.map(([k,v])=><button key={k} onClick={()=>go(k)}>{v}</button>)}</div>{hits.error}
    {hits.value?.map(h=><button className="hit" key={h.para_id} onClick={()=>read(h.entry_id,h.para_id)}>{h.entry_id} · 第 {h.seq_no} 段　{h.text_raw}</button>)}
    {query && hits.value?.length===0 && <p>未找到原段。</p>}</>
}
function RestingCover({count,read,collect,photos,pick}:{count:number;read:()=>void;collect:()=>void;photos:()=>void;pick:()=>void}) {
  const empty=count===0
  return <main className="stage cover-stage resting-cover"><div className="stage-surround" aria-hidden="true"/>
    <div className="stage-gallery"><div className="stage-spread quote-spread">
      <div className="cover-copy"><h1>{empty?'静候第一篇':'静候第一句'}</h1>
        <p>{empty?'档案还是空白的，先收下你的第一篇手稿，或先导入几张照片。':`已收纳 ${count} 篇手稿，等你亲手摘下一句。`}</p>
        <div className="resting-actions"><button id="stage-clue" onClick={empty?collect:read}>{empty?'收下第一篇日记':'查阅全文'}</button>
          <button onClick={empty?photos:pick}>{empty?'导入照片':'去挑选第一句'}</button></div>
      </div>
      <div className="cover-object" aria-hidden="true"><i className="sage-field"/><div className="anchor">
        {[0,1,2,3].map(n=><i key={n} className={'leaf leaf-'+n}/>)}
      </div></div>
    </div></div></main>
}

function Studio() {
  const intake=useIntake()
  const studio = useRef<HTMLDivElement>(null)
  const {page, open, replace, reset, back, markVisibility, forgetMarks, visit, parent, setPaper, returning, returnFocus, arrivalId, saveLookup, flushLookup} = usePage(studio)
  const captionTone = page.kind==='stage' ? 'stage' : page.kind==='reply' ? 'reply' : 'paper'
  useEffect(()=>{
    const shortcut = (event: KeyboardEvent) => {
      if(!window.pywebview)return
      if(event.key==='F11'){
        event.preventDefault()
        if(!event.repeat)void window.pywebview.api?.toggle_fullscreen?.().catch(()=>{})
      }else if(event.key==='F5' || (event.ctrlKey && event.key.toLowerCase()==='r')) {
        event.preventDefault()
        location.reload()
      }
    }
    const attach = () => { if(window.pywebview) window.addEventListener('keydown',shortcut) }
    attach()
    window.addEventListener('pywebviewready',attach)
    return ()=>{
      window.removeEventListener('pywebviewready',attach)
      window.removeEventListener('keydown',shortcut)
    }
  },[])
  const galleryReturn=useRef<GalleryPlace|null>(null)
  const [stageEdition,setStageEdition]=useState(0)
  const [discovery,setDiscovery]=useState<DiscoveryResource>({revision:0,status:'pending',items:[]})
  const discoveryRequest=useRef(0)
  const [session, setSession] = useState<Session>()
  const encounter=useRef<Encounter>(emptyEncounter())
  const pool=useRef(encounterPool([]))
  const firstDraw=useRef(true)
  const [trail,setTrail]=useState(encounter.current)
  const [message,setMessage]=useState('')
  function showEncounter(next:Encounter){
    encounter.current=next
    setTrail(next)
  }
  const currentItem=pool.current.byKey.get(trail.trail[trail.cursor])
  const canStepBack=trail.cursor>0
  const canStepForward=pool.current.byKey.size>1
  const [prefs,setPrefs]=useState<ReadingPrefs>(firstPrefs), [prefsReady,readyPrefs]=useState(false)
  const [prefsWarning,setPrefsWarning]=useState('')
  const {font,resume,theme}=prefs
  usePaperTheme(theme,prefsReady,captionTone)
  const prefWrites=useRef(Promise.resolve()), desiredPrefs=useRef(prefs), savedPrefs=useRef(prefs)
  const [confirmReset,askReset]=useState(false)
  const [storage,setStorage]=useState<StorageStatus>(()=>api.storageStatus?.()??{degraded:false})
  useEffect(()=>api.onStorageStatusChange?.(setStorage),[])
  const [notice,setNotice]=useState<{message:string;key:number;tone:'ok'|'warn'}>(), noticeSeq=useRef(0)
  const exporting=useRef(false)
  const [exportBusy,setExportBusy]=useState(false),[exportStatus,setExportStatus]=useState('')
  async function exportArchive(kind:'readable'|'backup'){
    if(exporting.current)return
    exporting.current=true;setExportBusy(true);setExportStatus('')
    try{
      const r=await api.exportArchive(kind)
      const {entries,photos,quotes}=r.counts
      const message=r.filename+' · '+entries+' 篇日记、'+photos+' 张照片、'+quotes+' 条摘句 · SHA-256 '+r.sha256.slice(0,12)
      if(settings.current?.open)setExportStatus(message)
      notify(message)
    }catch{
      if(settings.current?.open)setExportStatus('导出失败，请检查照片文件、可用空间及档案服务后重试。')
    }
    finally{exporting.current=false;setExportBusy(false)}
  }
  const notify=(message:string)=>{
    const warn=api.storageStatus?.().writeFailed
    setNotice({message:(warn?'仅本次打开有效（未写入本地存储） · ':'')+message,key:++noticeSeq.current,tone:warn?'warn':'ok'})
  }
  const clearNotice=useCallback(()=>setNotice(undefined),[])
  const wantedClue=useRef<string|undefined>(undefined)
  const [busy,setBusy] = useState(false), [attempt, setAttempt] = useState(0)
  const [retainedEntry, setRetainedEntry] = useState<typeof visit | null>(null)
  const [quick,setQuick]=useState(false)
  const [settingsReady,setSettingsReady]=useState(false)
  const [settingsOpen,setSettingsOpen]=useState(false),[paletteReady,setPaletteReady]=useState(false)
  const settings = useRef<HTMLDialogElement>(null)
  const poolReady=discovery.revision===attempt && discovery.status==='ready'
  const items=discovery.items
  const discoveryError=discovery.revision===attempt && discovery.status==='error'?'本机工作区暂时无法读取。':''
  const focus = useRef({stage:'stage-clue'})
  const prev = useRef(page.kind),coverTurn=useRef(false)
  const reduced = useReducedMotionPreference()
  useLayoutEffect(()=>{
    if(page.kind==='stage' && page.photoAnchor && poolReady){
      showEncounter(anchorEncounter(pool.current,encounter.current,photoKey(page.photoAnchor,page.setId)))
      replace({kind:'stage'})
    }
  },[page,poolReady])
  useEffect(() => {
    let live = true
    if(prefsReady)return
    async function load(){
      const s=await api.session()
      if(!live)return
      let p:ReadingPrefs
      try{p=await api.prefs()}
      catch(error){
        if(!(error instanceof PrefsReadError))throw error
        if(!live)return
        setPrefsWarning(error.message+'，暂用默认暖纸。请修复后刷新，原文件不会被覆盖。')
        p=defaultReadingPrefs
      }
      if(!live)return
      setSession(s);setMessage('');setPrefs(p)
      desiredPrefs.current=p;savedPrefs.current=p;readyPrefs(true)
    }
    load().catch(()=>{if(live)setMessage('本机工作区暂时无法读取。')})
    return ()=>{live=false}
  }, [attempt,prefsReady])
  useLayoutEffect(()=>{
    if(!session)return
    const request=++discoveryRequest.current
    setDiscovery(prev=>({revision:attempt,status:'pending',items:prev.items}))
    api.discovery().then(clues=>{
      if(request!==discoveryRequest.current)return
      const nextPool=encounterPool(clues)
      const wanted=wantedClue.current && findClue(clues,wantedClue.current)
      const anchored=page.kind==='stage' && page.photoAnchor?photoKey(page.photoAnchor,page.setId):undefined
      const target=wanted?clueKey(wanted):anchored && nextPool.byKey.has(anchored)?anchored:undefined
      const chooseFirst=firstDraw.current && nextPool.byKey.size>0
      const avoid=chooseFirst && !target?previousFirstClue(session.scope):null
      const next=syncEncounter(nextPool,encounter.current,target,avoid?new Set([avoid]):undefined)
      if(chooseFirst){
        firstDraw.current=false
        if(!target)rememberFirstClue(session.scope,next.trail[next.cursor])
      }
      pool.current=nextPool
      showEncounter(next)
      setDiscovery({revision:attempt,status:'ready',items:clues})
      wantedClue.current=undefined
    }).catch(()=>{
      if(request===discoveryRequest.current)setDiscovery({revision:attempt,status:'error',items:[]})
    })
    return ()=>{++discoveryRequest.current}
  },[attempt,session])
  function changePrefs(change:Partial<ReadingPrefs>){
    if(!prefsReady||prefsWarning)return
    const next={...desiredPrefs.current,...change}
    if(change.resume===false)forgetMarks()
    desiredPrefs.current=next;setPrefs(next);setMessage('')
    prefWrites.current=prefWrites.current.then(async()=>{
      try{savedPrefs.current=await api.savePrefs(next);if(api.storageStatus?.().writeFailed)notify('阅读偏好已在本页生效')}
      catch{if(desiredPrefs.current===next){
        desiredPrefs.current=savedPrefs.current;setPrefs(savedPrefs.current);setMessage('偏好未能保存，请再试一次。')
      }}
    })
  }
  useEffect(() => {
    if(!session)return
    function key(e: KeyboardEvent) {
      if ((e.ctrlKey||e.metaKey) && e.key.toLowerCase()==='k' && !document.querySelector('dialog[open]')) {
        e.preventDefault();setPaletteReady(true);setQuick(true);return
      }
      if (!e.defaultPrevented && e.key==='Escape' && page.kind!=='stage' && !document.querySelector('dialog[open]')) {
        e.preventDefault(); back()
      }
    }
    window.addEventListener('keydown',key)
    return () => window.removeEventListener('keydown',key)
  }, [page.kind,back,session])
  useLayoutEffect(() => {
    const stage = studio.current?.querySelector<HTMLElement>('.cover-stage')
    if (stage && page.kind === 'stage') return openCover(stage,reduced)
  }, [items.length,page.kind,reduced])
  useLayoutEffect(() => {
    if(!session)return
    const previous = prev.current
    prev.current = page.kind
    const root = studio.current
    if (!root) return
    if (page.kind === 'entry') {
      coverTurn.current=!page.via
      setRetainedEntry(visit)
      const pane = document.getElementById('reader')
      if (previous === 'stage' && !page.via) {
        pane?.focus({preventScroll:true})
        if (!reduced) return turnPaper(root,'enter',() => {})
      }
    } else if (page.kind!=='reply' && page.kind!=='stage') {
      setRetainedEntry(null)
    } else if (page.kind === 'stage' && previous !== 'stage') {
      const target = document.getElementById(focus.current.stage) ?? document.getElementById('stage-clue')
      target?.focus({preventScroll:true})
      const release = () => setRetainedEntry(null)
      if (previous === 'entry' && coverTurn.current && !reduced) return turnPaper(root,'return',release)
      release()
      const gallery=root.querySelector<HTMLElement>('.stage-gallery')
      if(gallery && !reduced && previous!=='entry'){
        const arrival=gallery.animate([{opacity:.18,transform:'translateY(6px)'},{opacity:1,transform:'none'}],{duration:200,easing:paperCurve})
        return ()=>arrival.cancel()
      }
    }
  }, [page, reduced,session])
  const step = useCallback((d: -1|1) => {
    const next=stepEncounter(pool.current,encounter.current,d)
    if(next===encounter.current)return
    showEncounter(next)
    setMessage('')
  },[])
  function read(id: string, opts?: {fromQuoteId?: string}) {
    focus.current.stage = document.activeElement?.id || 'stage-clue'
    // A click can land on the outgoing clue during its 150ms exit.
    if(opts?.fromQuoteId)showEncounter(anchorEncounter(pool.current,encounter.current,'q:'+opts.fromQuoteId))
    setMessage(''); open({kind:'entry',entry:id})
  }
  const backstage = page.kind!=='stage'
  const reading=page.kind==='stage' && coverTurn.current?retainedEntry:page.kind==='reply'?parent:visit
  const article=reading?.page.kind==='entry'?reading.page:undefined
  function go(kind:Destination){setQuick(false);if(page.kind!==kind)open({kind})}
  const needsGuide=session?.scope==='personal' && poolReady && !items.some(item=>item.kind==='quote')
  const count=useResource(()=>needsGuide?api.entryCount():Promise.resolve(undefined),[needsGuide,attempt])
  const collect=()=>open({kind:'curate',initialSection:'收日记'})
  const pick=()=>open({kind:'curate',initialSection:'按篇整理'})
  useEffect(()=>{
    if(page.kind==='albums' && page.importOnOpen && session?.writable)replace({kind:'albums'})
  },[page,session?.writable,replace])
  function readFrom(id:string,para?:string){
    setQuick(false)
    open({kind:'entry',entry:id,via:page.kind,para})
  }
  function enterPhoto(photo:string,setId?:string|null){
    if(page.kind==='stage'){
      replace({kind:'stage',photoAnchor:photo,setId})
      showEncounter(anchorEncounter(pool.current,encounter.current,photoKey(photo,setId)))
      focus.current.stage=document.activeElement?.id || 'stage-clue'
    }
    open({kind:'photo',photo,setId,via:page.kind==='albums'?'albums':'stage'})
  }
  function nearbyPhoto({photo_id,set_ids}:PhotoSummary){
    open({kind:'photo',photo:photo_id,setId:set_ids.length===1?set_ids[0]:null,via:'nearby'})
  }
  function nearbyEntry(entry:string){open({kind:'entry',entry,via:'nearby'})}
  function refreshPool(clueId?:string){
    if(clueId){wantedClue.current=clueId}
    setAttempt(n=>n+1)
  }
  function refreshAfterQuote(){
    // An earlier curation refresh may still have an outstanding cover target.
    wantedClue.current=undefined
    refreshPool()
  }
  function archiveChanged(op:ArchiveOperation){
    markVisibility(op.item.kind,op.item.id,op.action==='restore')
    if(op.item.kind==='entry' && op.action!=='restore'){
      intake.dropResponse(op.item.id)
    }
    refreshPool()
  }
  async function resetFixture(){
    if(session?.scope!=='fixture'||!confirmReset||busy||intake.saving)return
    setBusy(true)
    try{
      await api.resetFixture()
      intake.clear()
      setRetainedEntry(null)
      setStageEdition(n=>n+1)
      firstDraw.current=true
      wantedClue.current=undefined
      pool.current=encounterPool([])
      showEncounter(emptyEncounter())
      setDiscovery({revision:attempt,status:'pending',items:[]});refreshPool();reset();setSettingsOpen(false)
      notify('已恢复虚构演练集 · 8 篇日记、9 张照片、1 个照片集')
    }catch{setMessage('重置未完成，请再次确认。')}
    finally{setBusy(false)}
  }
  const onDesk=page.kind==='stage'||page.kind==='lookup'||page.kind==='albums'||page.kind==='curate'
  const entryVia=page.kind==='entry'?page.via:undefined
  const origins:Record<string,string>={nearby:'返回时间探索',lookup:'返回查阅',photo:'返回照片',curate:'返回整理',albums:'返回照片页',reply:'返回历史回应',entry:'返回正文'}
  function leaveArticle(){back()}
  const innerReturn=page.kind==='entry'?(origins[entryVia??'']??'回到封面'):
    page.kind==='reply'?(page.entry?'返回正文':'返回查阅'):
    page.kind==='photo' && page.via==='stage'?'回到封面':page.kind==='photo' && page.via==='albums'?'返回照片页':
    page.kind==='photo' && page.via==='nearby'?'返回时间探索':'返回上一层'
  if(!session)return <ArchiveRevision.Provider value={attempt}><div ref={studio} className="studio page-stage"><main className="stage"><p role="status">
    {message || <DelayedStatus>正在打开工作区…</DelayedStatus>}
    {message && <button onClick={()=>setAttempt(n=>n+1)}>重试</button>}
  </p></main></div></ArchiveRevision.Provider>
  return <ArchiveRevision.Provider value={attempt}><div ref={studio} className={'studio page-'+page.kind+(page.kind==='reply'?' on-reply':'')}>
    <TrashControls api={api} enabled={!!session?.writable} changed={archiveChanged} notify={notify}>
    <header className="masthead">
      <button className="signature" aria-label="Life Archive" onClick={()=>go('stage')}><span className="book-symbol" aria-hidden="true"><i/><i/><i/></span><span lang="en">Life Archive</span></button>
      <div className="header-slot"><AnimatePresence initial={false}><HeaderSlot key={onDesk?"desks":"return"} reduced={reduced}>{onDesk ? <DeskNavigation active={page.kind==='stage'?undefined:page.kind} go={go} reduced={reduced}/> :
        <button className="return" onClick={page.kind==='entry'?leaveArticle:back}>
          <svg aria-hidden="true" viewBox="0 0 19 15" width="19" height="15" fill="none" stroke="currentColor" strokeWidth="1" strokeLinecap="round" strokeLinejoin="round"><path d="M16.5 7.5h-14m5-5-5 5 5 5"/></svg>{innerReturn}
        </button>}</HeaderSlot></AnimatePresence></div>
      <div className="preferences">
        <button id="settings" onClick={() => {setMessage('');setSettingsReady(true);setSettingsOpen(true)}} aria-label="阅读设置"><svg viewBox="0 0 17 17" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1" aria-hidden="true">
          <path d="M2 5.5h5m3 0h5M2 11.5h8m3 0h2"/><circle cx="8.5" cy="5.5" r="1.5"/><circle cx="11.5" cy="11.5" r="1.5"/>
        </svg>设置</button>
      </div>
    </header>
    <div className="stage-slot" data-scope={session?.scope} inert={backstage} aria-hidden={backstage}>
      {currentItem ? <SilentStage key={stageEdition} item={currentItem} canStepBack={canStepBack} canStepForward={canStepForward} loadEntry={loadEntry} visible={!backstage && !settingsOpen && !quick} onStep={step} onOpenEntry={read}
      firstQuoteGuide={needsGuide && count.value!==undefined?{label:count.value?'去挑选第一句':'收下第一篇日记',open:count.value?pick:collect}:undefined}
      onOpenPhoto={enterPhoto} onOpenLookup={()=>go('lookup')} reducedMotion={reduced}/> :
      session?.scope==='personal' && poolReady && !message ? (count.value!==undefined?<RestingCover count={count.value} read={()=>go('lookup')} collect={collect} pick={pick} photos={()=>open({kind:'albums',importOnOpen:true})}/>:<main className="stage"><p role="status">{count.error??<DelayedStatus>正在清点手稿…</DelayedStatus>}</p></main>) :
      <main className="stage"><p role="status">{message || discoveryError || (poolReady && session?'暂无可偶遇的摘句或照片。':<DelayedStatus>正在打开工作区…</DelayedStatus>)} {(message || discoveryError) && <button onClick={() => setAttempt(n=>n+1)}>重试</button>}</p></main>}
    </div>
    <AnimatePresence initial={false}>{page.kind==='lookup' && <RouteLayer key={page.visitId}><Lookup key={page.visitId} state={visit.lookup!} arrivalId={arrivalId} returning={returning}
      flushLookup={flushLookup} save={patch=>saveLookup(page.visitId!,patch)} discovery={discovery} retry={()=>refreshPool()} font={font} collect={collect} api={api} read={readFrom} readOrphan={reply=>open({kind:'reply',reply})}/></RouteLayer>}
    {page.kind==='albums' && <RouteLayer key="albums"><PhotoGallery archiveChanged={archiveChanged} api={api} items={items} open={enterPhoto} returnPlace={galleryReturn}
      editing={session?.writable?{changed:refreshPool,notify,initialOpen:page.importOnOpen}:undefined}/></RouteLayer>}
    {page.kind==='photo' && <RouteLayer key="photo"><PhotoView key={page.visitId} api={api} page={page} replace={replace} read={readFrom}
      paper={visit.paper} setPaper={setPaper} nearbyEntry={nearbyEntry} openPhoto={nearbyPhoto} lookup={()=>go('lookup')}/></RouteLayer>}
    {page.kind==='curate' && session?.writable && <RouteLayer key="curate"><Curation intake={intake} font={font} initialSection={page.initialSection} api={api} items={items} changed={refreshPool} notify={notify}/></RouteLayer>}</AnimatePresence>
    <PaperDialog open={quick} className="command-panel" title="快速查阅" onDismiss={()=>setQuick(false)} onClosed={()=>setPaletteReady(false)}>
      {paletteReady && <Palette go={go} read={readFrom}/>}<button onClick={()=>setQuick(false)}>关闭</button></PaperDialog>
    <AnimatePresence>{reading && article && <Reader gentle={!!article.via} items={items} reduced={reduced}
      key={article.visitId} returnLabel={innerReturn} api={api} id={article.entry} font={font}
      covered={page.kind==='reply'} departing={!backstage}
      arrivalPara={!returning?article.para:undefined} overlay={settingsOpen||quick||!!reading.paper}
      target={readingTarget(returning,resume,reading.mark,article.para)} returnFocus={returnFocus}
      paper={reading.paper} setPaper={setPaper} read={nearbyEntry} openPhoto={nearbyPhoto} lookup={()=>go('lookup')}
      quoting={session?.writable===true?{changed:refreshAfterQuote,notify}:undefined}
      remember={mark=>{if(resume)reading.mark=mark}}
      onReply={(reply,from)=>open({kind:'reply',entry:article.entry,reply},from)} back={leaveArticle}/>}</AnimatePresence>
    <AnimatePresence>{page.kind==='reply' && <ReplyView key={page.visitId} resume={readingTarget(returning,resume,visit.mark)}
      remember={mark=>{if(resume)visit.mark=mark}} id={page.reply} api={api} back={back}
      backLabel={page.entry?'返回正文':'返回查阅'}/>}</AnimatePresence>
    {session?.scope==='fixture' && <div className={'fixture-label'+(import.meta.env.VITE_PORTABLE_DEMO==='1'?' is-portable':'')}>{import.meta.env.VITE_PORTABLE_DEMO==='1'?'虚构演示 · 仅存本地浏览器':'虚构测试资料'}</div>}
    {prefsWarning && !settingsOpen && page.kind==='stage' && <p className="notice" role="alert">{prefsWarning}</p>}
    {(message || (page.kind!=='lookup' && discoveryError)) && currentItem && !settingsOpen && <p className="notice" role="status">{message || discoveryError}</p>}
    <PaperDialog dialogRef={settings} open={settingsOpen} className="settings-panel" title="阅读设置"
      onDismiss={()=>setSettingsOpen(false)} onClosed={()=>{askReset(false);setSettingsReady(false);setExportStatus('')}}>
      {settingsReady && <div key="settings-content">
      <div className="dialog-heading"><h2 id="settings-title">阅读设置</h2><button aria-label="关闭设置" onClick={()=>setSettingsOpen(false)}>×</button></div>
      {storage.degraded && <p className="settings-storage-note">当前修改仅本次打开有效、刷新后会丢失。</p>}
      {prefsWarning && <p role="alert" className="settings-storage-note">{prefsWarning}</p>}
      <fieldset disabled={!prefsReady||!!prefsWarning}><legend>纸色</legend>
        <div className="theme-options">{([['light','暖纸'],['dark','暗纸'],['system','跟随系统']] as const).map(([value,label])=>
          <button key={value} aria-pressed={theme===value} onClick={()=>changePrefs({theme:value})}>{label}</button>)}</div>
      </fieldset>
      <fieldset disabled={!prefsReady||!!prefsWarning}><legend>正文字体</legend><div className="font-options">{fonts.map((name,i)=><button key={name} aria-pressed={font===i} onClick={()=>changePrefs({font:i as ReadingPrefs['font']})}>{name}</button>)}</div></fieldset>
      <label className="resume-option"><input type="checkbox" disabled={!prefsReady||!!prefsWarning} checked={resume} onChange={e=>changePrefs({resume:e.target.checked})}/> 短暂折返时续读原段</label>
      <p className="reading-hint">阅读正文时，静置 7 秒或按 F 进入留白。移动鼠标或滚动即可唤回。</p>
      {session?.scope==='fixture' && <div className="reset-fixture"><PanelSwap identity={String(confirmReset)}>
        {confirmReset?<div role="group" aria-label="确认重置虚构演练集"><p>恢复初始演练集会清除新增条目、照片登记与整理结果。已选图片的只读副本及阅读偏好会保留。</p>
          <button disabled={busy} onClick={()=>askReset(false)}>取消</button><button disabled={busy||intake.saving} onClick={resetFixture}>确认重置</button></div>:
          <button onClick={()=>askReset(true)}>重置虚构演练集</button>}</PanelSwap>
      </div>}
      {session?.writable && <Disclosure className="archive-bin" label="暂存箱（已移出）"><BinList api={api} changed={archiveChanged} notify={notify}/></Disclosure>}
      {session?.writable && <Disclosure className="archive-export" label="备份与导出">
        <p>十年可读包用于长期跨软件阅读和提取原件。回导仅恢复日记原文、正文内符合要求的图片和历史 AI 回应，不含摘句锚点、独立相册与历史原件保护。要无损恢复全部档案结构，请使用完整备份（SQLite 灾备）。</p>
        <button disabled={exportBusy} onClick={()=>exportArchive('readable')}>导出十年可读包（Markdown + 原图）</button>
        {api.exportKinds.includes('backup')?<button disabled={exportBusy} onClick={()=>exportArchive('backup')}>导出完整备份（SQLite 可恢复包）</button>
          :<p>完整 SQLite 灾备仅用于本机档案服务</p>}
        <p role="status">{exportBusy?'正在生成压缩包…':exportStatus}</p>
      </Disclosure>}
      {message && <p role="status">{message}</p>}
    </div>}</PaperDialog>
    <PaperDialog className="archive-confirm" title="离开前确认" open={intake.closeGuard.prompt!==undefined}
      onDismiss={()=>intake.closeGuard.answer(false)}>
      <h2>离开前确认</h2>
      <p>尚有未收纳的日记、历史回应或未完成的批量导入。关闭后将丢失这些内容。</p>
      <div className="archive-choices">
        <button type="button" onClick={()=>intake.closeGuard.answer(true)}>放弃并关闭</button>
        <button type="button" className="continue-editing" ref={el=>{if(el)el.autofocus=true}} onClick={()=>intake.closeGuard.answer(false)}>继续编辑</button>
      </div>
    </PaperDialog>
    {storage.writeFailed && <p className="storage-warning" role="alert" data-storage-degraded={storage.reason}>{storage.reason==='quota'?'当前浏览器本地存储空间已满':'当前浏览器限制本地写入'}，修改仅本次打开有效、刷新后会丢失，请勿在此存放真实日记。</p>}
    <SaveToast notice={notice} close={clearNotice} host={settingsOpen?settings.current:null}/>
    </TrashControls>
  </div></ArchiveRevision.Provider>
}
declare global {
  interface Window {
    chrome?:{webview?:Pick<MessagePort,'addEventListener'|'removeEventListener'>}
    pywebview?: {api?: {set_caption_tone?: (tone: CaptionTone) => Promise<boolean>
      set_dirty?:(dirty:boolean,seq:number)=>Promise<boolean>
      close_prompt_ack:(token:number)=>Promise<boolean>
      close_prompt_result:(token:number,leave:boolean)=>Promise<boolean>
      toggle_fullscreen?: () => Promise<boolean>}}
  }
}
createRoot(document.getElementById('root')!).render(<Studio/>)
