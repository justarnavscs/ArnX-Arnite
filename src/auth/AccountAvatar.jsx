import { useEffect, useRef, useState } from 'react'
import { supabase } from '../lib/supabase'
import { Alert, Button } from './ui'
import { avatarUiMode } from './avatar-access.js'

const FILE_LIMIT = 1_000_000
const DISPLAY_LIMIT = 66_668
const settings = {
  general: import.meta.env.VITE_ARNITE_ACCOUNT_AVATARS,
  pilot: import.meta.env.VITE_ARNITE_AVATAR_OWNER_PILOT,
  until: import.meta.env.VITE_ARNITE_AVATAR_OWNER_PILOT_UNTIL,
}
const photoTypes = { jpg:'image/jpeg', jpeg:'image/jpeg', png:'image/png', webp:'image/webp' }
const extensionOf = file => file?.name?.split('.').pop()?.toLowerCase() || ''

const uploadLimitMessages=Object.freeze({
  'upload-burst':'Several uploads were attempted recently. Wait up to two minutes.',
  'remove-burst':'Several removals were attempted recently. Wait up to one minute.',
  'account-daily':'Daily account upload limit reached. Uploads reset at midnight UTC; removal remains available.',
  'site-daily':'Daily site upload limit reached. Uploads reset at midnight UTC; removal remains available.',
  capacity:'Photo storage capacity is full. Try after cleanup.',
})
const processingMessage='This photo could not be processed. Export a still JPEG, PNG or WebP no larger than 1 MB and try again.'
const inputMessage='Choose a JPEG, PNG or WebP image no larger than 1 MB.'
const knownAvatarMessages=new Set([
  ...Object.values(uploadLimitMessages), processingMessage, inputMessage,
  'Sign in again to manage your photo.','Too many photo changes. Try again later.',
  'This photo could not be processed.','Photo changed in another tab. Reload first.',
  'Photo service unavailable. Reload before trying again.','Photo temporarily unavailable.',
])
const safeAvatarMessage=error=>knownAvatarMessages.has(error?.message) ? error.message : 'Photo temporarily unavailable.'

async function requestAvatar(userId, action, image, signal) {
  const { data, error } = await supabase.auth.getSession()
  if (error || data.session?.user.id !== userId) throw new Error('Sign in again to manage your photo.')
  const response = await fetch('/api/avatar', {
    method: 'POST', signal, cache: 'no-store', credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + data.session.access_token },
    body: JSON.stringify(action === 'replace' ? { action, ...image } : { action }),
  })
  if (!response.ok) {
    if (response.status === 401 || response.status === 403) throw Object.assign(new Error('Sign in again to manage your photo.'), { sessionUnavailable: true })
    if (response.status === 429) {
      let reason
      try { reason=(await response.json())?.reason } catch { /* generic fallback */ }
      throw new Error(typeof reason==='string' && Object.hasOwn(uploadLimitMessages,reason) ? uploadLimitMessages[reason] : 'Too many photo changes. Try again later.')
    }
    if (response.status === 400) throw new Error(inputMessage)
    if (response.status === 422) throw new Error(processingMessage)
    if (response.status === 409) throw new Error('Photo changed in another tab. Reload first.')
    throw new Error('Photo service unavailable. Reload before trying again.')
  }
  const { image: saved, photoPresent, temporarilyUnavailable } = await response.json()
  if (saved === null) return { src: null, present: photoPresent === true, unavailable: temporarilyUnavailable === true }
  if (typeof saved !== 'string' || saved.length > DISPLAY_LIMIT || !/^[A-Za-z0-9+/]+={0,2}$/u.test(saved)) {
    throw new Error('Photo temporarily unavailable.')
  }
  return { src: 'data:image/webp;base64,' + saved, present: true, unavailable: false }
}

function toBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = reject
    reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result.split(',')[1] : '')
    reader.readAsDataURL(file)
  })
}

export default function AccountAvatar({userId,name,role}) {
  const [now,setNow]=useState(()=>Date.now())
  const mode=avatarUiMode(settings,role,now)
  useEffect(()=>{
    if(mode!=='pilot') return
    const id=setTimeout(()=>setNow(Date.now()),Math.max(1,Date.parse(settings.until)-Date.now()+1))
    return ()=>clearTimeout(id)
  },[mode])
  if(!mode) return null
  return <PrivateAvatarControls key={userId} userId={userId} name={name} pilot={mode==='pilot'} />
}

