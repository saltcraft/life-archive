import {useLayoutEffect,useMemo,useRef} from 'react'
import type {DataAdapter,PhotoSummary} from '../api/adapter'
import type {Exploration} from '../core/navigation'
import {displayEntryDate,displayEntryTitle,storedEntryTitle} from '../core/displayDate'
import {nearbyMaterials,rawDate,type Anchor,type CalendarDate,type NearbyRow} from '../core/nearby'
import {useResource} from '../core/resource'

const headings={exact:'那几天',month:'这个月',year:'这一年'}
export const invitations={exact:'看看那几天',month:'看看这个月',year:'看看这一年'}
const precisionNames={exact:'注明具体日期',month:'只注明月份',year:'只注明年份'}
const empty={
  exact:'这几天，没有找到其他注明具体日期的记录。',
  month:'这个月，没有找到其他注明月份或具体日期的记录。',
  year:'这一年，没有找到其他注明年份的记录。'
}
function distance(days:number){
  return days===0?'同一天':Math.abs(days)+(days<0?' 天前':' 天后')
}

export type OpenPhoto=(photo:PhotoSummary)=>void

export function NearbyPaper({api,anchor,precision,paper,change,read,openPhoto,lookup,close}:{
  api:DataAdapter;anchor:Anchor;precision:CalendarDate['precision'];paper:Exploration
  change:(next:Exploration)=>void;read:(id:string)=>void;openPhoto:OpenPhoto;lookup:()=>void;close:()=>void
}){
  const list=useRef<HTMLDivElement>(null)
  const catalog=useResource(()=>Promise.all([api.entries(),api.photoSummaries()]),
    ['photo_id' in anchor?'photo:'+anchor.photo_id:'entry:'+anchor.entry_id])
  const ready=!catalog.pending && !catalog.error
  const {groups,supplement}=useMemo(()=>nearbyMaterials(anchor,catalog.value?.[0]??[],catalog.value?.[1]??[],paper.radius),
    [anchor,catalog.value,paper.radius])
  useLayoutEffect(()=>{
    const el=list.current
    if(!ready || !el)return
    el.scrollTop=paper.scroll
    if(paper.focus){
      const target=Array.from(el.querySelectorAll('button')).find(b=>b.dataset.key===paper.focus)
      target?.focus({preventScroll:true})
    }
  },[ready,paper])
  function choose(radius:Exploration['radius']){
    if(radius!==paper.radius)change({radius,scroll:0,monthOpen:paper.monthOpen})
  }
  const date=rawDate(anchor)!
  function renderRow(row:NearbyRow){
    const item='photo' in row?row.photo:row.entry
    const photoId='photo_id' in item?item.photo_id:undefined
    const entryId='entry_id' in item?item.entry_id:undefined
    const key='photo_id' in item?'photo:'+item.photo_id:'entry:'+item.entry_id
    const raw=rawDate(item)!
    const label=row.deltaDays===undefined?displayEntryDate(raw,item.date_precision):
      raw.slice(date.slice(0,4)===raw.slice(0,4)?5:0,10).replaceAll('-',' · ')
    return <button className="nearby-row" key={key} data-key={key} data-entry={entryId} data-photo={photoId}
      onClick={()=>{
        change({...paper,scroll:list.current!.scrollTop,focus:key})
        if('photo_id' in item)openPhoto(item)
        else read(item.entry_id)
      }}>
      <span className="nearby-when">
        {row.deltaDays!==undefined && <span className="nearby-distance">{distance(row.deltaDays)}</span>}
        <span className="nearby-date">{label}</span>
      </span>
      {'photo_id' in item?<span className="nearby-print">
        <img loading="lazy" decoding="async" src={api.image(item.photo_id)} width={item.width} height={item.height} alt=""/>
        同一时期 · 独立照片
      </span>:<span className={'nearby-title'+(storedEntryTitle(item.title_raw)?'':' untitled')}>{displayEntryTitle(item.title_raw)}</span>}
    </button>
  }
  return <>
    <header className="nearby-heading">
      <div>
        <div className="nearby-anchor">{displayEntryDate(date,anchor.date_precision)}</div>
        <h2>{headings[precision]}</h2>
      </div>
      {precision==='exact' && <div className="theme-options nearby-range" role="group" aria-label="时间范围">
        {([7,30] as const).map(radius=><button key={radius} aria-pressed={paper.radius===radius}
          onClick={()=>choose(radius)}>前后 {radius} 天</button>)}
      </div>}
      <button className="nearby-close" aria-label="关闭时间探索" onClick={close}>×</button>
    </header>
    <div className="nearby-list" ref={list} tabIndex={0} aria-busy={catalog.pending}>
      {catalog.pending?<p role="status">正在查阅日记与照片…</p>:catalog.error??<>
        {groups.length?groups.map(group=><section key={group.precision}>
          {precision!=='exact' && <h3>{precisionNames[group.precision]}</h3>}
          {group.rows.map(renderRow)}
        </section>):<div className="nearby-empty">
          <p role="status">{precision==='exact' && paper.radius===30
            ?'前后 30 天内，没有找到其他注明具体日期的记录。':empty[precision]}</p>
        </div>}
        {supplement.length>0 && <>
          <button className="nearby-month" aria-expanded={!!paper.monthOpen}
            onClick={()=>change({...paper,monthOpen:!paper.monthOpen,focus:undefined,scroll:list.current!.scrollTop})}>
            {date.slice(0,4)} 年 {Number(date.slice(5,7))} 月 · 未注明具体日期的记录 <span aria-hidden="true">{paper.monthOpen?'⌃':'⌄'}</span>
          </button>
          {paper.monthOpen && <section>{supplement.map(renderRow)}</section>}
        </>}
      </>}
    </div>
    <footer><button onClick={lookup}>转到查阅</button></footer>
  </>
}
