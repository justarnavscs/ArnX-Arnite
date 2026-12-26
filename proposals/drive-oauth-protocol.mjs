// Deliberately unwired proposal; no production route may import this until reviewed.
import { randomBytes, createHash, createCipheriv, createDecipheriv } from 'node:crypto'
export const REDIRECT = 'https://www.arnite.me/api/drive-oauth/callback'
export const ORIGIN = 'https://www.arnite.me'
export const DRIVE = 'https://www.googleapis.com/auth/drive.file'
const EMAIL = 'https://www.googleapis.com/auth/userinfo.email'
const GOOGLE = 'arnitestorage@gmail.com'
const hash = s => createHash('sha256').update(s).digest('base64url')
const token = () => randomBytes(32).toString('base64url')
const safe = (s,min=1,max=4096) => typeof s==='string' && s.length>=min && s.length<=max && !/[\r\n\x00]/.test(s)
const deny = () => { throw new Error('Drive authorization denied') }
function seal(key, purpose, value) {
  const iv=randomBytes(12), c=createCipheriv('aes-256-gcm',key,iv)
  c.setAAD(Buffer.from(purpose))
  const data=Buffer.concat([c.update(JSON.stringify(value),'utf8'),c.final()])
  return [iv,c.getAuthTag(),data].map(x=>x.toString('base64url')).join('.')
}
function open(key,purpose,encoded) {
  if(!safe(encoded,1,32000)) deny()
  const parts=encoded.split('.')
  if(parts.length!==3) deny()
  const [iv,tag,data]=parts.map(x=>Buffer.from(x,'base64url'))
  if(iv.length!==12||tag.length!==16) deny()
  const d=createDecipheriv('aes-256-gcm',key,iv)
  d.setAAD(Buffer.from(purpose));d.setAuthTag(tag)
  return JSON.parse(Buffer.concat([d.update(data),d.final()]).toString('utf8'))
}
function scopeCheck(scope) {
  if(!safe(scope,1,1024)) deny()
  const set=new Set(scope.split(/ +/))
  if(!set.has(DRIVE)||!set.has('openid')||(!set.has('email')&&!set.has(EMAIL))) deny()
  if([...set].some(s=>![DRIVE,'openid','email',EMAIL].includes(s))) deny()
}
// Adapter MUST check original owner and current provider session + recent signed MFA.
// Consume must atomically check state digest, owner/session/browser binding and expiry,
// delete once and return ciphertext; failure must not unlock a replacement.
export function createSyntheticDriveFlow(config, adapters) {
  if(config.mode!=='synthetic'||config.enabled!==true||!Buffer.isBuffer(config.stateKey)||config.stateKey.length!==32||!Buffer.isBuffer(config.vaultKey)||config.vaultKey.length!==32||config.stateKey.equals(config.vaultKey)||!safe(config.clientId,8,256)||!safe(config.ownerId,1,128)) deny()
  const clock=adapters.clock
  async function proof(context) {
    const a=await adapters.verifyOriginalOwner(context)
    if(a?.uid!==config.ownerId||a?.freshMfa!==true||a?.live!==true||!safe(a.session,8,128)||!safe(a.browserBinding,32,256)) deny()
    return {uid:a.uid, session:a.session, browser:hash(a.browserBinding)}
  }
  function binding(a){return JSON.stringify([a.uid,a.session,a.browser])}
  return {
    async begin(context) {
      const a=await proof(context)
      const state=token(), verifier=token(), nonce=token(), digest=hash(state), b=binding(a)
      const expiry=clock()+300000
      const purpose='arnite-drive-state-v1:'+digest+':'+b
      await adapters.states.insert({digest,binding:b,expiry,ciphertext:seal(config.stateKey,purpose,{verifier,nonce,expiry})})
      const url=new URL('https://accounts.google.com/o/oauth2/v2/auth')
      url.search=new URLSearchParams({client_id:config.clientId,redirect_uri:REDIRECT,response_type:'code',scope:'openid email '+DRIVE,state,nonce,code_challenge:hash(verifier),code_challenge_method:'S256',access_type:'offline',prompt:'consent',include_granted_scopes:'false',login_hint:GOOGLE})
      return url.toString()
    },
    async complete(context, callback) {
      try {
        const a=await proof(context), b=binding(a)
        const url=new URL(callback)
        if(url.origin!==ORIGIN||url.pathname!==new URL(REDIRECT).pathname||url.hash||url.username||url.password) deny()
        const p=url.searchParams
        if(p.has('error')||p.getAll('state').length!==1||p.getAll('code').length!==1||!safe(p.get('state'),43,43)||!safe(p.get('code'),1,2048)) deny()
        const digest=hash(p.get('state'))
        const row=await adapters.states.consume({digest,binding:b,now:clock()})
        if(!row||row.expiry<=clock()) deny()
        const state=open(config.stateKey,'arnite-drive-state-v1:'+digest+':'+b,row.ciphertext)
        if(state.expiry!==row.expiry||state.expiry<=clock()) deny()
        const result=await adapters.exchangeCode({code:p.get('code'),redirectUri:REDIRECT,verifier:state.verifier})
        scopeCheck(result.scope)
        // Adapter must validate Google signature using pinned library and official JWKS; no decoded-only trust.
        const id=await adapters.verifyGoogleIdToken(result.id_token,state.nonce)
        const now=Math.floor(clock()/1000)
        if(!id||!['https://accounts.google.com','accounts.google.com'].includes(id.iss)||id.aud!==config.clientId||id.nonce!==state.nonce||id.exp<=now||!Number.isInteger(id.exp)||!Number.isInteger(id.iat)||id.iat>now+30||id.iat<now-300||id.email!==GOOGLE||id.email_verified!==true||!safe(id.sub,1,128)||!safe(result.refresh_token,8,4096)) deny()
        const purpose='arnite-drive-refresh-v1:'+config.ownerId+':'+id.sub
        // First enrollment only; adapter must deny replacement, bind immutable subject and keep ciphertext private.
        await adapters.vault.insertFirst({owner:config.ownerId,subject:id.sub,ciphertext:seal(config.vaultKey,purpose,{refreshToken:result.refresh_token})})
        return {connected:true}
      } catch { deny() }
    }
  }
}
