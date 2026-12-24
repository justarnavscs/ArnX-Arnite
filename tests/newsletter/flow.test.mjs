import test from 'node:test'
import assert from 'node:assert/strict'
import { readdir, readFile } from 'node:fs/promises'
import { PGlite } from '@electric-sql/pglite'
import { deviceAuthSchema } from '../helpers/device-auth-schema.mjs'
import { createNewsletterHandler } from '../../server/newsletter/handler.js'

const OWNER = '00000000-0000-4000-8000-000000000001'
const ADMIN = '00000000-0000-4000-8000-000000000002'
const COMMENTER = '00000000-0000-4000-8000-000000000003'
const POST = '00000000-0000-4000-8000-000000000004'
const ORIGIN = 'https://news.example.test'
const SERVICE = 'fixture-server-key'
const ANON = 'fixture-browser-key'
const ENV = {
  NODE_ENV:'test',VITE_SUPABASE_URL:'https://db.example.test',VITE_SUPABASE_PUBLISHABLE_KEY:ANON,SUPABASE_SECRET_KEY:SERVICE,
  ARNITE_NEWSLETTER_TOKEN_KEY:'1'.repeat(64),ARNITE_SITE_ORIGIN:ORIGIN,ARNITE_NEWSLETTER_ENABLED:'true',
  ARNITE_MAIL_FROM:'Test Studio <studio@example.test>',ARNITE_MAIL_POSTAL_ADDRESS:'Test Studio, 1 Fixture Lane, 99999',
  RESEND_API_KEY:'test-no-provider-access',
}
const jwt = role => 'example.jwt.'+role+'-session-fixture'
const output = res => res.json()
const keyBad = (res,code) => assert.equal(res.status, code)

