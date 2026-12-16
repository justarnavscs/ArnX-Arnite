export const featureLabels = { newsletter: 'Studio ArnX newsletter', post_alerts: 'New-post email alerts' }

export async function emailApi(action, details = {}, jwt) {
  const response = await fetch('/api/newsletter', {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...(jwt ? { Authorization: 'Bearer ' + jwt } : {}) },
    body: JSON.stringify({ action, ...details }), cache: 'no-store', redirect: 'error',
  })
  const data = await response.json().catch(() => null)
  if (!response.ok || !data) throw new Error(data?.error || 'Email updates are temporarily unavailable.')
  return data
}
