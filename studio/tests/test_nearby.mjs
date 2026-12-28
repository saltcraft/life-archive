// 虚构测试资料. Run with Node 24 from the repository root.
import assert from 'node:assert/strict'
import {nearbyEntries, parseEntryDate} from '../frontend/src/core/nearby.ts'

function row(entry_id,entry_date,date_precision='exact'){
  return {entry_id,entry_date,date_precision,created_at:'2026-09-23',written_time_raw:'2026-09-23'}
}
const anchor=row('A','2026-09-23（说明）')
const ids=groups=>groups.map(g=>[g.precision,...g.rows.map(r=>r.entry.entry_id)])
for(const radius of [7,30]){
  assert.deepEqual(nearbyEntries(row('F001','2026-06-02'),[row('F002','2026-07-26')],radius),[])
}
const dates=[
  [-31,'2026-08-23'],[-30,'2026-08-24'],[-8,'2026-09-15'],[-7,'2026-09-16'],
  [0,'2026-09-23'],[7,'2026-09-30'],[8,'2026-10-01'],[30,'2026-10-23'],[31,'2026-10-24']
]
for(const [delta,date] of dates){
  for(const radius of [7,30]){
    const result=nearbyEntries(anchor,[anchor,row('B',date)],radius)
    assert.deepEqual(result.flatMap(g=>g.rows.map(r=>r.deltaDays)),Math.abs(delta)<=radius?[delta]:[])
  }
}
for(const [a,b,d] of [
  ['0001-01-01','0001-01-02',1],['0004-02-28','0004-03-01',2],['0099-12-31','0100-01-01',1],
  ['1899-12-29','1900-01-03',5],['1900-02-28','1900-03-01',1],['2000-02-29','2000-03-01',1],
  ['2024-02-28','2024-02-29',1],['2026-12-29','2027-01-03',5],['9999-12-30','9999-12-31',1]
]){
  for(const [from,to,days] of [[a,b,d],[b,a,-d]])
    assert.equal(nearbyEntries(row('A',from),[row('B',to)])[0].rows[0].deltaDays,days)
}
const invalid=[
  ...['0000-01-01','1900-02-29','2026-02-29','2026-04-31','2026-00-23','2026-13-23','2026-09-00',
    '2026-9-23','2026-09','2026','2026-09-23（未闭','2026-09-23T00:00:00Z',' 2026-09-23',''].map(d=>row('X',d)),
  row('X','2026-09-23','month'),row('X','2026-09','year'),row('X','2026','unknown'),
  row('X','2026-00','month'),row('X','2026-13','month'),row('X','0000','year'),row('X','','unknown')
]
for(const item of invalid){
  assert.equal(parseEntryDate(item),undefined,item.entry_date)
  assert.deepEqual(nearbyEntries(item,[anchor]),[])
}
const month=row('M','2026-09','month'),year=row('Y','2026','year')
const entries=[...invalid,row('Z','2026-09-23'),anchor,row('D','2026-01-01'),month,row('N','2026-09','month'),
  row('L','2026-10','month'),year,row('R','2026','year'),row('Q','2025-09-23')]
for(const input of [entries,entries.toReversed()]){
  assert.deepEqual(ids(nearbyEntries(month,input)),[['exact','A','Z'],['month','N']])
  assert.deepEqual(ids(nearbyEntries(year,input)),[['exact','D','A','Z'],['month','M','N','L'],['year','R']])
  assert.deepEqual(ids(nearbyEntries(anchor,input)),[['exact','Z']])
}
console.log('B2-02a/03/04/05 calendar, deterministic order, precision and bounds PASS')
