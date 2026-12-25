import test from 'node:test'
import assert from 'node:assert/strict'
import handler from '../../api/drive-oauth/[action].mjs'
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


test('no-bearer callback SQL binds original provider session and factor under lock',async()=>{
  const db=new PGlite()
  const owner='00000000-0000-4000-8000-000000000001',session='00000000-0000-4000-8000-000000000003',factor='00000000-0000-4000-8000-000000000005'
  const factor2='00000000-0000-4000-8000-000000000006'
  const digest='A'.repeat(43),browser='B'.repeat(43),receipt='C'.repeat(43),cipher='D'.repeat(16)+'.'+'E'.repeat(22)+'.ciphertext'
  try{
    await db.exec(`create schema auth; create schema arnite_private;
create role anon; create role authenticated; create role service_role;
create table public.arnite_profiles(id uuid primary key,role text,email text);
create table arnite_private.coowner_config(singleton boolean primary key, creator uuid not null);
create table auth.users(id uuid primary key,email text,deleted_at timestamptz,is_anonymous boolean,email_confirmed_at timestamptz,banned_until timestamptz);
create table auth.sessions(id uuid primary key,user_id uuid,factor_id uuid,aal text,oauth_client_id uuid,not_after timestamptz);
create table auth.mfa_factors(id uuid primary key,user_id uuid,status text,factor_type text);
insert into public.arnite_profiles values ('${owner}','owner','synthetic@example.invalid');
insert into arnite_private.coowner_config values(true,'${owner}');
insert into auth.users values('${owner}','synthetic@example.invalid',null,false,statement_timestamp(),null);
insert into auth.mfa_factors values('${factor}','${owner}','verified','totp'), ('${factor2}','${owner}','verified','totp');
insert into auth.sessions values('${session}','${owner}','${factor}','aal2',null,null);
create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('test.uid',true),'')::uuid$$;
create function auth.jwt() returns jsonb language sql stable as $$select jsonb_build_object('session_id',current_setting('test.sid',true),'amr',jsonb_build_array(jsonb_build_object('method','totp','timestamp',nullif(current_setting('test.proof',true),'')::bigint)))$$;
create function arnite_private.coowner_require_fresh(actor uuid) returns void language plpgsql as $$begin if current_setting('test.fresh',true) is distinct from 'yes' then raise insufficient_privilege; end if; end$$;`)
    await db.exec(await readFile(new URL('../../supabase/proposals/arnite_drive_oauth_custody.sql',import.meta.url),'utf8'))
    await db.exec(await readFile(new URL('../../supabase/proposals/arnite_drive_oauth_callback_binding.sql',import.meta.url),'utf8'))
    for(const role of ['anon','authenticated','service_role']){
      const acl=await db.query("select has_function_privilege($1,'arnite_private.drive_callback_lookup(text,text)','EXECUTE') as lookup,has_function_privilege($1,'arnite_private.drive_callback_consume(text,text,text,uuid,uuid,uuid)','EXECUTE') as consume,has_function_privilege($1,'arnite_private.drive_callback_vault_insert(text,text,uuid,uuid,uuid,text,integer,text)','EXECUTE') as vault",[role])
      assert.deepEqual(acl.rows[0],{lookup:false,consume:false,vault:false})
    }
    const start=async()=>{
      await db.query("select set_config('test.uid',$1,false),set_config('test.sid',$2,false),set_config('test.fresh','yes',false),set_config('test.proof',floor(extract(epoch from statement_timestamp())-120)::bigint::text,false)",[owner,session])
      await db.query('select arnite_private.drive_state_insert($1,$2,$3)',[digest,browser,cipher])
      // Simulate callback with no provider bearer claims at all.
      await db.exec("select set_config('test.uid','',false),set_config('test.sid','',false),set_config('test.fresh','no',false),set_config('test.proof','',false)")
    }
    const lookup=(b=browser)=>db.query('select * from arnite_private.drive_callback_lookup($1,$2)',[digest,b])
    const consume=(f=factor)=>db.query('select arnite_private.drive_callback_consume($1,$2,$3,$4,$5,$6) as state',[digest,browser,receipt,owner,session,f])
    const vault=()=>db.query('select arnite_private.drive_callback_vault_insert($1,$2,$3,$4,$5,$6,$7,$8)',[receipt,browser,owner,session,factor,'synthetic-google-sub',1,cipher])
    await db.exec(await readFile(new URL('../../supabase/proposals/arnite_drive_oauth_gateway.sql',import.meta.url),'utf8'))
    await db.exec(await readFile(new URL('../../supabase/proposals/arnite_drive_oauth_status.sql',import.meta.url),'utf8'))
    const role=(await db.query("select rolcanlogin,rolsuper,rolbypassrls from pg_roles where rolname='arnite_drive_gateway'")).rows[0]
    assert.deepEqual(role,{rolcanlogin:false,rolsuper:false,rolbypassrls:false})
    const acl=(await db.query("select has_table_privilege('arnite_drive_gateway','arnite_private.drive_oauth_state','SELECT') as direct,has_function_privilege('arnite_drive_gateway','arnite_private.drive_callback_lookup(text,text)','EXECUTE') as lookup,has_function_privilege('arnite_drive_gateway','arnite_private.drive_state_insert(text,text,text)','EXECUTE') as old_start")).rows[0]
    assert.deepEqual(acl,{direct:false,lookup:true,old_start:false})
    const now=(await db.query("select floor(extract(epoch from statement_timestamp()))::bigint as n")).rows[0].n
    const status=(actor=owner,sid=session,proof=Number(now))=>db.query('select arnite_private.drive_gateway_status($1,$2,$3) as status',[actor,sid,proof])
    assert.equal((await db.query("select has_function_privilege('authenticated','arnite_private.drive_gateway_status(uuid,uuid,bigint)','EXECUTE') as granted")).rows[0].granted,false)
    await db.exec('set role arnite_drive_gateway')
    await assert.rejects(db.query('select * from arnite_private.drive_oauth_vault'))
    assert.equal((await status()).rows[0].status,'not-connected')
    await assert.rejects(status(factor2));await assert.rejects(status(owner,session,Number(now)-301))
    await db.query('select arnite_private.drive_gateway_start($1,$2,$3,$4,$5,$6)',[owner,session,Number(now),digest,browser,cipher])
    assert.equal((await lookup()).rows[0].owner_id,owner)
    assert.equal((await status()).rows[0].status,'pending')
    await db.exec('reset role; delete from arnite_private.drive_oauth_state')
    await start();await assert.rejects(lookup('Z'.repeat(43)))
    const current=(await lookup()).rows[0]
    assert.equal(current.owner_id,owner);assert.equal(current.session_id,session);assert.equal(current.factor_id,factor)
    assert.ok(new Date(current.proof_expires_at).getTime()-Date.now()<240000)
    await db.query('update auth.sessions set factor_id=$1 where id=$2',[factor2,session]);await assert.rejects(consume());await assert.rejects(consume(factor2))
    await db.query('update auth.sessions set factor_id=$1 where id=$2',[factor,session])
    await db.exec("update auth.users set banned_until=statement_timestamp()+interval '1 hour'");await assert.rejects(consume())
    await db.exec("update auth.users set banned_until=null")
    await db.exec("update arnite_private.drive_oauth_state set proof_expires_at=statement_timestamp()-interval '1 second'");await assert.rejects(consume())
    await start()
    assert.equal((await consume()).rows[0].state,cipher);await assert.rejects(consume())
    await db.query('delete from auth.sessions where id=$1',[session]);await assert.rejects(vault());await assert.rejects(status())
    await db.query("insert into auth.sessions values($1,$2,$3,'aal2',null,null)",[session,owner,factor])
    await vault();await assert.rejects(vault())
    assert.equal((await status()).rows[0].status,'authorization-saved')
    const rows=(await db.query('select subject,refresh_ciphertext from arnite_private.drive_oauth_vault')).rows
    assert.deepEqual(rows,[{subject:'synthetic-google-sub',refresh_ciphertext:cipher}])
  }finally{await db.close()}
})


