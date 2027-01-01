import { useCallback, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import type {Radius} from './nearby'
import type {QuoteSort} from './quoteCatalog'
import {newId} from './newId'

export type Desk = 'lookup' | 'albums' | 'curate'
type Route = {kind:'stage'; photoAnchor?:string; setId?:string|null} | {kind:Desk; initialSection?:'收日记'|'按篇整理'; importOnOpen?:boolean} | {kind:'photo'; photo:string; setId?:string|null; via?:'stage'|'albums'|'nearby'} | {kind:'entry'; entry: string; via?:string; para?:string} | {kind:'reply'; entry?: string; reply: string}

export type Page=Route & {visitId?:string;parentVisitId?:string}
export type Exploration={radius:Radius;scroll:number;focus?:string;monthOpen?:boolean}
export interface LookupState {
  mode:'entries'|'quotes'
  sort:QuoteSort
  query:string
  month:string
  scroll:number
  focusKey?:string
  anchorKey?:string
  anchorOffset?:number
  groupKey?:string
}

// IDs come from imports as well as generated fixtures. Delimit encoded parts.
export function lookupEntryKey(entry:string){
  return 'entry/'+encodeURIComponent(entry)+'/'
}
function newVisit(page:Page,replyTrigger?:string):Visit {
  if(page.kind==='lookup')return {page:{...page,visitId:newId()},lookup:{
    mode:'entries',sort:'entry_date',query:'',month:'',scroll:0
  }}
  return {page,replyTrigger}
}
type Visit={page:Page;lookup?:LookupState;mark?:ReadingMark;paper?:Exploration;replyTrigger?:string}
type Arrival={arrivalId:number;visit:Visit;returning:boolean;focus?:string}

export function readingTarget(returning:boolean,resume:boolean,mark?:ReadingMark,para?:string):ReadingMark|undefined{
  if(returning)return resume?mark:undefined
  return para?{para,offset:0,scroll:0}:undefined
}

// Only the stack owns reading state. Native history stores addresses, never
// cache contents. A new document or fixture generation starts at the cover.
export function usePage(root:RefObject<HTMLElement|null>) {
  const [arrival,arrive]=useState<Arrival>(()=>({arrivalId:0,visit:{page:{kind:'stage'}},returning:false}))
  const sequence=useRef(0)
  function land(visit:Visit,returning:boolean,focus?:string){
    arrive({arrivalId:++sequence.current,visit,returning,focus})
  }
  const {visit}=arrival, page=visit.page
  const [initialEpoch]=useState(newId)
  const epoch=useRef(initialEpoch)
  const stack=useRef<(Visit|undefined)[]>([visit])
  const cursor=useRef(0),memoryOnly=useRef(false),keyboardHistory=useRef(false)
  const current=()=>stack.current[cursor.current]!
  // A navigation can run before the browser dispatches the final scroll event.
  const flushLookup=useRef<(()=>void)|null>(null)
  function writeNative(method:'pushState'|'replaceState'){
    if(memoryOnly.current)return
    const route=current().page
    const laPage=route.kind==='lookup'?{kind:'lookup',visitId:route.visitId}:
      route.kind==='entry'?{kind:route.kind,entry:route.entry,via:route.via,visitId:route.visitId}:route
    try{history[method]({laPage,laEpoch:epoch.current,laPosition:cursor.current},'')}
    catch{memoryOnly.current=true}
  }
  function setPaper(paper?:Exploration){
    current().paper=paper
    arrive(last=>({...last,focus:undefined}))
  }
  function closePaper(){
    if(!current().paper)return false
    setPaper()
    return true
  }
  function restoreVisit(pos:number){
    flushLookup.current?.()
    const previous=current(), next=stack.current[pos]!
    const focus=previous.page.kind==='reply' && previous.page.parentVisitId===next.page.visitId
      ?previous.replyTrigger:undefined
    cursor.current=pos
    // Republish the current photo set or the lookup address from memory.
    if(next.page.kind==='photo' || next.page.kind==='lookup')writeNative('replaceState')
    land(next,true,focus)
  }
  function validPosition(pos:number,direction:number){
    while(pos>=0 && pos<stack.current.length && !stack.current[pos])pos+=direction
    return pos>=0 && pos<stack.current.length?pos:cursor.current
  }
  function step(delta:number){
    if(delta<0 && closePaper())return
    const pos=validPosition(cursor.current+delta,delta)
    if(pos===cursor.current)return
    if(!memoryOnly.current){
      try{history.go(pos-cursor.current);return}catch{memoryOnly.current=true}
    }
    restoreVisit(pos)
  }
  function saveLookup(visitId:string,patch:Partial<LookupState>){
    const node=stack.current.find(node=>node?.page.visitId===visitId)
    if(node?.lookup)Object.assign(node.lookup,patch)
  }
  function markVisibility(kind:string,id:string,visible:boolean){
    if(visible)return
    // Leave a hole at the native index. Restoring the material later cannot
    // resurrect a deleted visit or its parent/child focus relationships.
    for(const [i,node] of stack.current.entries()){
      if(!node)continue
      const p=node.page
      if(kind==='entry' && node.lookup){
        const prefix=lookupEntryKey(id)
        if(node.lookup.focusKey?.startsWith(prefix))delete node.lookup.focusKey
        if(node.lookup.anchorKey?.startsWith(prefix))delete node.lookup.anchorKey
      }
      if((kind==='entry' && (p.kind==='entry'||p.kind==='reply') && p.entry===id) ||
        (kind==='photo' && p.kind==='photo' && p.photo===id)){
        stack.current[i]=undefined
        continue
      }
      if(node.paper?.focus===kind+':'+id){
        node.paper.focus=undefined
      }else if(p.kind==='photo'||p.kind==='stage'){
        if(kind==='photo_set' && p.setId===id)node.page={...p,setId:null}
        if(kind==='photo' && p.kind==='stage' && p.photoAnchor===id)node.page={kind:'stage'}
      }
    }
    if(!current())replace({kind:'stage'})
  }
  useLayoutEffect(() => {
    const el=root.current
    if(!el)return
    const events=new AbortController()
    const capture={capture:true,passive:true,signal:events.signal}
    const mode=(value:'keyboard'|'pointer')=>{if(el.dataset.input!==value)el.dataset.input=value}
    const pointer=()=>{keyboardHistory.current=false;mode('pointer')}
    pointer()
    for(const name of ['pointerdown','pointermove','pointerup','mousedown','auxclick','touchstart','wheel'])
      window.addEventListener(name,pointer,capture)
    window.addEventListener('keydown',e=>{
      const delta=e.key==='BrowserBack'||(e.altKey && e.key==='ArrowLeft')?-1:
        e.key==='BrowserForward'||(e.altKey && e.key==='ArrowRight')?1:0
      const target=e.target
      const editing=target instanceof HTMLTextAreaElement || (target instanceof HTMLElement && target.isContentEditable)
        || (target instanceof HTMLInputElement && ['text','search','number','date','month','week','datetime-local','time','url','email','tel','password'].includes(target.type))
      if(editing && e.key!=='Tab' && !delta)return
      if(delta || ['Tab','Enter',' '].includes(e.key) || e.key.startsWith('Arrow')) {
        mode('keyboard')
        keyboardHistory.current=!!delta
      }
      if(delta && (memoryOnly.current || (delta<0?cursor.current>0:cursor.current+1<stack.current.length))){
        e.preventDefault();step(delta)
      }
    },{...capture,passive:false})
    // Some hosts expose side buttons as mouse events, others only traverse history.
    window.addEventListener('mouseup',e=>{
      if((e.button===3 && (memoryOnly.current || current().paper)) || (e.button===4 && memoryOnly.current)){
        e.preventDefault();step(e.button===3?-1:1)
      }
    },{...capture,passive:false})
    writeNative('replaceState')
    let prior:ScrollRestoration|undefined
    try{prior=history.scrollRestoration;history.scrollRestoration='manual'}catch{/* Restricted host. */}
    const pop = () => {
      mode(keyboardHistory.current?'keyboard':'pointer');keyboardHistory.current=false
      if(memoryOnly.current){closePaper();return}
      const saved=history.state
      if(saved?.laEpoch!==epoch.current){
        // Old document/reset era. Never replay its material IDs.
        reset();return
      }
      const pos=saved.laPosition
      if(!Number.isInteger(pos) || pos<0 || pos>=stack.current.length || pos===cursor.current)return
      const direction=Math.sign(pos-cursor.current)
      // Opening the paper never pushes a history item. Undo only this native
      // traversal, keeping the active visit mounted and its forward branch intact.
      if(direction<0 && closePaper()){history.go(cursor.current-pos);return}
      const target=validPosition(pos,direction)
      if(target!==pos){history.go(target-pos);return}
      restoreVisit(pos)
    }
    window.addEventListener('popstate',pop,{signal:events.signal})
    return ()=>{events.abort();if(prior)try{history.scrollRestoration=prior}catch{/* Restricted host. */}}
  },[root])
  const back=useCallback(()=>{
    keyboardHistory.current=root.current?.dataset.input==='keyboard'
    step(-1)
  },[root])
  function open(route:Route,replyTrigger?:string){
    flushLookup.current?.()
    const page:Page={...route}
    if(page.kind==='entry'||page.kind==='reply'||page.kind==='photo')page.visitId=newId()
    if((page.kind==='reply' && page.entry) || ((page.kind==='photo'||page.kind==='entry') && page.via==='nearby'))
      page.parentVisitId=current().page.visitId
    const next=newVisit(page,replyTrigger)
    stack.current.splice(cursor.current+1,Infinity,next)
    cursor.current++
    writeNative('pushState')
    land(next,false)
  }
  function replace(page:Page){
    flushLookup.current?.()
    const next=newVisit(page)
    stack.current[cursor.current]=next
    writeNative('replaceState')
    land(next,false)
  }
  function reset(){
    flushLookup.current=null
    epoch.current=newId()
    stack.current=[]
    cursor.current=0
    replace({kind:'stage'})
  }
  function forgetMarks(){for(const node of stack.current)if(node)node.mark=undefined}
  const parent=page.kind==='reply'?stack.current[cursor.current-1]:undefined
  return {page,open,replace,reset,back,saveLookup,flushLookup,arrivalId:arrival.arrivalId,markVisibility,forgetMarks,visit,parent,setPaper,
    returning:arrival.returning,returnFocus:arrival.focus}
}

export interface ReadingMark { para: string; offset: number; scroll: number }
// Measure in layout coordinates even while the inner reading sheet is arriving.
function readingTop(pane:HTMLElement){
  const content=pane.querySelector<HTMLElement>('.reading-content')
  const transform=content && getComputedStyle(content).transform
  const translation=transform && transform!=='none'?new DOMMatrixReadOnly(transform).m42:0
  return pane.getBoundingClientRect().top+64+translation
}
export function capture(pane: HTMLElement): ReadingMark {
  const top = readingTop(pane)
  const anchor = [...pane.querySelectorAll<HTMLElement>('[data-para]')].find(el => el.getBoundingClientRect().bottom > top)
  return {para: anchor?.id ?? '', offset: anchor ? anchor.getBoundingClientRect().top-top : 0, scroll: pane.scrollTop}
}
export function restore(pane: HTMLElement, mark: ReadingMark) {
  const anchor = mark.para?pane.querySelector<HTMLElement>('[data-para]#'+CSS.escape(mark.para)):null
  if (anchor && pane.contains(anchor)) pane.scrollTop += anchor.getBoundingClientRect().top - readingTop(pane) - mark.offset
  else pane.scrollTop = mark.scroll
}
