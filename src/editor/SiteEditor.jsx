import { useEffect, useRef, useState } from 'react'
import Portfolio from '../Portfolio'
import { Alert, Shell } from '../auth/ui'
import { authResult, supabase } from '../lib/supabase'
import { homeFields, knownFields, limits, resolveField, sameContent, validateField } from './fields'

const columns = 'stage,revision,content'
const action = 'inline-flex min-h-11 items-center justify-center rounded-xl border border-black/25 bg-white px-3 py-2 text-sm font-bold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#806342] disabled:opacity-50'
const primary = action + ' !bg-[#252421] text-white'
const control = 'w-full rounded-xl border border-black/25 bg-white p-3 text-sm focus-visible:outline-2 focus-visible:outline-[#806342]'

function readVersion(rows, stage) {
  const row = rows.find((entry) => entry.stage === stage)
  return Number.isInteger(row?.revision) ? { revision: row.revision, content: knownFields(row.content) } : null
}

function EditField({ id, content, onApply, onClose }) {
  const field = homeFields[id]
  const [value, setValue] = useState(() => resolveField(content, id))
  const [error, setError] = useState('')
  const dialog = useRef(null)
  useEffect(() => { dialog.current.showModal() }, [])
  function apply(event) {
    event.preventDefault()
    const validated = validateField(field.kind, value)
    if (!validated) {
      setError(field.kind === 'text' ? 'Enter some text on one line.' : 'Enter an HTTPS URL or a path on this site, such as /blog.')
      return
    }
    onApply(id, validated)
  }

  return (
    <dialog ref={dialog} aria-labelledby="edit-field-title" className="m-auto max-h-[85vh] w-[min(92vw,36rem)] rounded-2xl border border-black/20 bg-[#f5f3ef] p-5 text-[#20201f] shadow-2xl backdrop:bg-black/60" onClose={onClose}>
      <form className="space-y-4" onSubmit={apply}>
        <h2 id="edit-field-title" className="text-xl font-black">Edit homepage field</h2>
        <label className="block break-words text-sm font-semibold" htmlFor="arnite-field-value">{field.label}</label>
        <textarea id="arnite-field-value" rows={field.kind === 'text' ? 3 : 2} className={control} maxLength={limits[field.kind]} value={value} onChange={(event) => { setValue(event.target.value.replace(/\r?\n/g, ' ')); setError('') }} />
        <Alert>{error}</Alert>
        <div className="flex flex-wrap gap-2">
          <button className={primary} type="submit">Apply to preview</button>
          <button className={action} type="button" onClick={() => { setValue(field.value); setError('') }}>Use original value</button>
          <button className={action} type="button" onClick={() => dialog.current.close()}>Cancel</button>
        </div>
      </form>
    </dialog>
  )
}

