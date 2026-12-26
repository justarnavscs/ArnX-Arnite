// Browser boot does not confer privilege. Server RPC must explicitly confirm
// native Auth/session/factor state before showing protected owner tools.
async function binding(auth, ownerId) {
 const [user,claims] = await Promise.all([auth.getUser(),auth.getClaims()])
 const c=claims.data?.claims
 if (user.error || claims.error || user.data?.user?.id!==ownerId || c?.sub!==ownerId ||
     c.role!=='authenticated' || !['aal1','aal2'].includes(c.aal) || typeof c.session_id!=='string' ||
     !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(c.session_id)) throw new Error('Owner session unavailable')
 return {session:c.session_id,aal:c.aal}
}
export async function readOwnerEntry(supabase, ownerId) {
 const before=await binding(supabase.auth,ownerId)
 const {data: result,error}=await supabase.rpc('arnite_owner_entry_status')
 if(error || !['challenge','verified'].includes(result))throw new Error('Owner verification unavailable')
 const after=await binding(supabase.auth,ownerId)
 if(before.session!==after.session || before.aal!==after.aal || (result==='verified' && after.aal!=='aal2'))
   throw new Error('Owner session changed')
 return result
}
