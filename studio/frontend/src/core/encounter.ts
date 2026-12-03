import type {DiscoveryItem} from '../entrances/types'

export function clueKey(item:DiscoveryItem):string {
  return item.kind==='quote'?'q:'+item.quoteId:photoKey(item.photoId,item.setId)
}

export function photoKey(id:string,setId?:string|null):string {
  return 'p:'+id+':'+(setId??'')
}

export function findClue(items:readonly DiscoveryItem[],id:string) {
  return items.find(item=>item.kind==='quote'?item.quoteId===id:item.photoId===id)
}

type RNG=()=>number
export function randomEncounter():number {
  try {return globalThis.crypto.getRandomValues(new Uint32Array(1))[0]/0x100000000}
  catch {return Math.random()}
}

type Group={id:string;keys:string[];weight:number}
type Kind=DiscoveryItem['kind']
function groupId(item:DiscoveryItem) {
  return item.kind==='quote'?item.entryId:item.setId==null?clueKey(item):'set:'+item.setId
}

export function encounterPool(items:readonly DiscoveryItem[]) {
  const byKey=new Map<string,DiscoveryItem>()
  const grouped:Record<Kind,Map<string,Group>>={quote:new Map(),photo:new Map()}
  for(const item of items){
    const key=clueKey(item)
    if(byKey.has(key))continue
    byKey.set(key,item)
    const groups=grouped[item.kind],id=groupId(item)
    let group=groups.get(id)
    if(!group){group={id,keys:[],weight:1};groups.set(id,group)}
    group.keys.push(key)
    group.weight=Math.min(Math.sqrt(group.keys.length),item.kind==='quote'?Infinity:2.5)
  }
  return {byKey,quote:[...grouped.quote.values()],photo:[...grouped.photo.values()]}
}
type Pool=ReturnType<typeof encounterPool>

export type Encounter={trail:readonly string[];cursor:number;seen:ReadonlySet<string>}
export function emptyEncounter():Encounter {return {trail:[],cursor:-1,seen:new Set()}}

function weighted<T>(items:readonly T[],weight:(item:T)=>number,rng:RNG):T {
  let ticket=rng()*items.reduce((sum,item)=>sum+weight(item),0)
  for(const item of items){
    ticket-=weight(item)
    if(ticket<0)return item
  }
  return items[items.length-1]
}

export function drawClue(pool:Pool,state:Encounter,rng:RNG=randomEncounter,avoidKeys:ReadonlySet<string>=new Set()) {
  if(!pool.byKey.size)return undefined
  const history=state.trail.slice(0,state.cursor+1)
  const current=history.at(-1)
  const allowed=(key:string)=>pool.byKey.size===1 || key!==current
  const avoidable=[...pool.byKey.keys()].some(key=>allowed(key)&&!avoidKeys.has(key))
  const eligible=(key:string)=>allowed(key)&&(!avoidable||!avoidKeys.has(key))
  const quotes=pool.quote.filter(group=>group.keys.some(eligible))
  const photos=pool.photo.filter(group=>group.keys.some(eligible))
  const forceQuote=history.length>=2 && history.slice(-2).every(key=>pool.byKey.get(key)?.kind==='photo')
  const groups=quotes.length && (!photos.length || forceQuote || rng()<.7)?quotes:photos
  const kind=groups===quotes?'quote':'photo'
  const last=[...history].reverse().map(key=>pool.byKey.get(key)).find(item=>item?.kind===kind)
  const otherGroups=last?groups.filter(group=>group.id!==groupId(last)):[]
  const candidates=otherGroups.length?otherGroups:groups
  const recent=new Set(history.slice(Math.max(0,history.length-Math.min(4,pool.byKey.size-1))))
  const cooled=candidates.filter(group=>group.keys.some(key=>eligible(key)&&!recent.has(key)))
  const group=weighted(cooled.length?cooled:candidates,g=>g.weight,rng)
  const seen=new Set(state.seen)
  if(group.keys.every(key=>seen.has(key)))for(const key of group.keys)seen.delete(key)
  const available=group.keys.filter(eligible)
  const unseen=available.filter(key=>!seen.has(key))
  const bag=unseen.length?unseen:available
  const cooledBag=bag.filter(key=>!recent.has(key))
  const key=weighted(cooledBag.length?cooledBag:bag,key=>{
    const item=pool.byKey.get(key)!
    const weight=item.kind==='quote'?item.weightOverride??1:1
    return Number.isFinite(weight)&&weight>0?weight:1
  },rng)
  seen.add(key)
  return {key,seen}
}

function limitTrail(trail:readonly string[],cursor:number,seen:ReadonlySet<string>):Encounter {
  const extra=Math.max(0,trail.length-200)
  const start=Math.min(extra,cursor)
  return {trail:trail.slice(start,start+200),cursor:cursor-start,seen}
}

export function stepEncounter(pool:Pool,state:Encounter,direction:-1|1,rng:RNG=randomEncounter):Encounter {
  if(direction===-1)return state.cursor>0?{...state,cursor:state.cursor-1}:state
  if(state.cursor<state.trail.length-1)return {...state,cursor:state.cursor+1}
  if(pool.byKey.size<=1 && state.cursor>=0)return state
  const draw=drawClue(pool,state,rng)
  return draw?limitTrail([...state.trail,draw.key],state.trail.length,draw.seen):state
}

export function anchorEncounter(pool:Pool,state:Encounter,key:string):Encounter {
  if(!pool.byKey.has(key)||state.trail[state.cursor]===key)return state
  const cursor=state.cursor+1
  const seen=new Set(state.seen).add(key)
  const trail=state.trail[cursor]===key?state.trail:[...state.trail.slice(0,cursor),key,...state.trail.slice(cursor)]
  return limitTrail(trail,cursor,seen)
}

export function syncEncounter(pool:Pool,state:Encounter,target?:string,avoidKeys?:ReadonlySet<string>,rng:RNG=randomEncounter):Encounter {
  const trail:string[]=[]
  let cursor=-1
  for(const [index,key] of state.trail.entries()){
    if(!pool.byKey.has(key))continue
    if(trail.at(-1)!==key)trail.push(key)
    if(index<=state.cursor)cursor=trail.length-1
  }
  const seen=new Set([...state.seen].filter(key=>pool.byKey.has(key)))
  const current={trail,cursor:Math.max(cursor,trail.length?0:-1),seen}
  if(target && pool.byKey.has(target))return anchorEncounter(pool,current,target)
  if(trail.length)return current
  const draw=drawClue(pool,current,rng,avoidKeys)
  return draw?{trail:[draw.key],cursor:0,seen:draw.seen}:current
}
