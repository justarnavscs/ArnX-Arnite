import { useEffect, useState } from 'react'
import { Alert, Shell } from '../auth/ui'
import Link from '../components/Link'
import { emailApi, featureLabels } from './client'

const button = 'rounded-xl bg-[#28231e] px-4 py-2.5 font-semibold text-white disabled:opacity-50'
const control = 'w-full rounded-xl border border-black/20 bg-white px-3 py-2.5'
const card = 'my-5 space-y-3 rounded-2xl border border-black/10 bg-[#fffdf9] p-5'
export function NewsletterSignup() {
  const [available, setAvailable] = useState(null)
  const [email, setEmail] = useState('')
  const [newsletter, setNewsletter] = useState(false)
  const [postAlerts, setPostAlerts] = useState(false)
  const [state, setState] = useState({ busy:false, error:'', note:'' })
  useEffect(() => {
    const controller = new AbortController()
    fetch('/api/newsletter', { cache:'no-store', signal:controller.signal })
      .then(response => response.ok ? response.json() : null)
      .then(data => setAvailable(data?.available === true))
      .catch(error => { if (error.name!=='AbortError') setAvailable(false) })
    return () => controller.abort()
  }, [])
  async function request(event) {
    event.preventDefault()
    if (state.busy || !available) return
    setState({busy:true,error:'',note:''})
    try {
      await emailApi('subscribe',{email,newsletter,post_alerts:postAlerts})
      setState({busy:false,error:'',note:'Check your inbox for a confirmation link. Your choices won’t be added unless you confirm.'})
      setEmail('');setNewsletter(false);setPostAlerts(false)
    } catch (error) { setState({busy:false,error:error.message,note:''}) }
  }
  return <section className={card} aria-labelledby="email-updates">
    <h2 id="email-updates" className="text-xl font-bold">Get Arnite by email</h2>
    <p className="text-sm text-[#68645e]">{available === null ? 'Checking email availability…' : available ? 'Choose either or both. No account required.' : 'Email subscriptions are not open yet.'}</p>
    {available && <form className="space-y-3" onSubmit={request}>
      <label className="block space-y-1"><span className="text-sm font-semibold">Email address</span>
        <input className={control} type="email" autoComplete="email" required maxLength={254} value={email} onChange={e=>setEmail(e.target.value)} />
      </label>
      <label className="flex min-h-11 items-center gap-2"><input type="checkbox" checked={newsletter} onChange={e=>setNewsletter(e.target.checked)} /> {featureLabels.newsletter}</label>
      <label className="flex min-h-11 items-center gap-2"><input type="checkbox" checked={postAlerts} onChange={e=>setPostAlerts(e.target.checked)} /> {featureLabels.post_alerts}</label>
      <p className="text-sm text-[#68645e]">We use your email to confirm your choices and send only the updates you select. Every email lets you stop. <Link href="/privacy" className="underline">Privacy and data collection</Link></p>
      <button className={button} disabled={state.busy || (!newsletter&&!postAlerts)}>{state.busy?'Requesting…':'Send me a confirmation link'}</button>
    </form>}
    {state.note && <p className="text-sm font-semibold" role="status">{state.note}</p>}
    <Alert>{state.error}</Alert>
  </section>
}

function readLink() {
  const p = new URLSearchParams(window.location.hash.slice(1))
  return { confirm:p.get('confirm'), manage:p.get('manage') }
}

export function NewsletterPreferences() {
  const [link, setLink] = useState(readLink)
  const [current, setCurrent] = useState(null)
  const [state, setState] = useState({busy:Boolean(link.manage),error:'',note:''})
  useEffect(() => {
    if (window.location.hash) window.history.replaceState(window.history.state, '',window.location.pathname)
  }, [])
  useEffect(() => {
    if (!link.manage) return
    let active=true
    emailApi('preferences',{token:link.manage}).then(data => {
      if(active){setCurrent(data);setState(previous=>({...previous,busy:false,error:''}))}
    }).catch(error=>{if(active)setState(previous=>({...previous,busy:false,error:error.message}))})
    return ()=>{active=false}
  }, [link.manage])
  async function confirm() {
    setState({busy:true,error:'',note:''})
    try {
      const data = await emailApi('confirm',{token:link.confirm})
      setCurrent(data)
      setState({busy:false,error:'',note:'Your choices are confirmed. Use this page or the link in any email to manage them.'})
      setLink({manage:data.manage_token,confirm:null})
    }catch(error){setState({busy:false,error:error.message,note:''})}
  }
  async function stop(news,alerts) {
    setState({busy:true,error:'',note:''})
    try {
      const data = await emailApi('withdraw',{token:link.manage,stop_newsletter:news,stop_alerts:alerts})
      setCurrent(data)
      setState({busy:false,error:'',note:'Your preferences have been updated.'})
    }catch(error){setState({busy:false,error:error.message,note:''})}
  }
  return <Shell title="Arnite email preferences">
    <Link className="underline" href="/blog">Back to the blog</Link>
    {link.confirm && <div className={card}>
      <p>Confirm the email choices listed in the message you received, or leave this page to make no change.</p>
      <button className={button} type="button" disabled={state.busy} onClick={confirm}>Confirm my choices</button>
    </div>}
    {current && <div className={card}>
      <ul className="space-y-2">
        {Object.entries(featureLabels).map(([key,label])=><li className="flex flex-wrap items-center justify-between gap-2" key={key}>
          <span>{label}: {current[key]?'On':'Off'}</span>
          {current[key] && <button className="min-h-11 rounded-lg border border-black/15 px-3 underline disabled:opacity-60" type="button" disabled={state.busy} onClick={()=>stop(key==='newsletter',key==='post_alerts')}>Stop {key==='newsletter'?'newsletters':'post alerts'}</button>}
        </li>)}
      </ul>
      {(current.newsletter || current.post_alerts) && <button className={button} type="button" disabled={state.busy} onClick={()=>stop(true,true)}>Unsubscribe from all</button>}
      <p className="text-sm text-[#68645e]">To turn on another update, choose it on the <Link className="underline" href="/blog">blog</Link> and confirm by email.</p>
    </div>}
    {!link.confirm && !link.manage && <p className="mt-4">Open the preferences link from an Arnite email. To sign up, go to the blog.</p>}
    {state.busy && <p role="status">Working…</p>}
    {state.note && <p role="status">{state.note}</p>}
    <Alert>{state.error}</Alert>
  </Shell>
}
