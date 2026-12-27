import {useLayoutEffect,useRef} from 'react'
import {defaultReadingPrefs,type ReadingPrefs,type ThemePref} from '../api/adapter'

type Surface='stage'|'paper'|'reply'
export type CaptionTone=Surface|'stage-dark'|'paper-dark'|'reply-dark'

export function firstPrefs():ReadingPrefs {
  const {themePref,theme}=document.documentElement.dataset
  return {...defaultReadingPrefs,theme:themePref==='system'?'system':theme==='dark'?'dark':'light'}
}

export function usePaperTheme(pref:ThemePref, ready:boolean, surface:Surface){
  const queue=useRef(Promise.resolve())
  useLayoutEffect(()=>{
    // The server or portable head owns the first paint until preferences settle.
    if(!ready)return
    const root=document.documentElement
    const media=pref==='system'?window.matchMedia('(prefers-color-scheme: dark)'):null
    let active=true
    function sync(){
      const dark=media?media.matches:pref==='dark'
      root.dataset.themePref=pref
      root.dataset.theme=dark?'dark':'light'
      const tone:CaptionTone=dark?`${surface}-dark`:surface
      // WebView dispatches bridge calls on separate threads. Never race an older tone.
      queue.current=queue.current.then(async()=>{
        if(active)await window.pywebview?.api?.set_caption_tone?.(tone)
      }).catch(()=>{})
    }
    sync()
    media?.addEventListener('change',sync)
    window.addEventListener('pywebviewready',sync)
    return ()=>{
      active=false
      media?.removeEventListener('change',sync)
      window.removeEventListener('pywebviewready',sync)
    }
  },[pref,ready,surface])
}
