type InstallPrompt = Event & { prompt(): Promise<{outcome: string}> }
let deferred: InstallPrompt | null = null
export function listenForInstall() {
  window.addEventListener('beforeinstallprompt', event => {
    event.preventDefault()
    deferred = event as InstallPrompt
    window.dispatchEvent(new Event('arnite-install-ready'))
  })
  window.addEventListener('appinstalled', () => { deferred = null })
}
export const canPrompt = () => !!deferred
export async function promptInstall() {
  const event = deferred
  deferred = null
  if (event) return (await event.prompt()).outcome
  return 'unavailable'
}
