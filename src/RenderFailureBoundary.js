import { Component, createElement } from 'react'

// No Error object, component stack, pathname, user data or credentials are
// reported. React root callbacks also suppress the default detailed logs.
export function reportRenderFailure() {
  console.warn('Arnite: a page could not render.')
}

export default class RenderFailureBoundary extends Component {
  state = { failed: false }
  static getDerivedStateFromError() {
    return { failed: true }
  }
  render() {
    if (!this.state.failed) return this.props.children
    return createElement('main', { role: 'alert', className: 'mx-auto max-w-xl px-6 py-12' },
      createElement('h1', { className: 'text-2xl font-semibold' }, "This page couldn't load"),
      createElement('p', { className: 'mt-3' }, 'Return home and try opening the page again.'),
      createElement('a', { href: '/', className: 'mt-5 inline-flex min-h-11 items-center rounded-xl border px-4 py-2' }, 'Return home'))
  }
}
