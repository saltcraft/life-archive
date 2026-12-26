import * as notion from './notionImport'
import type {Block,Reply} from '../types/archive'
import {newId} from './newId'
import type {DatePrecision} from './displayDate'
import {markdown,sha256Hex,sha256Sync} from './exportReadable'

export type Choice={id:string;title_raw:string;entry_date:string;date_precision:DatePrecision;backfill_note:string}
export type Item=Choice & Material & {stripped_properties:string[];path:string;paragraph_count:number;photo_count:number;excerpt:string;warnings:string[];duplicate_of:string|null;duplicate_reason:"body"|"title_date"|null;selected_default:boolean}
export type ReplyChoice={id:string;response_date:string}
export type ReplyItem=ReplyChoice & Material & {path:string;title_raw:string;block_count:number;stripped_properties:string[];selected_default:boolean;duplicate_of:string|null;targets:{id:string;title_raw:string;entry_id:string|null;note?:string}[];orphan_note?:string}
export type Preview={preview_token:string;responses:ReplyItem[];items:Item[];skipped:{path:string;reason:string}[];summary:{entries:number;duplicates:number}}
type Change<T>={id:string}&Partial<T>
type Material={identity:string;match_ids:string[]}
export type Conflict={id:string;target_ids:string[];links:{id:string;target_ids:string[]}[]}
export class BatchError extends Error{
  constructor(readonly status:number,readonly code:string,message:string,readonly conflicts:Conflict[]=[],readonly conflict_token?:string){
    super(message)
  }
}
export type Confirmation={conflict_token?:string;preview_token:string;idempotency_key:string;items:Change<Choice>[];responses?:Change<ReplyChoice>[]}
export type Result={response_ids:string[];imported_responses:number;entry_ids:string[];photo_ids:string[];imported_entries:number;imported_photos:number}
type Picture={url:string;width:number;height:number;has_inner_margin:number}
type Anchor={image:Picture;placement:string;seq:number;taken_date_raw:string|null;date_precision:DatePrecision}
type Document={entryKey?:string;status?:string;note?:string;paragraphs:string[];images:Anchor[];written_time_raw?:string}
const limit=96*1024**2
const decoder=new TextDecoder('utf-8',{fatal:true})
const datePattern=/(\d{4})(?:[-/.年](\d{1,2})(?:[-/.月](\d{1,2})日?|月)?|年)?/
const months='January February March April May June July August September October November December'.toLowerCase().split(' ')
const picture=notion.picture
// In-memory keys follow Python split()/strip(), including U+0085 and excluding BOM.
export const bodyKey=(lines:string[])=>(lines.join(' ').match(/[^\p{White_Space}\u001c-\u001f]+/gu)??[]).join(' ')
export const titleKey=(title:string)=>title.replace(/^[\p{White_Space}\u001c-\u001f]+|[\p{White_Space}\u001c-\u001f]+$/gu,'')
function check(ok:unknown,message='批次文件无效或超出限额'):asserts ok{if(!ok)throw Error(message)}
function safe(path:string){check(!/[\\:\x00-\x1f]/.test(path) && path.split('/').every(s=>s && s!=='.' && s!=='..'));return path}
function directory(path:string){return path.slice(0,path.lastIndexOf('/')+1)}
async function expand(files:File[]){
  check(files.length && files.length<=500,'每批最多 500 个文件')
  check(files.reduce((n,f)=>n+f.size,0)<=64*1024**2,'便携版单批上传上限为 64 MiB')
  const output=new Map<string,Blob>(),chains=new Map<string,string[]>()
  let count=0,total=0
  async function visit(path:string,blob:Blob,chain:string[]){
    safe(path)
    if(!path.toLowerCase().endsWith('.zip')){
      check(!output.has(path));output.set(path,blob);chains.set(path,chain);return
    }
    check(chain.length<=2,'压缩包嵌套过深')
    const bytes=new Uint8Array(await blob.arrayBuffer()),view=new DataView(bytes.buffer)
    const u16=(n:number)=>view.getUint16(n,true),u32=(n:number)=>view.getUint32(n,true)
    let end=bytes.length-22
    while(end>=Math.max(0,bytes.length-65557) && !(u32(end)===0x06054b50 && end+22+u16(end+20)===bytes.length))end--
    check(end>=0 && u32(end)===0x06054b50 && !u32(end+4))
    const members=u16(end+10)
    count+=members;check(count<=500)
    let at=u32(end+16)
    for(let i=0;i<members;i++){
      check(u32(at)===0x02014b50 && !(u16(at+8)&1) && (u32(at+38)>>>28)!==10)
      const method=u16(at+10),compressed=u32(at+20),size=u32(at+24),nameLen=u16(at+28),local=u32(at+42)
      const name=decoder.decode(bytes.subarray(at+46,at+46+nameLen))
      safe(name.replace(/\/$/,''))
      const crc=u32(at+16)
      at+=46+nameLen+u16(at+30)+u16(at+32)
      total+=size;check(total<=limit,'便携版展开上限为 96 MiB')
      if(name.endsWith('/'))continue
      check(u32(local)===0x04034b50 && (method===0||method===8))
      const start=local+30+u16(local+26)+u16(local+28)
      check(start+compressed<=end)
      const data=blob.slice(start,start+compressed)
      const stream=method===8?data.stream().pipeThrough(new DecompressionStream('deflate-raw')):data.stream()
      const reader=stream.getReader(),result=new Uint8Array(size)
      let used=0,checksum=0xffffffff
      for(;;){
        const {done,value}=await reader.read()
        if(done)break
        if(used+value.length>size){await reader.cancel();throw Error('解压体积超限')}
        result.set(value,used);used+=value.length
        for(const byte of value)checksum=(checksum>>>8)^crcTable[(checksum^byte)&255]
      }
      check(used===size && (~checksum>>>0)===crc)
      await visit(directory(path)+name,new Blob([result]),[...chain,name])
    }
  }
  for(const f of files){
    if(!f.name.toLowerCase().endsWith('.zip')){count++;total+=f.size}
    const path=f.webkitRelativePath||f.name
    await visit(path,f,[path])
  }
  check(count<=500 && total<=limit);return {output,chains}
}
import {crcTable} from './zip'

