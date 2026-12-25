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


import { PGlite } from '@electric-sql/pglite'
import { readFile } from 'node:fs/promises'
test('private durable custody binds original owner, browser and current session; receipts consumed atomically',async()=>{
  const db=new PGlite()
  const owner='00000000-0000-4000-8000-000000000001',other='00000000-0000-4000-8000-000000000002'
  const first='00000000-0000-4000-8000-000000000003',second='00000000-0000-4000-8000-000000000004'
  const digest='A'.repeat(43),browser='B'.repeat(43),receipt='C'.repeat(43),cipher='D'.repeat(16)+'.'+'E'.repeat(22)+'.ciphertext'
  try{
    await db.exec(`create schema auth; create schema arnite_private;
create role anon; create role authenticated; create role service_role;
create table public.arnite_profiles(id uuid primary key,role text);
create table arnite_private.coowner_config(singleton boolean primary key, creator uuid not null);
insert into public.arnite_profiles values ('${owner}','owner'), ('${other}','co_owner');
insert into arnite_private.coowner_config values(true,'${owner}');
create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('test.uid',true),'')::uuid$$;
create function auth.jwt() returns jsonb language sql stable as $$select jsonb_build_object('session_id',current_setting('test.sid',true))$$;
create function arnite_private.coowner_require_fresh(actor uuid) returns void language plpgsql as $$begin if current_setting('test.fresh',true) is distinct from 'yes' then raise insufficient_privilege; end if; end$$;`)
    await db.exec(await readFile(new URL('../../supabase/proposals/arnite_drive_oauth_custody.sql',import.meta.url),'utf8'))
    for(const role of ['anon','authenticated','service_role']){
      const acl=await db.query("select has_table_privilege($1,'arnite_private.drive_oauth_state','SELECT') as state,has_table_privilege($1,'arnite_private.drive_oauth_vault','SELECT') as vault,has_function_privilege($1,'arnite_private.drive_state_consume(text,text,text)','EXECUTE') as consume",[role])
      assert.deepEqual(acl.rows[0],{state:false,vault:false,consume:false})
    }
    const identity=async(uid=owner,sid=first,fresh='yes')=>db.query("select set_config('test.uid',$1,false),set_config('test.sid',$2,false),set_config('test.fresh',$3,false)",[uid,sid,fresh])
    const insert=()=>db.query('select arnite_private.drive_state_insert($1,$2,$3)',[digest,browser,cipher])
    const consume=(b=browser)=>db.query('select arnite_private.drive_state_consume($1,$2,$3) as ciphertext',[digest,b,receipt])
    const vault=(r=receipt,b=browser)=>db.query('select arnite_private.drive_vault_insert($1,$2,$3,$4,$5)',[r,b,'synthetic-sub',1,cipher])
    await identity(other);await assert.rejects(insert())
    await identity(owner,first,'no');await assert.rejects(insert())
    await identity();await insert();await assert.rejects(insert())
    await db.exec("update arnite_private.drive_oauth_state set expires_at=statement_timestamp()-interval '1 second'");await assert.rejects(consume())
    await insert()
    await identity(owner,second);await assert.rejects(consume())
    await identity();await assert.rejects(consume('Z'.repeat(43)))
    await assert.rejects(vault())
    assert.equal((await consume()).rows[0].ciphertext,cipher)
    await assert.rejects(consume())
    await identity(owner,second);await assert.rejects(vault())
    await identity();await assert.rejects(vault('X'.repeat(43)))
    await vault();await assert.rejects(vault());await assert.rejects(insert())
    const stored=await db.query('select owner_id,subject,key_version,refresh_ciphertext from arnite_private.drive_oauth_vault')
    assert.deepEqual(stored.rows,[{owner_id:owner,subject:'synthetic-sub',key_version:1,refresh_ciphertext:cipher}])
    assert.equal((await db.query('select * from arnite_private.drive_oauth_state')).rows.length,0)
  }finally{await db.close()}
})


