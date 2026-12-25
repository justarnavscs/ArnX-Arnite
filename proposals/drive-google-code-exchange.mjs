// Unwired, bounded authorization-code exchange. Never logs provider responses or credentials.
import {REDIRECT} from './drive-oauth-protocol.mjs'
const TOKEN_URL='https://oauth2.googleapis.com/token'
const deny=()=>{throw Error('Drive authorization denied')}
const safe=(s,min,max)=>typeof s==='string'&&s.length>=min&&s.length<=max&&!/[\x00-\x20\x7f]/.test(s)
export function createGoogleCodeExchange({clientId,clientSecret,transport=globalThis.fetch}){
 if(!safe(clientId,8,256)||!/^[-A-Za-z0-9]+\.apps\.googleusercontent\.com$/.test(clientId)||!safe(clientSecret,16,512)||typeof transport!=='function')deny()
 return async({code,redirectUri,verifier})=>{
  try{
   if(redirectUri!==REDIRECT||!safe(code,1,2048)||typeof verifier!=='string'||!/^[A-Za-z0-9_-]{43}$/.test(verifier))deny()
   const res=await transport(TOKEN_URL,{method:'POST',redirect:'error',credentials:'omit',cache:'no-store',signal:AbortSignal.timeout(8000),headers:{'Content-Type':'application/x-www-form-urlencoded',Accept:'application/json'},body:new URLSearchParams({grant_type:'authorization_code',code,code_verifier:verifier,redirect_uri:REDIRECT,client_id:clientId,client_secret:clientSecret})})
   if(!res.ok||res.redirected||res.url!==TOKEN_URL||!res.body)deny()
   const reader=res.body.getReader(),chunks=[];let size=0
   try{
    for(;;){
     const {done,value}=await reader.read();if(done)break
     size+=value.byteLength;if(size>32768)deny()
     chunks.push(Buffer.from(value))
    }
   }finally{await reader.cancel().catch(()=>{})}
   const data=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks)))
   if(!data||data.error||data.token_type!=='Bearer'||!safe(data.refresh_token,8,4096)||!safe(data.id_token,8,16384)||typeof data.scope!=='string'||data.scope.length>1024)deny()
   // Keep the access token and all other provider data out of custody and logs.
   return {id_token:data.id_token,refresh_token:data.refresh_token,scope:data.scope}
  }catch{deny()}
 }
}
