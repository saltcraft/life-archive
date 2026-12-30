import type {DatePrecision} from '../core/displayDate'
export type DiscoveryItem =
  | { kind: 'quote'; quoteId: string; entryId: string; quoteText: string; entryDate: string; datePrecision?:DatePrecision
      entryTitle: string; paraSeq: number | null; paraId: string; charStart: number; charEnd: number; createdAt?: string|null; entryCount: number; linked: boolean; weightOverride?: number }
  | { kind: 'photo'; photoId: string; setId?: string | null; imageUrl: string; width: number; height: number; hasInnerMargin?: boolean; dateHint?: string | null }

export type DiscoveryResource = {
  revision: number
  status: 'pending' | 'ready' | 'error'
  items: readonly DiscoveryItem[]
}

export interface EntranceProps {
  loadEntry: import('../api/adapter').DataAdapter['entry']
  visible: boolean
  item: DiscoveryItem
  canStepBack: boolean
  canStepForward: boolean
  onStep: (delta: -1 | 1) => void
  onOpenEntry: (entryId: string, opts?: { fromQuoteId?: string }) => void
  onOpenPhoto: (photoId: string, setId?: string | null) => void
  onOpenLookup: () => void
  firstQuoteGuide?: {label:string;open:()=>void}
  reducedMotion: boolean
}
