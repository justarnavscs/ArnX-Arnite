import assert from 'node:assert/strict'
import test from 'node:test'
import { createMirrorPull, signFixtureRequest, verifyFixtureResponse } from '../../prototypes/private-audit-mirror/protocol.mjs'
const key='a'.repeat(64), at=1798170000000
const nonce=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0')
const event={seq:1,at,kind:'ban',phase:'confirmed',actor:'b'.repeat(64),target:null,hash:'c'.repeat(64)}
const request=(n,extra={})=>({v:1,lane:'admin',after:0,limit:10,at,nonce:nonce(n),...extra})
test('independent bounded signed pull only, default off, replay and data minimization',async()=>{
 const claims=new Set(), calls=[]
 const claimNonce=async(n,expires)=>{assert.equal(expires,at+180000);if(claims.has(n))return false;claims.add(n);return true}
 const readProjection=async q=>{calls.push(q);return [{...event,seq:q.after+1}]}
 const options={key,now:()=>at,claimNonce,readProjection}
 const disabled=createMirrorPull(options)
 assert.equal((await disabled(signFixtureRequest(key,request(1)))).status,404)
 assert.equal(calls.length,0)
 const pull=createMirrorPull({...options,enabled:true})
 const q=request(1), signed=signFixtureRequest(key,q)
 const good=await pull(signed)
 assert.equal(good.status,200)
 assert.deepEqual(verifyFixtureResponse(key,q,good),[event])
 assert.equal(verifyFixtureResponse(key,request(2),good),null)
 assert.equal(verifyFixtureResponse(key,q,{...good,body:good.body.replace('ban','unblock')}),null)
 assert.equal((await pull(signed)).status,409)
 assert.equal((await pull(signFixtureRequest('z'.repeat(64),request(2)))).status,403)
 for(const [i,extra] of [{at:at-60001},{limit:101},{lane:'account'},{after:-1},{extra:'user@example.test'}].entries()){
  assert.equal((await pull(signFixtureRequest(key,request(i+3,extra)))).status,403)
 }
 assert.equal(calls.length,1)
 const bad=createMirrorPull({...options,enabled:true,readProjection:async()=>[{...event,email:'user@example.test'}]})
 assert.equal((await bad(signFixtureRequest(key,request(10)))).status,503)
 const broken=createMirrorPull({...options,enabled:true,claimNonce:async()=>{throw Error('fixture offline')}})
 assert.equal((await broken(signFixtureRequest(key,request(11)))).status,503)
 const concurrent=signFixtureRequest(key,request(12))
 const statuses=(await Promise.all([pull(concurrent),pull(concurrent)])).map(x=>x.status).sort()
 assert.deepEqual(statuses,[200,409])
})

test('bound worker staged append is idempotent and stops on conflicting owner edits',async()=>{
 const {readFile}=await import('node:fs/promises')
 const {runInNewContext}=await import('node:vm')
 const code=await readFile('prototypes/private-audit-mirror/Code.gs','utf8')
 const {mirrorRows,mirrorAppend}=runInNewContext(code+'\n;({mirrorRows,mirrorAppend})')
 const q=request(1),response={v:1,lane:q.lane,after:0,nonce:q.nonce,events:[event,{...event,seq:2,kind:'unblock'}]}
 const rows=mirrorRows(q,response)
 assert.equal(JSON.stringify(rows[0]),JSON.stringify([1,at,'ban','confirmed',event.actor,'',event.hash]))
 assert.throws(()=>mirrorRows(q,{...response,events:[{...event,actor:'=IMPORTXML("https://example.test")'}]}))
 const cells=[['Sequence','Timestamp UTC ms','Event','Phase','Actor ref','Target ref','Hash']]
 let writes=0
 const sheet={getMaxRows:()=>100000,getLastRow:()=>cells.length,getRange:(row,_col,count)=>({getValues:()=>cells.slice(row-1,row-1+count),setValues:vals=>{writes++;cells.splice(row-1,vals.length,...vals)}})}
 const initial={cursor:0,last:null};let next
 assert.throws(()=>mirrorAppend(sheet,initial,rows,()=>{throw Error('fixture state write failed')}))
 assert.equal(cells.length,3)
 // Request after crash carries old cursor; suffix is exact, no duplicate.
 mirrorAppend(sheet,initial,rows,n=>{next=JSON.parse(JSON.stringify(n))})
 assert.equal(writes,1)
 assert.equal(next.cursor,2)
 const later=[[3,at,'unblock','confirmed',event.actor,'',event.hash]]
 cells[2][2]='ban' // owner edit to committed anchor, not silently overwritten
 assert.throws(()=>mirrorAppend(sheet,next,later,()=>{}))
 assert.equal(cells.length,3)
})

test('template metadata before a configured row-9 header stays untouched',async()=>{
 const {readFile}=await import('node:fs/promises')
 const {runInNewContext}=await import('node:vm')
 const code=await readFile('prototypes/private-audit-mirror/Code.gs','utf8')
 const {mirrorAppend}=runInNewContext(code+'\n;({mirrorAppend})')
 const metadata=Array.from({length:8},(_,i)=>['Archive information '+i])
 const cells=[...metadata,['Sequence','Timestamp UTC ms','Event','Phase','Actor ref','Target ref','Hash']]
 const sheet={getMaxRows:()=>100000,getLastRow:()=>cells.length,getRange:(row,_col,count)=>({getValues:()=>cells.slice(row-1,row-1+count),setValues:vals=>cells.splice(row-1,vals.length,...vals)})}
 const rows=[[1,at,'ban','confirmed',event.actor,'',event.hash]]
 let next
 assert.throws(()=>mirrorAppend(sheet,{cursor:0,last:null},rows,()=>{},8))
 mirrorAppend(sheet,{cursor:0,last:null},rows,n=>{next=n},9)
 assert.deepEqual(cells.slice(0,8),metadata)
 assert.equal(cells.length,10)
 assert.equal(next.cursor,1)
})

test('bounded mirror grows only needed grid rows; cap stops before rewriting or deleting history',async()=>{
 const {readFile}=await import('node:fs/promises')
 const {runInNewContext}=await import('node:vm')
 const code=await readFile('prototypes/private-audit-mirror/Code.gs','utf8')
 const {mirrorAppend}=runInNewContext(code+'\n;({mirrorAppend})')
 const header=['Sequence','Timestamp UTC ms','Event','Phase','Actor ref','Target ref','Hash']
 const cells=[header];let allocated=1,inserted=0,writes=0,next
 const sheet={getMaxRows:()=>allocated,insertRowsAfter:(row,n)=>{assert.equal(row,allocated);allocated+=n;inserted+=n},getLastRow:()=>cells.length,getRange:(row,_col,count)=>({getValues:()=>cells.slice(row-1,row-1+count),setValues:vals=>{assert.ok(row+count-1<=allocated);writes++;cells.splice(row-1,vals.length,...vals)}})}
 const rows=[[1,at,'ban','confirmed',event.actor,'',event.hash]]
 mirrorAppend(sheet,{cursor:0,last:null},rows,n=>{next=n})
 assert.equal(inserted,1);assert.equal(writes,1);assert.equal(next.cursor,1);assert.deepEqual(cells[0],header)
 const prior={cursor:50000,last:[50000,at,'ban','confirmed',event.actor,'',event.hash]}
 assert.throws(()=>mirrorAppend(sheet,prior,[[50001,at,'ban','confirmed',event.actor,'',event.hash]],()=>{}))
 assert.equal(writes,1);assert.equal(inserted,1)
})
