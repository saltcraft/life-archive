import {createContext,useContext,useEffect,useState} from 'react'

export const ArchiveRevision=createContext(0)

export function useResource<T>(load:()=>Promise<T>, deps:readonly unknown[]) {
  const [retry,setRetry]=useState(0)
  const [result,setResult]=useState<{key:string; base:string; value?:T; failed?:boolean}>()
  const base=JSON.stringify(deps), revision=useContext(ArchiveRevision)
  const key=JSON.stringify([base,retry,revision])
  useEffect(()=>{
    let active=true
    load().then(value=>{if(active)setResult({key,base,value})},()=>{if(active)setResult({key,base,failed:true})})
    return ()=>{active=false}
  },[key])
  return {value:result?.base===base?result.value:undefined, lastValue:result?.value, pending:result?.key!==key,
    error:result?.key===key && result.failed ? <button onClick={()=>setRetry(n=>n+1)}>读取失败，重试</button>:null}
}
