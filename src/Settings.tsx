import { useState, useEffect } from 'react'
import { ArrowLeft, ArrowUpRight, Bell, Check, ChevronRight, Download, Laptop, RotateCcw, ShieldCheck, Smartphone, UserRound, Wifi, WifiOff, type LucideIcon } from 'lucide-react'
import { defaults, readPreferences, savePreferences, type Preferences } from './preferences'
import { supportsTouchVibration } from './touch-feedback'
import { canPrompt, promptInstall } from './install'
import { isAndroidApp } from './lib/android.js'
import { Mark } from './components/Mark'

const options: [keyof Preferences, string, string][] = [
  ['solid', 'Reduce transparency', 'Use opaque panels instead of glass.'],
  ['reduced', 'Reduce motion', 'Turn off transitions and smooth scrolling.'],
  ['large', 'Larger text', 'Increase the reading size across Arnite.'],
  ['contrast', 'Higher contrast', 'Deepen text and strengthen outlines.'],
]
function Row({ href, label, Icon }: { href:string, label:string, Icon:LucideIcon }) {
  return <a href={href} className="setting-row"><Icon size={20}/>{label}<ChevronRight size={17}/></a>
}
function Install() {
  const [ready, setReady] = useState(canPrompt)
  const [promptPending, setPromptPending] = useState(false)
  const [installed, setInstalled] = useState(() => matchMedia('(display-mode: standalone)').matches ||
    (navigator as Navigator & { standalone?: boolean }).standalone === true || document.referrer.startsWith('android-app://me.arnite.studio'))
  const [notice, setNotice] = useState('')
  useEffect(() => {
    const available = () => setReady(true)
    const done = () => setInstalled(true)
    window.addEventListener('arnite-install-ready', available)
    window.addEventListener('appinstalled', done)
    return () => {
      window.removeEventListener('arnite-install-ready', available)
      window.removeEventListener('appinstalled', done)
    }
  }, [])
  async function install() {
    if (promptPending) return
    setPromptPending(true)
    try {
      const result = await promptInstall()
      setNotice(result === 'accepted' ? 'Installation requested.' : 'You can install later from your browser menu.')
    } catch { setNotice('Use the browser menu to install instead.') }
    finally { setReady(canPrompt()); setPromptPending(false) }
  }
  if (isAndroidApp) return <section>
      <h2><Smartphone/> Arnite for Android</h2>
      <p className="inline-status"><Check/> Installed on this device</p>
      <p>The portfolio and appearance settings are included in this app. New app builds are available from the Arnite website.</p>
      <a className="solid-btn" href="https://www.arnite.me/install">Check for updates <ArrowUpRight size={16}/></a>
    </section>
  return <>
    <section>
      <h2><Smartphone/> Android app</h2>
      <p>Open the live portfolio from your home screen. The app uses your browser and requests no device permissions. Website updates arrive when you reopen or refresh online.</p>
      <a className="solid-btn" download href="/downloads/Arnite.apk"><Download size={18}/> Download APK</a>
      <p className="fine">Version 1.0.0 · Android 8 or newer · <a href="/downloads/Arnite.apk.sha256">SHA-256 checksum</a></p>
      <details><summary>About this download</summary><p>This signed APK comes directly from Arnite. Android may ask you to allow installation from this source. A compatible browser opens the verified site full screen. Other browsers may show their address bar. Native app changes require a new APK.</p></details>
    </section>
    <section>
      <h2><Laptop/> Install from your browser</h2>
      {installed ? <p className="inline-status"><Check/> Running as an app</p> : <>
        {ready && <button className="solid-btn" type="button" disabled={promptPending} aria-busy={promptPending} onClick={install}><Download size={18}/>{promptPending ? 'Waiting for browser…' : 'Install web app'}</button>}
        <p>On Android or desktop, open the browser menu and choose <strong>Install app</strong> or <strong>Add to Home screen</strong> where supported.</p>
        <p>On iPhone or iPad, open Safari, tap <strong>Share</strong>, then <strong>Add to Home Screen</strong>.</p>
      </>}
      <p role="status">{notice}</p>
    </section>
  </>
}
export default function Settings({ install }: { install:boolean }) {
  const [prefs, setPrefs] = useState(readPreferences)
  const [notice, setNotice] = useState('')
  const [online, setOnline] = useState(navigator.onLine)
  const [updating, setUpdating] = useState(false)
  useEffect(() => {
    document.title = (install ? 'Install' : 'Settings') + ' | The Studio ArnX'
    const sync = () => setOnline(navigator.onLine)
    window.addEventListener('online', sync)
    window.addEventListener('offline', sync)
    return () => { window.removeEventListener('online', sync); window.removeEventListener('offline', sync) }
  }, [install])
  function change(next: Preferences) {
    setPrefs(next)
    setNotice(savePreferences(next) ? 'Saved on this device.' : 'Storage is unavailable. Changes apply to this tab only.')
  }
  async function refresh() {
    setUpdating(true)
    try {
      const registration = await navigator.serviceWorker?.getRegistration()
      if (registration) await registration.update()
      const response = await fetch('/', { cache:'no-store', credentials:'omit' })
      if (!response.ok) throw new Error()
      location.replace('/')
    } catch { setNotice('Could not refresh. Check your connection and try again.'); setUpdating(false) }
  }
  return <div className="portal"><main className="preferences">
    <header><a href="/"><ArrowLeft size={17}/> Portfolio</a><Mark/><span>{online ? <Wifi size={17}/> : <WifiOff size={17}/>}{online ? 'Online':'Offline'}</span></header>
    <h1>{install ? 'Install Arnite' : 'Settings'}</h1>
    <nav className="switcher" aria-label="App options">
      <a href="/settings" aria-current={!install ? 'page':undefined}>Settings</a>
      <a href="/install" aria-current={install ? 'page':undefined}>Install</a>
    </nav>
    {install ? <Install/> : <>
      <section><h2>Appearance</h2>
        {options.map(([key, label, hint]) => <label key={key} className="setting-row">
          <span>{label}<small>{hint}</small></span>
          <input type="checkbox" role="switch" checked={prefs[key]} aria-label={label}
            onChange={event => change({ ...prefs, [key]:event.target.checked })}/>
        </label>)}
        <button onClick={() => change({...defaults, ads:prefs.ads, haptics:prefs.haptics})} className="reset"><RotateCcw size={16}/> Reset appearance</button>
        <p role="status">{notice}</p>
      </section>
      <section><h2>Touch feedback</h2>
        {supportsTouchVibration() ? <label className="setting-row">
          <span>Vibration feedback<small>Give supported touch controls a short pulse. Off by default.</small></span>
          <input type="checkbox" role="switch" aria-label="Vibration feedback" checked={prefs.haptics}
            onChange={event => change({ ...prefs, haptics:event.target.checked })}/>
        </label> : <p>This browser doesn’t offer touch vibration. Visual feedback is still available.</p>}
      </section>
      <section><h2>Account &amp; privacy</h2>
        {!isAndroidApp && <label className="setting-row">
          <span>Allow Google ads<small>Off by default. Google may receive browser data and use cookies on future homepage visits. <a className="underline" href="/privacy">Privacy details</a></small></span>
          <input type="checkbox" role="switch" aria-label="Allow Google ads" checked={prefs.ads}
            onChange={event => change({ ...prefs, ads:event.target.checked })}/>
        </label>}
        <Row Icon={UserRound} label={isAndroidApp ? 'Your account (web browser)' : 'Your account'} href="/account"/>
        <Row Icon={Bell} label={isAndroidApp ? 'Browser notifications (web browser)' : 'Browser notifications'} href="/browser-notifications"/>
        <Row Icon={ShieldCheck} label="Privacy & data collection" href="/privacy"/>
      </section>
      <section><h2>Updates</h2><p>{isAndroidApp
        ? 'The included portfolio opens offline, even on first launch. Live edits and the blog need a connection. Sign-in and browser alerts use your browser.'
        : 'After the first successful online visit, the installed web app can open the public portfolio offline. Sign-in, blog posts and live edits need a connection.'}</p>
        <button className="solid-btn" onClick={refresh} disabled={!online || updating}>{updating ? 'Refreshing…' : 'Refresh portfolio'}<ArrowUpRight size={17}/></button>
      </section>
    </>}
  </main></div>
}
