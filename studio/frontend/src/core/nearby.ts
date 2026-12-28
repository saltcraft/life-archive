import type {EntrySummary} from '../types/archive'
import type {DatePrecision} from './displayDate'

type Precision=Exclude<DatePrecision,'unknown'>
export type Radius=7|30
export type CalendarDate={year:number} & (
  {precision:'year'} | {precision:'month';month:number} |
  {precision:'exact';month:number;day:number;ordinal:number}
)
type NearbyEntry={entry:EntrySummary;deltaDays?:number}
type Group={precision:Precision;rows:NearbyEntry[]}

// Only complete civil dates have ordinals. Month and year never acquire a
// synthetic first day. The calendar is proleptic Gregorian, without a timezone.
export function parseEntryDate(entry:EntrySummary):CalendarDate|undefined{
  const text=entry.entry_date
  if(typeof text!=='string')return
  const match=/^(\d{4})(?:-(\d{2})(?:-(\d{2})(?:[ \t]*(?:（[^（）\r\n]*）|\([^()\r\n]*\)))?)?)?$/u.exec(text)
  if(!match)return
  const year=Number(match[1]),month=Number(match[2]),day=Number(match[3])
  const precision=entry.date_precision
  if(!year)return
  if(precision==='year' && !match[2])return {precision,year}
  if(!(month>=1 && month<=12))return
  if(precision==='month' && !match[3])return {precision,year,month}
  if(precision!=='exact')return
  const leap=year%4===0 && (year%100!==0 || year%400===0)
  const lengths=[31,leap?29:28,31,30,31,30,31,31,30,31,30,31]
  if(!(day>=1 && day<=lengths[month-1]))return
  const y=year-1
  const ordinal=365*y+Math.floor(y/4)-Math.floor(y/100)+Math.floor(y/400)
    +lengths.slice(0,month-1).reduce((a,b)=>a+b,0)+day
  return {precision,year,month,day,ordinal}
}

// Each group orders only comparable dates. The secondary key is an opaque
// identifier, never a claim about writing order. No other material is joined.
export function nearbyEntries(anchor:EntrySummary,entries:readonly EntrySummary[],radius:Radius=7):Group[]{
  const center=parseEntryDate(anchor)
  if(!center)return []
  const buckets:Record<Precision,(NearbyEntry & {order:number})[]>={exact:[],month:[],year:[]}
  for(const entry of entries){
    if(entry.entry_id===anchor.entry_id)continue
    const date=parseEntryDate(entry)
    if(!date)continue
    if(center.precision==='exact'){
      if(date.precision!=='exact')continue
      const deltaDays=date.ordinal-center.ordinal
      if(Math.abs(deltaDays)<=radius)buckets.exact.push({entry,deltaDays,order:date.ordinal})
    }else{
      if(date.year!==center.year)continue
      if(center.precision==='month' && (date.precision==='year'||date.month!==center.month))continue
      const order=date.precision==='exact'?date.ordinal:date.precision==='month'?date.month:date.year
      buckets[date.precision].push({entry,order})
    }
  }
  const groups:Group[]=[]
  for(const precision of ['exact','month','year'] as const){
    const rows=buckets[precision]
    if(!rows.length)continue
    rows.sort((a,b)=>a.order-b.order || (a.entry.entry_id<b.entry.entry_id?-1:a.entry.entry_id>b.entry.entry_id?1:0))
    groups.push({precision,rows:rows.map(({order,...row})=>row)})
  }
  return groups
}
