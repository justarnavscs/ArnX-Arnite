import {test} from 'node:test'
import assert from 'node:assert/strict'
import {scopedWorkerConfig,makeScopedAvatarLedger} from '../../docs/rollouts/arnite-avatar-scoped-ledger.mjs'
const one='00000000-0000-4000-8000-000000000001', sid='10000000-0000-4000-8000-000000000001', other='10000000-0000-4000-8000-000000000002'
test('worker configuration is gated, pinned and rejects TLS or authority override',()=>{
  const fixture={VERCEL:'1',VERCEL_ENV:'production',ARNITE_AVATAR_SCOPED_WORKER:'true',VITE_SUPABASE_URL:'https://abcdefghijklmnopqrst.supabase.co',ARNITE_AVATAR_POOLER_HOST:'aws-0-ap-northeast-1.pooler.supabase.com',ARNITE_AVATAR_POOLER_CA:'-----BEGIN CERTIFICATE-----\nRklYVFVSRQ==\n-----END CERTIFICATE-----',ARNITE_AVATAR_WORKER_PASSWORD:'x'.repeat(40)}
  const c=scopedWorkerConfig(fixture)
  assert.ok(c.ssl.rejectUnauthorized);assert.equal(c.ssl.servername,fixture.ARNITE_AVATAR_POOLER_HOST);assert.equal(c.user,'arnite_avatar_worker.abcdefghijklmnopqrst');assert.equal(c.port,6543);assert.equal(c.database,'postgres');assert.equal(c.max,1)
  for(const overrides of [{VERCEL_ENV:'preview'},{ARNITE_AVATAR_SCOPED_WORKER:'false'},{ARNITE_AVATAR_SUPABASE_SERVICE_KEY:'not-allowed'},{ARNITE_AVATAR_POOLER_HOST:'127.0.0.1'},{VITE_SUPABASE_URL:'https://evil.example'},{ARNITE_AVATAR_POOLER_CA:''},{ARNITE_AVATAR_WORKER_PASSWORD:'short'}]) assert.equal(scopedWorkerConfig({...fixture,...overrides}),null)
})
test('worker permits only online-bound principals and constant parameterized queries',async()=>{
  let tokenValid=true,session=sid
  const calls=[]
  const auth={getUser:async()=>({data:{user:tokenValid?{id:one}:null}}),getClaims:async()=>({data:{claims:{sub:one,role:'authenticated',session_id:session}}})}
  const ledger=makeScopedAvatarLedger({auth,query:async(text,values)=>{calls.push({text,values});return {rows:[{obj:text.includes('_cleanup')?one:{object:null}}]}}})
  const user=await ledger.identity('signed.fixture.token')
  await assert.rejects(ledger.operation({...user},'read'),{code:'42501'})
  await assert.rejects(ledger.operation(user,'read;drop table auth.users'),TypeError)
  assert.equal(calls.length,0)
  assert.deepEqual(await ledger.operation(user,'read'),{object:null})
  assert.deepEqual(calls.pop(),{text:'select public.arnite_avatar_operation($1::uuid,$2::uuid,$3::text,$4::uuid) as obj',values:[one,sid,'read',null]})
  session=other;await assert.rejects(ledger.operation(user,'read'),{code:'42501'})
  session=sid;tokenValid=false;await assert.rejects(ledger.operation(user,'read'),{code:'42501'})
  assert.equal(calls.length,0)
  await assert.rejects(ledger.cleanup('claim_daily',one,sid),TypeError)
  assert.deepEqual(await ledger.cleanup('claim',one,sid),[one])
  assert.deepEqual(calls.pop(),{text:'select public.arnite_avatar_cleanup($1::text,$2::uuid,$3::uuid) as obj',values:['claim',one,sid]})
})
