import { useEffect, useState } from 'react'
import { supabase } from '../lib/supabase'
import { Alert, Shell } from '../auth/ui'
import Link from '../components/Link'
import { emailApi, featureLabels } from './client'

const button = 'rounded-xl bg-[#28231e] px-4 py-2.5 font-semibold text-white disabled:opacity-50'
const control = 'w-full rounded-xl border border-black/20 bg-white px-3 py-2.5'
const section = 'my-5 space-y-4 rounded-2xl border border-black/10 bg-[#fffdf9] p-5'

const diagnostics = {
  missing_key: 'The Resend API key is missing.',
  missing_sender: 'Add a sender address.',
  rejected: 'Resend refused the API key. Review the key in Vercel.',
  restricted: 'Resend denied domain access. Check permissions in Resend.',
  send_only: 'The key is limited to sending. Check the domain in Resend and keep this key restricted.',
  inactive: 'Resend reports that this key is suspended or inactive. Check its status in Resend.',
  limited: 'Resend is rate limiting checks. Wait a minute and retry.',
  unavailable: 'Resend could not be reached. Retry later.',
  unlisted: 'Check the domain in Resend. Only the first page was checked.',
  missing_domain: 'The sender domain was missing from this Resend account.',
  verified: 'Resend reports a verified sender domain.',
  pending: 'Finish domain verification in Resend.',
}

async function ownerApi(action, values) {
  const { data } = await supabase.auth.getSession()
  return emailApi(action, values, data?.session?.access_token)
}

