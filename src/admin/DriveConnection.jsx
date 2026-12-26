import {useCallback,useEffect,useRef,useState} from 'react'
import {supabase} from '../lib/supabase'
import {RecheckCode} from '../auth/AdminAccountControls'
import {Alert,Button} from '../auth/ui'
import Link from '../components/Link'
import {driveCallbackHint,freshDriveClaims,requestDrive} from './drive-connect-client.js'

const description={
 'unchecked':'Authorization has not been checked.',
 'checking':'Checking encrypted authorization custody…',
 'verify':'Verify a fresh authenticator before checking or connecting.',
 'session':'The current session could not be confirmed. Sign in again.',
 'not-connected':'No saved authorization exists. You can connect the dedicated storage account.',
 'pending':'An authorization attempt is pending. Wait up to five minutes, then check again. No second request will be sent.',
 'authorization-saved':'Authorization saved securely. Folder permissions and photo upload are not verified by this status.',
 'starting':'Preparing the owner authorization…',
 'leaving':'Opening Google’s consent page…',
 'unavailable':'Authorization could not be confirmed. Check again before retrying. No connection has been assumed.',
}
export default function DriveConnection({ownerId}){
 const [state,setState]=useState('unchecked')
 const [challenge,setChallenge]=useState(false)
 const [returned,setReturned]=useState(false)
 const [proof,setProof]=useState(null)
 const [error,setError]=useState('')
 const active=useRef(false),pending=useRef(false),controller=useRef(null)
 const run=useCallback(async(verb,sessionId)=>{
  if(!active.current||pending.current||!supabase)return
  pending.current=true;setChallenge(false);setError('');setState(verb==='status'?'checking':'starting')
  const abort=new AbortController();controller.current=abort
  const timer=setTimeout(()=>abort.abort(),15000)
  let leaving=false
  try{
   const result=await requestDrive(supabase.auth,ownerId,verb,{sessionId,signal:abort.signal})
   if(!active.current||controller.current!==abort)return
   if(abort.signal.aborted){setProof(null);setState('unavailable');return}
   if(verb==='status'){setProof(result.sessionId);setState(result.status)}
   else {
    // URL was strictly verified by requestDrive; never render or store it.
    setState('leaving');window.location.assign(result.location);leaving=true
   }
  }catch(failure){
   if(active.current&&controller.current===abort){
    setProof(null);setState(failure?.code==='verify'?'verify':failure?.code==='session'?'session':'unavailable')
   }
  }finally{
   clearTimeout(timer);if(!leaving&&controller.current===abort)pending.current=false
  }
 },[ownerId])
 useEffect(()=>{
  active.current=true
  let mounted=true
  queueMicrotask(()=>{
   if(!mounted||!active.current||!driveCallbackHint(window.location.hash))return
   // Callback hash is not proof of storage. Strip only our fixed harmless hint.
   window.history.replaceState(window.history.state,'',window.location.pathname+window.location.search)
   setReturned(true)
   void run('status')
  })
  return ()=>{mounted=false;active.current=false;controller.current?.abort();pending.current=false}
 },[run])
 const busy=['checking','starting','leaving'].includes(state)
 return <section aria-label="Private Google Drive authorization" className="mt-5 rounded-3xl border border-black/10 bg-white/70 p-4 shadow-sm sm:p-6">
  <h2 className="text-xl font-semibold text-[#20201f]">Private Google Drive authorization</h2>
  <p className="mt-2 text-sm leading-6 text-[#68645e]">Connect only the dedicated Arnite Storage account. Google will ask for permission to access files authorized to this app. This does not yet activate profile photo or backup synchronization.</p>
  {returned&&<p className="mt-2 text-sm font-medium">Google returned to Arnite. Confirm the actual saved authorization below; the return message is not a success receipt.</p>}
  <p role="status" className="mt-3 break-words text-sm font-semibold">{description[state]}</p>
  <Alert>{error}</Alert>
  {challenge?<div className="mt-3"><RecheckCode userId={ownerId} onCancel={()=>setChallenge(false)}
    onVerified={claims=>{
     if(freshDriveClaims(claims,ownerId,claims?.session_id)){void run('status',claims.session_id)}
     else {setChallenge(false);setError('Could not confirm a fresh signed authenticator session. Verify again.')}
    }}/></div>:<div className="mt-3 flex flex-wrap gap-2">
   {state==='verify'&&<Button variant="secondary" disabled={busy} onClick={()=>setChallenge(true)}>Verify authenticator</Button>}
   {state==='session'&&<Link className="inline-flex min-h-11 items-center font-semibold underline" href="/account">Your account</Link>}
   <Button variant="secondary" disabled={busy} onClick={()=>void run('status')}>Check authorization</Button>
   {state==='not-connected'&&proof&&<Button disabled={busy} onClick={()=>void run('start',proof)}>Connect Google Drive</Button>}
   {state==='authorization-saved'&&proof&&import.meta.env.VITE_ARNITE_DRIVE_PICKER_UI==='true'&&<a href="/admin/drive-picker" className="inline-flex min-h-11 items-center rounded-full bg-[#252421] px-5 font-bold text-white">Choose private Drive folders</a>}
  </div>}
 </section>
}
