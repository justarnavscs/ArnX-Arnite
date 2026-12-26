// Default-off server-side Google Drive enrollment. No refresh access/read path or real data export.
import {randomBytes,createHash,createCipheriv,createDecipheriv} from 'node:crypto'
import {ORIGIN,REDIRECT,DRIVE} from '../proposals/drive-oauth-protocol.mjs'
const START='/api/drive-oauth/start', STATUS='/api/drive-oauth/status', PICKER='/api/drive-oauth/picker', CALLBACK=new URL(REDIRECT).pathname
const COOKIE='__Secure-arnite-drive-binder', UUID=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u
const TOKEN=/^[A-Za-z0-9_-]{43}$/u, hash=s=>createHash('sha256').update(s).digest('base64url'),random=()=>randomBytes(32).toString('base64url')
const deny=()=>{throw Error('Drive authorization denied')}
function cookie(value,age){return COOKIE+'='+value+'; Secure; HttpOnly; SameSite=Lax; Path='+CALLBACK+'; Max-Age='+age}
function common(res){
 res.setHeader('Cache-Control','private, no-store, max-age=0');res.setHeader('Referrer-Policy','no-referrer')
 res.setHeader('X-Robots-Tag','noindex, nofollow, noarchive');res.setHeader('X-Content-Type-Options','nosniff')
 res.setHeader('Content-Security-Policy',"default-src 'none'; frame-ancestors 'none'; base-uri 'none'")
}
function json(res,status,data){res.statusCode=status;res.setHeader('Content-Type','application/json; charset=utf-8');res.end(JSON.stringify(data))}
function redirect(res,ok){res.statusCode=303;res.setHeader('Location',ORIGIN+'/admin#drive-'+(ok?'connected':'unavailable'));res.end('')}
function parseBinder(input){
 if(typeof input!=='string'||input.length>8192)deny()
 const entries=input.split(';').map(x=>x.trim()).filter(x=>x.startsWith(COOKIE+'='))
 if(entries.length!==1)deny()
 const binder=entries[0].slice(COOKIE.length+1)
 if(!TOKEN.test(binder))deny()
 return binder
}
function seal(key,aad,contents){
 const iv=randomBytes(12),c=createCipheriv('aes-256-gcm',key,iv);c.setAAD(Buffer.from(aad))
 const bytes=Buffer.concat([c.update(JSON.stringify(contents),'utf8'),c.final()])
 return [iv,c.getAuthTag(),bytes].map(x=>x.toString('base64url')).join('.')
}
function open(key,aad,encoded){
 if(typeof encoded!=='string'||encoded.length>30040||!/^[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]+$/.test(encoded))deny()
 const [iv,tag,bytes]=encoded.split('.').map(x=>Buffer.from(x,'base64url'))
 const d=createDecipheriv('aes-256-gcm',key,iv);d.setAAD(Buffer.from(aad));d.setAuthTag(tag)
 return JSON.parse(Buffer.concat([d.update(bytes),d.final()]).toString('utf8'))
}
function exactScope(s){
 if(typeof s!=='string'||s.length>1024)deny()
 const email='https://www.googleapis.com/auth/userinfo.email',values=new Set(s.split(/ +/))
 if(!values.has('openid')||!values.has(DRIVE)||(!values.has('email')&&!values.has(email))||[...values].some(x=>![DRIVE,email,'openid','email'].includes(x)))deny()
}
function stateAad(digest,browser,owner,session){return JSON.stringify(['drive-state-v1',digest,browser,owner,session])}
export function createDriveRuntime({clientId,stateKey,vaultKey,keyVersion,gateway,verifyStartOwner,exchange,verifyGoogle,revokeRefresh,pickerConfig=null,clock=Date.now}){
 if(!Buffer.isBuffer(stateKey)||stateKey.length!==32||!Buffer.isBuffer(vaultKey)||vaultKey.length!==32||stateKey.equals(vaultKey)||!Number.isSafeInteger(keyVersion)||keyVersion<1||typeof clientId!=='string'||!/^[-A-Za-z0-9]+\.apps\.googleusercontent\.com$/.test(clientId))deny()
 return {
  async status(req,res){
   common(res)
   try{
    if(req.method!=='POST'||req.url!==STATUS||req.headers?.origin!==ORIGIN||req.headers?.['sec-fetch-site']!=='same-origin')deny()
    const p=await verifyStartOwner(req),now=Math.floor(clock()/1000)
    if(!UUID.test(p?.owner??'')||!UUID.test(p?.session??'')||!Number.isSafeInteger(p?.proofAt)||p.proofAt<now-300||p.proofAt>now+10)deny()
    const status=await gateway.status(p)
    if(!['not-connected','pending','authorization-saved'].includes(status))deny()
    json(res,200,{status})
   }catch{json(res,403,{error:'Unavailable'})}
  },
  async picker(req,res){
   common(res)
   try{
    if(!pickerConfig||req.method!=='POST'||req.url!==PICKER||req.headers?.origin!==ORIGIN||req.headers?.['sec-fetch-site']!=='same-origin')deny()
    const p=await verifyStartOwner(req),now=Math.floor(clock()/1000)
    if(!UUID.test(p?.owner??'')||!UUID.test(p?.session??'')||!Number.isSafeInteger(p?.proofAt)||p.proofAt<now-285||p.proofAt>now+10)deny()
    // Existing gateway independently checks the pinned original Owner and exact session.
    if(await gateway.status(p)!=='authorization-saved')deny()
    json(res,200,{picker:pickerConfig})
   }catch{json(res,403,{error:'Unavailable'})}
  },
  async start(req,res){
   common(res)
   try{
    if(req.method!=='POST'||req.url!==START||req.headers?.origin!==ORIGIN||req.headers?.['sec-fetch-site']!=='same-origin')deny()
    const p=await verifyStartOwner(req)
    const now=Math.floor(clock()/1000)
    if(!UUID.test(p?.owner??'')||!UUID.test(p?.session??'')||!Number.isSafeInteger(p?.proofAt)||p.proofAt<now-300||p.proofAt>now+10)deny()
    const deadline=Math.min(now+300,p.proofAt+300)
    if(deadline-now<15)deny()
    const state=random(),binder=random(),verifier=random(),nonce=random(),digest=hash(state),browser=hash(binder)
    const ciphertext=seal(stateKey,stateAad(digest,browser,p.owner,p.session),{verifier,nonce,deadline})
    await gateway.start({owner:p.owner,session:p.session,proofAt:p.proofAt,digest,browser,ciphertext})
    const u=new URL('https://accounts.google.com/o/oauth2/v2/auth')
    u.search=new URLSearchParams({client_id:clientId,redirect_uri:REDIRECT,response_type:'code',scope:'openid email '+DRIVE,state,nonce,code_challenge:hash(verifier),code_challenge_method:'S256',access_type:'offline',prompt:'consent',include_granted_scopes:'false',login_hint:'arnitestorage@gmail.com'})
    res.setHeader('Set-Cookie',cookie(binder,deadline-now))
    json(res,200,{authorize:u.toString()})
   }catch{json(res,403,{error:'Unavailable'})}
  },
  async callback(req,res){
   common(res);res.setHeader('Set-Cookie',cookie('',0))
   let refresh=null,committed=false
   try{
    if(req.method!=='GET'||typeof req.url!=='string'||req.url.length>8192||!req.url.startsWith(CALLBACK+'?'))deny()
    const u=new URL(req.url,ORIGIN),p=u.searchParams
    if(u.origin!==ORIGIN||u.pathname!==CALLBACK||u.hash||p.has('error')||p.getAll('state').length!==1||p.getAll('code').length!==1||!TOKEN.test(p.get('state')||'')||!p.get('code')||p.get('code').length>2048)deny()
    const browser=hash(parseBinder(req.headers?.cookie)),digest=hash(p.get('state')),receipt=hash(random())
    // Gateway selects current owner/session/factor from durable binding, never request headers.
    const bound=await gateway.lookup({digest,browser})
    if(!UUID.test(bound?.owner??'')||!UUID.test(bound?.session??'')||!UUID.test(bound?.factor??''))deny()
    const ciphertext=await gateway.consume({digest,browser,receipt,...bound})
    const state=open(stateKey,stateAad(digest,browser,bound.owner,bound.session),ciphertext)
    if(!TOKEN.test(state.verifier??'')||!TOKEN.test(state.nonce??'')||!Number.isSafeInteger(state.deadline)||state.deadline<=Math.floor(clock()/1000))deny()
    const exchanged=await exchange({code:p.get('code'),redirectUri:REDIRECT,verifier:state.verifier})
    refresh=exchanged.refresh_token;exactScope(exchanged.scope)
    const identity=await verifyGoogle(exchanged.id_token,state.nonce)
    if(identity?.email!=='arnitestorage@gmail.com'||identity.email_verified!==true||typeof identity.sub!=='string'||!/^[A-Za-z0-9_-]{1,128}$/.test(identity.sub)||typeof refresh!=='string'||refresh.length<8||refresh.length>4096)deny()
    const vault=seal(vaultKey,JSON.stringify(['drive-vault-v1',bound.owner,identity.sub,keyVersion]),{refreshToken:refresh})
    await gateway.vault({receipt,browser,...bound,subject:identity.sub,keyVersion,ciphertext:vault})
    committed=true;redirect(res,true)
   }catch{
    if(refresh&&!committed){try{await revokeRefresh(refresh)}catch{/* fail closed; no provider details */}}
    redirect(res,false)
   }
  }
 }
}
