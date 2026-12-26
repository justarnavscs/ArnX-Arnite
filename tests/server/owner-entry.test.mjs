import test from 'node:test'
import assert from 'node:assert/strict'
import {readOwnerEntry} from '../../src/auth/owner-entry.js'
const sid='00000000-0000-0000-0000-000000000001'
const other='00000000-0000-0000-0000-000000000002'
const fake=(status,opts={})=>{
 const ids=opts.ids||['owner','owner']; const sessions=opts.sessions||[sid,sid]; const aal=opts.aal||'aal2'
 return {auth:{getUser:async()=>({data:{user:{id:ids.shift()}}}),getClaims:async()=>({data:{claims:{sub:'owner',role:'authenticated',session_id:sessions.shift(),aal}}})},rpc:async name=>{assert.equal(name,'arnite_owner_entry_status');return {data:status,error:opts.error}}}
}
test('owner gate accepts only confirmed server response and same signed native session',async()=>{
 assert.equal(await readOwnerEntry(fake('challenge',{aal:'aal1'}),'owner'),'challenge')
 assert.equal(await readOwnerEntry(fake('verified'),'owner'),'verified')
 for(const value of ['disabled','not-required',true,null])await assert.rejects(readOwnerEntry(fake(value),'owner'))
 await assert.rejects(readOwnerEntry(fake('verified',{ids:['owner','changed']}),'owner'))
 await assert.rejects(readOwnerEntry(fake('verified',{ids:['different']}),'owner'))
 await assert.rejects(readOwnerEntry(fake('verified',{sessions:[sid,other]}),'owner'))
 await assert.rejects(readOwnerEntry(fake('verified',{aal:'aal1'}),'owner'))
 await assert.rejects(readOwnerEntry(fake('verified',{error:new Error('RPC unavailable')}),'owner'))
})