import {generateKeyPairSync,sign} from 'node:crypto'
import {createGoogleRs256Verifier} from '../../proposals/drive-google-rs256.mjs'
test('real RSA signatures, fixed Google key fetch, strict claims and bounded key rotation',async()=>{
  const q=generateKeyPairSync('rsa',{modulusLength:2048}),q2=generateKeyPairSync('rsa',{modulusLength:2048})
  const makeJwk=(key,kid)=>({...key.publicKey.export({format:'jwk'}),kid,alg:'RS256',use:'sig'})
  let now=t*1000, calls=0,keys=[makeJwk(q,'first')],badOrigin=false, cacheControl='public, max-age=60'
  const verifier=createGoogleRs256Verifier({clientId,clock:()=>now,fetchKeys:async(url,options)=>{
    assert.equal(url,'https://www.googleapis.com/oauth2/v3/certs');assert.equal(options.redirect,'error');assert.equal(options.credentials,'omit')
    calls++
    const res=new Response(JSON.stringify({keys}),{headers:{'cache-control':cacheControl}})
    Object.defineProperty(res,'url',{value:badOrigin?'https://attacker.invalid/keys':url})
    return res
  }})
  const b64=x=>Buffer.from(JSON.stringify(x)).toString('base64url')
  const jwt=(key=q,patch={},header={alg:'RS256',kid:'first',typ:'JWT'})=>{
    const message=b64(header)+'.'+b64({...claims,...patch})
    return message+'.'+sign('RSA-SHA256',Buffer.from(message),key.privateKey).toString('base64url')
  }
  assert.deepEqual(await verifier(jwt(),nonce),claims); assert.equal(calls,1)
  await assert.rejects(verifier(jwt(q2),nonce))
  for(const patch of [{aud:'other'},{azp:'other'},{nonce:'other'},{email:'other@gmail.com'},{email_verified:false},{exp:t},{iat:t-301},{nbf:t+60}]){
    await assert.rejects(verifier(jwt(q,patch),nonce),/denied/)
  }
  for(const header of [{alg:'none',kid:'first'},{alg:'HS256',kid:'first'},{alg:'RS256',kid:'first',jku:'https://attacker.invalid'}]){
    await assert.rejects(verifier(jwt(q,{},header),nonce),/denied/)
  }
  await assert.rejects(verifier(jwt()+'=',nonce)); assert.equal(calls,1)
  keys=[makeJwk(q2,'second')]
  const rotated=jwt(q2,{}, {alg:'RS256',kid:'second'})
  await assert.rejects(verifier(rotated,nonce)); assert.equal(calls,1)
  now+=11000
  assert.deepEqual(await verifier(rotated,nonce),claims); assert.equal(calls,2)
  await assert.rejects(verifier(jwt(),nonce)); assert.equal(calls,2)
  now+=61000;badOrigin=true
  await assert.rejects(verifier(rotated,nonce)); assert.equal(calls,3)
  now+=11000;badOrigin=false;cacheControl='no-store'
  assert.deepEqual(await verifier(rotated,nonce),claims);assert.equal(calls,4)
  await assert.rejects(verifier(rotated,nonce)); assert.equal(calls,4)
})


import {createGoogleCodeExchange} from '../../proposals/drive-google-code-exchange.mjs'
import {REDIRECT} from '../../proposals/drive-oauth-protocol.mjs'
test('code exchange uses exact TLS endpoint and filters provider output',async()=>{
  let calls=0, body={token_type:'Bearer',refresh_token:'synthetic-refresh',id_token:'synthetic-id-token',scope:'openid email',access_token:'not-returned'}, origin='https://oauth2.googleapis.com/token',status=200
  const clientSecret='synthetic-test-not-real-secret', codeVerifier='B'.repeat(43), code='synthetic-code'
  const exchange=createGoogleCodeExchange({clientId,clientSecret,transport:async(url,opt)=>{
    calls++;assert.equal(url,'https://oauth2.googleapis.com/token');assert.equal(opt.method,'POST');assert.equal(opt.redirect,'error')
    assert.deepEqual(Object.fromEntries(opt.body),{grant_type:'authorization_code',code,code_verifier:codeVerifier,redirect_uri:REDIRECT,client_id:clientId,client_secret:clientSecret})
    const res=new Response(JSON.stringify(body),{status});Object.defineProperty(res,'url',{value:origin});return res
  }})
  const input={code,verifier:codeVerifier,redirectUri:REDIRECT}
  await assert.rejects(exchange({...input,redirectUri:'https://attacker.invalid/'}))
  await assert.rejects(exchange({...input,verifier:'incorrect'}))
  assert.equal(calls,0)
  assert.deepEqual(await exchange(input),{id_token:body.id_token,refresh_token:body.refresh_token,scope:body.scope})
  const saved=body
  body={...saved,refresh_token:null};await assert.rejects(exchange(input),/denied/)
  body={...saved,unneeded:'x'.repeat(40000)};await assert.rejects(exchange(input),/denied/)
  body=saved;origin='https://attacker.invalid';await assert.rejects(exchange(input),/denied/)
  origin='https://oauth2.googleapis.com/token';status=400;await assert.rejects(exchange(input),/denied/)
})


