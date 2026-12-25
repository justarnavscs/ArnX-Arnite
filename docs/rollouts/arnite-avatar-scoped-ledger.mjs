// Draft adapter only; no live driver import, no production route wiring.
// Caller supplies a reviewed pinned driver, a signed-in Supabase auth client and
// the server-only password. The query strings are constants, never user-built.
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u
const opNames = new Set(['read','read_check','start','finish','cancel','remove'])
const cleanupNames = new Set(['claim','claim_daily','ack'])
const operationSql = 'select public.arnite_avatar_operation($1::uuid,$2::uuid,$3::text,$4::uuid) as obj'
const cleanupSql = 'select public.arnite_avatar_cleanup($1::text,$2::uuid,$3::uuid) as obj'
const isUuid = x => typeof x === 'string' && uuid.test(x)
export function scopedWorkerConfig(env) {
  if (env?.VERCEL !== '1' || env.VERCEL_ENV !== 'production' ||
      env.ARNITE_AVATAR_SCOPED_WORKER !== 'true' ||
      (env.VERCEL_TARGET_ENV && env.VERCEL_TARGET_ENV !== 'production') ||
      env.ARNITE_AVATAR_SUPABASE_SERVICE_KEY) return null
  const { ARNITE_AVATAR_POOLER_HOST: host, ARNITE_AVATAR_WORKER_PASSWORD: password, ARNITE_AVATAR_POOLER_CA: ca } = env
  let ref
  try {
    const endpoint = new URL(env.VITE_SUPABASE_URL)
    if (endpoint.protocol !== 'https:' || endpoint.href !== endpoint.origin+'/' || endpoint.username ||
        endpoint.password || endpoint.port || !/^[a-z0-9]{20}\.supabase\.co$/u.test(endpoint.hostname)) return null
    ref=endpoint.hostname.split('.')[0]
  } catch { return null }
  if (typeof host !== 'string' || !/^aws-[0-9]+-ap-northeast-1\.pooler\.supabase\.com$/u.test(host) ||
      typeof password !== 'string' || !/^[A-Za-z0-9_-]{40,128}$/u.test(password) ||
      typeof ca !== 'string' || !/^-----BEGIN CERTIFICATE-----\r?\n[A-Za-z0-9+/=\r\n]+-----END CERTIFICATE-----(?:\r?\n)?$/u.test(ca)) return null
  return {host,port:6543,database:'postgres',user:'arnite_avatar_worker.'+ref,password,
    ssl:{ca,rejectUnauthorized:true,servername:host},
    max:1,connectionTimeoutMillis:4000,idleTimeoutMillis:5000,statement_timeout:4000,query_timeout:4500,
    application_name:'arnite-avatar-worker'}
}
export function makeScopedAvatarLedger({auth,query,report=()=>{}}) {
  if (!auth || typeof query !== 'function') throw new TypeError('Missing worker dependencies')
  // Object capabilities prevent plain caller-supplied actor/session objects
  // from reaching SQL. Online Auth is repeated for each RPC.
  const tokens = new WeakMap()
  async function verify(token) {
    if (typeof token !== 'string' || !/^[A-Za-z0-9_.-]{1,6000}$/u.test(token)) return null
    let user, claims
    try { user=await auth.getUser(token) } catch(error) { report('auth-user-error'); throw error }
    if(user.error) { report('auth-user-refused'); return null }
    if(!isUuid(user.data?.user?.id)) { report('auth-user-invalid'); return null }
    try { claims=await auth.getClaims(token) } catch(error) { report('auth-claims-error'); throw error }
    const proof=claims.data?.claims
    if(claims.error) { report('auth-claims-refused'); return null }
    if(proof?.sub !== user.data.user.id || proof?.role !== 'authenticated' ||
       proof?.is_anonymous === true || proof?.client_id != null || !isUuid(proof?.session_id)) { report('auth-claims-invalid'); return null }
    return {actor:proof.sub,session:proof.session_id}
  }
  return {
    async identity(token) {
      const checked=await verify(token)
      if(!checked) return null
      Object.freeze(checked)
      tokens.set(checked,token)
      return checked
    },
    async operation(principal,operation,candidate=null) {
      if(!opNames.has(operation) || (['finish','cancel'].includes(operation) ? !isUuid(candidate) : candidate!==null)) throw new TypeError('Invalid avatar action')
      const token=tokens.get(principal)
      const current=token?await verify(token):null
      if(!current || current.actor!==principal.actor || current.session!==principal.session) throw Object.assign(new Error('Photo access unavailable'),{code:'42501'})
      let out
      try { out=await query(operationSql,[current.actor,current.session,operation,candidate]) }
      catch(error) {
        const code=error?.code
        report(code==='42501'?'ledger-denied':code==='PT429'?'ledger-rate-limited':code==='PT409'?'ledger-conflict':
          ['57014','CONNECTION_TIMEOUT','QUERY_TIMEOUT','ETIMEDOUT'].includes(code)?'ledger-timeout':
          ['28P01','28000','53300','57P03','08001','08006','57P01','CONNECTION_CLOSED','ECONNRESET','ECONNREFUSED'].includes(code)?'ledger-connection':'ledger-error')
        throw error
      }
      if(!Array.isArray(out?.rows) || out.rows.length!==1 || !out.rows[0].obj || typeof out.rows[0].obj!=='object') { report('ledger-shape'); throw new Error('Invalid ledger response') }
      return out.rows[0].obj
    },
    async cleanup(operation,candidate,claim_ref,signal) {
      if(!cleanupNames.has(operation) || !isUuid(claim_ref) || (operation==='claim_daily'?candidate!==null:!isUuid(candidate))) throw new TypeError('Invalid cleanup action')
      const out=await query(cleanupSql,[operation,candidate,claim_ref],signal)
      if(!Array.isArray(out?.rows) || out.rows.length>(operation==='claim_daily'?60:1) || !out.rows.every(row=>isUuid(row.obj))) throw new Error('Invalid cleanup response')
      return out.rows.map(row=>row.obj)
    }
  }
}
