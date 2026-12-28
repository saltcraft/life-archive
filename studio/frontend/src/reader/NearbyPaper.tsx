import {useLayoutEffect,useMemo,useRef} from 'react'
import type {DataAdapter} from '../api/adapter'
import type {EntrySummary} from '../types/archive'
import type {Exploration} from '../core/navigation'
import {displayEntryDate,displayEntryTitle,storedEntryTitle} from '../core/displayDate'
import {nearbyEntries,type CalendarDate} from '../core/nearby'
import {useResource} from '../workspace'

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

function compactDate(item:EntrySummary,anchor:EntrySummary){
  // Both entries are exact here. Keep annotations on the heading, not in the short date.
  const iso=item.entry_date!.slice(0,10)
  return (iso.slice(0,4)===anchor.entry_date?.slice(0,4)?iso.slice(5):iso).replaceAll('-',' · ')
}

export function NearbyPaper({api,entry,precision,paper,change,read,lookup,close}:{
  api:DataAdapter;entry:EntrySummary;precision:CalendarDate['precision'];paper:Exploration
  change:(next:Exploration)=>void;read:(id:string)=>void;lookup:()=>void;close:()=>void
}){
  const list=useRef<HTMLDivElement>(null)
  const catalog=useResource(()=>api.entries(),[entry.entry_id])
  const groups=useMemo(()=>nearbyEntries(entry,catalog.value??[],paper.radius),[entry,catalog.value,paper.radius])
  const ready=!catalog.pending && !catalog.error
  useLayoutEffect(()=>{
    const el=list.current
    if(!ready || !el)return
    el.scrollTop=paper.scroll
    if(paper.focus){
      const target=Array.from(el.querySelectorAll('button')).find(b=>b.dataset.entry===paper.focus)
      target?.focus({preventScroll:true})
    }
  },[ready,paper])
  function choose(radius:Exploration['radius']){
    if(radius!==paper.radius)change({radius,scroll:0})
  }
  return <>
    <header className="nearby-heading">
      <div>
        <div className="nearby-anchor">{displayEntryDate(entry.entry_date,entry.date_precision)}</div>
        <h2>{headings[precision]}</h2>
      </div>
      {precision==='exact' && <div className="theme-options nearby-range" role="group" aria-label="时间范围">
        {([7,30] as const).map(radius=><button key={radius} aria-pressed={paper.radius===radius}
          onClick={()=>choose(radius)}>前后 {radius} 天</button>)}
      </div>}
      <button className="nearby-close" aria-label="关闭时间探索" onClick={close}>×</button>
    </header>
    <div className="nearby-list" ref={list} tabIndex={0} aria-busy={catalog.pending}>
      {catalog.pending?<p role="status">正在查阅日记…</p>:catalog.error??(groups.length?
        groups.map(group=><section key={group.precision}>
          {precision!=='exact' && <h3>{precisionNames[group.precision]}</h3>}
          {group.rows.map(({entry:item,deltaDays})=>
            <button className="nearby-row" key={item.entry_id} data-entry={item.entry_id}
              onClick={()=>{
                change({...paper,scroll:list.current!.scrollTop,focus:item.entry_id})
                read(item.entry_id)
              }}>
              <span className="nearby-when">
                {deltaDays!==undefined && <span className="nearby-distance">{distance(deltaDays)}</span>}
                <span className="nearby-date">{deltaDays===undefined
                  ?displayEntryDate(item.entry_date,item.date_precision):compactDate(item,entry)}</span>
              </span>
              <span className={'nearby-title'+(storedEntryTitle(item.title_raw)?'':' untitled')}>{displayEntryTitle(item.title_raw)}</span>
            </button>)}
        </section>):<div className="nearby-empty">
          <p role="status">{precision==='exact' && paper.radius===30
            ?'前后 30 天内，没有找到其他注明具体日期的记录。':empty[precision]}</p>
        </div>)}
    </div>
    <footer><button onClick={lookup}>转到查阅</button></footer>
  </>
}
