/** @OnlyCurrentDoc */
// Prototype. Install manually only after security approval, endpoint and quotas verified.
// No setup function, no trigger creation, no Google account credentials in Arnite.
const MIRROR_CONFIG = {url:'https://www.arnite.me/api/private-audit-mirror',maxBatch:25,maxRowsPerLane:50000}
const MIRROR_LANES = {admin:['ban','suspend','unblock','role_change','publish','push_send','delete'],staff:['login','logout','factor_enroll','factor_revoke']}
const MIRROR_HEADER = ['Sequence','Timestamp UTC ms','Event','Phase','Actor ref','Target ref','Hash']
function mirrorHex(bytes) {return bytes.map(x=>(x&255).toString(16).padStart(2,'0')).join('')}
function mirrorMac(key,domain,raw) {return mirrorHex(Utilities.computeHmacSha256Signature(domain+'\n'+raw,key,Utilities.Charset.UTF_8))}
function mirrorEq(a,b) {if(typeof a!=='string'||typeof b!=='string'||a.length!==b.length)return false;let d=0;for(let i=0;i<a.length;i++)d|=a.charCodeAt(i)^b.charCodeAt(i);return d===0}
function mirrorRequire(x){if(!x)throw new Error('Audit mirror stopped: configuration, schema or integrity check failed')}
function mirrorKeys(o,k){return o&&typeof o==='object'&&!Array.isArray(o)&&Object.keys(o).sort().join(',')===k.slice().sort().join(',')}
function mirrorNumber(n){return Number.isSafeInteger(n)&&n>=0}
function mirrorRows(q,r){
 mirrorRequire(mirrorKeys(r,['v','lane','after','nonce','events'])&&r.v===1&&r.lane===q.lane&&r.after===q.after&&r.nonce===q.nonce&&Array.isArray(r.events)&&r.events.length<=q.limit)
 const hex=/^[a-f0-9]{64}$/
 return r.events.map((e,i)=>{
  mirrorRequire(mirrorKeys(e,['seq','at','kind','phase','actor','target','hash'])&&mirrorNumber(e.seq)&&e.seq===q.after+i+1&&mirrorNumber(e.at)&&MIRROR_LANES[q.lane].indexOf(e.kind)>=0&&['prepared','confirmed','failed'].indexOf(e.phase)>=0&&(q.lane!=='staff'||e.phase==='confirmed')&&(e.kind!=='delete'||e.phase==='confirmed')&&[e.actor,e.target].every(x=>x===null||typeof x==='string'&&hex.test(x))&&typeof e.hash==='string'&&hex.test(e.hash))
  return [e.seq,e.at,e.kind,e.phase,e.actor||'',e.target||'',e.hash]
 })
}
function mirrorSame(a,b){return JSON.stringify(a)===JSON.stringify(b)}
// Fail closed on owner edits to the anchor or an unexpected suffix. This is a
// convenience mirror, not immutable evidence. Do not rewrite historical cells.
function mirrorAppend(sheet,state,rows,setState,headerRow=1){
 mirrorRequire(Number.isInteger(headerRow)&&headerRow>=1&&headerRow<=20)
 mirrorRequire(mirrorKeys(state,['cursor','last'])&&mirrorNumber(state.cursor)&&(state.cursor===0?state.last===null:Array.isArray(state.last)&&state.last.length===7&&state.last[0]===state.cursor))
 mirrorRequire(mirrorSame(sheet.getRange(headerRow,1,1,7).getValues()[0],MIRROR_HEADER))
 // Conservative local cap, not a claim of aggregate Drive usage. Stop without deleting history.
 mirrorRequire(state.cursor+rows.length<=MIRROR_CONFIG.maxRowsPerLane)
 const start=state.cursor+headerRow+1
 if(state.cursor>0)mirrorRequire(mirrorSame(sheet.getRange(start-1,1,1,7).getValues()[0],state.last))
 const suffix=sheet.getLastRow()-start+1
 mirrorRequire(suffix>=0&&suffix<=rows.length)
 if(suffix)mirrorRequire(mirrorSame(sheet.getRange(start,1,suffix,7).getValues(),rows.slice(0,suffix)))
 // Every permissible text field is a bounded enum/hex, never a formula or raw user input.
 if(rows.length>suffix){
  const end=start+rows.length-1,maxRows=sheet.getMaxRows()
  mirrorRequire(Number.isInteger(maxRows)&&maxRows>=headerRow&&end<=headerRow+MIRROR_CONFIG.maxRowsPerLane)
  if(end>maxRows)sheet.insertRowsAfter(maxRows,end-maxRows)
  sheet.getRange(start+suffix,1,rows.length-suffix,7).setValues(rows.slice(suffix))
 }
 if(rows.length){mirrorRequire(mirrorSame(sheet.getRange(start,1,rows.length,7).getValues(),rows));setState({cursor:rows[rows.length-1][0],last:rows[rows.length-1]})}
}
function runAuditMirror(){
 const lock=LockService.getScriptLock();if(!lock.tryLock(1000))return
 try{
  const p=PropertiesService.getScriptProperties()
  // Actual owner must enable only a reviewed endpoint and verified bound sheet.
  mirrorRequire(p.getProperty('mirror_enabled')==='true')
  const key=p.getProperty('mirror_pull_key'),id=p.getProperty('mirror_sheet_id')
  mirrorRequire(typeof key==='string'&&/^[a-f0-9]{64}$/.test(key)&&id)
  const book=SpreadsheetApp.getActiveSpreadsheet()
  mirrorRequire(book&&book.getId()===id)
  // No directory sync in prototype. Its sensitive data requires separate approval.
  for(const lane of ['admin','staff']){
   const sheet=book.getSheetByName(p.getProperty('mirror_tab_'+lane))
   mirrorRequire(sheet&&p.getProperty('mirror_tab_'+lane)!==p.getProperty('mirror_tab_'+(lane==='admin'?'staff':'admin')))
   const state=JSON.parse(p.getProperty('mirror_state_'+lane)||'{"cursor":0,"last":null}')
   mirrorRequire(mirrorNumber(state.cursor))
   const q={v:1,lane:lane,after:state.cursor,limit:MIRROR_CONFIG.maxBatch,at:Date.now(),nonce:Utilities.getUuid()}
   const raw=JSON.stringify(q),signature=mirrorMac(key,'arnite-audit-mirror-request-v1:POST:/api/private-audit-mirror',raw)
   const resp=UrlFetchApp.fetch(MIRROR_CONFIG.url,{method:'post',contentType:'application/json',payload:raw,headers:{'X-Arnite-Mirror-Signature':signature},followRedirects:false,muteHttpExceptions:true,validateHttpsCertificates:true})
   mirrorRequire(resp.getResponseCode()===200)
   const res=resp.getContentText(),headers=resp.getHeaders()
   const name=Object.keys(headers).find(x=>x.toLowerCase()==='x-arnite-mirror-signature')
   mirrorRequire(res.length<=65536&&name&&mirrorEq(headers[name],mirrorMac(key,'arnite-audit-mirror-response-v1',res)))
   const rows=mirrorRows(q,JSON.parse(res))
   const headerRow=Number(p.getProperty('mirror_header_row_'+lane)||'1')
   mirrorAppend(sheet,state,rows,next=>p.setProperty('mirror_state_'+lane,JSON.stringify(next)),headerRow)
  }
  p.setProperty('mirror_last_success',new Date().toISOString())
 } finally{lock.releaseLock()}
}
