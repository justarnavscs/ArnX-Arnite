const utc = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/u
const absent = value => value === undefined || value === ''

// Discovery only; server retains final exact account and session authority.
export function avatarUiMode({general,pilot,until},role,now) {
  const pilotSpecified=(!absent(pilot) && pilot!=='false') || !absent(until)
  if(!pilotSpecified) return general==='true' ? 'public' : null
  if((!absent(general) && general!=='false') || pilot!=='true' || role!=='owner' ||
      typeof until!=='string' || !utc.test(until)) return null
  const expires=Date.parse(until)
  return Number.isSafeInteger(now) && Number.isFinite(expires) && expires>now &&
    expires-now<=20*60*1000 ? 'pilot' : null
}
