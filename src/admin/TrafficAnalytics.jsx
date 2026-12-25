import { useEffect, useState } from 'react'
import { supabase } from '../lib/supabase'
import Link from '../components/Link'

const STALE_MS = 30 * 60 * 60 * 1000
const format = new Intl.NumberFormat('en-IN')

function parseTrafficSnapshot(input, now = Date.now()) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null
  if (input.enabled === false && Object.keys(input).length===1) return { status: 'disabled' }
  const keys = ['enabled', 'window_days', 'environment', 'observed_at', 'pageviews', 'visitors']
  if (Object.keys(input).length!==keys.length || keys.some(key=>!Object.hasOwn(input,key)) ||
      input.enabled!==true || input.window_days!==7 || input.environment!=='production') return null
  if (input.observed_at===null && input.pageviews===null && input.visitors===null) return { status:'empty' }
  if (typeof input.observed_at!=='string' || input.observed_at.length>40 ||
      !Number.isInteger(input.pageviews) || input.pageviews<0 || input.pageviews>1000000000 ||
      !Number.isInteger(input.visitors) || input.visitors<0 || input.visitors>input.pageviews) return null
  const at = new Date(input.observed_at).getTime()
  if (!Number.isFinite(at) || at>now+60000) return null
  return { status:now-at>STALE_MS?'stale':'ready', at, pageviews:input.pageviews, visitors:input.visitors }
}

export default function TrafficAnalytics({ delegated = false }) {
  const [snapshot,setSnapshot]=useState({status:'loading'})
  const [reload,setReload]=useState(0)
  useEffect(()=>{
    const controller=new AbortController()
    let active=true
    const timeout=setTimeout(()=>controller.abort(),6500)
    async function read(){
      try{
        const result=await supabase.rpc(delegated ? 'arnite_coowner_traffic_snapshot' : 'arnite_owner_traffic_snapshot').abortSignal(controller.signal)
        if(!active)return
        if(result.error){setSnapshot({status:result.error.code==='PT428'?'verify':'error'});return}
        setSnapshot(parseTrafficSnapshot(result.data)||{status:'error'})
      }catch{if(active)setSnapshot({status:'error'})}
      finally{clearTimeout(timeout)}
    }
    // Defer the first request until this mount is current (including StrictMode cleanup).
    queueMicrotask(()=>{if(active)void read()})
    return ()=>{active=false;clearTimeout(timeout);controller.abort()}
  },[reload,delegated])
  const hasTotals=['ready','stale'].includes(snapshot.status)
  return <section aria-label="Website traffic analytics" className="mt-5 rounded-3xl border border-black/10 bg-white/70 p-4 shadow-sm sm:p-6">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div>
        <h2 className="text-xl font-semibold text-[#20201f]">Website traffic</h2>
        <p className="mt-1 text-sm text-[#68645e]">Vercel Analytics · Production · Last 7 days</p>
      </div>
      <button type="button" className="min-h-11 rounded-full border border-black/15 px-4 text-sm font-semibold disabled:opacity-50"
        disabled={snapshot.status==='loading'} onClick={()=>{setSnapshot({status:'loading'});setReload(n=>n+1)}}>Refresh report</button>
    </div>
    <p className="mt-2 text-sm text-[#68645e]">Opted-in public reading only; periodic verified snapshot, not live traffic or total site visitors.</p>
    {hasTotals ? <>
      <dl className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div className="rounded-2xl bg-[#f5f3ef] p-4">
          <dt className="text-sm text-[#68645e]">Page views</dt>
          <dd className="mt-1 text-3xl font-semibold tabular-nums">{format.format(snapshot.pageviews)}</dd>
        </div>
        <div className="rounded-2xl bg-[#f5f3ef] p-4">
          <dt className="text-sm text-[#68645e]">Visitors (Vercel estimate)</dt>
          <dd className="mt-1 text-3xl font-semibold tabular-nums">{format.format(snapshot.visitors)}</dd>
        </div>
      </dl>
      <p className="mt-3 text-sm text-[#68645e]">Last verified: <time dateTime={new Date(snapshot.at).toISOString()}>{new Date(snapshot.at).toLocaleString()}</time></p>
      {snapshot.status==='stale'&&<p role="status" className="mt-2 text-sm font-medium text-[#805323]">Report is older than 30 hours. The displayed totals are from the last successful check.</p>}
    </> : <p role="status" className="mt-4 text-sm text-[#68645e]">
      {snapshot.status==='loading'?'Checking for the latest report…':
        snapshot.status==='empty'?'No verified report yet. This does not mean zero views.':
        snapshot.status==='verify'?<>Verify your authenticator in <Link href="/account">Your account</Link> to see the private report.</>:
        snapshot.status==='disabled'?'The private report is not enabled yet.':'Report unavailable. No traffic totals have been assumed.'}
    </p>}
    {!delegated && <a className="mt-3 inline-block text-sm font-medium underline" href="https://vercel.com/justarnavscs-projects/arnite/analytics" target="_blank" rel="noreferrer noopener">Open official analytics</a>}
  </section>
}
