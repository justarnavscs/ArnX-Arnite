import test from 'node:test'
import assert from 'node:assert/strict'
import handler from '../../api/drive-oauth/callback.mjs'
import {createSyntheticGoogleVerifier} from '../../proposals/drive-google-verification.mjs'
const t=1798170000, clientId='synthetic.apps.googleusercontent.com', nonce='a'.repeat(43)
const claims={aud:clientId,iss:'https://accounts.google.com',sub:'12345',nonce,email:'arnitestorage@gmail.com',email_verified:true,iat:t,exp:t+300}
function config(p=claims) {
  return {mode:'synthetic', key:Buffer.alloc(32,1),clientId,now:()=>t*1000,client:{async verifyIdToken(input){assert.deepEqual(input,{idToken:'abc.def.ghi',audience:clientId});return {getPayload:()=>p}}}}
}
test('reserved route ignores all input, does not redirect, has no-cache/no-referrer headers',()=>{
  const req=new Proxy({}, {get(){throw Error('request must not be read')}}),headers={}
  const res={setHeader(k,v){headers[k]=v},end(body){this.body=body}}
  handler(req,res)
  assert.equal(res.statusCode,404)
  assert.deepEqual(JSON.parse(res.body),{error:'Unavailable'})
  assert.match(headers['Cache-Control'],/no-store/)
  assert.equal(headers['Referrer-Policy'],'no-referrer')
  assert.equal(headers.Location,undefined)
  assert.equal(headers['Access-Control-Allow-Origin'],undefined)
})
test('verifier refuses production mode or missing encryption custody configuration',()=>{
  for(const patch of [{mode:'production'},{key:undefined},{key:Buffer.alloc(31)},{clientId:'wrong'},{client:undefined}])
    assert.throws(()=>createSyntheticGoogleVerifier({...config(),...patch}),/denied/)
})
test('verifier calls SDK with exact configured audience and returns selected claims',async()=>{
  const verify=createSyntheticGoogleVerifier(config({...claims,unneeded:'discard'}))
  assert.deepEqual(await verify('abc.def.ghi',nonce),claims)
})
test('verifier rejects mismatched Google identity, nonce, presenter, clock and malformed claims',async()=>{
  for(const patch of [{iss:'evil'},{aud:'evil'},{azp:'evil'},{nonce:'other'},{email:'other@example.com'},{email_verified:false},{email_verified:'true'},{exp:t},{exp:'999'},{iat:t+31},{iat:t-301},{sub:''},{sub:'bad\n'}]) {
    await assert.rejects(createSyntheticGoogleVerifier(config({...claims,...patch}))('abc.def.ghi',nonce),/denied/)
  }
})
test('SDK signature failure stays generic and malformed tokens never reach SDK',async()=>{
  let calls=0
  const v=createSyntheticGoogleVerifier({...config(),client:{async verifyIdToken(){calls++;throw Error('secret detail')}}})
  await assert.rejects(v('invalid',nonce),/denied/)
  assert.equal(calls,0)
  await assert.rejects(v('abc.def.ghi',nonce),e=>e.message==='Drive authorization denied')
  assert.equal(calls,1)
})
