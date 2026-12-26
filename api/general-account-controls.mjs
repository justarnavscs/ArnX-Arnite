import { createClient } from '@supabase/supabase-js'
import { configuredBrowserOrigin,isWebsiteJsonRequest } from '../server/browser-origin.mjs'
import { generalNativeHandler,readGeneralToken } from '../server/general-native-moderation.mjs'
import { createGeneralIngressAdmission,generalIngressConfigured } from '../server/general-ingress-rate.mjs'
export function generalBackend(env=process.env){
 if(env.ARNITE_GENERAL_MODERATION_ENABLED!=='true')return null
 try{
 const url=new URL(env.ARNITE_MODERATION_SUPABASE_URL),secret=env.ARNITE_MODERATION_SUPABASE_SERVICE_KEY
 if(url.protocol!=='https:'||!/^([a-z0-9]+)\.supabase\.co$/u.test(url.hostname)||url.href!==url.origin+'/'||!secret||url.origin!==new URL(env.VITE_SUPABASE_URL).origin)return null
 const origin=configuredBrowserOrigin(env.ARNITE_MODERATION_ORIGIN,env)
 if(!origin)return null
 const backend=createClient(url.href,secret,{auth:{persistSession:false,autoRefreshToken:false,detectSessionInUrl:false},
 global:{fetch:(resource,init)=>{if(new URL(resource instanceof Request?resource.url:resource).origin!==url.origin)throw Error('Wrong provider');return fetch(resource,{...init,redirect:'error',signal:init?.signal?AbortSignal.any([init.signal,AbortSignal.timeout(5000)]):AbortSignal.timeout(5000)})}}})
 const enabled=env.ARNITE_GENERAL_MODERATION_RATE_GUARD_ENABLED
 if(enabled!==undefined&&enabled!=='false'&&enabled!=='true')return null
 if(enabled==='true'&&!generalIngressConfigured(env))return null
 const ingressAdmission=enabled==='true'?createGeneralIngressAdmission({backend,secret:env.ARNITE_GENERAL_MODERATION_RATE_GUARD_KEY}):undefined
 return {backend,origin,ingressAdmission}
 }catch{return null}
}
export function generalAccountControlsHandler({backend,origin,ingressAdmission}={}){
 return async(req,res)=>{
   res.setHeader('Cache-Control','no-store, max-age=0');res.setHeader('X-Content-Type-Options','nosniff')
   const reply=(status,data)=>res.status(status).json(data)
   if(req.method!=='POST'){res.setHeader('Allow','POST');return reply(405,{error:'POST required.'})}
   if(!backend||!origin)return reply(503,{error:'General moderation is not configured.'})
   if(!isWebsiteJsonRequest(req.headers,origin)||req.headers['sec-fetch-site']!=='same-origin')return reply(403,{error:'Request must come from this site.'})
   const token=readGeneralToken(req.headers);if(!token)return reply(401,{error:'Sign in again.'})
   let input
   try{const body=typeof req.body==='string'?req.body:JSON.stringify(req.body);if(!body||new TextEncoder().encode(body).length>4096||Number(req.headers['content-length']||0)>4096)return reply(400,{error:'Invalid request.'});input=JSON.parse(body)}catch{return reply(400,{error:'Invalid request.'})}
   const admit=ingressAdmission?ingressAdmission(req.headers):undefined
   const r=await generalNativeHandler({backend,admit})(token,input)
   if(r.status===429)res.setHeader('Retry-After','60')
   return reply(r.status,r.body)
 }
}
export default async function handler(req,res){return generalAccountControlsHandler(generalBackend()??{})(req,res)}
