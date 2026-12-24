import { useEffect, useState } from 'react'
import { BookOpen, House, RefreshCw, Settings2, WifiOff, ArrowUpRight } from 'lucide-react'
import { Mark } from './Mark'
import './android-chrome.css'

const tabs = [
  { href: '/', label: 'Home', Icon: House },
  { href: '/blog', label: 'Blog', Icon: BookOpen },
  { href: '/settings', label: 'Settings', Icon: Settings2 },
]

export function AndroidChrome({ path, children }) {
  const [online, setOnline] = useState(() => navigator.onLine)
  useEffect(() => {
    const sync = () => setOnline(navigator.onLine)
    window.addEventListener('online', sync)
    window.addEventListener('offline', sync)
    return () => {
      window.removeEventListener('online', sync)
      window.removeEventListener('offline', sync)
    }
  }, [])
  const active = path.startsWith('/blog') ? '/blog' : path === '/install' ? '/settings' : path
  return <div className="native-app">
    {!online && <div className="native-offline-strip" role="status"><WifiOff size={16} aria-hidden="true"/> Offline · portfolio available</div>}
    {children}
    <nav className="native-tabs" aria-label="Arnite app">
      {tabs.map(({href, label, Icon}) => <a key={href} href={href} aria-current={active === href ? 'page' : undefined}>
        <Icon size={21} aria-hidden="true"/><span>{label}</span>
      </a>)}
    </nav>
  </div>
}

export function AndroidConnectionPage({ retry }) {
  const [online, setOnline] = useState(() => navigator.onLine)
  useEffect(() => {
    const sync = () => setOnline(navigator.onLine)
    window.addEventListener('online', sync)
    window.addEventListener('offline', sync)
    return () => {
      window.removeEventListener('online', sync)
      window.removeEventListener('offline', sync)
    }
  }, [])
  return <section className="native-connection" aria-labelledby="native-connection-title">
    <div className="native-connection-mark"><Mark/><span><WifiOff size={19} aria-hidden="true"/></span></div>
    <p className="native-eyebrow">ARNITE · CONNECTION</p>
    <h1 id="native-connection-title">{online ? 'Couldn’t connect' : 'You’re offline'}</h1>
    <p>{online ? 'The live blog isn’t responding right now.' : 'Connect to Wi-Fi or mobile data to read the live blog.'} Your downloaded portfolio and appearance settings are still available.</p>
    <button type="button" className="native-primary" onClick={retry}><RefreshCw size={18} aria-hidden="true"/> Try again</button>
    <a className="native-secondary" href="/">Open the portfolio</a>
  </section>
}

export function AndroidBrowserHandoff({ path }) {
  // The in-app document is never an authentication or recovery surface.
  const destination = new URL(path, 'https://www.arnite.me/')
  const href = destination.origin === 'https://www.arnite.me' ? destination.origin + destination.pathname : 'https://www.arnite.me/signin'
  return <section className="native-connection">
    <div className="native-connection-mark"><Mark/></div>
    <p className="native-eyebrow">ARNITE · ACCOUNT</p>
    <h1>Continue securely in your browser</h1>
    <p>Accounts, verification and private settings use Arnite’s website. No password or account session is kept inside this app.</p>
    <a href={href} className="native-primary">Open Arnite <ArrowUpRight size={18} aria-hidden="true"/></a>
    <a href="/" className="native-secondary">Back to portfolio</a>
  </section>
}
