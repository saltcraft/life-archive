import type {Block, Run} from '../types/archive'
export const dateKeys=['日记日期','写作日期','记录日期','成文日期','日期','写于','date','entry date','diary date','journal date','written date']
export const created=['创建时间','创建日期','created','created time','created at','date created']
export const compact=(key:string)=>key.toLowerCase().replaceAll(' ','')
export const toEntry=['对应原始日记','对应日记','关联日记','原日记','related diary','source entry'].map(compact)
const toReply=['当年ai回应','历史ai回应','ai回应']
const mdReference=/\(<?([^)<>]+?\.md)>?\)/ig
const textLink=/(?<![!\\])\[((?:\\.|[^\]\\\n])+)\]\((<[^<>\n]+>|(?:[^()<>\n]|\([^()\n]*\))+)\)/g
const standaloneLink=new RegExp('^'+textLink.source+'$')
const notionUrl=/^(?:https?:)?\/\/(?:app\.notion\.com|(?:www\.)?notion\.so)(?::\d+)?(?=[/?#]|$)/i
const pageId=/^[0-9a-f]{32}$/i
const decodeReference=(value:string)=>{try{return decodeURIComponent(value)}catch{return value}}
const pageIds=(value:string)=>decodeReference(value).toLowerCase().match(/(?<![0-9a-f])[0-9a-f]{32}(?![0-9a-f])/g)??[]
export const picture=/^!\[[^\]]*\]\((<[^>]+>|.+?)(?:\s+(?:"[^"]*"|'[^']*'|\([^()]*\)))?\)$/
export const range=/→|->|–|—|~/
export type Props=Record<string,string>
export function preferredDate(props:Props,parse:(s:string)=>unknown){
  const values=Object.fromEntries(Object.entries(props).map(([k,v])=>[k.trim().toLowerCase(),v]))
  const generic=Object.keys(values).filter(k=>/日期|date/.test(k)&&!/创建|更新|修改|created|updated|modified/.test(k))
  return [...dateKeys,...generic,...created].map(k=>values[k]).find(v=>v && parse(v))
}
export function header(lines:string[],start:number,path:string,parse:(s:string)=>unknown):Props{
  const props:Props=Object.create(null)
  let end=start
  while(end<lines.length && lines[end].trim()){
    const match=/^([^:\n：]{1,40}):\s*(.*)$/.exec(lines[end])
    if(!match)return {}
    props[match[1].trim()]=match[2]
    end++
  }
  const keys=[...toEntry,...toReply,'对应日期范围','关联说明']
  const strong=Object.entries(props).some(([k,v])=>keys.includes(compact(k))||/app\.notion\.com|notion\.so|\.md(?:\)|$|[?#])/i.test(v))
  if(!preferredDate(props,parse)&&!strong&&!(end-start>=2&&/[a-f0-9]{32}\.md$/i.test(path)))return {}
  lines.splice(start,end-start+Number(end<lines.length))
  return props
}
export const directoryKey=(path:string)=>path.split('/').map(p=>p.replace(/(?:_all| [a-f0-9]{32})+$/i,'').replace(/\s*·\s*/g,'·')).join('/')
export function resolve(path:string,target:string,keepLeadingParent=false){
  let rel
  try{rel=decodeURIComponent(target.replace(/^<|>$/g,''))}catch{return ''}
  if(/^(?:[a-z][a-z0-9+.-]*:|[/\\])/i.test(rel))return ''
  const parts=path.split('/').slice(0,-1)
  for(const s of rel.split('/')){
    if(s==='..'){
      if(parts.length&&parts.at(-1)!=='..')parts.pop()
      else if(keepLeadingParent)parts.push('..')
      else return ''
    }
    else if(s&&s!=='.')parts.push(s)
  }
  return parts.join('/')
}
function relativeMarkdown(path:string,target:string){
  const relative=target.trim().replace(/^<|>$/g,'').split(/[?#]/,1)[0]
  if(!relative)return ''
  const resolved=resolve(path,relative,true)
  return /\.md$/i.test(resolved)?resolved:''
}
export function navigation(path:string,lines:string[],files:Map<string,Blob>){
  let found=false
  let notes=0,chars=0
  for(const raw of lines){
    const line=raw.trim()
    if(!line||/^(?:-{3,}|\*{3,}|_{3,}|#{1,6}\s+.+)$/.test(line))continue
    const link=/^(?:[-*+]\s+)?\[.*?\]\((.+?)\)$/.exec(line)
    if(link){
      const target=resolve(path,link[1])
      if(!files.has(target)||!/\.(csv|md)$/i.test(target))return false
      found||=/\.csv$/i.test(target)
    }else{
      notes++
      // Two UTF-16 units per character is the most a qualifying line can use.
      if(notes>3||line.length>400)return false
      chars+=Array.from(line).length
      if(chars>200||picture.test(line))return false
    }
  }
  return found
}
export function layout(lines:string[]){
  const groups:{images:string[],blanks:string[],line:string}[]=[]
  let pending:string[]=[]
  for(const line of lines){
    if(!line.trim()||picture.test(line.trim())){pending.push(line);continue}
    const images=pending.filter(s=>picture.test(s.trim()))
    groups.push({images,blanks:images.length?[]:pending,line});pending=[]
  }
  const gaps=groups.slice(1).filter(g=>g.blanks.length).length
  const fold=gaps>0 && gaps*2>=groups.length-1
  return groups.flatMap(({images,blanks,line},i)=>[...images,...blanks.slice(fold&&i?1:0),line]).concat(pending.filter(s=>picture.test(s.trim())))
}
export function parseNotionReply(path:string,lines:string[],entries:ReadonlySet<string>|undefined,props:Props){
  const linkedPaths=new Set(entries)
  const linkedIds=new Set([...linkedPaths].flatMap(entry=>pageIds(entry.split('/').pop()!)))
  for(const [key,value] of Object.entries(props)){
    if(!toEntry.includes(compact(key)))continue
    pageIds(value).forEach(id=>linkedIds.add(id))
    const references=[...Array.from(value.matchAll(mdReference),m=>m[1]),...value.split(',')]
    for(const target of references){
      const resolved=relativeMarkdown(path,target)
      if(resolved)linkedPaths.add(resolved)
    }
  }
  const cleaned=lines.filter(line=>{
    const link=standaloneLink.exec(line.trim())
    if(!link)return true
    const target=link[2].trim().replace(/^<|>$/g,'')
    const resolved=relativeMarkdown(path,target)
    if(linkedPaths.has(resolved))return false
    return !(resolved||notionUrl.test(target)||pageId.test(target))
      || !pageIds(target.split(/[?#]/,1)[0]).some(id=>linkedIds.has(id))
  })
  return parseBlocks(cleaned,text=>text.replace(textLink,(link,label,raw:string)=>{
    const target=raw.trim().replace(/^<|>$/g,'')
    return notionUrl.test(target)||relativeMarkdown(path,target)?label:link
  }))
}
function compactQuote(lines:string[]){
  let start=0,end=lines.length
  while(start<end&&!lines[start].trim())start++
  while(end>start&&!lines[end-1].trim())end--
  return lines.slice(start,end).filter((line,i)=>line.trim()||(i>0&&!lines[start+i-1].trim()))
    .map(line=>line.trim()?line:'').join('\n')
}
export function parseBlocks(lines:string[],cleanLinks?:(text:string)=>string):Block[]{
  const blocks:Block[]=[]
  const inline=(type:Block['type'],text:string,fields:Partial<Block>={})=>{
    if(cleanLinks)text=cleanLinks(text)
    const runs:Run[]=text.split(/(\*\*.+?\*\*|\n)/).filter(Boolean).map(s=>s==='\n'?['break','']:s.startsWith('**')&&s.endsWith('**')?['bold',s.slice(2,-2)]:['text',s])
    blocks.push({type,...fields,...(runs.some(([k])=>k!=='text')?{runs}:{text})})
  }
  for(let i=0;i<lines.length;){
    const line=lines[i++]
    if(!line.trim()){
      const start=i-1
      while(i<lines.length&&!lines[i].trim())i++
      if(blocks.length&&i<lines.length)for(let j=start+1;j<i;j++)inline('paragraph','')
      continue
    }
    if(line.startsWith('|')){
      const rows:string[][]=[]
      let row=line
      for(;;){
        const cells=row.trim().replace(/^\||\|$/g,'').split(/(?<!\\)\|/).map(s=>s.trim().replaceAll('\\|','|').replaceAll('<br>','\n'))
        if(!cells.every(s=>/^:?-{3,}:?$/.test(s)))rows.push(cleanLinks?cells.map(cleanLinks):cells)
        if(!lines[i]?.startsWith('|'))break
        row=lines[i++]
      }
      if(rows.length)blocks.push({type:'table',rows})
    }else if(line.startsWith('>')){
      const group=[line.replace(/^> ?/,'')]
      while(lines[i]?.startsWith('>'))group.push(lines[i++].replace(/^> ?/,''))
      if(group[0]==='[!NOTE]')inline('gap_notice',group.slice(1).join('\n'))
      else if(group[0].startsWith('本人追问')){
        const id=group.shift()!.slice(4).trim()
        inline('user_followup',group.join('\n'),id?{followup_id:id}:{})
      }else{
        const text=cleanLinks?compactQuote(group):group.join('\n')
        if(text||!cleanLinks)inline('quote',text)
      }
    }else{
      const h=/^(#{1,3}) (.*)/.exec(line),q=/^(Q\d*)[：:]\s*(.*)/i.exec(line),b=/^(?:[-*+]|\d+\.)\s+(.*)/.exec(line)
      if(h)inline('heading',h[2],{level:h[1].length===3?3:2})
      else if(q)inline('user_followup',q[2],{followup_id:q[1]})
      else if(b)inline('bullet',b[1])
      else if(/^(?:-{3,}|\*{3,}|_{3,})$/.test(line.trim()))inline('rule','')
      else inline('paragraph',line)
    }
  }
  return blocks
}
export function validBlock(input:unknown,depth=0):input is Block{
  if(depth>2||typeof input!=='object'||!input)return false
  const b=input as Block
  return ['paragraph','heading','quote','rule','bullet','user_followup','table','gap_notice'].includes(b.type)
    && (b.text===undefined||typeof b.text==='string') && (b.followup_id===undefined||typeof b.followup_id==='string')
    && (b.runs===undefined||Array.isArray(b.runs)&&b.runs.every(r=>Array.isArray(r)&&r.length===2&&['text','bold','break','tab','rule'].includes(r[0])&&typeof r[1]==='string'))
    && (b.rows===undefined||Array.isArray(b.rows)&&b.rows.every(row=>Array.isArray(row)&&row.every(v=>typeof v==='string')))
    && (b.cells===undefined||Array.isArray(b.cells)&&b.cells.every(row=>Array.isArray(row)&&row.every(cell=>Array.isArray(cell)&&cell.every(p=>validBlock(p,depth+1)))))
}
type Doc={path:string;meta:Record<string,unknown>;props:Props}
export function pairDocuments(docs:Doc[]){
  const aliases=new Map<string,Set<string>>(),edges=new Map<string,Set<string>>()
  const normalizedId=(key:string)=>pageId.test(key)?key.toLowerCase():key
  for(const {path,meta} of docs){
    for(const key of [path,...pageIds(path.split('/').pop()!),meta.entry_id,meta.response_id]){
      if(typeof key!=='string'||!key)continue
      const alias=normalizedId(key)
      if(!aliases.has(alias))aliases.set(alias,new Set())
      aliases.get(alias)!.add(path)
    }
  }
  for(const {path,props,meta} of docs){
    function connect(raw:string,forward:boolean){
      const refs=[raw,...pageIds(raw),...Array.from(raw.matchAll(mdReference),m=>resolve(path,m[1])),...raw.split(',').map(v=>resolve(path,v.trim()))]
      for(const ref of refs){
        const matches=aliases.get(normalizedId(ref))
        if(matches?.size!==1)continue
        const other=[...matches][0],entry=forward?path:other,reply=forward?other:path
        if(!edges.has(reply))edges.set(reply,new Set())
        edges.get(reply)!.add(entry)
      }
    }
    for(const [k,v] of Object.entries(props)){
      if(toReply.includes(compact(k)))connect(v,true)
      if(toEntry.includes(compact(k)))connect(v,false)
    }
    if(Array.isArray(meta.responses))for(const r of meta.responses){if(r?.response_id)connect(String(r.response_id),true);if(r?.path)connect(String(r.path),true)}
    if(Array.isArray(meta.links))for(const l of meta.links)if(l?.entry_id)connect(String(l.entry_id),false)
  }
  return edges
}