import startHandler from '../../api/drive-oauth/[action].mjs'
import {createDriveRuntime} from '../../server/drive-oauth-runtime.mjs'
import {verifyStartOwnerWith,configuredDriveRuntime} from '../../server/drive-oauth-config.mjs'
test('default-off start and gateway config fail before reading credential or request',async()=>{
 const req=new Proxy({}, {get(){throw Error('disabled request must not be read')}}),headers={}
 const res={setHeader(k,v){headers[k]=v},end(body){this.body=body}}
 await startHandler(req,res)
 assert.equal(res.statusCode,404);assert.equal(headers['Referrer-Policy'],'no-referrer')
 assert.equal(configuredDriveRuntime(new Proxy({VERCEL_ENV:'production',ARNITE_DRIVE_OAUTH_ENABLED:'false'},{get(t,k){if(!Object.hasOwn(t,k))throw Error('credential read');return t[k]}})),null)
})
test('actual runtime handshake keeps browser binder and encrypted custody server-only; failure revokes',async()=>{
 const owner='00000000-0000-4000-8000-000000000001',session='00000000-0000-4000-8000-000000000003',factor='00000000-0000-4000-8000-000000000005'
 const signed={sub:owner,session_id:session,role:'authenticated',aud:'authenticated',aal:'aal2',is_anonymous:false,exp:t+300,amr:[{method:'totp',timestamp:t}]}
 let currentClaims=signed,currentRow,consumed=false,ciphertext,revoked=0,rejectVault=false
 const backend={auth:{getUser:async token=>({data:{user:{id:token==='synthetic'?owner:'invalid'}}}),getClaims:async()=>({data:{claims:currentClaims}})}}
 const verifyStartOwner=verifyStartOwnerWith(backend,()=>t)
 const runtime=createDriveRuntime({clientId,stateKey:Buffer.alloc(32,1),vaultKey:Buffer.alloc(32,2),keyVersion:1,clock:()=>t*1000,
  verifyStartOwner,
  exchange:async()=>({refresh_token:'synthetic-refresh-token',id_token:'synthetic-id-token',scope:'openid email '+DRIVE}),
  verifyGoogle:async(_id,nonce)=>({...claims,nonce}),
  revokeRefresh:async token=>{assert.equal(token,'synthetic-refresh-token');revoked++},
  gateway:{
   start:async row=>{currentRow=row;consumed=false},
   lookup:async input=>{if(consumed||input.digest!==currentRow.digest||input.browser!==currentRow.browser)throw Error();return {owner,session,factor}},
   consume:async input=>{assert.equal(input.factor,factor);consumed=true;return currentRow.ciphertext},
   vault:async row=>{if(rejectVault)throw Error();ciphertext=row.ciphertext}
  }
 })
 const response=()=>{const headers={};return {headers,setHeader(k,v){headers[k]=v},end(v){this.body=v}}}
 const base={method:'POST',url:'/api/drive-oauth/start',headers:{origin:ORIGIN,'sec-fetch-site':'same-origin',authorization:'Bearer synthetic'}}
 const wrong=response();currentClaims={...signed,aal:'aal1'};await runtime.start(base,wrong);assert.equal(wrong.statusCode,403);currentClaims=signed
 const openStart=async()=>{
  const res=response();await runtime.start(base,res);assert.equal(res.statusCode,200)
  const b=res.headers['Set-Cookie'].split(';')[0],raw=b.split('=')[1],url=new URL(JSON.parse(res.body).authorize)
  assert.equal(res.body.includes(raw),false);assert.equal(JSON.stringify(currentRow).includes(raw),false)
  const path='/api/drive-oauth/callback?code=synthetic&state='+url.searchParams.get('state')
  return {b,path}
 }
 const finish=async({b,path})=>{const res=response()
  const headers=new Proxy({cookie:b},{get(obj,k){if(k==='authorization')throw Error('callback must not read bearer');return obj[k]}})
  await runtime.callback({method:'GET',url:path,headers},res);assert.equal(res.statusCode,303);assert.match(res.headers['Set-Cookie'],/Max-Age=0/);return res.headers.Location
 }
 const first=await openStart();assert.equal(await finish(first),ORIGIN+'/admin#drive-connected');assert.ok(ciphertext);assert.equal(ciphertext.includes('synthetic-refresh-token'),false)
 assert.equal(await finish(first),ORIGIN+'/admin#drive-unavailable');assert.equal(revoked,0)
 rejectVault=true;const second=await openStart();assert.equal(await finish(second),ORIGIN+'/admin#drive-unavailable');assert.equal(revoked,1)
})