function dateValue(input:unknown){
  const raw=String(input??'').trim(),original=raw.replace(/^@/,'').split(notion.range)[0].trim()
  const start=original.replace(/\s*(?:(?:上午|下午|晚上|早上)?\s*\d{1,2}:\d{2}(?::\d{2})?|(?:星期|周)[一二三四五六日天])(?:\s+(?:星期|周)[一二三四五六日天])?$/,'')
  const english=/^([a-z]+) (\d{1,2}), (\d{4})(?:\s+(.+))?$/i.exec(start)
  const month=english?months.indexOf(english[1].toLowerCase())+1:0
  const text=english&&month?english[3]+'-'+month+'-'+english[2]:start
  const m=new RegExp('^'+datePattern.source+'$').exec(text)
  if(!m)return
  const day=m.slice(1,4).filter(Boolean).map((v,i)=>i?v.padStart(2,'0'):v).join('-')
  const precision:DatePrecision=m[3]?'exact':m[2]?'month':'year'
  const full=day+(m[3]?'':m[2]?'-01':'-01-01')
  const d=new Date(full+'T00:00:00Z')
  if(day.startsWith('0000')||!Number.isFinite(+d)||d.toISOString().slice(0,10)!==full)return
  return {day,precision,time:notion.range.test(raw)||original!==start||english?.[4]?raw:undefined}
}
export function validateChoice(row:Choice){
  check(typeof row.title_raw==='string' && Array.from(row.title_raw).length<=2000 && typeof row.backfill_note==='string')
  const d=dateValue(row.entry_date)
  check(row.date_precision==='unknown'?row.entry_date==='':d?.day===row.entry_date && d?.precision===row.date_precision,'请核对篇目日期')
}
function validDeclaredDate(meta:Record<string,unknown>){
  if(!('entry_date' in meta && 'date_precision' in meta))return false
  const raw=String(meta.entry_date??''),d=dateValue(raw)
  return meta.date_precision==='unknown'?raw==='':!!d && d.day===raw && d.precision===meta.date_precision
}
function csv(text:string){
  const rows:string[][]=[];let row:string[]=[],field='',quoted=false
  for(let i=0;i<text.length;i++){
    const c=text[i]
    if(c==='"' && quoted && text[i+1]==='"'){field+='"';i++}
    else if(c==='"')quoted=!quoted
    else if(!quoted && (c===','||c==='\n')){
      row.push(field);field=''
      if(c==='\n'){rows.push(row);row=[]}
    }else field+=c
  }
  check(!quoted,'CSV 引号不完整')
  if(field||row.length){row.push(field);rows.push(row)}
  return rows
}
function scalar(text:string){
  try{return JSON.parse(text)}catch{/* Ordinary YAML scalar. */}
  const single=/^'((?:[^']|'')*)'(?:\s+#.*)?$/.exec(text)
  if(single)return single[1].replaceAll("''","'")
  const double=/^("(?:[^"\\]|\\.)*")(?:\s+#.*)?$/.exec(text)
  if(double)return JSON.parse(double[1])
  const raw=text.split(/\s+#/,1)[0].trim()
  if(raw==='~')return null
  try{return JSON.parse(raw)}catch{return raw}
}
export function canonical(blocks:unknown){
  // Match db.encoded: preserve every block field and array order, ignoring object key order.
  return JSON.stringify(blocks,(_,value)=>value && typeof value==='object' && !Array.isArray(value)
    ? Object.fromEntries(Object.keys(value).sort().map(key=>[key,value[key]])) : value)
}
export async function prepare(files:File[],seen:Map<string,string>,titles:Map<string,string>,readPhoto:(f:File)=>Promise<Picture>,existing:(Reply & {response_date?:string})[],entryHits:Map<string,string[]>){
  let all:Map<string,Blob>
  let chains:Map<string,string[]>
  const pictures=new Map<string,string[]>()
  try{({output:all,chains}=await expand(files))}catch(error){
    if(error instanceof Error && /^[\u4e00-\u9fff]/.test(error.message))throw error
    throw Error('压缩包格式无效或内容损坏')
  }
  const items:Item[]=[],documents:Document[]=[],skipped:Preview['skipped']=[]
  const docs:{path:string;meta:Record<string,unknown>;props:notion.Props;bodyStart:number;diaryDate?:string;lines:string[];dates:unknown[];title:string}[]=[]
  const responses:ReplyItem[]=[],replyBlocks:Block[][]=[]
  async function decode(path:string,blob:Blob){
    const bytes=await blob.arrayBuffer()
    try{return decoder.decode(bytes).replace(/\r\n?/g,'\n')}
    catch(error){
      if(!(error instanceof TypeError))throw error
      skipped.push({path,reason:'非 UTF-8 编码，已跳过'})
    }
  }
  const uniqueTargets=new Map<string,string>()
  const index=new Map<string,string>(),cache=new Map<string,Picture>()
  async function add(path:string,lines:string[],title:string,dates:unknown[],meta:Record<string,unknown>,images:Anchor[],warnings:string[]){
    if(/\.md$/i.test(path)&&!('entry_id' in meta))while(lines.length&&!lines[lines.length-1].trim())lines.pop()
    if(!lines.some(s=>s.trim())){skipped.push({path,reason:'没有正文'});return}
    const explicit='entry_date' in meta && 'date_precision' in meta
    let d=explicit?dateValue(meta.entry_date):dates.map(dateValue).find(Boolean)
    if(explicit){
      if(!validDeclaredDate(meta)){
        warnings.push('原日期与精度不符，请核对预览日期')
        d=dates.slice(1).map(dateValue).find(Boolean)
      }
    }
    if(!d)warnings.push('未识别日期，已暂标日期未详')
    if(d?.time && notion.range.test(d.time))warnings.push('已采用区间起始日期，原区间保留于时间附注')
    const sig=bodyKey(lines)
    let dup=seen.get(sig)??null
    let reason:Item["duplicate_reason"]=dup?"body":null
    if(d && titleKey(title)){
      const key=JSON.stringify([d.day,titleKey(title)])
      if(!dup && titles.has(key)){
        dup=titles.get(key)!
        reason="title_date"
        warnings.push('同日同题但正文不同，存在歧义，未自动关联旧篇。勾选本篇可关联新篇')
      }
      if(!titles.has(key))titles.set(key,'batch')
    }
    if((entryHits.get(sig)?.length??0)>1)warnings.push('库内多篇正文相同，存在歧义，未自动关联旧篇。勾选本篇可关联新篇')
    else if(reason==='body' && dup && dup!=='batch')uniqueTargets.set(String(items.length),dup)
    if(!seen.has(sig))seen.set(sig,'batch')
    items.push({identity:'',match_ids:entryHits.get(sig)??[],stripped_properties:Object.keys(meta._props??{}),path,id:String(items.length),title_raw:title,entry_date:d?.day??'',date_precision:d?.precision??'unknown',backfill_note:String(meta.backfill_note??''),
      paragraph_count:lines.length,photo_count:images.length,excerpt:lines.join('\n').slice(0,80),warnings,duplicate_of:dup,duplicate_reason:reason,selected_default:!dup})
    const status=Array.isArray(meta.ai_status)?meta.ai_status.find(s=>['confirmed_none','pending_add','unverified','unopened_scope'].includes(s?.status)):undefined
    documents.push({entryKey:String(meta.entry_id??''),status:status?.status,note:status?.note,paragraphs:lines,images,written_time_raw:d?.time??String(meta.written_time_raw??'')})
  }
  for(const [path,file] of all){
    if(!/\.csv$/i.test(path))continue
    const text=await decode(path,file)
    if(text===undefined)continue
    const [header=[],...rows]=csv(text)
    const folder=notion.directoryKey(path.slice(0,-4))
    const col=(names:string[])=>names.map(n=>header.findIndex(h=>h.trim().toLowerCase()===n)).find(i=>i>=0)??-1
    const body=col(['content','body','正文','内容','text']),title=col(['title','name','标题','名称','原题','篇名','日记标题','回应标题'])
    for(const [i,r] of rows.entries()){
      const raw=notion.preferredDate(Object.fromEntries(header.map((h,i)=>[h,r[i]])),dateValue)
      if(body>=0)await add(path+'#'+(i+2),(r[body]??'').split('\n'),r[title]??'',[raw],{},[],[])
      else if(r[title] && raw){
        index.set(folder+'/'+r[title],raw)
        if(!index.has(r[title]))index.set(r[title],raw)
      }
    }
    if(body<0)skipped.push({path,reason:'CSV 元数据索引，无正文列'})
  }
  for(const [path,file] of all){
    if(!/\.(md|txt)$/i.test(path))continue
    if(/(?:^|\/)(?:README\.md|quotes\.md|photos\/index\.md)$/i.test(path)){skipped.push({path,reason:'可读包辅助文件'});continue}
    const text=await decode(path,file)
    if(text===undefined)continue
    let lines=text.split('\n')
    const md=/\.md$/i.test(path),meta:Record<string,unknown>=Object.create(null)
    const end=lines.indexOf('---',1)
    const hasFrontmatter=md && lines[0]==='---' && end>0
    if(hasFrontmatter){
      for(const line of lines.slice(1,end)){const i=line.indexOf(':');if(i>0)meta[line.slice(0,i).trim()]=scalar(line.slice(i+1).trim())}
      lines=lines.slice(end+1);if(lines[0]==='')lines.shift()
    }
    if('entry_id' in meta && 'response_id' in meta){
      skipped.push({path,reason:'日记与历史回应身份冲突，同时声明了 entry_id 和 response_id'})
      continue
    }
    if(!('entry_id' in meta) && lines.at(-1)==='')lines.pop()
    const stem=path.split('/').pop()!.replace(/\.[^.]*$/,'').replace(/ [a-f0-9]{32}$/i,'')
    let bodyStart=0
    let heading,property
    let props:notion.Props={}
    const head=lines.findIndex(s=>s.trim()&&!picture.test(s.trim()))
    if(md && head>=0 && lines[head].startsWith('# ')){
      const original=lines[head]
      heading=original.slice(2)
      const declared=meta.title_raw??meta.title
      const keepHeading=declared!=null && heading!==(declared||'无题') && !('entry_id' in meta)
      if(!keepHeading){lines.splice(head,1);if(lines[head]==='' || (!('entry_id' in meta)&&lines[head]!==undefined&&!lines[head].trim()))lines.splice(head,1)}
      let attr=keepHeading?head+1:head
      if(keepHeading && lines[attr]!==undefined && !lines[attr].trim())attr++
      if(!('entry_id' in meta || 'response_id' in meta)){
        props=notion.header(lines,attr,path,dateValue)
        property=notion.preferredDate(props,dateValue)
      }
      if('entry_id' in meta){
        const heroes=lines.slice(0,head).filter(s=>s.trim());bodyStart=heroes.length
        lines=[...heroes,...lines.slice(head)]
      }
    }
    const diaryDate=notion.preferredDate(Object.fromEntries(Object.entries(props).filter(([k])=>!notion.created.includes(k.toLowerCase()))),dateValue)
    if(md && !hasFrontmatter && !diaryDate && notion.navigation(path,lines,all)){skipped.push({path,reason:'Notion 导航主页，已跳过'});continue}
    const fallback=stem.replace(/^(?:undated|\d{4}(?:-\d\d){0,2})(?:[_ ]+|$)(?:[FJ]\d+_)?/,'')
    const title='title_raw' in meta?meta.title_raw:'title' in meta?meta.title:heading??fallback
    const filenameDate=new RegExp('(?<!\\d)'+datePattern.source+'(?!\\d)').exec(stem)
    const names=[heading,stem].filter((name):name is string=>!!name)
    const csvDates=[...names.map(name=>index.get(notion.directoryKey(directory(path))+name)),...names.map(name=>index.get(name))]
    docs.push({path,title:String(title??''),lines,meta,props,bodyStart,diaryDate,dates:[meta.entry_date,meta.date,property,...csvDates,filenameDate?.[0]]})
  }
  const edges=notion.pairDocuments(docs)
  const replyHits=new Map<string,string[]>()
  const known=new Map<string,string>(),dated=new Map<string,string>()
  for(const r of [...existing].sort((a,b)=>a.response_id<b.response_id?-1:a.response_id>b.response_id?1:0)){
    const sig=canonical(r.blocks),key=JSON.stringify([r.response_date,r.title_raw])
    if(!replyHits.has(sig))replyHits.set(sig,[])
    replyHits.get(sig)!.push(r.response_id)
    if(!known.has(sig))known.set(sig,r.response_id)
    if(r.response_date&&!dated.has(key))dated.set(key,r.response_id)
  }
  for(const doc of docs){
    const {path,props,title,meta,dates}=doc
    const md=/\.md$/i.test(path)
    let lines=doc.lines
    if(!('entry_id' in meta) && ('response_id' in meta || path.toLowerCase().split('/').includes('ai_responses') || edges.has(path) || Object.keys(props).some(k=>notion.toEntry.includes(notion.compact(k))) || (!doc.diaryDate && /ai\s*(?:回应|分析)|ai_responses/i.test(path)))){
      const original=meta.original_blocks
      const blocks='response_id' in meta
        ? (Array.isArray(original) && original.every(b=>notion.validBlock(b))
          && original.map(markdown).join('\n\n')===lines.join('\n')?original as Block[]:notion.parseBlocks(lines))
        : notion.parseNotionReply(path,lines,edges.get(path),props)
      if(!blocks.length){skipped.push({path,reason:'没有正文'});continue}
      const day=String(props['对应日期范围']||meta.response_date||notion.preferredDate(props,dateValue)||dates.find(Boolean)||'')
      const sig=canonical(blocks),key=JSON.stringify([day,title]),dup=known.get(sig)??dated.get(key)??null
      responses.push({identity:'',match_ids:replyHits.get(sig)??[],id:'r'+responses.length,path,title_raw:title,response_date:day,block_count:blocks.length,stripped_properties:Object.keys(props),targets:[],duplicate_of:dup,selected_default:!dup})
      replyBlocks.push(blocks)
      if(!known.has(sig))known.set(sig,'batch')
      if(day&&!dated.has(key))dated.set(key,'batch')
      continue
    }
    meta._props=props
    if(md&&!('entry_id' in meta))lines=notion.layout(lines)
    const body:string[]=[],images:Anchor[]=[],warnings:string[]=[]
    async function link(target:string,placement:string,seq:number){
      try{
        const rel=decodeURIComponent(target.replace(/^<|>$/g,''))
        if(/^(?:[a-z]+:|[/\\])/i.test(rel)){warnings.push('跳过外链图片：'+rel);return}
        const parts=directory(path).split('/').filter(Boolean)
        for(const s of rel.split('/')){if(s==='..'){check(parts.length);parts.pop()}else if(s!=='.')parts.push(s)}
        const key=parts.join('/'),blob=all.get(key)
        if(!blob){warnings.push('同批缺少图片：'+rel);return}
        if(!pictures.has(path))pictures.set(path,[])
        pictures.get(path)!.push(key)
        if(/\.hei[cf]$/i.test(key)){warnings.push('跳过暂不支持的 HEIC 图片：'+rel+'（浏览器无法直接显示，可转为 JPG/PNG 后在「按篇整理」补挂）');return}
        const originals=meta.photo_originals
        if('entry_id' in meta && originals && typeof originals==='object' && Object.hasOwn(originals,rel)){
          warnings.push('原件为 HEIC/HEIF，当前环境无法保留原件，已跳过，未用 JPEG 替换。可在本机版安装可选 HEIC 组件，或自行转换后补挂：'+rel)
          return
        }
        if(blob.size>12*1024**2){warnings.push('图片体积超限：'+rel);return}
        check( /\.(jpe?g|png|webp)$/i.test(key) && blob.size<=12*1024**2)
        let image=cache.get(key)
        if(!image){
          image=await readPhoto(new File([blob],key))
          const mime=/\.png$/i.test(key)?'image/png':/\.webp$/i.test(key)?'image/webp':'image/jpeg'
          check(image.url.startsWith('data:'+mime+';'))
          cache.set(key,image)
        }
        const dates=meta.photo_dates as Record<string,{taken_date_raw?:unknown;date_precision?:unknown}>|undefined
        const info='entry_id' in meta?dates?.[rel]:undefined
        const raw=info?.taken_date_raw
        const date=typeof raw==='string'?dateValue(raw):undefined
        const valid=date && date.day===raw && date.precision===info?.date_precision
        if(info && !valid && !(info.date_precision==='unknown' && raw==null))
          warnings.push('拍摄日期与精度不符，已按日期未详收纳：'+rel)
        images.push({image,placement,seq,taken_date_raw:valid?date.day:null,date_precision:valid?date.precision:'unknown'})
      }catch{warnings.push('图片格式不支持或文件损坏：'+target)}
    }
    let seq=0
    const markers='entry_id' in meta && Array.isArray(meta.body_image_lines)?new Map<number,string>(meta.body_image_lines.filter(row=>Array.isArray(row)&&row.length===2&&Number.isInteger(row[0])&&typeof row[1]==='string') as [number,string][]):undefined
    for(const [i,line] of lines.entries()){
      const offset=i-doc.bodyStart
      const m=md && picture.exec(line.trim())
      if(m && (offset<0||!markers||markers.get(offset)===line)){
        const anchor=markers&&offset>=0?body.length:seq
        await link(m[1],anchor?'after_paragraph':'hero_before_text',anchor)
      }
      else{body.push(line);if(line.trim())seq=body.length}
    }
    if(Array.isArray(meta.photos))for(const p of meta.photos)if(typeof p==='string')await link(p,'entry_level',0)
    await add(path,body,title,dates,meta,images,warnings)
  }
  for(const reply of responses){
    const links=docs.find(d=>d.path===reply.path)?.meta.links
    const notes=Array.isArray(links)?links:[]
    reply.orphan_note=notes.find(l=>!l?.entry_id)?.note
    reply.targets=items.filter(i=>edges.get(reply.path)?.has(i.path)).map(i=>({id:i.id,title_raw:i.title_raw,
      entry_id:uniqueTargets.get(i.id)??null,note:notes.find(l=>l?.entry_id===documents[Number(i.id)].entryKey)?.note}))
  }
  const hashes=new Map<string,string>()
  async function source(path:string){
    if(!hashes.has(path))hashes.set(path,await sha256Hex(await all.get(path)!.arrayBuffer()))
    return [chains.get(path)!,hashes.get(path)!] as const
  }
  const nodes=new Map<string,Record<string,unknown>>(),links=new Map<string,string[]>()
  for(const row of [...items,...responses]){
    const reply='block_count' in row
    const path=all.has(row.path)?row.path:row.path.slice(0,row.path.lastIndexOf('#'))
    const [source_chain,content_sha256]=await source(path)
    const images=[]
    for(const key of pictures.get(path)??[])images.push(await source(key))
    const semantic_digest=digest({body:reply?replyBlocks[Number(row.id.slice(1))]:documents[Number(row.id)].paragraphs,
      date:reply?row.response_date:row.entry_date,precision:reply?null:row.date_precision,properties:row.stripped_properties,images})
    nodes.set(row.id,{kind:reply?'response':'entry',source_chain,content_sha256,semantic_digest,
      record_locator:path===row.path?'file':'csv:'+row.path.slice(path.length+1)})
    links.set(row.id,[])
  }
  for(const r of responses)for(const t of r.targets){
    links.get(r.id)!.push(t.id)
    links.get(t.id)!.push(r.id)
  }
  for(const row of [...items,...responses]){
    const node=nodes.get(row.id)!
    const neighbors=links.get(row.id)!.map(id=>nodes.get(id)!).sort((a,b)=>canonical(a)<canonical(b)?-1:1)
    row.identity=digest({...node,semantic_digest:digest([node.semantic_digest,neighbors])})
  }
  return {documents,replyBlocks,preview:{responses,preview_token:newId(),items,skipped,summary:{entries:items.length,duplicates:items.filter(i=>i.duplicate_of).length}}}
}

