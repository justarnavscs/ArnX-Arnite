// Browser boot does not confer privilege. The deployed server RPC, using native
// Auth/session/factor state, must confirm assurance before showing owner tools.
export async function readOwnerEntry(supabase, ownerId) {
  const {data: auth, error: authError} = await supabase.auth.getUser()
  if (authError || auth?.user?.id !== ownerId) throw new Error('Owner session unavailable')
  const {data: result, error} = await supabase.rpc('arnite_owner_entry_status')
  if (error || !['challenge','verified'].includes(result)) throw new Error('Owner verification unavailable')
  const {data: current, error: currentError} = await supabase.auth.getUser()
  if (currentError || current?.user?.id !== ownerId) throw new Error('Owner session changed')
  return result
}
