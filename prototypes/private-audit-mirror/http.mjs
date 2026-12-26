// Disabled transport adapter proposal: not a Vercel entry point.
import { createMirrorPull } from './protocol.mjs'
const route='/api/private-audit-mirror'
const origin='https://www.arnite.me'
const noStore={'Cache-Control':'no-store, max-age=0','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer'}
const blank=(status)=>new Response(null,{status,headers:noStore})
export function createMirrorHttp(options){
 if(options.enabled!==true)return async()=>blank(404)
 const pull=createMirrorPull(options)
 return async request=>{
  try{
   const u=new URL(request.url)
   if(u.origin!==origin||u.pathname!==route||u.search||u.hash||request.method!=='POST')return blank(404)
   if(request.headers.get('Content-Type')?.toLowerCase()!=='application/json')return blank(415)
   const size=request.headers.get('Content-Length')
   if(size!==null&&(!/^\d{1,4}$/.test(size)||Number(size)>1024))return blank(413)
   const signature=request.headers.get('X-Arnite-Mirror-Signature')
   if(!/^[a-f0-9]{64}$/.test(signature||''))return blank(403)
   if(!request.body)return blank(400)
   const reader=request.body.getReader()
   const parts=[];let total=0
   try{
    for(;;){const {done,value}=await reader.read();if(done)break
      total+=value.byteLength
      if(total>1024){await reader.cancel();return blank(413)}
      parts.push(value)}
   }finally{reader.releaseLock()}
   if(size!==null&&Number(size)!==total)return blank(400)
   const bytes=new Uint8Array(total);let offset=0
   for(const part of parts){bytes.set(part,offset);offset+=part.byteLength}
   const body=new TextDecoder('utf-8',{fatal:true}).decode(bytes)
   const result=await pull({body,signature})
   if(result.status!==200)return blank(result.status)
   return new Response(result.body,{status:200,headers:{...noStore,'Content-Type':'application/json','X-Arnite-Mirror-Signature':result.signature}})
  }catch{return blank(503)}
 }
}
