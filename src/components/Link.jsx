import { isAndroidApp } from '../lib/android'
import { currentPath, isAuthPath, isBlogPath, navigate } from '../lib/route'

// Auth and portfolio pages use different HTML documents.
export default function Link({ href, onClick, children, ...rest }) {
  function handle(event) {
    onClick?.(event)
    const modified = event.metaKey || event.ctrlKey || event.shiftKey || event.altKey
    if (event.defaultPrevented || event.button !== 0 || modified || isAndroidApp) return
    // Each article and the blog index carry their own server-rendered metadata.
    if (isBlogPath(href) || isBlogPath(currentPath())) return
    if (isAuthPath(href) !== isAuthPath(currentPath())) return
    event.preventDefault()
    navigate(href)
  }
  return <a href={href} onClick={handle} {...rest}>{children}</a>
}