const digest=(value:unknown)=>sha256Sync(new TextEncoder().encode(canonical(value)))
const invalid=()=>new BatchError(400,'invalid_confirmation','确认数据无效，请核对勾选项和日期')
export function validateConfirmation(p:Confirmation){
  if(new TextEncoder().encode(JSON.stringify(p)).length>256*1024)
    throw new BatchError(413,'payload_too_large','确认数据超过 256 KiB，请减少修改或分批勾选')
  function validRows(rows:unknown,pattern:RegExp,fields:string[]){
    return Array.isArray(rows)&&rows.every(r=>r&&typeof r.id==='string'&&pattern.test(r.id)&&
      Object.entries(r).every(([k,v])=>fields.includes(k)&&typeof v==='string'))&&new Set(rows.map(r=>r.id)).size===rows.length
  }
  if(!p||typeof p.idempotency_key!=='string'||!p.idempotency_key.trim()||Array.from(p.idempotency_key).length>200||
    typeof p.preview_token!=='string'||!/^[a-z0-9-]{16,100}$/.test(p.preview_token)||
    Object.keys(p).some(k=>!['items','responses','preview_token','idempotency_key','conflict_token'].includes(k))||
    ('conflict_token' in p&&(typeof p.conflict_token!=='string'||!/^([0-9a-f]{64})$/.test(p.conflict_token)))||
    !validRows(p.items,/^(0|[1-9]\d*)$/,['id','title_raw','entry_date','date_precision','backfill_note'])||
    ('responses' in p&&!validRows(p.responses,/^r(0|[1-9]\d*)$/,['id','response_date']))||
    !(p.items.length||p.responses?.length)||
    p.items.some(i=>Array.from(i.title_raw??'').length>2000||!['exact','month','year','unknown'].includes(i.date_precision??'unknown'))||
    p.responses?.some(i=>Array.from(i.response_date??'').length>200))throw invalid()
}