import {makeGateway} from '../../server/drive-oauth-config.mjs'
test('every scoped Drive RPC is pinned to one transaction, time bounded and role checked',async()=>{
 const valid={role:'arnite_drive_gateway',session_role:'arnite_drive_gateway',rolcanlogin:true,rolsuper:false,rolcreaterole:false,rolcreatedb:false,rolinherit:false,rolreplication:false,rolbypassrls:false}
 let role=valid, failure=null, transactions=[]
 const sql={begin:async fn=>{
  const queries=[];transactions.push(queries)
  const tx=async(parts,...args)=>{
   const command=parts.join('?');queries.push({command,args})
   if(failure===command)throw Error('timeout')
   if(command.startsWith('select current_user'))return [role]
   if(command.includes('drive_callback_lookup'))return [{owner_id:'owner',session_id:'session',factor_id:'factor'}]
   if(command.includes('drive_callback_consume'))return [{ciphertext:'synthetic'}]
   return []
  }
  return fn(tx)
 }}
 const g=makeGateway(sql), input={owner:'owner',session:'session',factor:'factor',proofAt:1,digest:'d',browser:'b',receipt:'r',subject:'s',keyVersion:1,ciphertext:'synthetic'}
 await g.start(input);assert.deepEqual(await g.lookup(input),{owner:'owner',session:'session',factor:'factor'});assert.equal(await g.consume(input),'synthetic');await g.vault(input)
 assert.equal(transactions.length,4)
 for(const tx of transactions){assert.equal(tx.length,4);assert.equal(tx[0].command,"set local statement_timeout='3s'");assert.equal(tx[1].command,"set local lock_timeout='2s'");assert.match(tx[2].command,/current_user.*session_user/);assert.match(tx[3].command,/arnite_private\.drive_/);assert.ok(tx[3].args.length)}
 for(const p of [{role:'postgres'},{session_role:'postgres'},{rolcanlogin:false},{rolinherit:true},{rolbypassrls:true},{rolsuper:true}]){
  role={...valid,...p};await assert.rejects(g.lookup(input),/denied/);assert.equal(transactions.at(-1).length,3)
 }
 role=valid;failure="set local lock_timeout='2s'";await assert.rejects(g.lookup(input),/timeout/);assert.equal(transactions.at(-1).length,2)
 failure=transactions[0][3].command;await assert.rejects(g.start(input),/timeout/);assert.equal(transactions.at(-1).length,4)
})
