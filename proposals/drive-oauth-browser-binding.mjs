// Disabled adapter rehearsal only, never import from current production callbacks.
import {createHash,randomBytes} from 'node:crypto'
import {REDIRECT,ORIGIN} from './drive-oauth-protocol.mjs'
const COOKIE='__Secure-arnite-drive-binder'
const PATH=new URL(REDIRECT).pathname
const START='/api/drive-oauth/start'
const hash=s=>createHash('sha256').update(s).digest('base64url')
const tokenPattern=/^[A-Za-z0-9_-]{43}$/
const deny=()=>{throw Error('Drive authorization denied')}
const proofValid=(p,now)=>p?.live===true&&p?.freshMfa===true&&typeof p.uid==='string'&&typeof p.session==='string'&&Number.isSafeInteger(p.freshUntil)&&p.freshUntil>now
const cookie=(value,maxAge)=>COOKIE+'='+value+'; Secure; HttpOnly; SameSite=Lax; Path='+PATH+'; Max-Age='+maxAge
function binderFrom(raw){
 if(typeof raw!=='string'||raw.length>8192)deny()
 const candidates=raw.split(';').map(x=>x.trim()).filter(x=>x.startsWith(COOKIE+'='))
 if(candidates.length!==1)deny()
 const value=candidates[0].slice(COOKIE.length+1)
 if(!tokenPattern.test(value))deny()
 return value
}
function common(response){
 response.setHeader('Cache-Control','private, no-store, max-age=0')
 response.setHeader('Referrer-Policy','no-referrer')
 response.setHeader('X-Robots-Tag','noindex, nofollow, noarchive')
 response.setHeader('X-Content-Type-Options','nosniff')
 response.setHeader('Content-Security-Policy',"default-src 'none'; frame-ancestors 'none'; base-uri 'none'")
}
function json(response,status,value){
 response.statusCode=status
 response.setHeader('Content-Type','application/json; charset=utf-8')
 response.end(JSON.stringify(value))
}
function redirect(response,result){
 response.statusCode=303
 response.setHeader('Location',ORIGIN+'/admin#drive-'+result)
 response.end('')
}
export function createSyntheticBrowserBinding({mode,enabled,clock,verifyStartOwner,lookupCallbackOwner,flow}){
 if(mode!=='synthetic'||enabled!==true||typeof clock!=='function'||typeof verifyStartOwner!=='function'||typeof lookupCallbackOwner!=='function'||typeof flow?.begin!=='function'||typeof flow?.complete!=='function')deny()
 return {
  async start(request,response){
   common(response)
   try{
    if(request.method!=='POST'||request.url!==START||request.headers?.origin!==ORIGIN||
      request.headers?.['sec-fetch-site']!=='same-origin')deny()
    const p=await verifyStartOwner(request)
    const now=clock()
    if(!proofValid(p,now))deny()
    const seconds=Math.min(300,Math.floor((p.freshUntil-now)/1000))
    if(seconds<15)deny()
    const binder=randomBytes(32).toString('base64url')
    // flow.begin's proof adapter must reuse only this verified proof, not request-controlled uid/session.
    // Its durable insert binds browser hash, current session, factor and proof expiry under lock.
    const url=await flow.begin({verifiedOwner:p,browserBinding:binder})
    const u=new URL(url)
    if(u.origin!=='https://accounts.google.com'||u.pathname!=='/o/oauth2/v2/auth'||u.searchParams.get('redirect_uri')!==REDIRECT||!tokenPattern.test(u.searchParams.get('state')||''))deny()
    response.setHeader('Set-Cookie',cookie(binder,seconds))
    json(response,200,{authorize:url})
   }catch{json(response,403,{error:'Unavailable'})}
  },
  async callback(request,response){
   common(response)
   // Always clear callback-only binder, including error paths. Do not echo code/state or Google errors.
   response.setHeader('Set-Cookie',cookie('',0))
   try{
    if(request.method!=='GET'||typeof request.url!=='string'||request.url.length>8192||!request.url.startsWith(PATH+'?'))deny()
    const url=new URL(request.url,ORIGIN),query=url.searchParams
    if(url.origin!==ORIGIN||url.pathname!==PATH||url.hash||url.username||url.password||
       query.has('error')||query.getAll('state').length!==1||query.getAll('code').length!==1||
       !tokenPattern.test(query.get('state')||'')||!query.get('code')||query.get('code').length>2048)deny()
    const binder=binderFrom(request.headers?.cookie)
    // No bearer/auth header read here. Dedicated server adapter looks up exact state digest+binder digest,
    // reloads pinned creator, original bound provider session and factor plus original proof deadline.
    const p=await lookupCallbackOwner({stateDigest:hash(query.get('state')),browserDigest:hash(binder)})
    if(!proofValid(p,clock()))deny()
    // flow.complete must atomically recheck current session, factor, deadline and browser binding in consume,
    // and recheck again before the first vault insert. A lookup alone is not authorization.
    const result=await flow.complete({verifiedOwner:p,browserBinding:binder},url.toString())
    if(result?.connected!==true)deny()
    redirect(response,'connected')
   }catch{redirect(response,'unavailable')}
  }
 }
}
export const browserBindingPaths={start:START,callback:PATH}
