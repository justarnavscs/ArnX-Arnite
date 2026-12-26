import {useEffect,useRef,useState} from 'react'
import {supabase} from '../lib/supabase'
import AuthProvider from '../auth/AuthProvider'
import {useAuth} from '../auth/authContext'
import {RecheckCode} from '../auth/AdminAccountControls'
import {Button} from '../auth/ui'
import {freshDriveClaims,requestDrive} from './drive-connect-client.js'
import {loadPickerLibraries,openPinnedFolderPicker} from './drive-picker.js'

function Frame({children}){return <main className="mx-auto max-w-lg p-6 sm:pt-16"><h1 className="text-2xl font-black">Private Drive folder selection</h1><p className="mt-2 text-sm">Choose only the two pinned folders in the dedicated Arnite Storage account. This does not activate photo storage or backups.</p><div className="mt-5 space-y-4">{children}<a className="inline-flex min-h-11 items-center font-semibold underline" href="/admin">Return to admin</a></div></main>}
function OwnerGrant({ownerId}){
 const [state,setState]=useState('idle'),job=useRef(null)
 function cancel(){const active=job.current;job.current=null;if(active){active.abort.abort();active.cancel?.();clearTimeout(active.timer)}}
 useEffect(()=>()=>cancel(),[])
 async function prepare(sessionId){
  cancel();const active={abort:new AbortController(),cancel:null,timer:null,config:null,google:null}
  job.current=active;active.timer=setTimeout(()=>{if(job.current===active){cancel();setState('unavailable')}},180000);setState('checking')
  try{
   const result=await requestDrive(supabase.auth,ownerId,'picker',{sessionId,signal:active.abort.signal})
   if(job.current!==active)return
   active.config=result.picker
   active.google=await loadPickerLibraries()
   if(job.current===active)setState('ready')
  }catch(e){if(job.current===active){cancel();setState(e?.code==='verify'?'verify':'unavailable')}}
 }
 function choose(){
  const active=job.current;if(state!=='ready'||!active?.google||!active.config)return
  setState('choosing')
  try{active.cancel=openPinnedFolderPicker({config:active.config,google:active.google,origin:window.location.origin,onResult:result=>{
   if(job.current!==active)return
   cancel();setState(result)
  }})}catch{cancel();setState('unavailable')}
 }
 const messages={idle:'Verify your authenticator to prepare the folder selection.',checking:'Checking owner session and loading Google Picker…',verify:'A fresh authenticator code is required.',ready:'Choose arnite.me and Profile Photos, then select both. Check the Google account is Arnite Storage.',choosing:'Complete the Google folder selection. Google grants access only to the two folders you choose.',selected:'Both folder selections returned. Server verification is still required. Photos remain disabled until the private server test passes.',cancelled:'Selection cancelled. No success has been assumed.',unavailable:'Folder selection could not be confirmed. Return to admin or try again.'}
 return <Frame><p role="status">{messages[state]}</p>{state==='verify'?<RecheckCode userId={ownerId} onCancel={()=>setState('idle')} onVerified={claims=>{if(freshDriveClaims(claims,ownerId,claims?.session_id))void prepare(claims.session_id);else setState('verify')}}/>:state==='ready'?<Button onClick={choose}>Choose both folders</Button>:!['checking','choosing','selected'].includes(state)&&<Button onClick={()=>void prepare()}>Prepare folder selection</Button>}
 {['checking','ready','choosing'].includes(state)&&<Button variant="secondary" onClick={()=>{cancel();setState('cancelled')}}>Cancel</Button>}</Frame>
}
function CheckedPage(){
 const {status,user,role,acknowledged}=useAuth()
 if(status==='loading')return <Frame><p role="status">Checking owner access…</p></Frame>
 if(status!=='ready'||role!=='owner'||!acknowledged||!user)return <Frame><p>Only the verified original Owner can access folder selection.</p><a href="/signin" className="underline">Sign in</a></Frame>
 return <OwnerGrant key={user.id} ownerId={user.id}/>
}
export default function DrivePickerPage(){return supabase?<AuthProvider><CheckedPage/></AuthProvider>:<Frame><p>Sign-in unavailable.</p></Frame>}
