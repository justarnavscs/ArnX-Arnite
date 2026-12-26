import postgres from 'postgres'
import {createClient} from '@supabase/supabase-js'
import {createDriveRuntime} from './drive-oauth-runtime.mjs'
import {createGoogleRs256Verifier} from '../proposals/drive-google-rs256.mjs'
import {createGoogleCodeExchange} from '../proposals/drive-google-code-exchange.mjs'
const deny=()=>{throw Error('Drive authorization denied')}
const UUID=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u
function readKey(s){if(typeof s!=='string'||!/^[A-Za-z0-9_-]{43}$/.test(s))deny();const b=Buffer.from(s,'base64url');if(b.length!==32||b.toString('base64url')!==s)deny();return b}
export function makeGateway(sql){
 const scoped=op=>sql.begin(async tx=>{
  // A transaction pins every identity check and bounded call to the same DB connection.
  await tx`set local statement_timeout='3s'`
  await tx`set local lock_timeout='2s'`
  const rows=await tx`select current_user as role, session_user as session_role, rolcanlogin, rolsuper, rolcreaterole, rolcreatedb, rolinherit, rolreplication, rolbypassrls from pg_catalog.pg_roles where rolname=current_user`
  const r=rows[0]
  if(rows.length!==1||r.role!=='arnite_drive_gateway'||r.session_role!=='arnite_drive_gateway'||r.rolcanlogin!==true||[r.rolsuper,r.rolcreaterole,r.rolcreatedb,r.rolinherit,r.rolreplication,r.rolbypassrls].some(x=>x!==false))deny()
  return op(tx)
 })
 return {
  async status({owner,session,proofAt}){
   const rows=await scoped(tx=>tx`select arnite_private.drive_gateway_status(${owner}::uuid,${session}::uuid,${proofAt}::bigint) as status`)
   if(rows.length!==1||!['not-connected','pending','authorization-saved'].includes(rows[0].status))deny()
   return rows[0].status
  },
  async start({owner,session,proofAt,digest,browser,ciphertext}){
   await scoped(tx=>tx`select arnite_private.drive_gateway_start(${owner}::uuid,${session}::uuid,${proofAt}::bigint,${digest}::text,${browser}::text,${ciphertext}::text)`)
  },
  async lookup({digest,browser}){
   const rows=await scoped(tx=>tx`select owner_id,session_id,factor_id from arnite_private.drive_callback_lookup(${digest}::text,${browser}::text)`)
   if(rows.length!==1)deny()
   return {owner:rows[0].owner_id,session:rows[0].session_id,factor:rows[0].factor_id}
  },
  async consume({digest,browser,receipt,owner,session,factor}){
   const rows=await scoped(tx=>tx`select arnite_private.drive_callback_consume(${digest}::text,${browser}::text,${receipt}::text,${owner}::uuid,${session}::uuid,${factor}::uuid) as ciphertext`)
   if(rows.length!==1||typeof rows[0].ciphertext!=='string')deny();return rows[0].ciphertext
  },
  async vault({receipt,browser,owner,session,factor,subject,keyVersion,ciphertext}){
   await scoped(tx=>tx`select arnite_private.drive_callback_vault_insert(${receipt}::text,${browser}::text,${owner}::uuid,${session}::uuid,${factor}::uuid,${subject}::text,${keyVersion}::integer,${ciphertext}::text)`)
  }
 }
}
export function verifyStartOwnerWith(backend,now=()=>Math.floor(Date.now()/1000)){
 return async function verifyStartOwner(req){
  const match=typeof req.headers?.authorization==='string'&&req.headers.authorization.match(/^Bearer ([A-Za-z0-9_.-]{1,18000})$/u)
  if(!match)deny()
  const token=match[1]
  const u=await backend.auth.getUser(token),c=await backend.auth.getClaims(token)
  const owner=u.data?.user?.id,p=c.data?.claims,t=now()
  if(u.error||c.error||!UUID.test(owner??'')||p?.sub!==owner||p.role!=='authenticated'||p.aud!=='authenticated'||p.aal!=='aal2'||p.is_anonymous!==false||p.client_id!=null||!UUID.test(p.session_id??'')||!Number.isSafeInteger(p.exp)||p.exp<=t)deny()
  const proof=Math.max(-Infinity,...(Array.isArray(p.amr)?p.amr:[]).filter(x=>x?.method==='totp'&&Number.isSafeInteger(x.timestamp)).map(x=>x.timestamp))
  if(proof<t-300||proof>t+10)deny()
  return {owner,session:p.session_id,proofAt:proof}
 }
}
function revokeRefresh(refresh){
 return fetch('https://oauth2.googleapis.com/revoke',{method:'POST',redirect:'error',credentials:'omit',cache:'no-store',signal:AbortSignal.timeout(5000),headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({token:refresh})}).then(res=>{if(!res.ok||res.url!=='https://oauth2.googleapis.com/revoke')deny();return res.body?.cancel()})
}
// Use the already reviewed Supabase pooler CA/region pin, not permissive TLS or direct DB.
export function driveGatewayConfig(env){
 if(env?.VERCEL!=='1'||env.VERCEL_ENV!=='production'||(env.VERCEL_TARGET_ENV&&env.VERCEL_TARGET_ENV!=='production'))return null
 try{
  const provider=new URL(env.VITE_SUPABASE_URL),db=new URL(env.ARNITE_DRIVE_DB_URL)
  const host=env.ARNITE_AVATAR_POOLER_HOST,ca=env.ARNITE_AVATAR_POOLER_CA
  const match=provider.hostname.match(/^([a-z0-9]{20})\.supabase\.co$/u)
  if(!match||provider.protocol!=='https:'||provider.href!==provider.origin+'/'||
    typeof host!=='string'||!/^aws-[0-9]+-ap-northeast-1\.pooler\.supabase\.com$/u.test(host)||
    typeof ca!=='string'||!/^-----BEGIN CERTIFICATE-----\r?\n[A-Za-z0-9+/=\r\n]+-----END CERTIFICATE-----(?:\r?\n)?$/u.test(ca)||
    db.protocol!=='postgresql:'||db.hostname!==host||db.username!=='arnite_drive_gateway.'+match[1]||
    db.port!=='5432'||db.pathname!=='/postgres'||!db.password||db.search||db.hash)return null
  return {url:db.href,options:{ssl:{ca,rejectUnauthorized:true,servername:host},prepare:false,fetch_types:false,max:1,
   connect_timeout:3,queue_timeout:4,idle_timeout:5,max_lifetime:60,cancel_timeout:1,debug:false,onnotice:()=>{},
   connection:{application_name:'arnite-drive-gateway',statement_timeout:'3000',lock_timeout:'2000'}}}
 }catch{return null}
}
// Picker browser settings are delivered only to a fresh, confirmed original Owner.
export function drivePickerConfig(env,clientId){
 if(env?.ARNITE_DRIVE_PICKER_ENABLED!=='true')return null
 const appId=env.ARNITE_DRIVE_PICKER_PROJECT_NUMBER,developerKey=env.ARNITE_DRIVE_PICKER_BROWSER_KEY
 const rootId=env.ARNITE_DRIVE_AVATAR_ROOT_ID,folderId=env.ARNITE_DRIVE_AVATAR_FOLDER_ID
 if(typeof appId!=='string'||!/^[0-9]{6,20}$/.test(appId)||typeof clientId!=='string'||!clientId.startsWith(appId+'-')||
  !/^[-A-Za-z0-9]{1,180}\.apps\.googleusercontent\.com$/.test(clientId)||typeof developerKey!=='string'||!/^AIza[-A-Za-z0-9_]{35}$/.test(developerKey)||
  typeof rootId!=='string'||typeof folderId!=='string'||!/^[-A-Za-z0-9_]{10,200}$/.test(rootId)||!/^[-A-Za-z0-9_]{10,200}$/.test(folderId)||rootId===folderId)return null
 return {appId,developerKey,rootId,folderId,clientId,loginHint:'arnitestorage@gmail.com'}
}
export function configuredDriveRuntime(env=process.env){
 if(env.VERCEL_ENV!=='production'||env.ARNITE_DRIVE_OAUTH_ENABLED!=='true'||env.ARNITE_DRIVE_OAUTH_HOSTED_PROOF!=='true')return null
 try{
  const db=driveGatewayConfig(env),provider=new URL(env.VITE_SUPABASE_URL),key=env.VITE_SUPABASE_PUBLISHABLE_KEY
  if(!db||typeof key!=='string'||!key.startsWith('sb_publishable_'))deny()
  const stateKey=readKey(env.ARNITE_DRIVE_STATE_KEY),vaultKey=readKey(env.ARNITE_DRIVE_VAULT_KEY)
  const keyVersion=Number(env.ARNITE_DRIVE_VAULT_KEY_VERSION)
  const clientId=env.ARNITE_DRIVE_OAUTH_CLIENT_ID,clientSecret=env.ARNITE_DRIVE_OAUTH_CLIENT_SECRET
  const sql=postgres(db.url,db.options)
  const backend=createClient(provider.href,key,{auth:{persistSession:false,autoRefreshToken:false,detectSessionInUrl:false},global:{fetch:(resource,init)=>{
    if(new URL(resource instanceof Request?resource.url:resource).origin!==provider.origin)deny()
    return fetch(resource,{...init,redirect:'error',signal:init?.signal?AbortSignal.any([init.signal,AbortSignal.timeout(5000)]):AbortSignal.timeout(5000)})
  }}})
  const runtime=createDriveRuntime({clientId,pickerConfig:drivePickerConfig(env,clientId),stateKey,vaultKey,keyVersion,gateway:makeGateway(sql),verifyStartOwner:verifyStartOwnerWith(backend),exchange:createGoogleCodeExchange({clientId,clientSecret}),verifyGoogle:createGoogleRs256Verifier({clientId}),revokeRefresh})
  return {runtime,close:()=>sql.end({timeout:1})}
 }catch{return null}
}
