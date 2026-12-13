import assert from 'node:assert/strict'
import {
  anchorEncounter,clueKey,drawClue,emptyEncounter,encounterPool,findClue,photoKey,stepEncounter,syncEncounter,
} from '../frontend/src/core/encounter.ts'
import {displayPhotoDate,displayEntryDate,displayEntryTitle,storedEntryTitle} from '../frontend/src/core/displayDate.ts'

function seeded(seed){
  return ()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed/2**32}
}
const quote=(id,entryId,weightOverride=1)=>({kind:'quote',quoteId:id,entryId,weightOverride})
const photo=(photoId,setId)=>({kind:'photo',photoId,setId})
const current=state=>state.trail[state.cursor]
const blank=emptyEncounter()
const quotes=Array.from({length:9},(_,i)=>quote('A'+i,'A'))
const groupPool=encounterPool([...quotes,quote('B','B')])
let rng=seeded(55),count=0
for(let i=0;i<10000;i++)if(groupPool.byKey.get(drawClue(groupPool,blank,rng).key).entryId==='A')count++
assert.ok(count>=7350&&count<=7650,count)
const weightedPool=encounterPool([quote('1','A',3),quote('2','A')])
let weighted=0
for(let i=0;i<10000;i++)if(drawClue(weightedPool,blank,rng).key==='q:1')weighted++
assert.ok(weighted>=7350&&weighted<=7650,weighted)

const largeSet=Array.from({length:45},(_,i)=>photo('P'+i,'S'))
const singles=Array.from({length:5},(_,i)=>photo('S'+i))
const mixture=encounterPool([...quotes.slice(0,4),quote('B','B'),...largeSet,...singles])
const imagePool=encounterPool([...largeSet,...singles])
let groupHit=0,freshPhotos=0
for(let i=0;i<10000;i++){
  if(drawClue(imagePool,blank,rng).key.endsWith(':S'))groupHit++
  if(mixture.byKey.get(drawClue(mixture,blank,rng).key).kind==='photo')freshPhotos++
}
assert.ok(groupHit>3160&&groupHit<3510,groupHit) // 2.5 / (2.5 + 5)
assert.ok(freshPhotos>2850&&freshPhotos<3150,freshPhotos)
let state=blank, streak=0, photoCount=0, lastQuote, lastPhotoUnit
for(let i=0;i<10000;i++){
  const previous=current(state)
  state=stepEncounter(mixture,state,1,rng)
  const item=mixture.byKey.get(current(state))
  assert.notEqual(current(state),previous)
  if(item.kind==='photo'){
    photoCount++
    assert.ok(++streak<=2)
    const unit=item.setId??item.photoId
    assert.notEqual(unit,lastPhotoUnit)
    lastPhotoUnit=unit
  }else{
    streak=0
    assert.notEqual(item.entryId,lastQuote)
    lastQuote=item.entryId
  }
}
assert.ok(photoCount>2600&&photoCount<2990,photoCount) // 70/30 before the two-photo guard.
assert.equal(state.trail.length,200)
assert.equal(state.cursor,199)

const singleEntry=encounterPool(quotes.slice(0,5))
state=blank
for(let i=0;i<5;i++)state=stepEncounter(singleEntry,state,1,rng)
assert.equal(new Set(state.trail).size,5)
const next=stepEncounter(singleEntry,state,1,rng)
assert.notEqual(current(next),current(state))
assert.equal(next.seen.size,1)
assert.equal(stepEncounter(encounterPool([quotes[0]]),blank,1,rng).cursor,0)

state=syncEncounter(singleEntry,blank,undefined,new Set(['q:A0']),()=>0)
assert.notEqual(current(state),'q:A0')
assert.equal(state.cursor,0)
assert.equal(stepEncounter(singleEntry,state,-1,rng),state)
const first=state, second=stepEncounter(singleEntry,first,1,rng)
assert.notEqual(current(second),current(first))
const back=stepEncounter(singleEntry,second,-1,rng)
assert.equal(current(back),current(first))
const replay=stepEncounter(singleEntry,back,1,()=>{throw Error('replay must not draw')})
assert.equal(current(replay),current(second))
assert.equal(replay.trail,second.trail)
const third=stepEncounter(singleEntry,replay,1,rng)
assert.equal(third.trail.length,3)
const smaller=encounterPool([...singleEntry.byKey.values()].filter(item=>clueKey(item)!==current(third)))
const reconciled=syncEncounter(smaller,third)
assert.equal(current(reconciled),current(second))
assert.equal(reconciled.cursor,1)
assert.equal(reconciled.seen.has(current(third)),false)
assert.deepEqual(syncEncounter(encounterPool([]),third),blank)
const twoPlacements=[photo('P','X'),photo('P','Y')]
const placements=encounterPool(twoPlacements)
assert.equal(findClue(twoPlacements,'P'),twoPlacements[0])
const anchored=anchorEncounter(placements,blank,photoKey('P','Y'))
assert.equal(current(anchored),'p:P:Y')
assert.equal(syncEncounter(placements,anchored,'p:P:X').cursor,1)
const collapsed=syncEncounter(encounterPool([twoPlacements[1]]),{trail:['p:P:Y','p:P:X','p:P:Y'],cursor:1,seen:new Set()})
assert.deepEqual(collapsed.trail,['p:P:Y'])
assert.equal(collapsed.cursor,0)

for(const raw of ['未知','未注明','日期未详','unknown','2026-02-31','2026-13'])assert.equal(displayPhotoDate(raw),'')
assert.equal(displayPhotoDate('2026-06-02'),'2026 · 06 · 02')
assert.equal(displayPhotoDate('2026-05'),'2026 · 05')
assert.equal(displayPhotoDate('2026'),'2026')
assert.equal(displayEntryDate('2031','year'),'2031')
assert.equal(displayEntryDate('2031-02','month'),'2031 · 02')
assert.equal(displayEntryDate('','unknown','日期未详'),'日期未详')
assert.equal(storedEntryTitle('  '),'')
assert.equal(storedEntryTitle('无题'),'无题')
assert.equal(displayEntryTitle(''),'无题')
console.log(JSON.stringify({independentDraws:10000,entryA:count,weightedQuote:weighted,freshPhotos,statefulPhotos:photoCount,largeSet:groupHit,trail:'PASS',dates:'PASS'}))
