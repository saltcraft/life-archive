import type {DiscoveryItem} from '../entrances/types'
import {parseCivilDate} from './nearby.ts'

type Quote=Extract<DiscoveryItem,{kind:'quote'}>
export type QuoteSort='entry_date'|'quoted_at'

function parseStamp(value?:string|null){
  if(typeof value!=='string')return null
  const parts=/^(\d{4}-\d{2}-\d{2})T((?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d)(?:\.(\d+))?(Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/u.exec(value)
  if(!parts || !parseCivilDate(parts[1],'exact'))return null
  const [,day,time,fraction='',offset]=parts
  const millis=Date.parse(day+'T'+time+offset)
  const local=new Date(millis+8*3600000)
  if(!(local.getUTCFullYear()>=1 && local.getUTCFullYear()<=9999))return null
  return {date:local.toISOString().slice(0,10),millis,fraction}
}

export function quoteDateUtc8(value?:string|null){
  return parseStamp(value)?.date??null
}

export function quoteInstantKey(value?:string|null){
  const stamp=parseStamp(value)
  if(!stamp)return null
  // Bias whole seconds across the supported civil years. Lexical order then
  // preserves even sub-nanosecond digits, including equal instants with trailing zeros.
  return String(stamp.millis/1000+100000000000).padStart(12,'0')+'.'+stamp.fraction.replace(/0+$/,'')
}

function civil(quote:Quote){
  return parseCivilDate(quote.entryDate,quote.datePrecision)
}

function originalKey(q:Quote){
  const date=civil(q)
  if(!date)return -1
  // Zero is a precision sentinel, never a day or month used for display.
  return date.year*10000+('month' in date?date.month*100:0)+('day' in date?date.day:0)
}

const compare=(a:string,b:string)=>a<b?-1:a>b?1:0
export function compareOriginalOrder(a:Quote,b:Quote){
  return originalKey(b)-originalKey(a) || compare(b.entryId,a.entryId)
    || (a.paraSeq??Infinity)-(b.paraSeq??Infinity)
    || a.charStart-b.charStart || a.charEnd-b.charEnd || compare(a.quoteId,b.quoteId)
}

function originalGroup(q:Quote){
  const date=civil(q)
  if(!date)return '日期未详'
  return date.precision==='year'?q.entryDate+'年':q.entryDate.slice(0,7)
}

export function quoteGroups(items:readonly DiscoveryItem[],sort:QuoteSort){
  const rows=items.filter((item):item is Quote=>item.kind==='quote').map(q=>({
    q, group:sort==='entry_date'?originalGroup(q):quoteDateUtc8(q.createdAt)?.replaceAll('-',' · ')??'摘录日期未详',
    instant:sort==='quoted_at'?quoteInstantKey(q.createdAt):null
  }))
  rows.sort((a,b)=>compare(b.instant??'',a.instant??'') || compareOriginalOrder(a.q,b.q))
  const groups=new Map<string,Quote[]>()
  for(const {q,group} of rows){
    const existing=groups.get(group)
    if(existing)existing.push(q)
    else groups.set(group,[q])
  }
  return Array.from(groups,([label,rows])=>({label,rows}))
}
