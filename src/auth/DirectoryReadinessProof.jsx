import { useEffect, useRef, useState } from 'react'
import { authResult, supabase } from '../lib/supabase'
import { Button } from './ui'

const descriptions={
  ready:'Ready. Your current signed Owner session passed the directory readiness check.',
  mfa:'Verify your authenticator on this account page, then check again.',
  unavailable:'Readiness could not be confirmed. No directory access has been assumed.',
}
export default function DirectoryReadinessProof(){
 const [state,setState]=useState('idle')
 const pending=useRef(false), active=useRef(false), request=useRef(null)
 useEffect(()=>{active.current=true;return()=>{active.current=false;request.current?.abort()}},[])
 async function check(){
  if(pending.current)return
  pending.current=true;setState('checking')
  const controller=new AbortController();request.current=controller
  const timer=setTimeout(()=>controller.abort(),5000)
  try{
   const result=authResult(await supabase.rpc('arnite_staff_directory_ready').abortSignal(controller.signal))
   if(active.current)setState(result===true?'ready':'unavailable')
  }catch(error){if(active.current)setState(error?.code==='PT428'?'mfa':'unavailable')}
  finally{clearTimeout(timer);pending.current=false;request.current=null}
 }
 return <section aria-label="Staff directory readiness proof" className="space-y-2 rounded-2xl border border-black/10 bg-white/65 p-4">
   <h2 className="font-bold">Staff directory readiness</h2>
   <p className="text-sm text-[#68645e]">Checks this session only. No user directory or other accounts are loaded.</p>
   <Button type="button" variant="secondary" busy={state==='checking'} onClick={()=>void check()}>Check directory readiness</Button>
   {state==='checking'&&<p role="status">Checking this session…</p>}
   {descriptions[state]&&<p role="status">{descriptions[state]}</p>}
 </section>
}
