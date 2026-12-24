import { expect, test } from '@playwright/test'
import { recoveryRequestNotice, recoveryVerificationNotice } from '../../src/auth/errors.js'

const restricted='restricted@example.invalid'
const unknown='unknown@example.invalid'
const fixture={id:'10000000-0000-4000-8000-000000000001',email:restricted,aud:'authenticated',role:'authenticated'}
const failure=(route,code,status=400)=>route.fulfill({status,json:{error_code:code,msg:'Synthetic provider decision'}})

test('password login masks provider ban status while explaining account restrictions',async({page})=>{
  const calls=[]
  await page.route('https://arnite-test.example/**',route=>{
    const {pathname}=new URL(route.request().url())
    if(pathname.endsWith('/settings'))return route.fulfill({json:{external:{}}})
    if(pathname.endsWith('/token')){
      const body=route.request().postDataJSON();calls.push(pathname)
      return failure(route,body.email===restricted?'user_banned':'invalid_credentials')
    }
    return route.abort()
  })
  await page.goto('/signin')
  const notices=[]
  for(const email of [restricted,unknown]){
    await page.getByLabel('Email',{exact:true}).fill(email)
    await page.getByLabel('Password',{exact:true}).fill('Wrong-password-123!')
    await page.getByRole('button',{name:'Log in',exact:true}).click()
    await expect(page.getByRole('alert')).toContainText('Account access may also be restricted')
    notices.push(await page.getByRole('alert').textContent())
  }
  expect(notices[0]).toBe(notices[1]);expect(calls).toHaveLength(2)
  await expect(page.getByRole('heading',{name:'Log in',exact:true})).toBeVisible()
})

test('forgot-password and resend mask banned and unknown emails identically',async({page})=>{
  let code='user_banned'
  await page.route('https://arnite-test.example/**',route=>{
    if(new URL(route.request().url()).pathname.endsWith('/recover'))return failure(route,code)
    return route.abort()
  })
  for(const value of ['user_banned','user_not_found']){
    code=value
    await page.goto('/forgot')
    await page.getByLabel('Email',{exact:true}).fill(restricted)
    await page.getByRole('button',{name:'Send reset link'}).click()
    await expect(page.getByText(recoveryRequestNotice,{exact:true})).toBeVisible()
    await page.goto('/reset')
    await page.getByLabel('Email address').fill(restricted)
    await page.getByRole('button',{name:'Resend reset email'}).click()
    await expect(page.getByText(recoveryRequestNotice,{exact:true})).toBeVisible()
    await expect(page.getByRole('button',{name:/Resend in/})).toBeDisabled()
  }
})

test('banned and invalid recovery credentials never expose account status or open password form',async({page})=>{
  let outcome='user_banned';let put=0
  await page.route('https://arnite-test.example/**',route=>{
    const pathname=new URL(route.request().url()).pathname
    if(pathname.endsWith('/verify')){
      if(outcome==='unexpected-session')return route.fulfill({json:{user:fixture,access_token:'synthetic-bearer',refresh_token:'fixture-refresh',expires_in:3600}})
      return failure(route,outcome,403)
    }
    if(pathname.endsWith('/user')){
      if(route.request().method()==='PUT')put++
      return failure(route,'user_banned',403)
    }
    if(pathname.endsWith('/logout'))return route.fulfill({status:204})
    return route.abort()
  })
  for(const value of ['user_banned','otp_expired','unexpected-session']){
    outcome=value
    await page.goto('/reset')
    await page.getByLabel('Email address').fill(restricted)
    await page.getByLabel('Verification code or link').fill('123456')
    await page.getByRole('button',{name:'Verify reset',exact:true}).click()
    await expect(page.getByText(recoveryVerificationNotice,{exact:true})).toBeVisible()
    await expect(page.getByLabel('New password',{exact:true})).toHaveCount(0)
  }
  expect(put).toBe(0)
})
