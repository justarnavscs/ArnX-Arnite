// Isolated, explicit Google Picker grant. No access/refresh token persists or goes to Arnite.
export const PICKER_SCOPE='https://www.googleapis.com/auth/drive.file'
const FOLDER='application/vnd.google-apps.folder',ID=/^[-A-Za-z0-9_]{10,200}$/
const KEYS=['appId','developerKey','rootId','folderId','clientId','loginHint']
export function validPickerConfig(c){
 return !!c&&typeof c==='object'&&!Array.isArray(c)&&Object.keys(c).length===KEYS.length&&KEYS.every(k=>Object.hasOwn(c,k))&&
 typeof c.appId==='string'&&/^[0-9]{6,20}$/.test(c.appId)&&typeof c.clientId==='string'&&c.clientId.startsWith(c.appId+'-')&&/^[-A-Za-z0-9]{1,180}\.apps\.googleusercontent\.com$/.test(c.clientId)&&
 typeof c.developerKey==='string'&&/^AIza[-A-Za-z0-9_]{35}$/.test(c.developerKey)&&typeof c.rootId==='string'&&ID.test(c.rootId)&&typeof c.folderId==='string'&&ID.test(c.folderId)&&c.rootId!==c.folderId&&typeof c.loginHint==='string'&&/^[a-z0-9.]{3,64}@gmail\.com$/.test(c.loginHint)
}
export function exactFolderSelection(config,docs){
 return validPickerConfig(config)&&Array.isArray(docs)&&docs.length===2&&docs.every(d=>d&&d.mimeType===FOLDER&&[config.rootId,config.folderId].includes(d.id))&&new Set(docs.map(d=>d.id)).size===2
}
function loadScript(url,doc){
 return new Promise((resolve,reject)=>{
  const el=doc.createElement('script');el.src=url;el.async=true;el.referrerPolicy='strict-origin-when-cross-origin'
  const timer=setTimeout(()=>{el.remove();reject(Error('Picker unavailable'))},10000)
  el.onload=()=>{clearTimeout(timer);resolve()}
  el.onerror=()=>{clearTimeout(timer);el.remove();reject(Error('Picker unavailable'))}
  doc.head.appendChild(el)
 })
}
let loading
export function loadPickerLibraries(win=window,doc=document){
 if(!loading)loading=(async()=>{
  if(!win.google?.accounts?.oauth2||!win.gapi){
   await Promise.all([loadScript('https://accounts.google.com/gsi/client',doc),loadScript('https://apis.google.com/js/api.js',doc)])
  }
  if(!win.google?.accounts?.oauth2||!win.gapi)throw Error('Picker unavailable')
  if(!win.google.picker)await new Promise((resolve,reject)=>win.gapi.load('picker',{callback:resolve,onerror:reject,timeout:10000,ontimeout:reject}))
  if(!win.google.picker)throw Error('Picker unavailable')
  return win.google
 })().catch(()=>{loading=null;throw Error('Picker unavailable')})
 return loading
}
// Call synchronously from the Owner's click. A callback is a hint only, not proof of Drive access.
export function openPinnedFolderPicker({config,google,onResult,origin,timeout=120000}){
 if(!validPickerConfig(config)||origin!=='https://www.arnite.me'||!google?.accounts?.oauth2||!google?.picker||typeof onResult!=='function')throw Error('Picker unavailable')
 let done=false,picker=null
 function finish(result,notify=true){
  if(done)return
  done=true;clearTimeout(timer)
  try{picker?.setVisible(false);picker?.dispose()}catch{/* no provider details */}
  picker=null
  if(notify)onResult(result)
 }
 const timer=setTimeout(()=>finish('unavailable'),timeout)
 try{
  const pickerApi=google.picker
  const tokenClient=google.accounts.oauth2.initTokenClient({client_id:config.clientId,scope:PICKER_SCOPE,include_granted_scopes:false,login_hint:config.loginHint,
   callback:r=>{
    if(done)return
    if(!r||r.error||r.scope!==PICKER_SCOPE||r.token_type?.toLowerCase()!=='bearer'||typeof r.access_token!=='string'||!/^[-A-Za-z0-9._~+/=]{20,4096}$/.test(r.access_token)||Number(r.expires_in)<120||Number(r.expires_in)>3600||!Number.isFinite(Number(r.expires_in))){finish('unavailable');return}
    try{
     const view=new pickerApi.DocsView(pickerApi.ViewId.FOLDERS).setIncludeFolders(true).setSelectFolderEnabled(true).setOwnedByMe(true).setFileIds(config.rootId+','+config.folderId)
     picker=new pickerApi.PickerBuilder().setAppId(config.appId).setDeveloperKey(config.developerKey).setOrigin(origin)
      .setOAuthToken(r.access_token).setMaxItems(2).enableFeature(pickerApi.Feature.MULTISELECT_ENABLED)
      .addView(view).setCallback(data=>{
       if(data?.action===pickerApi.Action.CANCEL)finish('cancelled')
       else if(data?.action===pickerApi.Action.PICKED)finish(exactFolderSelection(config,data.docs)?'selected':'unavailable')
      }).build()
     picker.setVisible(true)
     // No gapi token store, no postMessage of credentials, no fetch with this token.
    }catch{finish('unavailable')}
   },error_callback:()=>finish('unavailable')})
  tokenClient.requestAccessToken({prompt:'select_account'})
 }catch{finish('unavailable')}
 return ()=>finish('cancelled',false)
}
