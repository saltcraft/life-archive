import type {DatePrecision} from '../core/displayDate'
import type { DiscoveryItem } from '../entrances/types'
import type { Entry, EntrySummary, Reply, Session } from '../types/archive'

export interface Hit {entry_id:string; para_id:string; seq_no:number; text_raw:string}
export interface PhotoSummary {
  photo_id:string
  taken_date_raw:string|null
  date_precision:DatePrecision
  width:number
  height:number
  has_inner_margin:boolean
  set_ids:string[]
  confirmed_entry_ids:string[]
}
export interface Photo extends Pick<PhotoSummary,'photo_id'|'width'|'height'|'taken_date_raw'|'date_precision'> {
  links:{entry_id:string}[]
}
export interface Album {set_id:string; title_raw:string; date_hint:string; set_note_raw?:string; set_note_written_at?:string; items:{photo_id:string}[]}
export type AlbumSummary=Omit<Album,'items'> & {first_photo_id:string|null;photo_count:number}
export interface Queue {
  entries:(EntrySummary & {has_quote:number; has_ai:number; confirmed_none:number})[]
  dismissed:{entry_id:string; dismiss_kind:string}[]
  candidates:{entry_id:string; quote_id:string; quote_text:string}[]
}
export interface Simulation {count:number; entries:Record<string,number>; quotes:Record<string,number>}
export type ThemePref='light'|'dark'|'system'
export interface ReadingPrefs {font:0|1|2|3; resume:boolean; theme:ThemePref}
export const defaultReadingPrefs:ReadingPrefs={font:0,resume:true,theme:'light'}
export function validReadingPrefs(value:unknown):value is ReadingPrefs{
  if(!value || typeof value!=='object' || Array.isArray(value))return false
  const p=value as ReadingPrefs
  return Object.keys(p).length===3 && Object.hasOwn(p,'font') && Object.hasOwn(p,'resume') && Object.hasOwn(p,'theme') &&
    Number.isInteger(p.font) && p.font>=0 && p.font<=3 && typeof p.resume==='boolean' &&
    (p.theme==='light'||p.theme==='dark'||p.theme==='system')
}
export class PrefsReadError extends Error {}
export type ImportMode = 'single'|'new'|'existing'
export interface PhotoMetadata {key:string; mode:ImportMode; precision:string; date?:string; title?:string; note?:string; set_id?:string}
export type ArchiveKind='entry'|'photo'|'photo_set'
export interface ArchiveItem {kind:ArchiveKind;id:string;title?:string|null;entry_date?:string;date_precision?:DatePrecision}
export interface BinItem extends ArchiveItem {deleted_at:string;purging:number;protected_history?:number}
export type ArchiveOperation={action:'move';item:ArchiveItem}|{action:'restore'|'purge';item:BinItem}
export type OnArchiveChange = (clueId?:string)=>void
export type StorageDegradedReason = 'blocked' | 'quota' | 'failed'
export type StorageStatus = {degraded:boolean; reason?:StorageDegradedReason; writeFailed?:boolean}
export type ExportKind='readable'|'backup'
export interface ExportReceipt {filename:string;sha256:string;size:number;counts:{entries:number;photos:number;quotes:number;responses:number}}
export function downloadFile(url:string,name:string){
  const a=document.createElement('a')
  a.href=url;a.download=name
  document.body.append(a);a.click();a.remove()
}
import type {Confirmation, Preview, Result} from '../core/batchImport'
export interface DataAdapter {
  readonly supportsHeic?: boolean
  previewBatch(files:File[]):Promise<Preview>
  cancelBatch(token:string):Promise<void>
  commitBatch(payload:Confirmation):Promise<Result>
  readonly exportKinds:readonly ExportKind[]
  exportArchive(kind:ExportKind):Promise<ExportReceipt>
  storageStatus?():StorageStatus
  onStorageStatusChange?(listener:(status:StorageStatus)=>void):()=>void
  moveBatch(items:ArchiveItem[]):Promise<{moved:number}>
  restoreAll():Promise<{restored:number;skipped:number}>
  purgeAll():Promise<{purged:number}>
  trash():Promise<BinItem[]>
  changeArchive(op:ArchiveOperation):Promise<{id:string}>
  prefs():Promise<ReadingPrefs>
  savePrefs(prefs:ReadingPrefs):Promise<ReadingPrefs>
  importPhotos(files:File[], metadata:PhotoMetadata):Promise<{photo_ids:string[];set_id:string|null}>
  resetFixture():Promise<void>
  session(): Promise<Session>
  discovery(): Promise<DiscoveryItem[]>
  entryCount(): Promise<number>
  entries(): Promise<EntrySummary[]>
  entry(id: string): Promise<Entry>
  reply(id: string): Promise<Reply>
  image(id: string): string
  search(q:string):Promise<Hit[]>
  albums():Promise<AlbumSummary[]>
  album(id:string):Promise<Album>
  photoSummaries():Promise<PhotoSummary[]>
  photo(id:string):Promise<Photo>
  orphans():Promise<{response_id:string;title_raw:string;note:string}[]>
  queue():Promise<Queue>
  simulate(mode:string):Promise<Simulation>
  save(payload:Record<string,unknown>, key:string):Promise<{id:string}>
}