function PrivateAvatarControls({ userId, name, pilot }) {
  const inFlight = useRef(false)
  const [selected, setSelected] = useState(null)
  const [image, setImage] = useState(null)
  const [hasPhoto, setHasPhoto] = useState(false)
  const [busy, setBusy] = useState('Loading…')
  const [error, setError] = useState('')
  const [status, setStatus] = useState('')
  const [available, setAvailable] = useState(false)
  const initials = String(name || '').trim().split(/\s+/u).slice(0, 2)
    .map(word => String.fromCodePoint(word.codePointAt(0) || 65)).join('').toLocaleUpperCase()

  useEffect(() => {
    const controller = new AbortController()
    requestAvatar(userId, 'read', null, controller.signal).then(photo => {
      if (!controller.signal.aborted) {
        setImage(photo.src)
        setHasPhoto(photo.present)
        setAvailable(true)
        if (photo.unavailable) setError('Photo temporarily unavailable. You can still remove it.')
      }
    }).catch(error => {
      if (!controller.signal.aborted) setError(safeAvatarMessage(error))
    }).finally(() => {
      if (!controller.signal.aborted) setBusy('')
    })
    return () => controller.abort()
  }, [userId])

  async function update(action, file) {
    if (inFlight.current || busy || !available) return
    setStatus('')
    setError('')
    if (action === 'replace' && (!Object.hasOwn(photoTypes, extensionOf(file)) || photoTypes[extensionOf(file)] !== file?.type || !file.size || file.size > FILE_LIMIT)) {
      setError('Choose a JPEG, PNG or WebP image no larger than 1 MB.')
      return
    }
    inFlight.current = true
    setBusy(action === 'remove' ? 'Removing…' : 'Saving…')
    try {
      const photo = await requestAvatar(userId, action, file ? { image: await toBase64(file), extension: extensionOf(file), mime: file.type } : null)
      setImage(photo.src)
      setHasPhoto(photo.present)
      setSelected(null)
      setStatus(action === 'remove' ? 'Profile photo removed.' : 'Profile photo saved.')
    } catch (err) {
      if (err?.sessionUnavailable) { setImage(null); setHasPhoto(false); setAvailable(false); setSelected(null) }
      setError(safeAvatarMessage(err))
    } finally {
      inFlight.current = false
      setBusy('')
    }
  }

  return <section aria-labelledby="account-avatar-title" className="mb-4 rounded-2xl border border-black/10 bg-white/60 p-6">
    <h2 id="account-avatar-title" className="mb-3 font-semibold">Profile photo</h2>
    {pilot && <p className="mb-2 text-sm">Owner-only pilot. Keep any test image non-personal and remove it before the pilot ends.</p>}
    <div className="flex flex-wrap items-center gap-4">
      <div aria-hidden="true" className="grid h-16 w-16 place-items-center overflow-hidden rounded-full bg-[#ecdfcc] text-lg font-semibold text-[#4e3929]">
        {image ? <img alt="" width="64" height="64" className="h-16 w-16 object-cover" src={image} onError={() => setImage(null)} /> : initials}
      </div>
      <div>
        <label htmlFor="account-avatar-file" className="block font-semibold">Choose a private profile photo</label>
        <p id="account-avatar-hint" className="mb-1 text-sm">JPEG, PNG or WebP up to 1 MB. Only the resized photo is kept. Upload attempts are limited; removal is separate.</p>
        <input id="account-avatar-file" type="file" aria-describedby="account-avatar-hint" className="min-h-11 w-full max-w-64"
          accept="image/jpeg,image/png,image/webp" disabled={Boolean(busy) || !available} onChange={event => {
            const file = event.currentTarget.files?.[0]
            event.currentTarget.value = ''
            setError('')
            setStatus('')
            if (file && Object.hasOwn(photoTypes, extensionOf(file)) && photoTypes[extensionOf(file)] === file.type && file.size > 0 && file.size <= FILE_LIMIT) setSelected(file)
            else {
              setSelected(null)
              if (file) setError('Choose a JPEG, PNG or WebP image no larger than 1 MB.')
            }
          }} />
      </div>
    </div>
    {selected && <div className="mt-4 space-y-2"><p className="text-sm">Photo selected ({Math.ceil(selected.size/1024)} KB). Only you will see the saved photo.</p><Button disabled={Boolean(busy)} onClick={() => void update('replace', selected)}>Save photo</Button><Button variant="secondary" disabled={Boolean(busy)} onClick={() => setSelected(null)}>Cancel photo change</Button></div>}
    {hasPhoto && <Button variant="secondary" disabled={Boolean(busy)} onClick={() => void update('remove')}>Remove photo</Button>}
    {error && <Alert>{error}</Alert>}
    {(busy || status) && <p role="status" className="mt-2 text-sm">{busy || status}</p>}
  </section>
}
