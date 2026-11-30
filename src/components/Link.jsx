import { navigate } from '../lib/route'

// Same-origin link that navigates without a full page load.
export default function Link({ href, onClick, children, ...rest }) {
  function handle(event) {
    onClick?.(event)
    const modified = event.metaKey || event.ctrlKey || event.shiftKey || event.altKey
    if (event.defaultPrevented || event.button !== 0 || modified) return
    event.preventDefault()
    navigate(href)
  }
  return <a href={href} onClick={handle} {...rest}>{children}</a>
}
