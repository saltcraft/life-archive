const encoder=new TextEncoder()
export const crcTable=Uint32Array.from({length:256},(_,i)=>{
  for(let bit=0;bit<8;bit++)i=(i>>>1)^((i&1)?0xedb88320:0)
  return i>>>0
})

export function storeZip(files:Map<string,Uint8Array|string>){
  const local:Uint8Array[]=[],central:Uint8Array[]=[]
  let offset=0,centralSize=0
  if(files.size>=65535)throw Error('文件数量超过 ZIP 上限')
  for(const [path,value] of files){
    const name=encoder.encode(path),bytes=typeof value==='string'?encoder.encode(value):value
    const size=bytes.byteLength
    let crc=0xffffffff
    for(const byte of bytes)crc=(crc>>>8)^crcTable[(crc^byte)&255]
    crc=(~crc)>>>0
    const header=new Uint8Array(30+name.length),h=new DataView(header.buffer)
    h.setUint32(0,0x04034b50,true)
    h.setUint16(4,20,true);h.setUint16(6,0x0800,true);h.setUint16(12,33,true)
    h.setUint32(14,crc,true);h.setUint32(18,size,true);h.setUint32(22,size,true)
    h.setUint16(26,name.length,true);header.set(name,30)
    const record=new Uint8Array(46+name.length),d=new DataView(record.buffer)
    d.setUint32(0,0x02014b50,true);d.setUint16(4,20,true)
    record.set(header.subarray(4,30),6)
    d.setUint32(42,offset,true);record.set(name,46)
    local.push(header,bytes);central.push(record)
    offset+=header.length+size;centralSize+=record.length
    if(offset+centralSize>=0xffffffff)throw Error('文件大小超过 ZIP 上限')
  }
  const end=new Uint8Array(22),e=new DataView(end.buffer)
  e.setUint32(0,0x06054b50,true);e.setUint16(8,files.size,true);e.setUint16(10,files.size,true)
  e.setUint32(12,centralSize,true);e.setUint32(16,offset,true)
  return new Blob([...local,...central,end] as BlobPart[],{type:'application/zip'})
}
