import type {Entry} from '../types/archive'

export type Slice={id:string;start:number;end:number;text:string}

export function quoteSelection(range:Range,body:HTMLElement,p:Entry['paragraphs'][number]):Slice|null{
  if(range.collapsed || !body.contains(range.startContainer) || !body.contains(range.endContainer))return null
  // Range orders the endpoints even for a backward selection. Its string joins
  // text nodes without inserting rendered line breaks around rules or marks.
  const prefix=range.cloneRange()
  prefix.selectNodeContents(body)
  prefix.setEnd(range.startContainer,range.startOffset)
  const text=range.toString(),start=Array.from(prefix.toString()).length,end=start+Array.from(text).length
  return text && Array.from(p.text_raw).slice(start,end).join('')===text?{id:p.para_id,start,end,text}:null
}