export default function NewsletterAdmin() {
  const [posts, setPosts] = useState([])
  const [category, setCategory] = useState('newsletter')
  const [subject, setSubject] = useState('')
  const [message, setMessage] = useState('')
  const [postId, setPostId] = useState('')
  const [view, setView] = useState(null)
  const [setup, setSetup] = useState(null)
  const [recent, setRecent] = useState([])
  const [available, setAvailable] = useState(false)
  const [busy, setBusy] = useState(false)
  const [checked, setChecked] = useState(false)
  const [error, setError] = useState('')
  const [note, setNote] = useState('')
  useEffect(() => {
    let active = true
    Promise.all([
      ownerApi('campaigns'),
      supabase.from('arnite_posts').select('id,title').eq('published',true).order('created_at',{ascending:false}).limit(50),
    ]).then(([a,b])=>{if(active){setAvailable(a.available);setRecent(a.campaigns);setPosts(b.data || [])}})
      .catch(error=>{if(active)setError(error.message)})
    return ()=>{active=false}
  }, [])
  function edit() { setView(null);setChecked(false);setNote('') }
  async function perform(op) {
    if(busy)return
    setBusy(true);setError('');setNote('')
    try {
      const id=op.id || view?.id
      if (op.action==='check-provider') {
        setSetup(null)
        setSetup(await ownerApi('check-provider'))
        return
      }
      if (op.action==='prune') {
        const result=await ownerApi('prune')
        setNote('Cleanup finished. Inactive email records removed: '+result.removed+'.')
        return
      }
      const data = await ownerApi(op.action,{
        ...(op.action==='prepare'?{category,subject,message,post_id:postId}:{campaign_id:id,approval:op.action==='send' && checked}),
      })
      setView(data)
      if (op.action!=='send') setChecked(false)
      if (data.delivery_warning) setError(data.delivery_warning)
      if (op.action==='send' && !data.delivery_warning)
        setNote(data.pending>0?'Batch checked. Continue only when you are ready to send the next batch.':'No more messages remain in this campaign.')
    } catch(e){setError(e.message)}
    finally{setBusy(false)}
  }
  return <Shell title="Arnite email campaigns" subtitle="Owner only. Preview a message and its confirmed audience before sending." wide>
    <Link className="underline" href="/blog">Back to the blog</Link>
    {!available && <p className="mt-4" role="status">Email sending is unavailable until the provider and sender are configured. No campaigns can send yet.</p>}
    <section className={section} aria-label="Email setup">
      <h2 className="font-bold">Resend setup</h2>
      <p className="text-sm">Check the sender domain and newsletter settings without sending an email. Browser alerts use a separate service.</p>
      <button type="button" disabled={busy} className={button} onClick={()=>void perform({action:'check-provider'})}>Check Resend</button>
      {setup && <div role="status" className="space-y-2 text-sm">
        <p>{diagnostics[setup.domain] || diagnostics.unavailable}</p>
        {!setup.validSender && <p>Set a valid ARNITE_MAIL_FROM address.</p>}
        {!setup.validPostal && <p>Set ARNITE_MAIL_POSTAL_ADDRESS to a business mailing address or PO box. It appears in every newsletter.</p>}
        {!setup.enabled && <p>Campaigns are off. After checking the sender and address, set ARNITE_NEWSLETTER_ENABLED to true and redeploy.</p>}
        <p>This check cannot confirm inbox delivery.</p>
      </div>}
    </section>
    {available && <form className={section} onSubmit={e=>{e.preventDefault();void perform({action:'prepare'})}}>
      <label className="block space-y-1">Email type
        <select className={control} value={category} onChange={e=>{setCategory(e.target.value);edit()}}>
          {Object.entries(featureLabels).map(([key,label])=><option key={key} value={key}>{label}</option>)}
        </select>
      </label>
      {category==='newsletter' ? <>
        <label className="block space-y-1">Subject<input className={control} required maxLength={120} value={subject} onChange={e=>{setSubject(e.target.value);edit()}} /></label>
        <label className="block space-y-1">Plain-text message<textarea className={control} required maxLength={6000} rows={7} value={message} onChange={e=>{setMessage(e.target.value);edit()}} /></label>
      </> : <label className="block space-y-1">Published article
        <select required className={control} value={postId} onChange={e=>{setPostId(e.target.value);edit()}}>
          <option value="">Choose an article</option>
          {posts.map(post=><option key={post.id} value={post.id}>{post.title}</option>)}
        </select>
      </label>}
      <button className={button} disabled={busy}>Preview message and audience</button>
    </form>}
    {view && <section className={section} aria-label="Campaign preview">
      <p><strong>From:</strong> {view.sender}</p>
      <p><strong>Subject:</strong> {view.subject}</p>
      <p className="whitespace-pre-wrap break-words rounded-lg bg-white p-3">{view.text}</p>
      <p role="status">Confirmed audience at preview: <strong>{view.total}</strong>. Recipients who withdraw are skipped.</p>
      {typeof view.pending==='number' && <p>Pending: {view.pending}. Accepted by provider: {view.accepted}. Skipped: {view.skipped}. Failed: {view.failed}{view.expired?'. Campaign expired.':'.'}</p>}
      {available && !!view.total && !view.expired && (view.pending===undefined || view.pending>0) &&
        <label className="flex min-h-11 items-center gap-2">
          <input type="checkbox" checked={checked} onChange={e=>setChecked(e.target.checked)} />
          I approve this message for readers who confirmed this type of email.
        </label>}
      <div className="flex flex-wrap gap-3">
        {available && !!view.total && !view.expired && (view.pending===undefined || view.pending>0) &&
          <button type="button" className={button} disabled={busy || !checked} onClick={()=>void perform({action:'send'})}>
            {view.approved_at?'Send next batch':'Approve and send first batch'}
          </button>}
        <button type="button" className="min-h-11 rounded-lg border border-black/20 px-3 disabled:opacity-50" disabled={busy} onClick={()=>void perform({action:'status'})}>Refresh status</button>
      </div>
    </section>}
    <div className={section}>
      <h2 className="font-bold">Recent campaigns</h2>
      {!recent.length && <p className="text-sm">No earlier campaigns to resume.</p>}
      {recent.map(c=><button key={c.id} type="button" className="block text-left underline" disabled={busy} onClick={()=>void perform({action:'status',id:c.id})}>{c.subject}</button>)}
      <button type="button" className="block text-left text-sm underline" disabled={busy} onClick={()=>void perform({action:'prune'})}>Clean up expired email records</button>
    </div>
    {note && <p role="status">{note}</p>}
    <Alert>{error}</Alert>
  </Shell>
}
