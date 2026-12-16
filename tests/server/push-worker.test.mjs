import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import vm from 'node:vm'

test('a push references a same-origin icon and a dedicated transparent PNG badge', async () => {
  const origin = 'https://www.arnite.me'
  const listeners = new Map()
  let output
  const self = {
    location: { origin },
    addEventListener: (name, listener) => listeners.set(name, listener),
    registration: { showNotification: async (title, options) => { output = { title, options } } },
  }
  vm.runInNewContext(await readFile(new URL('../../public/sw.js', import.meta.url), 'utf8'), { self, URL })
  let task
  listeners.get('push')({ data: { json: () => ({ title: 'Arnite', body: 'New post', path: '/blog' }) },
    waitUntil: (promise) => { task = promise } })
  await task
  assert.equal(output.title, 'Arnite')
  assert.equal(output.options.icon, origin + '/icons/icon-192.png')
  assert.equal(output.options.badge, origin + '/icons/notification-badge-v1.png')
  const png = await readFile(new URL('../../public/icons/notification-badge-v1.png', import.meta.url))
  assert.equal(png.toString('hex', 0, 8), '89504e470d0a1a0a')
  assert.equal(png.readUInt32BE(16), 96)
  assert.equal(png.readUInt32BE(20), 96)
  assert.equal(png[25], 6) // RGBA color type
})