import {createSyntheticBrowserBinding,browserBindingPaths} from '../../proposals/drive-oauth-browser-binding.mjs'
import {createSyntheticDriveFlow,DRIVE,ORIGIN} from '../../proposals/drive-oauth-protocol.mjs'
test('same-origin owner start and callback cookie bind session without a browser bearer',async()=>{
  let clock=t*1000,nonce,exchanges=0,vault=0,deadAfterLookup=false,current=true
  const rows=new Map()
  const expected={uid:'owner',session:'live-original-owner-session',freshMfa:true,live:true,freshUntil:clock+120000}
  const config={mode:'synthetic',enabled:true,ownerId:'owner',clientId,stateKey:Buffer.alloc(32,10),vaultKey:Buffer.alloc(32,11)}
  const identity=()=>current&&clock<expected.freshUntil
  const flow=createSyntheticDriveFlow(config,{
    clock:()=>clock,
    verifyOriginalOwner:async ctx=>{
      if(!identity()||ctx.verifiedOwner!==expected)return null
      return {...ctx.verifiedOwner,browserBinding:ctx.browserBinding}
    },
    states:{insert:async row=>{rows.set(row.digest,row)},consume:async({digest,binding,now})=>{
      if(!identity())return null
      const row=rows.get(digest);if(!row||row.binding!==binding||row.expiry<=now)return null
      rows.delete(digest);return row
    }},
    exchangeCode:async()=>{exchanges++;return {scope:'openid email '+DRIVE,id_token:'dummy',refresh_token:'synthetic-refresh'}},
    verifyGoogleIdToken:async(_token,expectedNonce)=>({...claims,iat:t,nonce:expectedNonce}),
    vault:{insertFirst:async()=>{if(!identity()||vault)throw Error();vault++}}
  })
  const binding=createSyntheticBrowserBinding({mode:'synthetic',enabled:true,clock:()=>clock,flow,
    verifyStartOwner:async req=>req.headers.authorization==='Bearer synthetic-owner'&&identity()?expected:null,
    lookupCallbackOwner:async({stateDigest,browserDigest})=>{
      const r=rows.get(stateDigest)
      if(!r||JSON.parse(r.binding)[2]!==browserDigest||!identity())return null
      if(deadAfterLookup)current=false
      return expected
    }
  })
  const response=()=>{const headers={};return {headers,setHeader(k,v){headers[k]=v},end(v){this.body=v}}}
  const base={method:'POST',url:browserBindingPaths.start,headers:{origin:ORIGIN,'sec-fetch-site':'same-origin',authorization:'Bearer synthetic-owner'}}
  const denied=response();await binding.start({...base,headers:{...base.headers,origin:'https://other.invalid'}},denied);assert.equal(denied.statusCode,403)
  const wrong=response();await binding.start({...base,headers:{...base.headers,authorization:'wrong'}},wrong);assert.equal(wrong.statusCode,403)
  const start=async()=>{
    const res=response();await binding.start(base,res);assert.equal(res.statusCode,200)
    const set=res.headers['Set-Cookie'];assert.match(set,/Secure; HttpOnly; SameSite=Lax; Path=\/api\/drive-oauth\/callback; Max-Age=120/)
    const binder=set.split(';')[0], authUrl=new URL(JSON.parse(res.body).authorize)
    nonce=authUrl.searchParams.get('nonce')
    assert.equal(res.body.includes(binder),false)
    assert.ok(![...rows.values()].some(row=>JSON.stringify(row).includes(binder)))
    return {binder,route:browserBindingPaths.callback+'?code=synthetic&state='+authUrl.searchParams.get('state')}
  }
  const callback=async(input,cookie=input.binder)=>{
    const res=response()
    const headers=new Proxy({cookie},{get(target,prop){if(prop==='authorization')throw Error('callback must not read bearer');return target[prop]}})
    await binding.callback({method:'GET',url:input.route,headers},res)
    assert.equal(res.statusCode,303);assert.match(res.headers['Set-Cookie'],/Max-Age=0/);assert.equal(res.body,'')
    return res.headers.Location
  }
  const a=await start()
  assert.equal(await callback(a,'other=value'),ORIGIN+'/admin#drive-unavailable')
  assert.equal(await callback(a,a.binder+'; '+a.binder),ORIGIN+'/admin#drive-unavailable')
  assert.equal(await callback({...a,route:a.route+'&state='+nonce}),ORIGIN+'/admin#drive-unavailable')
  assert.equal(exchanges,0)
  deadAfterLookup=true
  assert.equal(await callback(a),ORIGIN+'/admin#drive-unavailable');assert.equal(exchanges,0)
  current=true;deadAfterLookup=false
  assert.equal(await callback(a),ORIGIN+'/admin#drive-connected');assert.equal(exchanges,1);assert.equal(vault,1)
  assert.equal(await callback(a),ORIGIN+'/admin#drive-unavailable');assert.equal(exchanges,1)
  const b=await start();clock=expected.freshUntil
  assert.equal(await callback(b),ORIGIN+'/admin#drive-unavailable');assert.equal(exchanges,1)
  assert.throws(()=>createSyntheticBrowserBinding({mode:'production',enabled:true,clock:()=>clock,flow,verifyStartOwner:async()=>expected,lookupCallbackOwner:async()=>expected}))
})
