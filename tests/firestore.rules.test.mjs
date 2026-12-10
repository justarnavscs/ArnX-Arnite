import { readFileSync } from 'node:fs'
import test, { after, before, beforeEach } from 'node:test'
import { assertFails, assertSucceeds, initializeTestEnvironment } from '@firebase/rules-unit-testing'
import { collection, deleteDoc, doc, getDoc, getDocs, serverTimestamp, setDoc, Timestamp, updateDoc } from 'firebase/firestore'

const rules = readFileSync(new URL('../firestore.rules', import.meta.url), 'utf8')
  .replace(/function ownerUid\(\) \{ return '[^']*'; \}/, "function ownerUid() { return 'owner1'; }")

let env
const as = (uid, verified = true) =>
  env.authenticatedContext(uid, { email: `${uid}@example.com`, email_verified: verified }).firestore()
const anon = () => env.unauthenticatedContext().firestore()
const profile = (uid, extra = {}) => ({ email: `${uid}@example.com`, displayName: uid, createdAt: serverTimestamp(), ...extra })
const grant = (by) => ({ role: 'admin', grantedBy: by, grantedAt: serverTimestamp() })

before(async () => {
  env = await initializeTestEnvironment({ projectId: 'demo-arnite', firestore: { rules } })
})
after(() => env.cleanup())
beforeEach(async () => {
  await env.clearFirestore()
  await env.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore()
    for (const uid of ['owner1', 'admin1', 'user1', 'user2']) {
      await setDoc(doc(db, 'users', uid), { email: `${uid}@example.com`, displayName: uid, createdAt: Timestamp.now() })
    }
    await setDoc(doc(db, 'roles', 'admin1'), { role: 'admin', grantedBy: 'owner1', grantedAt: Timestamp.now() })
  })
})

test('signed-out visitors can read nothing', async () => {
  await assertFails(getDoc(doc(anon(), 'users', 'user1')))
  await assertFails(getDocs(collection(anon(), 'users')))
  await assertFails(getDoc(doc(anon(), 'roles', 'admin1')))
})

test('profile creation: verified + own uid + exact shape only', async () => {
  await env.withSecurityRulesDisabled((c) => deleteDoc(doc(c.firestore(), 'users', 'user1')))
  await assertFails(setDoc(doc(as('user1', false), 'users', 'user1'), profile('user1')))            // unverified
  await assertFails(setDoc(doc(as('user1'), 'users', 'user2'), profile('user2')))                   // someone else's uid
  await assertFails(setDoc(doc(as('user1'), 'users', 'user1'), profile('user1', { role: 'admin' }))) // extra field
  await assertFails(setDoc(doc(as('user1'), 'users', 'user1'), profile('user1', { email: 'x@y.z' }))) // wrong email
  await assertFails(setDoc(doc(as('user1'), 'users', 'user1'), profile('user1', { createdAt: Timestamp.fromMillis(0) })))
  await assertFails(setDoc(doc(as('user1'), 'users', 'user1'), profile('user1', { displayName: 'x'.repeat(61) })))
  await assertSucceeds(setDoc(doc(as('user1'), 'users', 'user1'), profile('user1')))
})

test('only verified users can edit their own display name', async () => {
  await assertSucceeds(updateDoc(doc(as('user1'), 'users', 'user1'), { displayName: 'New name' }))
  await assertFails(updateDoc(doc(as('user1', false), 'users', 'user1'), { displayName: 'New name' }))
  await assertFails(updateDoc(doc(as('admin1'), 'users', 'user1'), { displayName: 'New name' }))
  await assertFails(updateDoc(doc(as('user1'), 'users', 'user1'), { displayName: '' }))
  await assertFails(updateDoc(doc(as('user1'), 'users', 'user1'), { displayName: 'x'.repeat(61) }))
  await assertFails(updateDoc(doc(as('user1'), 'users', 'user1'), { email: 'other@example.com' }))
  await assertFails(updateDoc(doc(as('user1'), 'users', 'user1'), { createdAt: serverTimestamp() }))
  await assertFails(updateDoc(doc(as('user1'), 'users', 'user1'), { role: 'admin' }))
})

test('profiles are private and cannot be deleted from the app', async () => {
  await assertFails(deleteDoc(doc(as('user1'), 'users', 'user1')))
  await assertSucceeds(getDoc(doc(as('user1'), 'users', 'user1')))
  await assertFails(getDoc(doc(as('user1'), 'users', 'user2')))
  await assertFails(getDocs(collection(as('user1'), 'users')))
})

test('a normal user cannot escalate to admin', async () => {
  await assertFails(setDoc(doc(as('user1'), 'roles', 'user1'), grant('user1')))
  await assertFails(setDoc(doc(as('user1'), 'roles', 'user2'), grant('user1')))
  await assertSucceeds(getDoc(doc(as('user1'), 'roles', 'user1'))) // may read own (absent) role
  await assertFails(getDoc(doc(as('user1'), 'roles', 'admin1')))
})

test('admins can read the directory but cannot manage roles', async () => {
  await assertSucceeds(getDocs(collection(as('admin1'), 'users')))
  await assertSucceeds(getDocs(collection(as('admin1'), 'roles')))
  await assertFails(setDoc(doc(as('admin1'), 'roles', 'user1'), grant('admin1')))
  await assertFails(deleteDoc(doc(as('admin1'), 'roles', 'admin1')))
})

test('only the verified owner can promote, and only in the exact shape', async () => {
  await assertFails(setDoc(doc(as('owner1', false), 'roles', 'user1'), grant('owner1')))            // unverified owner
  await assertSucceeds(setDoc(doc(as('owner1'), 'roles', 'user1'), grant('owner1')))
  await assertFails(setDoc(doc(as('owner1'), 'roles', 'user2'), { ...grant('owner1'), role: 'owner' }))
  await assertFails(setDoc(doc(as('owner1'), 'roles', 'user2'), { ...grant('owner1'), extra: true }))
  await assertFails(setDoc(doc(as('owner1'), 'roles', 'user2'), grant('someone-else')))             // forged grantedBy
  await assertFails(setDoc(doc(as('owner1'), 'roles', 'ghost'), grant('owner1')))                   // no such user
  await assertFails(setDoc(doc(as('owner1'), 'roles', 'owner1'), grant('owner1')))                  // owner row is forbidden
})

test('demotion is immediate', async () => {
  await assertSucceeds(getDocs(collection(as('admin1'), 'users')))
  await assertSucceeds(deleteDoc(doc(as('owner1'), 'roles', 'admin1')))
  await assertFails(getDocs(collection(as('admin1'), 'users')))
})

test('everything outside users/roles is closed, even to the owner', async () => {
  await assertFails(setDoc(doc(as('owner1'), 'secrets', 'a'), { x: 1 }))
  await assertFails(getDoc(doc(as('owner1'), 'secrets', 'a')))
})
