import { createHmac } from 'node:crypto'
import { isIP } from 'node:net'

const UUID=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u
const KEY=/^[a-f0-9]{64}$/u
const no503={status:503,body:{error:'Account controls temporarily unavailable.',confirmed:false}}
const no403={status:403,body:{error:'Not permitted.',confirmed:false}}
const no429={status:429,body:{error:'Wait before another account-control request.',confirmed:false}}

// No fallback to caller-controlled IP/device headers, cookies, user agents, or
// arbitrary forwarded chains. Accept only the platform's matching direct-edge
// values after the trusted route configuration has been confirmed.
function canonicalIP(value) {
  if(typeof value!=='string'||value!==value.trim()||value.includes('%')||value.includes(','))return null
  const version=isIP(value)
  if(version===4)return value
  if(version!==6)return null
  try{
    const normalized=new URL('http://['+value+']/').hostname.slice(1,-1)
    const mapped=/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/u.exec(normalized)
    if(!mapped)return normalized
    const a=Number.parseInt(mapped[1],16),b=Number.parseInt(mapped[2],16)
    return [a>>8,a&255,b>>8,b&255].join('.')
  }catch{return null}
}
export function edgeNetworkKey(headers,secret,now=Date.now()) {
  if(typeof secret!=='string'||!KEY.test(secret)||!Number.isSafeInteger(now)||now<0)return null
  const edge=canonicalIP(headers?.['x-vercel-forwarded-for'])
  const forwarded=canonicalIP(headers?.['x-forwarded-for'])
  if(!edge||edge!==forwarded)return null
  // Hour-scoped pseudonymous HMAC. Raw addresses never reach the database or
  // application logs. The SQL ledger uses one-minute windows, prunes previous
  // windows on the next valid call, and is bounded even when pruning is idle.
  const hour=Math.floor(now/3600000)
  return createHmac('sha256',Buffer.from(secret,'hex')).update('arnite:general-ingress:v1:'+hour+':'+edge).digest('hex')
}

export function generalIngressConfigured(env) {
  return env.ARNITE_GENERAL_MODERATION_RATE_GUARD_ENABLED==='true'&&
    env.ARNITE_GENERAL_MODERATION_RATE_GUARD_DIRECT_EDGE_CONFIRMED==='true'&&
    env.VERCEL==='1'&&env.VERCEL_ENV==='production'&&KEY.test(env.ARNITE_GENERAL_MODERATION_RATE_GUARD_KEY??'')
}

export function createGeneralIngressAdmission({backend,secret,clock=Date.now}) {
  return headers=>async({actor,session,kind})=>{
    if(!UUID.test(actor??'')||!UUID.test(session??'')||!['read','write'].includes(kind))return no403
    const network_key=edgeNetworkKey(headers,secret,clock())
    if(!network_key)return no503
    try{
      const result=await backend.rpc('arnite_general_ingress_rate_admit',{
        actor,session_ref:session,network_key,operation_kind:kind,
      })
      if(result.error)return result.error.code==='42501'?no403:no503
      if(result.data===false)return no429
      return result.data===true?null:no503
    }catch{return no503}
  }
}
