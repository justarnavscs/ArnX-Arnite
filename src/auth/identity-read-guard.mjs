// Identity generation closes asynchronous UI races. This is not a server authorization
// check: Supabase still enforces identity and object access for every data request.
export function createIdentityReadGuard() {
  let identity
  let generation=0
  let sequence=0
  return {
    activate(next) {
      if (identity===next) return false
      identity=next
      generation++
      sequence++
      return true
    },
    snapshot() { return {identity,generation} },
    sameIdentity(ticket) { return !!ticket && ticket.identity===identity && ticket.generation===generation },
    startRead(expected) {
      if (!expected || expected!==identity) return null
      return {identity,generation,sequence:++sequence}
    },
    currentRead(ticket) {
      return !!ticket && ticket.identity===identity && ticket.generation===generation && ticket.sequence===sequence
    },
  }
}
