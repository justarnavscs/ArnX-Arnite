import test from 'node:test'
import assert from 'node:assert/strict'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import Boundary, { reportRenderFailure } from '../../src/RenderFailureBoundary.js'

test('ordinary child content passes through unchanged', () => {
  const child = createElement('div', null, 'ordinary')
  const boundary = new Boundary({ children: child })
  assert.equal(boundary.render(), child)
})
test('failed render state contains no private error details and renders a safe home link', () => {
  const boundary = new Boundary({ children: createElement('div', null, 'PRIVATE') })
  boundary.state = Boundary.getDerivedStateFromError(new Error('PRIVATE'))
  assert.deepEqual(boundary.state, { failed: true })
  const markup = renderToStaticMarkup(boundary.render())
  assert.match(markup, /role="alert"/)
  assert.match(markup, /href="\/"[^>]*>Return home/)
  assert.equal(markup.includes('PRIVATE'), false)
})
test('diagnostic receives arbitrary exceptions but emits fixed redacted text only', () => {
  const captured = [], prior = console.warn
  try {
    console.warn = (...args) => captured.push(args)
    reportRenderFailure(new Error('PRIVATE'), { componentStack: 'PRIVATE' })
  } finally { console.warn = prior }
  assert.deepEqual(captured, [['Arnite: a page could not render.']])
})
