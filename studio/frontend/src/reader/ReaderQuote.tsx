import {useEffect,useLayoutEffect,useRef,useState,type RefObject} from 'react'
import {motion} from 'framer-motion'
import type {DataAdapter} from '../api/adapter'
import {newId} from '../core/newId'
import {quoteSelection,type Slice} from '../core/quoteSelection'
import type {DiscoveryItem} from '../entrances/types'
import type {Entry} from '../types/archive'

export type Quoting={changed:()=>void;notify:(message:string)=>void}
type Pick={slice:Slice;first:DOMRect;last:DOMRect}

function selected(pane:HTMLElement,entry:Entry){
  const selection=document.getSelection()
  if(selection?.rangeCount!==1 || selection.isCollapsed)return
  const range=selection.getRangeAt(0),node=range.startContainer
  const body=(node instanceof Element?node:node.parentElement)?.closest<HTMLElement>('.prose > p[data-para]')
  if(!body || !pane.contains(body))return
  const p=entry.paragraphs.find(p=>p.para_id===body.id)
  const slice=p && quoteSelection(range,body,p)
  if(slice?.text.trim())return {range,slice}
}

export function ReaderQuote({pane,entry,items,api,reduced,changed,notify}:Quoting & {
  pane:RefObject<HTMLElement|null>;entry:Entry;items:readonly DiscoveryItem[];api:DataAdapter;reduced:boolean
}){
  const button=useRef<HTMLButtonElement>(null),writing=useRef(false)
  const [pick,setPick]=useState<Pick>(),[busy,setBusy]=useState(false)

  useEffect(()=>{
    const el=pane.current!
    let dragging:number|undefined
    function inspect(){
      if(dragging!==undefined)return
      const current=selected(el,entry)
      if(!current){setPick(undefined);return}
      const bounds=el.getBoundingClientRect()
      const rects=Array.from(current.range.getClientRects()).filter(r=>r.width>0 && r.bottom>bounds.top && r.top<bounds.bottom)
      setPick(rects.length?{slice:current.slice,first:rects[0],last:rects[rects.length-1]}:undefined)
    }
    function begin(e:PointerEvent){
      if(e.pointerType!=='mouse' || e.button!==0 || button.current?.contains(e.target as Node))return
      dragging=e.pointerId
      setPick(undefined)
    }
    function finish(e:PointerEvent){
      if(dragging!==e.pointerId)return
      dragging=undefined
      inspect()
    }
    function key(e:KeyboardEvent){
      if(e.defaultPrevented || document.querySelector('dialog[open]'))return
      const control=button.current
      if(e.key==='Escape' && (control || selected(el,entry))){
        e.preventDefault()
        document.getSelection()?.removeAllRanges()
        setPick(undefined)
      }else if(e.key==='Tab' && control && !control.disabled && !e.shiftKey &&
        (document.activeElement===document.body || document.activeElement===el)){
        e.preventDefault()
        control.focus({preventScroll:true})
      }
    }
    const events=new AbortController(),options={signal:events.signal}
    el.addEventListener('pointerdown',begin,options)
    window.addEventListener('pointerup',finish,options)
    window.addEventListener('pointercancel',finish,options)
    window.addEventListener('blur',()=>{dragging=undefined},options)
    document.addEventListener('selectionchange',inspect,options)
    el.addEventListener('scroll',inspect,options)
    window.addEventListener('resize',inspect,options)
    window.addEventListener('keydown',key,{...options,capture:true})
    return ()=>events.abort()
  },[pane,entry])

  const slice=pick?.slice
  const duplicate=slice && items.some(q=>q.kind==='quote' && q.entryId===entry.entry_id &&
    q.paraId===slice.id && q.charStart===slice.start && q.charEnd===slice.end)
  useLayoutEffect(()=>{
    const node=button.current
    if(!node || !pick)return
    const {first,last}=pick,top=pane.current!.getBoundingClientRect().top+8
    const above=first.top-8-node.offsetHeight
    const rect=above>=top?first:last
    const x=rect.left+(rect.width-node.offsetWidth)/2,y=above>=top?above:last.bottom+8
    node.style.left=Math.max(8,Math.min(x,innerWidth-node.offsetWidth-8))+'px'
    node.style.top=Math.max(top,Math.min(y,innerHeight-node.offsetHeight-8))+'px'
  },[pane,pick,duplicate])

  async function save(){
    if(!slice || duplicate || writing.current)return
    writing.current=true;setBusy(true)
    try{
      await api.save({kind:'quote',entry_id:entry.entry_id,para_id:slice.id,
        char_start:slice.start,char_end:slice.end,status:'user_confirmed'},newId())
      const current=pane.current && selected(pane.current,entry)?.slice
      if(current && current.id===slice.id && current.start===slice.start && current.end===slice.end){
        document.getSelection()?.removeAllRanges()
        setPick(undefined)
      }
      changed()
      notify('这句话已留下')
    }catch{notify('摘句未能保存，请重试。')}
    finally{writing.current=false;setBusy(false)}
  }
  if(!pick)return null
  return <motion.button ref={button} type="button" className="reader-quote" disabled={busy||duplicate}
    initial={reduced?false:{opacity:0,y:2}} animate={{opacity:1,y:0}} transition={{duration:reduced?0:.14,ease:'easeOut'}}
    onMouseDown={e=>e.preventDefault()} onClick={save}>
    {duplicate?'这句话已留下':'留下这句话'}
  </motion.button>
}
