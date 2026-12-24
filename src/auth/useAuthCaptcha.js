import { useCallback, useEffect, useRef, useState } from 'react'

export const captchaEnabled = Boolean(import.meta.env.VITE_ARNITE_TURNSTILE_SITE_KEY?.trim())
const sitekey = import.meta.env.VITE_ARNITE_TURNSTILE_SITE_KEY?.trim()
const scriptUrl = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit'
let loader

function loadTurnstile() {
  if (window.turnstile?.render) return Promise.resolve(window.turnstile)
  if (loader) return loader
  loader = new Promise((resolve, reject) => {
    const script = document.createElement('script')
    script.src = scriptUrl
    script.async = true
    const fail = () => {
      clearTimeout(timer)
      script.remove()
      reject(new Error('CAPTCHA unavailable'))
    }
    const timer = setTimeout(fail, 15000)
    script.onerror = fail
    script.onload = () => {
      clearTimeout(timer)
      if (window.turnstile?.render) resolve(window.turnstile)
      else fail()
    }
    document.head.append(script)
  }).catch((error) => {
    loader = undefined
    throw error
  })
  return loader
}

export function useAuthCaptcha(needed = true) {
  const enabled = captchaEnabled && needed
  const container = useRef(null)
  const setContainer = useCallback((node) => { container.current = node }, [])
  const proof = useRef(null)
  const inFlight = useRef(false)
  const [generation, setGeneration] = useState(0)
  const [status, setStatus] = useState('loading')
  const [ready, setReady] = useState(false)

  useEffect(() => {
    if (!enabled) return
    let active = true
    let api
    let widget
    let expiry
    function invalidate(state) {
      if (!active) return
      clearTimeout(expiry)
      proof.current = null
      setReady(false)
      setStatus(state)
    }
    loadTurnstile().then((turnstile) => {
      if (!active || !container.current) return
      api = turnstile
      widget = api.render(container.current, {
        sitekey,
        theme: 'auto',
        // Cloudflare's flexible widget has a 300px minimum. Use compact in the
        // 320px layout, where the app's horizontal padding leaves less room.
        size: container.current.clientWidth < 300 ? 'compact' : 'flexible',
        'response-field': false,
        'refresh-expired': 'never',
        retry: 'never',
        callback(token) {
          if (!active || inFlight.current || typeof token !== 'string' || !token || token.length > 2048) return
          clearTimeout(expiry)
          proof.current = { token, expiresAt: Date.now() + 240000 }
          setReady(true)
          setStatus('ready')
          expiry = setTimeout(() => invalidate('expired'), 240000)
        },
        'expired-callback': () => invalidate('expired'),
        'timeout-callback': () => invalidate('expired'),
        'error-callback': () => invalidate('error'),
        'unsupported-callback': () => invalidate('error'),
      })
    }).catch(() => invalidate('error'))
    return () => {
      active = false
      clearTimeout(expiry)
      proof.current = null
      if (api && widget !== undefined) api.remove(widget)
    }
  }, [generation, enabled])

  function reset() {
    proof.current = null
    setReady(false)
    setStatus('loading')
    setGeneration((value) => value + 1)
  }

  async function protectedRequest(request) {
    if (!enabled) return request({})
    if (inFlight.current) throw Object.assign(new Error('Attempt in progress'), { code: 'captcha_failed' })
    const current = proof.current
    if (!current || Date.now() >= current.expiresAt) {
      reset()
      throw Object.assign(new Error('CAPTCHA required'), { code: 'captcha_failed' })
    }
    inFlight.current = true
    proof.current = null
    setReady(false)
    try {
      return await request({ captchaToken: current.token })
    } finally {
      inFlight.current = false
      reset()
    }
  }

  return { enabled, ready: !enabled || ready, status, container: setContainer, reset, protectedRequest }
}

