import test from 'node:test'
import assert from 'node:assert/strict'
import {readOwnerEntry} from '../../src/auth/owner-entry.js'
const fake=(status,ids=['owner','owner'],rpcError=null)=>({auth:{getUser:async()=>({data:{user:{id:ids.shift()}}})},rpc:async name=>{assert.equal(name,'arnite_owner_entry_status');return {data:status,error:rpcError}}})
test('owner gate accepts only confirmed server response and current identity',async()=>{
 assert.equal(await readOwnerEntry(fake('challenge'),'owner'),'challenge')
 assert.equal(await readOwnerEntry(fake('verified'),'owner'),'verified')
 for(const value of ['disabled','not-required',true,null])await assert.rejects(readOwnerEntry(fake(value),'owner'))
 await assert.rejects(readOwnerEntry(fake('verified',['owner','changed']),'owner'))
 await assert.rejects(readOwnerEntry(fake('verified',['different']),'owner'))
 await assert.rejects(readOwnerEntry(fake('verified',['owner'],new Error('RPC unavailable')),'owner'))
})
