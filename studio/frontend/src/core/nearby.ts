import type {Photo,PhotoSummary} from '../api/adapter'
import type {EntrySummary} from '../types/archive'
import type {DatePrecision} from './displayDate'

type Precision=Exclude<DatePrecision,'unknown'>
export type Radius=7|30
export type CalendarDate={year:number} & (
  {precision:'year'} | {precision:'month';month:number} |
  {precision:'exact';month:number;day:number;ordinal:number}
)
export type Anchor=EntrySummary|Photo|PhotoSummary
export type NearbyRow=({entry:EntrySummary}|{photo:PhotoSummary}) & {deltaDays?:number}
type Group={precision:Precision;rows:NearbyRow[]}
type Result={groups:Group[];supplement:NearbyRow[]}

export function rawDate(item:Anchor){
  return 'photo_id' in item?item.taken_date_raw:item.entry_date
}

// Only complete civil dates have ordinals. Month and year never acquire a
// synthetic first day. The calendar is proleptic Gregorian, without a timezone.
export function parseMaterialDate(entry:Anchor):CalendarDate|undefined{
  return parseCivilDate(rawDate(entry),entry.date_precision)
}

export function parseCivilDate(text:string|null|undefined,precision?:DatePrecision):CalendarDate|undefined{
  if(typeof text!=='string')return
  const match=/^(\d{4})(?:-(\d{2})(?:-(\d{2})(?:[ \t]*(?:（[^（）\r\n]*）|\([^()\r\n]*\)))?)?)?$/u.exec(text)
  if(!match)return
  const year=Number(match[1]),month=Number(match[2]),day=Number(match[3])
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

export const parseEntryDate=parseMaterialDate

export function nearbyMaterials(anchor:Anchor,entries:readonly EntrySummary[],photos:readonly PhotoSummary[],radius:Radius=7):Result{
  const center=parseMaterialDate(anchor)
  const result:Result={groups:[],supplement:[]}
  if(!center)return result
  type Ranked={row:NearbyRow;order:number;key:string}
  const buckets:Record<Precision,Ranked[]>={exact:[],month:[],year:[]}
  function add(row:NearbyRow,key:string){
    const date=parseMaterialDate('photo' in row?row.photo:row.entry)
    if(!date || !center)return
    if(center.precision==='exact'){
      if(date.precision==='exact'){
        row.deltaDays=date.ordinal-center.ordinal
        if(Math.abs(row.deltaDays)>radius)return
      }else if(date.precision!=='month'||date.year!==center.year||date.month!==center.month)return
    }else{
      if(date.year!==center.year)return
      if(center.precision==='month' && (date.precision==='year'||date.month!==center.month))return
    }
    const order=date.precision==='exact'?date.ordinal:date.precision==='month'?date.month:date.year
    buckets[date.precision].push({row,order,key})
  }
  for(const entry of entries){
    if('entry_id' in anchor && entry.entry_id===anchor.entry_id)continue
    add({entry},'entry:'+entry.entry_id)
  }
  const seen=new Set<string>('photo_id' in anchor?[anchor.photo_id]:[])
  for(const photo of photos){
    if(seen.has(photo.photo_id))continue
    seen.add(photo.photo_id)
    add({photo},'photo:'+photo.photo_id)
  }
  // Ties use material kind then opaque ID, never import or album order.
  for(const precision of ['exact','month','year'] as const){
    const bucket=buckets[precision]
    if(!bucket.length)continue
    bucket.sort((a,b)=>a.order-b.order || (a.key<b.key?-1:a.key>b.key?1:0))
    const rows=bucket.map(item=>item.row)
    if(center.precision==='exact' && precision==='month')result.supplement=rows
    else result.groups.push({precision,rows})
  }
  return result
}

export function nearbyEntries(anchor:EntrySummary,entries:readonly EntrySummary[],radius:Radius=7){
  return nearbyMaterials(anchor,entries,[],radius).groups
}
