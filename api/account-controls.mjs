import { createClient } from '@supabase/supabase-js'
import { configuredBrowserOrigin, isWebsiteJsonRequest } from '../server/browser-origin.mjs'
import { createCanaryPhase2Handler, providerStatusMatches } from '../server/account-controls-native.mjs'
const UUID=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u
const TOKEN=/^Bearer ([A-Za-z0-9_.-]{1,18000})$/u
export function accountControlsBackend(env=process.env) {
  if(env.ARNITE_CANARY_PHASE2_ENABLED!=='true'||env.ARNITE_CANARY_PHASE2_SERVICE_GUARD!=='true')return null
  try {
    const url=new URL(env.ARNITE_MODERATION_SUPABASE_URL)
    const serviceKey=env.ARNITE_MODERATION_SUPABASE_SERVICE_KEY
    if(url.protocol!=='https:'||!/^([a-z0-9]+)\.supabase\.co$/u.test(url.hostname)||url.href!==url.origin+'/'||!serviceKey||url.origin!==new URL(env.VITE_SUPABASE_URL).origin||url.origin!==new URL(env.ARNITE_PUSH_SUPABASE_URL||env.VITE_SUPABASE_URL).origin)return null
    const origin=configuredBrowserOrigin(env.ARNITE_MODERATION_ORIGIN,env)
    if(!origin)return null
    const backend=createClient(url.href,serviceKey,{auth:{persistSession:false,autoRefreshToken:false,detectSessionInUrl:false},
      global:{fetch:(resource,init)=>{if(new URL(resource instanceof Request?resource.url:resource).origin!==url.origin)throw new Error('Wrong provider');
        return fetch(resource,{...init,redirect:'error',signal:init?.signal?AbortSignal.any([init.signal,AbortSignal.timeout(5000)]):AbortSignal.timeout(5000)})}}})
    return {backend,origin}
  }catch{return null}
}
export function accountControlsHandler({backend,origin}={}){
  const native=backend&&origin?createCanaryPhase2Handler({backend,origin}):null
  return async(req,res)=>{
    res.setHeader('Cache-Control','no-store, max-age=0');res.setHeader('X-Content-Type-Options','nosniff')
    const reply=(status,data)=>res.status(status).json(data)
    if(req.method!=='POST'){res.setHeader('Allow','POST');return reply(405,{error:'POST required.'})}
    if(!native)return reply(503,{error:'Account controls are unavailable.'})
    if(!isWebsiteJsonRequest(req.headers,origin)||req.headers['sec-fetch-site']!=='same-origin')return reply(403,{error:'Request must come from this site.'})
    const token=TOKEN.exec(req.headers.authorization||'')?.[1]
    if(!token)return reply(401,{error:'Sign in again.'})
    let input,body
    try{if(Number(req.headers['content-length']||0)>4096)return reply(400,{error:'Invalid request.'})
      body=typeof req.body==='string'?req.body:JSON.stringify(req.body)
      if(!body||new TextEncoder().encode(body).length>4096)return reply(400,{error:'Invalid request.'})
      input=JSON.parse(body)
    }catch{return reply(400,{error:'Invalid request.'})}
    if(input&&Object.keys(input).length===1&&Array.isArray(input.targets)){
      if(input.targets.length>50||input.targets.some(id=>typeof id!=='string'||!UUID.test(id)))return reply(400,{error:'Invalid request.'})
      try{
        const auth=await backend.auth.getUser(token),actor=auth.data?.user?.id
        if(auth.error||!UUID.test(actor??''))return reply(401,{error:'Sign in again.'})
        const signed=await backend.auth.getClaims(token),claims=signed.data?.claims
        if(signed.error||claims?.sub!==actor||claims?.role!=='authenticated'||claims?.is_anonymous===true||claims?.client_id!=null||!UUID.test(claims?.session_id??''))return reply(403,{error:'Account controls not permitted.'})
        const r=await backend.rpc('arnite_canary_phase2_status',{actor,session_ref:claims.session_id,targets:input.targets})
        if(r.error)return reply(r.error.code==='42501'?403:503,{error:'Account controls unavailable.'})
        const value=r.data
        if(value?.enabled!==true)return reply(200,{enabled:false})
        if(value.canary!==true||!Array.isArray(value.allowed_ids)||value.allowed_ids.length>3||!value.allowed_ids.every(id=>UUID.test(id)&&input.targets.includes(id))||!Array.isArray(value.restrictions))return reply(503,{error:'Unconfirmed account status.'})
        // Only exact allowed reserved fixtures; never expose raw provider users or session data.
        const statuses=await Promise.all(value.allowed_ids.map(async id=>{
          const prior=value.restrictions.find(r=>r.id===id)
          if(prior?.status?.startsWith('pending_'))return {id,status:'unconfirmed',expires_at:null}
          try{
            const actual=await backend.auth.admin.getUserById(id)
            const want=prior?.status||'cleared'
            if(actual.error||!providerStatusMatches(want,actual.data?.user,id,prior?.expires_at))
              return {id,status:'unconfirmed',expires_at:null}
            return prior?{id,status:prior.status,expires_at:prior.expires_at??null}:null
          }catch{return {id,status:'unconfirmed',expires_at:null}}
        }))
        return reply(200,{enabled:true,canary:true,allowed_ids:value.allowed_ids,restrictions:statuses.filter(Boolean)})
      }catch{return reply(503,{error:'Account controls unavailable.'})}
    }
    // Both the status and action paths are scoped to the same currently verified exact synthetic identity.
    if(!input||typeof input.target!=='string'||!UUID.test(input.target))return reply(400,{error:'Invalid request.'})
    try{
      const auth=await backend.auth.getUser(token),actor=auth.data?.user?.id
      if(auth.error||!UUID.test(actor??''))return reply(401,{error:'Sign in again.'})
      const signed=await backend.auth.getClaims(token),claims=signed.data?.claims
      if(signed.error||claims?.sub!==actor||claims?.role!=='authenticated'||claims?.is_anonymous===true||claims?.client_id!=null||!UUID.test(claims?.session_id??''))return reply(403,{error:'Account controls not permitted.'})
      const status=await backend.rpc('arnite_canary_phase2_status',{actor,session_ref:claims.session_id,targets:[input.target]})
      if(status.error||status.data?.enabled!==true||status.data?.canary!==true||!status.data?.allowed_ids?.includes(input.target))return reply(403,{error:'Account action not permitted.'})
    }catch{return reply(503,{error:'Account controls unavailable.'})}
    const response=await native(new Request(origin+'/api/account-controls',{method:'POST',headers:{origin,'sec-fetch-site':'same-origin','content-type':'application/json',authorization:'Bearer '+token},body}))
    return reply(response.status,await response.json())
  }
}
export default async function handler(req,res){return accountControlsHandler(accountControlsBackend()??{})(req,res)}