test('deployed API contract, real PostgreSQL ACLs, opt-in, frozen campaigns, revocation and retry', async (t) => {
  const db = new PGlite()
  t.after(()=>db.close())
  await db.exec(`
    create role anon nologin;
    create role authenticated nologin;
    create role service_role nologin bypassrls;
    create schema auth;
    create table auth.users (id uuid primary key, email text, email_confirmed_at timestamptz, raw_user_meta_data jsonb);
    ${deviceAuthSchema}
    create function auth.uid() returns uuid language sql stable as
      'select nullif(current_setting(''request.jwt.claim.sub'', true), '''')::uuid';
    grant usage on schema public, auth to anon, authenticated, service_role;
  `)
  for(const f of (await readdir('supabase/migrations')).filter(f=>f.endsWith('.sql')).sort()) await db.exec(await readFile('supabase/migrations/'+f,'utf8'))
  await db.exec('grant select,insert,update,delete on all tables in schema public to service_role')
  for(const [role,id] of Object.entries({owner:OWNER,admin:ADMIN,commenter:COMMENTER})) {
    await db.query('insert into auth.users (id,email,email_confirmed_at) values ($1,$2,now())',[id,role+'@example.test'])
    await db.query('update public.arnite_profiles set role=$1 where id=$2',[role,id])
  }
  await db.query("insert into public.arnite_posts(id,title,summary,body_html,published) values($1,'Public story','Published summary','<p>Story</p>',true)",[POST])
  for(const role of ['anon','authenticated']) {
    await db.exec('reset role; set role '+role)
    await assert.rejects(db.query("select public.arnite_newsletter_dispatch('campaigns','{}')"),e=>e.code==='42501')
    await assert.rejects(db.query('select * from arnite_newsletter.members'),e=>e.code==='42501')
  }
  await db.exec('reset role; set role service_role')
  await assert.rejects(db.query("select public.arnite_newsletter_dispatch('campaigns',$1)",[{actor:ADMIN}]),e=>e.code==='42501')

  const inbox=[]
  const ids=new Map()
  let failNextCampaign=false
  let ownerAcknowledged=false
  const fetcher=async (url,opts) => {
    const u=new URL(url)
    if (u.hostname==='api.resend.com') {
      assert.equal(opts.headers.Authorization,'Bearer test-no-provider-access')
      const message=JSON.parse(opts.body),key=opts.headers['Idempotency-Key']
      assert.match(key,/^arnite-(?:confirm|campaign)-/)
      if (key.startsWith('arnite-campaign-') && failNextCampaign) {
        failNextCampaign=false
        return Response.json({name:'rate_limit_exceeded'}, {status:429})
      }
      if (!ids.has(key)) {
        ids.set(key,'provider-'+(ids.size+1));inbox.push({...message, key})
      }
      return Response.json({id:ids.get(key)})
    }
    assert.equal(u.hostname,'db.example.test')
    if (u.pathname.startsWith('/auth/')) {
      assert.equal(opts.headers.apikey,ANON)
      const token=opts.headers.Authorization
      const id=token==='Bearer '+jwt('owner')?OWNER:token==='Bearer '+jwt('admin')?ADMIN:token==='Bearer '+jwt('commenter')?COMMENTER:null
      return Response.json(id?{id}:{error:'unauthorised'},{status:id?200:401})
    }
    if (u.pathname==='/rest/v1/arnite_account_acknowledgments') {
      assert.equal(opts.headers.apikey,ANON)
      return Response.json(ownerAcknowledged?[{policy_version:'2026-12-14'}]:[])
    }
    if (u.pathname==='/rest/v1/arnite_profiles') {
      assert.equal(opts.headers.apikey,ANON)
      const role = opts.headers.Authorization.split('example.jwt.')[1].split('-session')[0]
      return Response.json([{role}])
    }
    assert.equal(u.pathname,'/rest/v1/rpc/arnite_newsletter_dispatch')
    assert.equal(opts.headers.apikey,SERVICE)
    const {action,args}=JSON.parse(opts.body)
    const {rows}=await db.query('select public.arnite_newsletter_dispatch($1,$2) as value',[action,args])
    return Response.json(rows[0].value)
  }
  const handler=createNewsletterHandler({env:ENV,fetcher,pause:async()=>{}})
  const rq=(body,{role,site=ORIGIN,ip='10.1.1.4',fetchSite='same-origin'}={})=>new Request(ORIGIN+'/api/newsletter',{
    method:'POST',headers:{Origin:site,'Content-Type':'application/json','Sec-Fetch-Site':fetchSite,
      'Sec-Fetch-Mode':'cors','Sec-Fetch-Dest':'empty','x-vercel-forwarded-for':ip,...(role?{Authorization:'Bearer '+jwt(role)}:{})},
    body:JSON.stringify(body),
  })
  const call=(body,opts)=>handler(rq(body,opts))
  const owner=(body)=>call(body,{role:'owner'})
  const subscribe=(email, newsletter, post_alerts)=>call({action:'subscribe',email,newsletter,post_alerts})
  const confirmToken=email=> inbox.findLast(m=>m.to[0]===email&&m.key.startsWith('arnite-confirm-')).text.match(/#confirm=([a-f0-9]{64})/)[1]

  const disabled=createNewsletterHandler({env:{...ENV,ARNITE_NEWSLETTER_ENABLED:'false'},fetcher})
  assert.deepEqual(await output(await disabled(new Request(ORIGIN+'/api/newsletter'))),{available:false})
  keyBad(await disabled(rq({action:'subscribe',email:'s@example.test',newsletter:true,post_alerts:false})),503)
  keyBad(await call({action:'subscribe',email:'s@example.test',newsletter:true,post_alerts:false},{site:'https://other.example.test'}),403)
  keyBad(await call({action:'subscribe',email:'s@example.test',newsletter:true,post_alerts:false},{fetchSite:'same-site'}),403)
  keyBad(await call({action:'subscribe',email:'s@example.test',newsletter:false,post_alerts:false}),400)
  keyBad(await owner({action:'campaigns'}),403)
  ownerAcknowledged=true
  keyBad(await call({action:'campaigns'},{role:'owner',fetchSite:'cross-site'}),403)
  keyBad(await call({action:'campaigns'},{role:'admin'}),403)
  keyBad(await call({action:'campaigns'},{role:'commenter'}),403)
  assert.equal(inbox.length,0)

  assert.equal((await subscribe('newsletter@example.test',true,false)).status,202)
  assert.equal((await subscribe('alerts@example.test',false,true)).status,202)
  assert.equal((await subscribe('expired@example.test',false,true)).status,202)
  assert.equal(inbox.length,3)
  await db.query("update arnite_newsletter.members set pending_until=now()-interval '1 minute' where email='expired@example.test'")
  keyBad(await call({action:'confirm',token:confirmToken('expired@example.test')}),400)
  assert.equal((await subscribe('alerts@example.test',false,true)).status,202)
  assert.equal(inbox.length,3)
  const prep = (message='Next release notes')=>owner({action:'prepare',category:'newsletter',subject:'New issue',message})
  const empty=await output(await prep())
  assert.equal(empty.total,0)
  keyBad(await owner({action:'send',campaign_id:empty.id,approval:true}),400)
  assert.equal(inbox.length,3)

  const n=await output(await call({action:'confirm',token:confirmToken('newsletter@example.test')}))
  const a=await output(await call({action:'confirm',token:confirmToken('alerts@example.test')}))
  assert.deepEqual([n.newsletter,n.post_alerts,a.newsletter,a.post_alerts],[true,false,false,true])
  keyBad(await call({action:'confirm',token:confirmToken('newsletter@example.test')}),400)

  const draft=await output(await prep())
  assert.equal(draft.total,1)
  assert.match(draft.text,/recipient-specific link/)
  assert.match(draft.text,/1 Fixture Lane/)
  keyBad(await owner({action:'send',campaign_id:draft.id}),400)
  assert.equal(inbox.length,3)
  failNextCampaign=true
  const failed=await output(await owner({action:'send',campaign_id:draft.id,approval:true}))
  assert.equal(failed.accepted,0);assert.equal(failed.pending,1);assert.ok(failed.delivery_warning)
  await db.query('update arnite_newsletter.deliveries set retry_at=now() where campaign_id=$1',[draft.id])
  const send1=await output(await owner({action:'send',campaign_id:draft.id,approval:true}))
  assert.equal(send1.accepted,1);assert.equal(send1.pending,0)
  const send2=await output(await owner({action:'send',campaign_id:draft.id,approval:true}))
  assert.equal(send2.accepted,1);assert.equal(inbox.length,4)
  const issued=inbox.at(-1)
  assert.deepEqual(issued.to,['newsletter@example.test'])
  assert.match(issued.text,/Next release notes/)
  assert.match(issued.headers['List-Unsubscribe'],/^<https:\/\/news\.example\.test\/api\/newsletter\?action=one-click&token=/)
  assert.equal(issued.headers['List-Unsubscribe-Post'],'List-Unsubscribe=One-Click')
  const unsubscribe=issued.headers['List-Unsubscribe'].slice(1,-1)
  const preview=await output(await prep('Stop test'))
  assert.equal(preview.total,1)
  keyBad(await handler(new Request(unsubscribe)),405)
  assert.equal((await output(await call({action:'preferences',token:n.manage_token}))).newsletter,true)
  const form=new URLSearchParams({'List-Unsubscribe':'One-Click'})
  keyBad(await handler(new Request(unsubscribe,{method:'POST',body:form,
    headers:{Origin:'https://mailer.example.test','Sec-Fetch-Site':'cross-site','Sec-Fetch-Mode':'navigate'}})),204)
  assert.equal((await output(await call({action:'preferences',token:n.manage_token}))).newsletter,false)
  const stop=await output(await owner({action:'send',campaign_id:preview.id,approval:true}))
  assert.equal(stop.skipped,1);assert.equal(stop.accepted,0);assert.equal(inbox.length,4)

  const alert=await output(await owner({action:'prepare',category:'post_alerts',post_id:POST}))
  assert.equal(alert.total,1);assert.match(alert.text,/Published summary/);assert.match(alert.text,new RegExp(POST))
  await db.query('update public.arnite_posts set published=false where id=$1',[POST])
  keyBad(await owner({action:'send',campaign_id:alert.id,approval:true}),409)
  assert.equal(inbox.length,4)
  await db.query('update public.arnite_posts set published=true where id=$1',[POST])
  const live=await output(await owner({action:'send',campaign_id:alert.id,approval:true}))
  assert.equal(live.accepted,1)
  assert.deepEqual(inbox.at(-1).to,['alerts@example.test'])
  assert.match(inbox.at(-1).text,/Published summary/)
  assert.equal((await output(await call({action:'preferences',token:a.manage_token}))).post_alerts,true)
  const reduced=await output(await call({action:'withdraw',token:a.manage_token,stop_alerts:true}))
  assert.deepEqual(reduced,{newsletter:false,post_alerts:false})
  const leaked=/@example\.test/i.test(JSON.stringify(await output(await owner({action:'campaigns'}))))
  assert.equal(leaked,false,'owner dashboard campaign list should not expose subscriber addresses')
})
