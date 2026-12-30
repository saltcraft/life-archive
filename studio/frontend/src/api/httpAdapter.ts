import {BatchError} from '../core/batchImport'
import type {DatePrecision} from '../core/displayDate'
import {PrefsReadError,downloadFile,type ExportKind,type ExportReceipt,validReadingPrefs} from './adapter'
import type { DataAdapter, ArchiveItem, ArchiveOperation, BinItem, Album, AlbumSummary, Hit, Queue, Photo, PhotoSummary, Simulation, ReadingPrefs, PhotoMetadata } from './adapter'
import type { DiscoveryItem } from '../entrances/types'
import type { Entry, EntrySummary, Reply, Session } from '../types/archive'

type WireClue =
  | { kind: 'quote'; entry_id: string; quote_id: string; quote_text: string; entry_date: string; date_precision?:DatePrecision
      title_raw: string; seq_no: number; para_id: string; char_start: number; char_end: number; created_at: string|null; entry_count: number; linked: boolean | number; weight_override?: number }
  | { kind: 'photo'; photo_id: string; set_id: string | null; width: number; height: number; has_inner_margin: number; taken_date_raw: string | null }

export class HttpAdapter implements DataAdapter {
  private imageGeneration = 0
  supportsHeic = false
  exportKinds:ExportKind[]=[]
  async exportArchive(kind:ExportKind){
    if(!this.exportKinds.includes(kind))throw Error('当前档案不支持此导出')
    const receipt=await this.post<ExportReceipt & {ticket:string}>('exports/'+kind,{})
    const downloadUrl=new URL('exports/download/'+encodeURIComponent(receipt.ticket),this.base)
    if(window.pywebview || receipt.size>128*1024*1024){
      downloadFile(downloadUrl.href,receipt.filename)
      return receipt
    }

    downloadUrl.searchParams.set('delivery','blob')
    const response=await fetch(downloadUrl,{credentials:'same-origin'})
    if(!response.ok)throw Error('压缩包下载失败')
    const blob=await response.blob()
    if(blob.size!==receipt.size)throw Error('压缩包下载不完整')
    const url=URL.createObjectURL(blob)
    try{
      downloadFile(url,receipt.filename)
    }finally{
      setTimeout(()=>URL.revokeObjectURL(url),60000)
    }
    return receipt
  }
  private base = new URL('./', location.href)
  private token = ''
  private fixture = false
  private async json<T>(path: string, init?: RequestInit): Promise<T> {
    const result = await fetch(new URL(path, this.base), { cache: 'no-store', ...init })
    if(!result.ok && path.startsWith('imports/batch-')){
      const detail=await result.json().catch(()=>({}))
      throw new BatchError(result.status,detail.code,detail.error || (result.status===413?'上传体积超过限额':'批量导入请求失败'),
        detail.conflicts,detail.conflict_token)
    }
    if (!result.ok) throw new Error('读取失败')
    return result.json() as Promise<T>
  }
  async session() {
    const session = await this.json<Session>('session')
    this.exportKinds=session.writable?['readable','backup']:[]
    this.supportsHeic = !!session.heif_supported
    this.fixture = session.scope === 'fixture'
    this.token = session.session_token
    return session
  }
  private post<T>(path:string,payload:unknown){
    return this.json<T>(path,{method:'POST',headers:{'Content-Type':'application/json','X-LA-Session-Token':this.token},body:JSON.stringify(payload)})
  }
  moveBatch(items:ArchiveItem[]){return this.post<{moved:number}>('trash/move-batch',{items:items.map(({kind,id})=>({kind,id}))})}
  restoreAll(){return this.post<{restored:number;skipped:number}>('trash/restore-all',{confirm:'restore-all'})}
  purgeAll(){return this.post<{purged:number}>('trash/purge-all',{confirm:'purge-all'})}
  trash(){return this.post<BinItem[]>('trash/list',{})}
  changeArchive(op:ArchiveOperation){
    const {id,kind}=op.item
    return this.post<{id:string}>('trash/'+op.action,{id,kind,...(op.action==='move'?{}:{deleted_at:op.item.deleted_at}),
      ...(op.action==='purge'?{confirm:'purge'}:{})})
  }
  async prefs():Promise<ReadingPrefs> {
    const response=await fetch(new URL('prefs',this.base),{cache:'no-store'})
    const prefs=await response.json()
    if(!response.ok){
      if(prefs?.code==='prefs_io')throw new PrefsReadError('阅读设置文件无法访问')
      if(prefs?.code==='prefs_invalid')throw new PrefsReadError('阅读设置文件已损坏')
      throw Error('工作区读取失败')
    }
    if(!validReadingPrefs(prefs))throw new PrefsReadError('阅读设置格式已损坏')
    return prefs
  }
  async savePrefs(prefs:ReadingPrefs) {
    if(!validReadingPrefs(prefs))throw Error('阅读设置无效')
    const saved=await this.json<ReadingPrefs>('prefs',{method:'POST',headers:{'Content-Type':'application/json','X-LA-Session-Token':this.token},body:JSON.stringify(prefs)})
    if(!validReadingPrefs(saved))throw Error('阅读设置无效')
    return saved
  }
  previewBatch(files:File[]){
    const body=new FormData()
    body.append('manifest',JSON.stringify(files.map(f=>f.webkitRelativePath||f.name)))
    for(const file of files)body.append('files',file)
    return this.json<import('../core/batchImport').Preview>('imports/batch-preview',{method:'POST',headers:{'X-LA-Session-Token':this.token},body})
  }
  async cancelBatch(preview_token:string){
    await this.post('imports/batch-cancel',{preview_token})
  }
  commitBatch(payload:import('../core/batchImport').Confirmation){
    return this.post<import('../core/batchImport').Result>('imports/batch-commit',payload)
  }
  importPhotos(files:File[], metadata:PhotoMetadata) {
    const body=new FormData()
    body.append('metadata',JSON.stringify(metadata))
    for(const file of files) body.append('files',file)
    return this.json<{photo_ids:string[];set_id:string|null}>('photos/import',{method:'POST',headers:{'X-LA-Session-Token':this.token},body})
  }
  async resetFixture() {
    const result=await this.json<{session_token:string}>('fixture/reset',{method:'POST',
      headers:{'Content-Type':'application/json','X-LA-Session-Token':this.token},body:JSON.stringify({confirm:'reset-fixture'})})
    this.token=result.session_token
    this.imageGeneration++
  }
  entryCount() { return this.json<number>('entry-count') }
  entries() { return this.json<EntrySummary[]>('catalog') }
  entry(id: string) { return this.json<Entry>('entries/' + encodeURIComponent(id)) }
  reply(id: string) { return this.json<Reply>('responses/' + encodeURIComponent(id)) }
  image(id: string) {
    const url = new URL('images/' + encodeURIComponent(id), this.base)
    // A fixture reset can reuse the same photo ID for different bytes in this tab.
    if(this.imageGeneration)url.searchParams.set('generation',String(this.imageGeneration))
    return url.href
  }
  async discovery(): Promise<DiscoveryItem[]> {
    const rows = await this.json<WireClue[]>('discovery')
    return rows.map(r=>r.kind==='quote'?{kind:'quote',quoteId:r.quote_id,entryId:r.entry_id,quoteText:r.quote_text,
      entryTitle:r.title_raw,paraSeq:Number.isInteger(r.seq_no) && r.seq_no>0?r.seq_no:null,
      datePrecision:r.date_precision,entryDate:r.entry_date,paraId:r.para_id,charStart:r.char_start,charEnd:r.char_end,
      createdAt:r.created_at,entryCount:r.entry_count,linked:!!r.linked,weightOverride:r.weight_override}:
      {kind:'photo',photoId:r.photo_id,setId:r.set_id,width:r.width,height:r.height,
        hasInnerMargin:!!r.has_inner_margin,imageUrl:this.image(r.photo_id),dateHint:r.taken_date_raw})
  }
  search(q:string) {return this.json<Hit[]>('search?q='+encodeURIComponent(q))}
  albums() {return this.json<AlbumSummary[]>('sets')}
  album(id:string) {return this.json<Album>('sets/'+encodeURIComponent(id))}
  photoSummaries() {return this.json<PhotoSummary[]>('photo-summaries')}
  photo(id:string) {return this.json<Photo>('photos/'+encodeURIComponent(id))}
  orphans(){return this.json<{response_id:string;title_raw:string;note:string}[]>('orphan-responses')}
  queue() {return this.json<Queue>('curation')}
  simulate(mode:string) {return this.json<Simulation>('simulate?mode='+encodeURIComponent(mode))}
  save(payload:Record<string,unknown>, key:string) {
    return this.json<{id:string}>(payload.kind==='entry'?'imports':'curation',{method:'POST',
      headers:{'Content-Type':'application/json','X-LA-Session-Token':this.token},
      body:JSON.stringify({idempotency_key:key,payload:this.fixture?{...payload,label:'虚构测试资料'}:payload})})
  }

}
