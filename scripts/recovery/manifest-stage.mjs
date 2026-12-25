// Private offline verifier, deliberately not an HTTP endpoint or restore executor.
import { createHash, sign, verify, createPublicKey } from 'node:crypto'
const SCHEMAS=['arnite_newsletter','arnite_private','public']
const HEX=/^[a-f0-9]{64}$/
const ID=/^[a-z][a-z0-9_-]{7,63}$/
const assert=(v,msg)=>{if(!v)throw new Error(msg)}
const exact=(obj,keys)=>obj&&Object.getPrototypeOf(obj)===Object.prototype&&Object.keys(obj).sort().join(',')===keys.slice().sort().join(',')
const sha=value=>createHash('sha256').update(value).digest('hex')
export function canonicalManifest(m){
  assert(exact(m,['version','archiveId','source','createdAt','pgMajor','schemaRevision','scope','encryption','bytes','sha256']),'Manifest shape')
  assert(m.version===1 && ID.test(m.archiveId)&&ID.test(m.source)&&Number.isSafeInteger(m.bytes)&&m.bytes>0&&m.bytes<=128*1024**2,'Manifest bounds')
  assert(typeof m.createdAt==='string' && Number.isFinite(Date.parse(m.createdAt)) && new Date(m.createdAt).toISOString()===m.createdAt,'Manifest time')
  assert(Number.isInteger(m.pgMajor)&&m.pgMajor>=14&&m.pgMajor<=99&&HEX.test(m.schemaRevision)&&HEX.test(m.sha256),'Manifest compatibility')
  assert(m.encryption==='age-x25519'&&Array.isArray(m.scope)&&m.scope.length===3&&m.scope.every((s,i)=>s===SCHEMAS[i]),'Scope is application schema only')
  return Buffer.from(JSON.stringify({version:m.version,archiveId:m.archiveId,source:m.source,createdAt:m.createdAt,pgMajor:m.pgMajor,schemaRevision:m.schemaRevision,scope:m.scope,encryption:m.encryption,bytes:m.bytes,sha256:m.sha256}))
}
export function sealManifest(manifest,signingKey){
  assert(signingKey?.asymmetricKeyType==='ed25519','Offline signing key required')
  const canonical=canonicalManifest(manifest)
  return {manifest:JSON.parse(canonical),signature:sign(null,canonical,signingKey).toString('base64url')}
}
export async function inspectStage({envelope,ciphertext,pinnedPublicKey,expected,target,verifyWholeAgeArchive}){
  assert(exact(envelope,['manifest','signature']),'Envelope shape')
  const m=envelope.manifest, payload=canonicalManifest(m)
  const key=pinnedPublicKey?.type==='public'?pinnedPublicKey:createPublicKey(pinnedPublicKey)
  assert(key.asymmetricKeyType==='ed25519'&&typeof envelope.signature==='string'&&/^[A-Za-z0-9_-]{86}$/.test(envelope.signature)&&verify(null,payload,key,Buffer.from(envelope.signature,'base64url')),'Manifest signature')
  assert(m.source===expected.source&&m.schemaRevision===expected.schemaRevision&&m.pgMajor===expected.pgMajor&&m.archiveId===expected.archiveId&&m.createdAt===expected.createdAt,'Wrong selected backup or compatibility')
  assert(target?.environment==='isolated'&&target?.allowWrites===false&&ID.test(target.id)&&target.id!==m.source&&target.id===expected.isolatedTargetId,'Not a pinned isolated verification target')
  // Caller must hand a single immutable snapshot to both readers (local owner-only
  // staged file descriptor). No download URL, provider connection, or SQL execution.
  assert(Buffer.isBuffer(ciphertext)&&ciphertext.length===m.bytes&&sha(ciphertext)===m.sha256,'Archive digest/length')
  const proof=await verifyWholeAgeArchive(Buffer.from(ciphertext),{archiveId:m.archiveId,digest:m.sha256,pgMajor:m.pgMajor})
  assert(exact(proof,['wholeCiphertextAuthenticated','pgArchiveReadable','digest','pgMajor'])&&proof.wholeCiphertextAuthenticated===true&&proof.pgArchiveReadable===true&&proof.digest===m.sha256&&proof.pgMajor===m.pgMajor,'Age/Postgres verification failed')
  return Object.freeze({archiveId:m.archiveId,manifestDigest:sha(payload),ciphertextDigest:m.sha256,targetId:target.id,scope:'application-schema-only',phase:'verified-for-isolated-rehearsal',cutoverAllowed:false,authIncluded:false,objectBytesIncluded:false})
}
