import { useCallback, useEffect, useRef, useState } from 'react'
import { captchaRecovery, MAX_AUTOMATIC_RETRIES, AUTOMATIC_RETRY_DELAY_MS } from './captcha-recovery.js'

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
    let settled = false
    const finish = (success) => {
      if(settled) return
      settled=true
      clearTimeout(timer)
      script.onerror=null
      script.onload=null
      if(success) resolve(window.turnstile)
      else {
        script.remove()
        reject(new Error('CAPTCHA unavailable'))
      }
    }
    const timer = setTimeout(()=>finish(false),15000)
    script.onerror = ()=>finish(false)
    script.onload = ()=>finish(Boolean(window.turnstile?.render))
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
  const epoch = useRef(0)
  const automaticRetries = useRef(0)
  const [generation, setGeneration] = useState(0)
  const [status, setStatus] = useState('loading')
  const [ready, setReady] = useState(false)

  useEffect(() => {
    if (!enabled) return
    let active = true
    let retired = false
    let api
    let widget
    let expiry
    let retryTimer
    const current = ()=>active && generation===epoch.current
    function invalidate(state, retry = false) {
      // No stale success from a failed, consumed, superseded or unmounted
      // widget can reopen a protected request.
      if (!current() || retired || inFlight.current) return
      retired=true
      clearTimeout(expiry)
      proof.current = null
      setReady(false)
      if (retry && automaticRetries.current < MAX_AUTOMATIC_RETRIES) {
        automaticRetries.current++
        setStatus('retrying')
        retryTimer=setTimeout(()=>{
          if (!current() || inFlight.current) return
          epoch.current++
          setStatus('loading')
          setGeneration(epoch.current)
        },AUTOMATIC_RETRY_DELAY_MS)
      } else setStatus(state)
    }
    loadTurnstile().then((turnstile) => {
      if (!current() || retired || !container.current) return
      api = turnstile
      try {
        widget = api.render(container.current, {
          sitekey,
          theme: 'auto',
          // Cloudflare's flexible widget has a 300px minimum. Use compact in the
          // 320px layout, where the app's horizontal padding leaves less room.
          size: container.current.clientWidth < 300 ? 'compact' : 'flexible',
          'response-field': false,
          'refresh-expired': 'never',
          'refresh-timeout': 'never',
          retry: 'never',
          callback(token) {
            if (!current() || retired || inFlight.current || typeof token !== 'string' || !token || token.length > 2048) return
            clearTimeout(expiry)
            proof.current = { token, expiresAt: Date.now() + 240000 }
            setReady(true)
            setStatus('ready')
            expiry = setTimeout(() => invalidate('expired'), 240000)
          },
          'expired-callback': () => invalidate('expired'),
          'timeout-callback': () => invalidate('timeout', true),
          'error-callback': code => {
            const next=captchaRecovery(code)
            invalidate(next.status,next.retry)
          },
          'unsupported-callback': () => invalidate('unsupported'),
        })
      } catch { invalidate('error') }
    }, () => invalidate('network', true))
    return () => {
      active = false
      retired = true
      clearTimeout(expiry)
      clearTimeout(retryTimer)
      proof.current = null
      if (api && widget !== undefined) api.remove(widget)
    }
  }, [generation, enabled])

  function reset() {
    // Retire the previous generation synchronously, even before React unmounts
    // it. A manual retry or a consumed token starts a fresh bounded cycle.
    epoch.current++
    automaticRetries.current=0
    proof.current = null
    setReady(false)
    setStatus('loading')
    setGeneration(epoch.current)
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
