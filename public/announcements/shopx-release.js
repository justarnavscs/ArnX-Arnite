// Public launch notice only; no network requests or account data.
(() => {
  const expiry = Date.parse('2027-01-19T00:00:00+05:30')
  const key = 'arnite:shopx-2027-01-19:seen'
  if (Date.now() >= expiry || document.getElementById('shopx-launch-notice')) return
  let seen = false
  try { seen = localStorage.getItem(key) === '1' } catch { /* Optional preference. */ }
  if (!seen) {
    try { seen = sessionStorage.getItem(key) === '1' } catch { /* Optional preference. */ }
  }
  const markSeen = () => {
    try { localStorage.setItem(key, '1') } catch { /* Session fallback. */ }
    try { sessionStorage.setItem(key, '1') } catch { /* No persistence available. */ }
  }
  const notice = document.createElement('aside')
  notice.id = 'shopx-launch-notice'
  notice.setAttribute('aria-label', 'ShopX release announcement')
  notice.innerHTML = `
    <div class="shopx-launch-bar">
      <span class="shopx-launch-kicker">THE STUDIO ARNX · RELEASE NOTICE</span>
      <span class="shopx-launch-title"><strong>ShopX TRP</strong> · Planned launch <time datetime="2027-01-19">19 January 2027</time></span>
      <button class="shopx-launch-detail" type="button" aria-haspopup="dialog">Release details <span aria-hidden="true">↗</span></button>
    </div>
    <div class="shopx-launch-card" role="region" aria-label="Upcoming release notification" hidden>
      <div><strong>Two editions. One launch.</strong><p>Solo and Team are targeting January 19, with Windows and Android the first priorities. Final release is subject to security and reliability checks.</p></div>
      <button class="shopx-launch-dismiss" type="button">Dismiss announcement</button>
    </div>
    <dialog class="shopx-launch-dialog" aria-labelledby="shopx-launch-heading">
      <div class="shopx-launch-modal-head"><span class="shopx-launch-kicker">PLANNED RELEASE</span><button type="button" class="shopx-launch-close" aria-label="Close release details" autofocus>×</button></div>
      <h2 id="shopx-launch-heading">ShopX TRP</h2>
      <p class="shopx-launch-date"><time datetime="2027-01-19">19 January 2027</time></p>
      <p class="shopx-launch-sub">Windows and Android first, subject to final qualification.</p>
      <dl><dt>Solo</dt><dd>Offline-oriented billing, inventory and accounting for one operator.</dd><dt>Team</dt><dd>Shared business workspace connected to an owner-managed HTTPS server.</dd></dl>
      <p>Official downloads and release status will appear on GitHub and the Arnite portfolio. Current packages are previews, not stable installers.</p>
      <div class="shopx-launch-links">
        <a href="https://github.com/justarnavscs/ShopX-TRP/releases">Solo releases <span aria-hidden="true">↗</span></a>
        <a href="https://github.com/justarnavscs/ShopX-TRP-Team/releases">Team releases <span aria-hidden="true">↗</span></a>
        <a href="/#shopx-trp">Arnite portfolio <span aria-hidden="true">↗</span></a>
      </div>
      <a class="shopx-launch-preview" href="https://shopx-trp.vercel.app/">Explore the existing Solo web preview</a>
    </dialog>`
  const root = document.getElementById('root')
  const anchor = root || document.querySelector('main') || document.body.firstElementChild
  if (anchor) anchor.before(notice)
  else document.body.append(notice)
  const card = notice.querySelector('.shopx-launch-card')
  const dialog = notice.querySelector('dialog')
  const detail = notice.querySelector('.shopx-launch-detail')
  const dismiss = notice.querySelector('.shopx-launch-dismiss')
  if (!seen) { card.hidden = false; markSeen() }
  dismiss.addEventListener('click', () => { card.hidden = true; detail.focus() })
  detail.addEventListener('click', () => {
    if (Date.now() >= expiry) { notice.remove(); return }
    card.hidden = true
    markSeen()
    if (!dialog.open && typeof dialog.showModal === 'function') dialog.showModal()
    else if (!dialog.open) dialog.setAttribute('open', '')
  })
  notice.querySelector('.shopx-launch-close').addEventListener('click', () => dialog.close())
  dialog.addEventListener('close', () => detail.focus())
  const expire = () => {
    if (Date.now() >= expiry) { if (dialog.open) dialog.close(); notice.remove(); clearInterval(timer) }
  }
  const timer = setInterval(expire, 60_000)
  document.addEventListener('visibilitychange', expire)
})()