export default function SiteEditor({ canPublish = true, accountBack = false, delegatedPublish = false }) {
  const [state, setState] = useState({ loading: true })
  const [attempt, setAttempt] = useState(0)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  const [current, setCurrent] = useState({})
  const [fieldId, setFieldId] = useState('')
  const [match, setMatch] = useState('')
  const [showOutline, setShowOutline] = useState(true)
  const dirty = Boolean(state.draft && !sameContent(state.draft.content, current))
  const unpublished = Boolean(state.live && state.draft && !sameContent(state.live.content, state.draft.content))

  useEffect(() => {
    const controller = new AbortController()
    async function load() {
      try {
        const rows = authResult(await supabase.from('arnite_site_versions').select(columns).abortSignal(controller.signal))
        const draft = readVersion(rows, 'draft')
        const live = readVersion(rows, 'published')
        if (!draft || !live) throw new Error('Editor versions unavailable')
        if (controller.signal.aborted) return
        setCurrent(draft.content)
        setState({ draft, live })
      } catch {
        if (!controller.signal.aborted) setState({ failed: true })
      }
    }
    void load()
    return () => controller.abort()
  }, [attempt])

  useEffect(() => {
    if (!dirty) return undefined
    const warn = (event) => {
      event.preventDefault()
      event.returnValue = true
    }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [dirty])

  async function save(publish) {
    if (publish && !canPublish) return
    setBusy(true)
    setError('')
    setNotice('')
    try {
      if (publish) {
        const rows = authResult(await supabase.rpc(delegatedPublish ? 'arnite_coowner_publish_site_draft' : 'arnite_publish_site_draft', {
          expected_draft: state.draft.revision,
          expected_live: state.live.revision,
        }))
        const live = readVersion(rows, 'published')
        if (!live) throw new Error('Publication not confirmed')
        setState({ ...state, live })
        setNotice('Published. Visitors will see the new copy when they reload.')
      } else {
        const row = authResult(await supabase.from('arnite_site_versions').update({ content: current })
          .eq('stage', 'draft').eq('revision', state.draft.revision).select(columns).maybeSingle())
        if (!row) throw Object.assign(new Error('Draft changed'), { code: 'PT409' })
        const draft = readVersion([row], 'draft')
        if (!draft) throw new Error('Save not confirmed')
        setState({ ...state, draft })
        setNotice('Private draft saved. The public homepage is unchanged.')
      }
    } catch (reason) {
      setError(reason?.code === 'PT428' && delegatedPublish
        ? 'Verify a fresh authenticator in Your account, then review and publish again.'
        : reason?.code === 'PT409'
        ? 'Another tab changed this draft or the live homepage. Reload versions before saving.'
        : 'The server did not confirm this change. Your preview is still available.')
    } finally {
      setBusy(false)
    }
  }

  function reload() {
    if (dirty && !window.confirm('Discard unsaved preview edits and reload from the server?')) return
    setState({ loading: true })
    setNotice('')
    setError('')
    setAttempt((n) => n + 1)
  }

  if (state.loading || state.failed) return (
    <Shell title="Visual site editor">
      {state.loading ? <p>Loading draft…</p> : <>
        <Alert>Couldn’t load the editor. It needs the site editor migration and an owner session.</Alert>
        <button className={action + ' mt-4'} onClick={reload}>Try again</button>
      </>}
    </Shell>
  )

  const query = match.trim().toLowerCase()
  const fields = Object.entries(homeFields).filter(([key, field]) =>
    !query || (field.label + ' ' + resolveField(current, key)).toLowerCase().includes(query))
  return (
    <div className="bg-[#f5f3ef] text-[#20201f]">
      <section aria-label="Visual site editor controls" className="relative z-[60] border-b border-black/20 bg-[#f5f3ef] px-4 py-4 md:sticky md:top-0">
        <div className="mx-auto max-w-7xl space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-3">
              <h1 className="text-lg font-black">Visual site editor</h1>
              <a className="text-sm font-bold underline" href={accountBack ? "/account" : "/admin"} onClick={(event) => {
                if (dirty && !window.confirm('Leave without saving changes to your preview?')) event.preventDefault()
              }}>{accountBack ? 'Back to your account' : 'Back to admin'}</a>
            </div>
            <div className="flex flex-wrap gap-2">
              <button className={action} disabled={busy || !dirty} onClick={() => void save(false)}>Save private draft</button>
              {canPublish && <button className={primary} disabled={busy || dirty || !unpublished} onClick={() => {
                if (window.confirm('Publish this saved draft to the public Arnite homepage?')) void save(true)
              }}>Publish draft</button>}
              <button className={action} disabled={busy} onClick={reload}>Reload versions</button>
            </div>
          </div>
          <p className="text-sm">Click outlined text or the logo in the preview. Use the field list to edit destinations and image descriptions. The public page does not change until you publish.</p>
          <div className="grid items-end gap-2 sm:grid-cols-[1fr_1.3fr_auto]">
            <label className="text-sm font-semibold">Find a field
              <input className={control} type="search" value={match} onChange={(event) => setMatch(event.target.value)} />
            </label>
            <label className="text-sm font-semibold">Edit a field
              <select aria-label="Edit a field" className={control} value="" disabled={busy || !fields.length} onChange={(event) => setFieldId(event.target.value)}>
                <option value="">{fields.length ? 'Choose a field' : 'No matching fields'}</option>
                {fields.map(([id, field]) => <option key={id} value={id}>{field.label}</option>)}
              </select>
            </label>
            <button aria-pressed={showOutline} className={action} onClick={() => setShowOutline(!showOutline)}>{showOutline ? 'Hide outlines' : 'Show outlines'}</button>
          </div>
          <p aria-live="polite" className="text-sm font-semibold">{busy ? 'Waiting for the server…' : notice || (dirty ? 'Unsaved preview changes' : unpublished ? 'Saved draft differs from the live homepage' : 'Draft matches the live homepage')}</p>
          <Alert>{error}</Alert>
        </div>
      </section>
      <div className={showOutline ? 'arnite-preview-outlines' : undefined}>
        <Portfolio content={current} preview onField={busy ? undefined : setFieldId} />
      </div>
      {fieldId && <EditField key={fieldId} id={fieldId} content={current} onClose={() => setFieldId('')} onApply={(key, value) => {
        setCurrent((previous) => knownFields({ ...previous, [key]: value }))
        setNotice('')
        setFieldId('')
      }} />}
    </div>
  )
}
