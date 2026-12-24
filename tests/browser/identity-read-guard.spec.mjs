import { expect, test } from '@playwright/test'
import { createIdentityReadGuard } from '../../src/auth/identity-read-guard.mjs'

test('stale profile reads never become current across logout, account switch or repeated identity login',()=>{
  const g=createIdentityReadGuard()
  expect(g.activate('A')).toBe(true)
  const original=g.snapshot()
  const first=g.startRead('A')
  expect(g.currentRead(first)).toBe(true)
  const second=g.startRead('A')
  expect(g.currentRead(first)).toBe(false)
  expect(g.currentRead(second)).toBe(true)
  // Refreshing the same identity does not invalidate the current read.
  expect(g.activate('A')).toBe(false)
  expect(g.currentRead(second)).toBe(true)
  expect(g.activate(null)).toBe(true)
  expect(g.sameIdentity(original)).toBe(false)
  expect(g.currentRead(second)).toBe(false)
  expect(g.startRead('A')).toBeNull()
  expect(g.activate('B')).toBe(true)
  expect(g.startRead('A')).toBeNull()
  const b=g.startRead('B')
  expect(g.currentRead(b)).toBe(true)
  expect(g.activate('A')).toBe(true)
  expect(g.sameIdentity(original)).toBe(false)
  expect(g.currentRead(first)).toBe(false)
  expect(g.currentRead(b)).toBe(false)
  expect(g.currentRead(g.startRead('A'))).toBe(true)
})
