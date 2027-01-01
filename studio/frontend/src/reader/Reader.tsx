import { Fragment, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { DataAdapter } from '../api/adapter'
import type { Entry } from '../types/archive'
import { displayEntryDate, displayEntryTitle, storedEntryTitle } from '../core/displayDate'
import { capture, restore, type Exploration, type ReadingMark } from '../core/navigation'

import {PaperDialog} from '../PaperDialog'
import {parseEntryDate} from '../core/nearby'
import {NearbyPaper,invitations,type OpenPhoto} from './NearbyPaper'
import { ReadingMargins } from './ReadingMargins'
import { ReaderQuote, type Quoting } from './ReaderQuote'
import type { DiscoveryItem } from '../entrances/types'

import {motion,useIsPresent} from 'framer-motion'
import {DelayedStatus,Disclosure} from '../PaperControls'
import {enterPaper,exitPaper} from '../motion/motionTokens'

import {trimTrailingBlankParagraphs} from '../core/paragraphs'

export const fonts = ['华文中宋 · 温润','宋体 · 雅致','思源宋体 · 纤雅','华文仿宋 · 清癯']

export function paragraphText(text: string) {
  const parts = text.split(/(—{8,})/)
  return parts.map((part, index) => index % 2 === 1
    ? <span key={index} className="prose-rule" data-leading={index === 1 && !parts[0] || undefined}
        data-trailing={index === parts.length - 2 && !parts.at(-1) || undefined}>{part}</span>
    : part || null)
}

export function Reader({gentle,id, api, covered, departing, font, target, arrivalPara, overlay, returnFocus, paper, setPaper, read, openPhoto, lookup, remember, onReply, back, returnLabel, items, reduced, quoting}: {
  arrivalPara?:string; overlay:boolean; quoting?:Quoting
  gentle:boolean; items:readonly DiscoveryItem[]; reduced:boolean;
  returnLabel?:string; id: string; api: DataAdapter; covered: boolean; departing: boolean; font: number; target?:ReadingMark; returnFocus?:string
  paper?:Exploration; setPaper:(paper?:Exploration)=>void; read:(id:string)=>void; openPhoto:OpenPhoto; lookup:()=>void
  remember: (mark: ReadingMark) => void; onReply: (id: string, focus: string) => void; back: () => void
}) {
  const present=useIsPresent()
  const pane = useRef<HTMLElement>(null), bar = useRef<HTMLDivElement>(null)
  const [entry,setEntry] = useState<Entry>(), [failed,setFailed] = useState(false), [attempt,retry] = useState(0)
  const moved=useRef(false), trigger=useRef<HTMLButtonElement>(null)
  const played=useRef(false), pulse=useRef<Animation|null>(null)
  const precision=entry && parseEntryDate(entry)?.precision
  const visibleReader=present && !covered && !departing
  const exploring=!!paper && visibleReader
  // Keep the sheet intact through PaperDialog's exit animation.
  const [lastPaper,keepPaper]=useState(paper)
  useLayoutEffect(()=>{if(paper)keepPaper(paper)},[paper])
  const displayedPaper=paper??lastPaper
  useEffect(() => {
    let alive = true
    api.entry(id).then(e => {if (alive) setEntry(e)}).catch(() => {if (alive) setFailed(true)})
    return () => {alive=false}
  }, [api,id,attempt])
  useLayoutEffect(()=>{
    if(!visibleReader){moved.current=false;return}
    const events=new AbortController()
    const options={capture:true,passive:true,signal:events.signal}
    function interrupt(event:Event){
      if(event instanceof KeyboardEvent && !['ArrowUp','ArrowDown','PageUp','PageDown','Home','End',' '].includes(event.key))return
      const editable='input,textarea,select,[contenteditable]:not([contenteditable=false])'
      if(document.querySelector('dialog[open]') || document.activeElement?.closest(editable) ||
        (event.target instanceof Element && event.target.closest(editable)))return
      moved.current=true
      pulse.current?.cancel()
    }
    // Window capture includes the loading sheet and gestures outside its bounds.
    for(const name of ['wheel','touchmove','pointerdown','keydown']){
      window.addEventListener(name,interrupt,options)
      pane.current?.addEventListener(name,interrupt,options)
    }
    return ()=>events.abort()
  },[visibleReader])
  useLayoutEffect(()=>{
    if(!visibleReader || overlay || !entry || !arrivalPara || moved.current || played.current)return
    const paragraph=pane.current?.querySelector<HTMLElement>('p[data-para]#'+CSS.escape(arrivalPara))
    if(!paragraph)return
    played.current=true
    if(reduced)return
    pulse.current=paragraph.animate([{backgroundColor:'var(--selected)'},{backgroundColor:'transparent'}],{duration:750})
    return ()=>pulse.current?.cancel()
  },[entry,visibleReader,overlay,arrivalPara,reduced])
  useLayoutEffect(() => {
    if(!visibleReader)return
    const el=pane.current
    if(!entry || !el)return
    const destination=target
    function locate(){
      if(moved.current)return
      if(destination)restore(el!,destination)
      else el!.scrollTop=0
    }
    locate()
    if(!moved.current && returnFocus)el.querySelector<HTMLElement>('#'+CSS.escape(returnFocus))?.focus({preventScroll:true})
    else if(!moved.current && !paper)el.focus({preventScroll:true})
    const progress = () => {
      if (bar.current) bar.current.style.transform = 'scaleX('+el.scrollTop/Math.max(1,el.scrollHeight-el.clientHeight)+')'
    }
    progress()
    const observer = new ResizeObserver(progress)
    observer.observe(el); observer.observe(el.querySelector('article')!)
    el.addEventListener('scroll',progress,{passive:true})
    const pending=Array.from(el.querySelectorAll('img')).filter(img=>!img.complete)
    const loaded=()=>{if(!moved.current && destination){locate();progress()}}
    for(const image of pending)image.addEventListener('load',loaded)
    return () => {
      observer.disconnect();el.removeEventListener('scroll',progress)
      for(const image of pending)image.removeEventListener('load',loaded)
    }
  }, [entry,visibleReader])
  function record() { if (present && !covered && !departing && pane.current && entry) remember(capture(pane.current)) }
  const visible=entry?trimTrailingBlankParagraphs(entry.paragraphs):[]
  const link = entry?.links.find(l => l.link_status==='linked' && l.response_id)?.response_id
  const sourceNote = entry?.links.find(l => l.link_status==='unopened_scope'||l.link_status==='confirmed_none')?.note
  const replyButton = (where: string) => link && <button id={present?'reply-'+where:undefined} className="reply-link" onClick={() => {
    record(); onReply(link,'reply-'+where)
  }}>查看当时的 AI 回应 <span aria-hidden="true">↗</span></button>
  return <><motion.main initial={!gentle||reduced?false:{opacity:0}} animate={{opacity:1}}
    exit={{opacity:0,transition:reduced||departing?{duration:0}:exitPaper}} transition={reduced?{duration:0}:enterPaper}
    data-leaving={!present || undefined} data-gentle={gentle || undefined} id={present?'reader':undefined} ref={pane} tabIndex={-1} className={'reading-pane font-'+font}
    inert={!present || covered || departing} aria-hidden={!present || covered || departing} style={{visibility:covered?'hidden':undefined}}
    onScroll={record}>
    {entry && <ReadingMargins pane={pane} entry={entry} items={items} shown={visibleReader} interactive={visibleReader && !displayedPaper} allowQuiet={visibleReader && !displayedPaper} reduced={reduced} onReply={link ? ()=>{record();onReply(link,'reply-spine')} : undefined}/>}
    <div ref={bar} className="progress" aria-hidden="true"/>
    {entry && quoting && visibleReader && !displayedPaper &&
      <ReaderQuote pane={pane} entry={entry} items={items} api={api} reduced={reduced} {...quoting}/>}
    <article className="reading-sheet">
      <i className="reader-edge" aria-hidden="true"/>
      <motion.div className="reading-content" initial={!gentle||reduced?false:{y:12}} animate={{y:0}}
        exit={{y:gentle&&!reduced?8:0,transition:reduced||departing?{duration:0}:exitPaper}} transition={reduced?{duration:0}:enterPaper}>
        {entry ? <>
          {entry.photos.filter(p => p.placement==='hero_before_text').map(p =>
            <figure className="hero-frame entry-hero" key={p.photo_id}><img src={api.image(p.photo_id)} width={p.width} height={p.height} alt="本篇已确认关联的照片"/></figure>)}
          <div className="entry-date">{displayEntryDate(entry.entry_date,entry.date_precision,'日期未详')}</div>
          <h1 className={storedEntryTitle(entry.title_raw)?undefined:'untitled'}>{displayEntryTitle(entry.title_raw)}</h1>
          <div className="prose">{visible.map(p => <Fragment key={p.para_id}><p id={present?p.para_id:undefined} data-para>{paragraphText(p.text_raw)}</p>{entry.photos.filter(image=>image.placement==='after_paragraph'&&image.anchor_para_id===p.para_id).map(image=><figure key={image.photo_id} className="hero-frame"><img src={api.image(image.photo_id)} width={image.width} height={image.height} alt="本段已确认关联的照片"/></figure>)}</Fragment>)}{entry.photos.filter(photo=>photo.placement==='after_paragraph' && !visible.some(p=>p.para_id===photo.anchor_para_id)).map(photo=>
              <figure key={photo.photo_id} className="hero-frame"><img src={api.image(photo.photo_id)} width={photo.width} height={photo.height} alt="篇尾已确认关联的照片"/></figure>)}</div>
          {entry.photos.filter(image=>image.placement==='entry_level').map(image=><Disclosure className="source-detail" key={image.photo_id} label="本篇关联照片"><img src={api.image(image.photo_id)} width={image.width} height={image.height} alt="本篇关联照片"/></Disclosure>)}
          {entry.links.filter(l=>l.link_status==='linked' && l.response_id && l.response_id!==link).map(l=><button key={l.response_id} id={present?'reply-'+l.response_id:undefined} className="reply-link" onClick={()=>{record();onReply(l.response_id!,'reply-'+l.response_id)}}>查看当时的其他回应 · {l.response_id}</button>)}
          {sourceNote && <Disclosure className="source-detail" label="来源说明"><p>{sourceNote}</p></Disclosure>}
          <div className="read-end">
            {precision && <button className="nearby-open" ref={trigger} aria-haspopup="dialog" aria-expanded={exploring}
              onClick={()=>{
                record()
                document.getSelection()?.removeAllRanges()
                setPaper({radius:7,scroll:0})
              }}>{invitations[precision]}</button>}
            {replyButton('end')}<button onClick={back}>{returnLabel??'回到原句'} <span aria-hidden="true">↩</span></button></div>
        </> : failed ? <button onClick={() => {setFailed(false);retry(n=>n+1)}}>未能读取，重新打开</button> : <DelayedStatus>正在打开…</DelayedStatus>}
      </motion.div>
    </article>
  </motion.main>
  {visibleReader && entry && precision &&
    <PaperDialog className="nearby-paper" title={invitations[precision]} open={exploring}
      onDismiss={()=>setPaper()} onClosed={()=>{keepPaper(undefined);trigger.current?.focus({preventScroll:true})}}>
      {displayedPaper && <NearbyPaper api={api} anchor={entry} openPhoto={photo=>{record();openPhoto(photo)}} precision={precision} paper={displayedPaper} change={setPaper}
        close={()=>setPaper()} read={id=>{record();read(id)}} lookup={lookup}/>}
    </PaperDialog>}
  </>
}
