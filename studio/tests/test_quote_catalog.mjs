// 虚构测试资料. Run in each CI timezone.
import assert from 'node:assert/strict'
import {quoteDateUtc8, quoteInstantKey, quoteGroups} from '../frontend/src/core/quoteCatalog.ts'

for (const bad of [null,undefined,'','2030-01-02','2026-12-30T16:30:00','0000-01-01T00:00:00Z',
  '2026-02-30T00:00:00Z','2026-02-28T00:00:00+24:00','9999-12-31T16:00:00Z']) {
  assert.equal(quoteDateUtc8(bad),null)
  assert.equal(quoteInstantKey(bad),null)
}
for(const [stamp,date] of [['2026-12-30T16:30:00Z','2026-12-31'],['2026-12-30T15:59:59Z','2026-12-30'],
  ['0001-01-01T00:00:00+08:00','0001-01-01']])assert.equal(quoteDateUtc8(stamp),date)
const early='2026-12-30T00:00:00.123001Z',late='2026-12-30T00:00:00.123999Z'
assert.equal(quoteInstantKey(early),quoteInstantKey('2026-12-30T08:00:00.123001+08:00'))
assert.ok(quoteInstantKey(late)>quoteInstantKey(early))
assert.ok(quoteInstantKey('2026-12-30T00:00:00.123001002Z')>quoteInstantKey('2026-12-30T00:00:00.123001001Z'))
const row=(quoteId,paraSeq,extra={})=>Object.freeze({kind:'quote',quoteId,paraSeq,entryId:'A',entryDate:'2036-09-23',
  datePrecision:'exact',charStart:2,charEnd:6,createdAt:early,...extra})
const input=Object.freeze([row('eight',8,{createdAt:late}),row('long',5,{charEnd:12}),row('two',2),
  row('short',5,{entryDate:'2036-09-23（说明）'}),row('missing',null),row('month',1,{entryDate:'2036-09',datePrecision:'month'}),
  row('year',1,{entryDate:'2036',datePrecision:'year'}),row('unknown',1,{entryDate:'2088-11-12',datePrecision:'unknown'}),
  row('other',1,{entryId:'a',createdAt:null}),{kind:'photo',photoId:'P'}])
const ids=(items,mode)=>quoteGroups(items,mode).flatMap(g=>g.rows.map(q=>q.quoteId))
for(const data of [input,input.toReversed()]){
  assert.deepEqual(ids(data,'entry_date'),['other','two','short','long','eight','missing','month','year','unknown'])
  assert.deepEqual(ids(data,'quoted_at'),['eight','two','short','long','missing','month','year','unknown','other'])
}
console.log('Quote calendar, exact instant and deterministic original order PASS',process.env.TZ)
