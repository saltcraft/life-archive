import {parseBlocks} from './notionImport'
import type {State} from '../api/localDemoAdapter'
import {downloadFile,type ArchiveKind} from '../api/adapter'
import type {Block} from '../types/archive'
import {storeZip} from './zip'

function quoteDate(value?:string){
  if(typeof value!=='string'||!/^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-]\d\d:[0-5]\d)$/.test(value))return ''
  // Date.parse normalizes impossible dates such as February 30. Reject them.
  const day=value.slice(0,10),midnight=new Date(day+'T00:00:00Z')
  const instant=Date.parse(value)
  if(day.startsWith('0000')||!Number.isFinite(instant)||midnight.toISOString().slice(0,10)!==day)return ''
  const local=new Date(instant+8*3600000)
  return local.getUTCFullYear()>=1 && local.getUTCFullYear()<=9999?' · 摘于 '+local.toISOString().slice(0,10):''
}

const sha256Constants = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
])
const rotateRight = (word: number, bits: number) => (word >>> bits) | (word << (32 - bits))

export async function sha256Hex(bytes: ArrayBuffer | Uint8Array): Promise<string> {
  const subtle = globalThis.crypto?.subtle
  if (subtle) {
    const input = bytes instanceof ArrayBuffer ? bytes :
      bytes.buffer instanceof ArrayBuffer ? new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength) : new Uint8Array(bytes)
    const digest = await subtle.digest('SHA-256', input)
    return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('')
  }

  return sha256Sync(bytes)
}

// Synchronous fallback also keeps portable lock checks and writes in one turn.
export function sha256Sync(bytes:ArrayBuffer | Uint8Array) {
  const input = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)
  const state = new Uint32Array([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
    0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19])
  const words = new Uint32Array(64)
  function compress(view: DataView) {
    for (let i = 0; i < 16; i++) words[i] = view.getUint32(i * 4)
    for (let i = 16; i < 64; i++) {
      const x = words[i - 15], y = words[i - 2]
      const sigma0 = rotateRight(x, 7) ^ rotateRight(x, 18) ^ (x >>> 3)
      const sigma1 = rotateRight(y, 17) ^ rotateRight(y, 19) ^ (y >>> 10)
      words[i] = words[i - 16] + sigma0 + words[i - 7] + sigma1
    }
    let [a, b, c, d, e, f, g, h] = state
    for (let i = 0; i < 64; i++) {
      const sum1 = rotateRight(e, 6) ^ rotateRight(e, 11) ^ rotateRight(e, 25)
      const choice = (e & f) ^ (~e & g)
      const temp1 = h + sum1 + choice + sha256Constants[i] + words[i]
      const sum0 = rotateRight(a, 2) ^ rotateRight(a, 13) ^ rotateRight(a, 22)
      const majority = (a & b) ^ (a & c) ^ (b & c)
      h = g
      g = f
      f = e
      e = (d + temp1) >>> 0
      d = c
      c = b
      b = a
      a = (temp1 + sum0 + majority) >>> 0
    }
    const result = [a, b, c, d, e, f, g, h]
    for (let i = 0; i < state.length; i++) state[i] += result[i]
  }

  // Read full blocks in place and allocate only the one or two padding blocks.
  const remainder = input.length % 64
  const tailStart = input.length - remainder
  for (let offset = 0; offset < tailStart; offset += 64) {
    compress(new DataView(input.buffer, input.byteOffset + offset, 64))
  }
  const tail = new Uint8Array(remainder < 56 ? 64 : 128)
  tail.set(input.subarray(tailStart))
  tail[remainder] = 0x80
  const length = new DataView(tail.buffer)
  length.setUint32(tail.length - 8, Math.floor(input.length / 0x20000000))
  length.setUint32(tail.length - 4, input.length * 8)
  for (let offset = 0; offset < tail.length; offset += 64) compress(new DataView(tail.buffer, offset, 64))
  return Array.from(state, word => word.toString(16).padStart(8, '0')).join('')
}

