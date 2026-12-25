import test from 'node:test'
import assert from 'node:assert/strict'
import {generateKeyPairSync,createHash} from 'node:crypto'
import {sealManifest,inspectStage} from '../../scripts/recovery/manifest-stage.mjs'
const key=generateKeyPairSync('ed25519'),wrong=generateKeyPairSync('ed25519')
const cipher=Buffer.from('synthetic ciphertext fixture only; no provider or real data')
const digest=createHash('sha256').update(cipher).digest('hex')
const manifest={version:1,archiveId:'fixture_archive',source:'fixture_source',createdAt:'2026-12-25T00:00:00.000Z',pgMajor:17,schemaRevision:'a'.repeat(64),scope:['arnite_newsletter','arnite_private','public'],encryption:'age-x25519',bytes:cipher.length,sha256:digest}
const envelope=sealManifest(manifest,key.privateKey)
const expected={archiveId:manifest.archiveId,source:manifest.source,createdAt:manifest.createdAt,pgMajor:17,schemaRevision:manifest.schemaRevision,isolatedTargetId:'fixture_target'}
const target={environment:'isolated',allowWrites:false,id:'fixture_target'}
const proof=async(bytes)=>({wholeCiphertextAuthenticated:true,pgArchiveReadable:true,digest:createHash('sha256').update(bytes).digest('hex'),pgMajor:17})
const run=(extra={})=>inspectStage({envelope,ciphertext:cipher,pinnedPublicKey:key.publicKey,expected,target,verifyWholeAgeArchive:proof,...extra})
test('signed manifest is scoped and returns no cutover permission',async()=>{
 const r=await run()
 assert.equal(r.cutoverAllowed,false);assert.equal(r.authIncluded,false);assert.equal(r.objectBytesIncluded,false)
 assert.equal(r.targetId,'fixture_target');assert.equal(r.ciphertextDigest,digest)
})
test('tamper, wrong signer, wrong snapshot and production restore refused before decrypting',async()=>{
 let called=0;const spy=async()=>{called++;throw Error('unexpected')}
 const cases=[{pinnedPublicKey:wrong.publicKey},{envelope:{...envelope,manifest:{...manifest,bytes:cipher.length+1}}},{ciphertext:Buffer.alloc(cipher.length)},{expected:{...expected,archiveId:'fixture_other'}},{expected:{...expected,pgMajor:16}},{target:{...target,environment:'production'}},{target:{...target,id:manifest.source}},{target:{...target,allowWrites:true}}]
 for(const c of cases)await assert.rejects(run({...c,verifyWholeAgeArchive:spy}))
 assert.equal(called,0)
 assert.throws(()=>sealManifest({...manifest,scope:['auth','public','storage']},key.privateKey))
})
test('whole archive authentication and native format check must independently succeed',async()=>{
 for(const patch of [{wholeCiphertextAuthenticated:false},{pgArchiveReadable:false},{digest:'b'.repeat(64)},{pgMajor:16}]){
  await assert.rejects(run({verifyWholeAgeArchive:async()=>({...await proof(cipher),...patch})}),/Age\/Postgres/)
 }
})