export function recheck(stage:Awaited<ReturnType<typeof prepare>>,payload:Confirmation,
                        entries:Map<string,string[]>,responses:Map<string,string[]>){
  const conflicts:Conflict[]=[]
  const selected=new Set(payload.items.map(i=>i.id))
  function check(row:Item|ReplyItem,targets:string[],links:Conflict['links']=[]){
    if(targets.some(id=>!row.match_ids.includes(id))||links.length)conflicts.push({id:row.id,target_ids:targets,links})
  }
  const hits=(id:string)=>entries.get(bodyKey(stage.documents[Number(id)].paragraphs))??[]
  for(const change of payload.items){
    const row=stage.preview.items[Number(change.id)]
    if(!row)throw invalid()
    try{validateChoice({...row,...change})}catch{throw invalid()}
    check(row,hits(change.id))
  }
  for(const choice of payload.responses??[]){
    const i=Number(choice.id.slice(1)),reply=stage.preview.responses[i]
    if(!reply||Array.from(choice.response_date??reply.response_date).length>200)throw invalid()
    const links:Conflict['links']=[]
    for(const {id} of reply.targets){
      if(selected.has(id))continue
      const current=hits(id)
      if(canonical(current)!==canonical(stage.preview.items[Number(id)].match_ids))links.push({id,target_ids:current})
    }
    check(reply,responses.get(canonical(stage.replyBlocks[i]))??[],links)
  }
  if(conflicts.length){
    const {idempotency_key,conflict_token,...binding}=payload
    const token=digest([binding,conflicts])
    if(conflict_token!==token)throw new BatchError(409,'duplicate_changed','预览后同文记录或关联发生变化，请核对',conflicts,token)
  }else if(payload.conflict_token)throw invalid()
}
