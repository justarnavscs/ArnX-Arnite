// Production-shaped but default-disabled. Never uses Google or Supabase service-role credentials.
import postgres from 'postgres'
import { createMirrorHttp } from '../prototypes/private-audit-mirror/http.mjs'
const role='arnite_audit_reader'
const closed=()=>new Response(null,{status:404,headers:{'Cache-Control':'no-store, max-age=0','X-Robots-Tag':'noindex, nofollow, noarchive','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer'}})
const hex=/^[a-f0-9]{64}$/
export function auditReaderConfig(env){
 if(env.ARNITE_AUDIT_MIRROR_ENABLED!=='true'||env.VERCEL_ENV!=='production')return null
 const project=env.ARNITE_AUDIT_PROJECT_REF,host=env.ARNITE_AUDIT_POOLER_HOST,key=env.ARNITE_AUDIT_PULL_KEY,password=env.ARNITE_AUDIT_READER_PASSWORD
 if(typeof project!=='string'||!/^[a-z0-9]{20}$/.test(project)||env.VITE_SUPABASE_URL!==('https://'+project+'.supabase.co'))return null
 if(typeof host!=='string'||!/^aws-[0-9]+-[a-z0-9-]+\.pooler\.supabase\.com$/.test(host)||typeof key!=='string'||!hex.test(key)||typeof password!=='string'||password.length<32||password.length>256)return null
 return {key,connection:{
  host,port:6543,database:'postgres',username:role+'.'+project,password,
  ssl:'verify-full',prepare:false,fetch_types:false,max:1,connect_timeout:3,
  query_timeout:4,cancel_timeout:1,idle_timeout:5,debug:false,onnotice:()=>{}
 }}
}
export function createAuditMirrorRoute({env=process.env,connect=postgres}={}){
 return async request=>{
  const cfg=auditReaderConfig(env)
  if(!cfg)return closed()
  let db
  // Each operation is pinned to a transaction so identity and timeouts
  // cannot be inherited from or switched by another pooled connection.
  const reader=async op=>{
   if(!db)db=connect(cfg.connection)
   return db.begin(async tx=>{
    await tx.unsafe("set local statement_timeout='3s'")
    await tx.unsafe("set local lock_timeout='2s'")
    const rows=await tx.unsafe("select current_user as role, session_user as session_role, rolcanlogin, rolsuper, rolcreaterole, rolcreatedb, rolinherit, rolreplication, rolbypassrls from pg_catalog.pg_roles where rolname=current_user")
    const r=rows[0]
    if(rows.length!==1||r.role!==role||r.session_role!==role||r.rolcanlogin!==true||[r.rolsuper,r.rolcreaterole,r.rolcreatedb,r.rolinherit,r.rolreplication,r.rolbypassrls].some(x=>x!==false))throw Error('Unavailable reader')
    return op(tx)
   })
  }
  try{
   const pull=createMirrorHttp({enabled:true,key:cfg.key,
    claimNonce:async nonce=>(await reader(tx=>tx.unsafe('select arnite_audit_v1.claim_mirror_nonce($1::uuid) as claimed',[nonce])))[0]?.claimed===true,
    readProjection:async q=>(await reader(tx=>tx.unsafe('select arnite_audit_v1.read_mirror_projection($1::text,$2::bigint,$3::integer) as events',[q.lane,q.after,q.limit])))[0]?.events
   })
   const result=await pull(request)
   result.headers.set('X-Robots-Tag','noindex, nofollow, noarchive')
   return result
  }catch{return closed()}finally{if(db)try{await db.end({timeout:1})}catch{/* no credentials, messages or connection strings in logs */}}
 }
}
const handler=createAuditMirrorRoute()
export default {fetch:handler}
