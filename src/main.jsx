import { StrictMode } from 'react'
import { createRoot, hydrateRoot } from 'react-dom/client'
import { Toaster } from 'react-hot-toast'
import './index.css'
import App from './App.jsx'
import { currentPath, isAuthPath } from './lib/route'

const container = document.getElementById('root')
const app = (
  <StrictMode>
    <Toaster
      position="top-right"
      toastOptions={{
        duration: 4000,
        style: {
          background: '#252421',
          color: '#FFFFFF',
          border: '1px solid #3b3934',
          fontSize: '12px',
          borderRadius: '10px',
          fontFamily: 'sans-serif'
        }
      }}
    />
    <App />
  </StrictMode>
)

// The prerendered HTML is the portfolio. Auth routes skip hydration and render fresh.
if (isAuthPath(currentPath())) createRoot(container).render(app)
else hydrateRoot(container, app)

if ('serviceWorker' in navigator && import.meta.env.PROD) {
  window.addEventListener('load', () => navigator.serviceWorker.register('/sw.js'))
}