const safe=(s:string)=>Array.from(s.replace(/[<>:"/\\|?*\x00-\x1f\x7f]/gu,'_')).slice(0,64).join('').replace(/[ .]+$/u,'')||'_'
const urlPart=(v:string)=>encodeURIComponent(v).replace(/[()]/g,c=>'%'+c.charCodeAt(0).toString(16))
const front=(fields:Record<string,unknown>)=>'---\n'+Object.entries(fields).map(([k,v])=>k+': '+JSON.stringify(v??null).replace(/[\u007f-\u009f\u2028\u2029\ufeff]/gu,c=>'\\u'+c.charCodeAt(0).toString(16).padStart(4,'0'))).join('\n')+'\n---\n\n'
function blockText(b:Block):string{
  return b.runs?.map(([kind,value])=>kind==='break'?'\n':kind==='tab'?'\t':value).join('')??b.text??''
}
export function markdown(b:Block){
  const text=b.runs?.map(([k,v])=>k==='bold'?'**'+v+'**':k==='break'?'\n':k==='tab'?'\t':v).join('')??blockText(b)
  if(b.type==='table'){
    const rows=b.rows??b.cells?.map(row=>row.map(cell=>cell.map(blockText).join('<br>')))??[]
    const lines=rows.map(row=>'| '+row.map(cell=>cell.replaceAll('|','\\|').replaceAll('\n','<br>')).join(' | ')+' |')
    if(rows.length)lines.splice(1,0,'| '+rows[0].map(()=>'---').join(' | ')+' |')
    return lines.join('\n')
  }
  if(b.type==='user_followup')return '> 本人追问 '+(b.followup_id??'')+'\n> '+text.replaceAll('\n','\n> ')
  if(b.type==='bullet')return '- '+text
  if(b.type==='gap_notice')return '> [!NOTE]\n> '+text.replaceAll('\n','\n> ')
  if(b.type==='quote')return '> '+text.replaceAll('\n','\n> ')
  if(b.type==='heading')return (b.level===3?'### ':'## ')+text
  return b.type==='rule'?(text?text+'\n\n':'')+'---':text
}
export async function exportReadable(s:State){
  const stamp=new Date().toISOString(),day=stamp.slice(0,10).replaceAll('-','')
  const prefix='LifeArchive_Readable_'+day+'/',files=new Map<string,string|Uint8Array>()
  const put=(name:string,data:string|Uint8Array)=>files.set(prefix+name,data)
  const active=(kind:ArchiveKind,id:string)=>!s.bin.some(b=>b.kind===kind && b.id===id)
  const entries=s.entries.filter(e=>active('entry',e.entry_id)).sort((a,b)=>
    Number(!a.entry_date)-Number(!b.entry_date)||a.entry_date.localeCompare(b.entry_date)||a.entry_id.localeCompare(b.entry_id))
  const photos=s.photos.filter(p=>active('photo',p.photo_id))
  const photoDates=new Map<string,{taken_date_raw:string|null;date_precision:string}>()
  const pp=new Map<string,string>(),rp=new Map<string,string>()
  const counts={entries:entries.length,photos:photos.length,responses:0,quotes:0}
  for(const p of photos){
    if(!/^(data:image\/|blob:)/.test(p.url))throw Error('无效的本地照片')
    const blob=await (await fetch(p.url)).blob()
    const ext:Record<string,string>={'image/svg+xml':'svg','image/png':'png','image/jpeg':'jpg','image/webp':'webp'}
    const suffix=ext[blob.type.split(';')[0]]
    if(!suffix)throw Error('照片格式未知')
    const path='photos/'+safe(p.taken_date_raw||'undated')+'_'+safe(p.photo_id)+'.'+suffix
    const bytes=await blob.arrayBuffer()
    const expected=s.sources?.find(src=>src.source_id===p.orig_source_id)?.sha256
    if(expected && await sha256Hex(bytes)!==expected)throw Error('原图校验失败')
    photoDates.set(p.photo_id,{taken_date_raw:p.taken_date_raw,date_precision:p.date_precision})
    pp.set(p.photo_id,path);put(path,new Uint8Array(bytes))
  }
  const index=['# 照片'],grouped=new Set<string>()
  const photoLink=(id:string)=>'['+id+']('+urlPart(pp.get(id)!.slice(7))+')'
  for(const set of s.photo_sets.filter(a=>active('photo_set',a.set_id))){
    index.push('## '+(set.title_raw||set.set_id),set.date_hint||'',set.set_note_raw||'')
    for(const m of s.photo_set_items.filter(i=>i.set_id===set.set_id && pp.has(i.photo_id)).sort((a,b)=>a.item_order-b.item_order)){
      grouped.add(m.photo_id);index.push('- '+photoLink(m.photo_id))
    }
  }
  index.push('## 独立散照')
  for(const p of photos.filter(p=>!grouped.has(p.photo_id)))index.push('- '+photoLink(p.photo_id)+' · '+(p.taken_date_raw||'日期未详')+' · '+p.date_precision+' · '+(p.caption_raw||''))
  put('photos/index.md',index.join('\n\n'))
  for(const r of s.ai_responses){
    const original=s.entry_ai_links.filter(l=>l.response_id===r.response_id)
    const links=original.filter(l=>!l.entry_id || entries.some(e=>e.entry_id===l.entry_id))
    if(original.length && !links.length)continue
    const path='ai_responses/'+safe(r.response_id)+'_'+safe(r.title_raw||'无题')+'.md'
    rp.set(r.response_id,path);counts.responses++
    const body=r.blocks.map(markdown).join('\n\n')
    const original_blocks=JSON.stringify(parseBlocks(body.split('\n')))===JSON.stringify(r.blocks)?undefined:r.blocks
    put(path,front({...original_blocks && {original_blocks},response_id:r.response_id,title_raw:r.title_raw,response_date:r.response_date,
      links:links.map(({entry_id,link_status,note})=>({entry_id,link_status,note}))})+'# '+(r.title_raw||'无题')+'\n\n'+body)
  }
  const quotes=['# 已确认摘句']
  for(const e of entries){
    const id=e.entry_id,path='entries/'+safe(e.entry_date||'undated')+'_'+safe(id)+'_'+safe(e.title_raw||'无题')+'.md'
    const links=s.entry_photo_links.filter(l=>l.entry_id===id && l.confirmed_by_user && pp.has(l.photo_id))
    const images=(where:string,anchor?:string)=>links.filter(l=>l.placement===where && (l.anchor_para_id??undefined)===anchor).map(l=>'../'+pp.get(l.photo_id))
    const responses=s.entry_ai_links.filter(l=>l.entry_id===id && l.response_id && rp.has(l.response_id)).map(l=>({response_id:l.response_id,path:'../'+rp.get(l.response_id!)}))
    const body_image_lines:[number,string][]=[]
    const photo_dates=Object.fromEntries(links.map(l=>['../'+pp.get(l.photo_id),photoDates.get(l.photo_id)]))
    const header={entry_id:id,...(links.length?{photo_dates}:{}),body_image_lines,ai_status:s.entry_ai_links.filter(l=>l.entry_id===id&&!l.response_id).map(l=>({status:l.link_status,note:l.note})),title_raw:e.title_raw,entry_date:e.entry_date,date_precision:e.date_precision??'exact',created_at:e.created_at,
      written_time_raw:e.written_time_raw,backfill_note:e.backfill_note,source_kind:s.sources?.find(r=>r.source_id===e.source_id)?.kind??'manual_entry',responses,photos:images('entry_level')}
    const img=(p:string)=>'![]('+p.split('/').map(urlPart).join('/')+')'
    const body:string[]=[]
    for(const p of s.paragraphs.filter(p=>p.entry_id===id).sort((a,b)=>a.seq_no-b.seq_no)){
      body.push(p.text_raw)
      for(const marker of images('after_paragraph',p.para_id).map(img)){
        body_image_lines.push([body.length,marker]);body.push(marker)
      }
      for(const q of s.quotes.filter(q=>q.para_id===p.para_id && q.status==='user_confirmed').sort((a,b)=>a.char_start-b.char_start||a.quote_id.localeCompare(b.quote_id))){
        quotes.push((e.entry_date||'日期未详')+' · ['+id+'](entries/'+urlPart(path.slice(8))+') · 第 '+p.seq_no+' 段'+quoteDate(q.created_at)+'\n\n'+q.quote_text);counts.quotes++
      }
    }
    put(path,front(header)+[...images('hero_before_text').map(img),'# '+(e.title_raw||'无题')].join('\n\n')+'\n\n'+body.join('\n'))
  }
  if(!entries.length)put('entries/','')
  if(!rp.size)put('ai_responses/','')
  put('quotes.md',quotes.join('\n\n'))
  put('README.md','# Life Archive 十年可读包\n\n'+stamp+' · fixture · 虚构测试资料\n\n解压后用文本编辑器或 Markdown 阅读器打开日记。原图在 photos，历史回应单独存放。\n\n日记 '+counts.entries+'，摘句 '+counts.quotes+'，照片 '+counts.photos+'，历史回应 '+counts.responses+'。暂存箱排除 '+s.bin.length+' 项。')
  const zip=storeZip(files),url=URL.createObjectURL(zip)
  const filename='LifeArchive-Readable-fixture-'+day+'-'+stamp.slice(11,19).replaceAll(':','')+'.zip'
  try{
    const sha256=await sha256Hex(await zip.arrayBuffer())
    downloadFile(url,filename)
    return {filename,size:zip.size,sha256,counts}
  }finally{setTimeout(()=>URL.revokeObjectURL(url),60000)}
}
