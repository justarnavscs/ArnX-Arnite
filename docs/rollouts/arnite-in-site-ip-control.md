# Inside Arnite: external network security (private, not wired)

The owner requested a first-party control inside Arnite Admin, not a redirect to Vercel. This is separate from individual account suspensions and bans. Vercel enforces actual blocks at its network edge; the site should not add a database or function lookup to public requests.

## Intended workflow
- External security → IP address → Observe. List the exact host and IP; initial rule logs, never denies.
- Review observed traffic, show current status and explicit warning about shared networks, require a fresh authenticator proof, then Confirm block. Owner can Unblock with confirmation.
- Show a verified provider result, not optimistic success. If it times out or changes concurrently, reload and reconcile before retrying. Never publish unrelated staged drafts.
- Scope to the canonical host www.arnite.me and individual IPv4/IPv6 addresses, not arbitrary CIDRs, wildcard hosts, DDoS bypasses, or general firewall changes. A separate platform-controlled recovery route must remain available if Arnite access is lost.

## Integration gates
1. Confirm access to Vercel's project Firewall API. Prefer the resource-specific Firewall read/write permission in Sign in with Vercel; its API resource permissions are currently private beta. Do not use a full-account or team access token. A personal project-scoped token still covers many project resources, not just firewall; if no firewall-only permission is available, isolate the credential/adapter and review residual deployment/secret risk with the owner before proceeding. Never send a provider token in browser JS or chat. No token is provisioned here.
2. Expose an owner-only same-origin server endpoint only after the immutable creator role, signed live session, fresh TOTP, recovery and authorization tests on the combined authorization branch are verified. Enforce the server's canonical project identifier and trusted ingress IP; never read an IP from an untrusted client-supplied header. Add a durable limit, one-use server-bound action receipt, private redacted audit log, and bounded provider request. Refuse if the current owner IP or protected network inventory cannot be validated. The pure planner in server/network-ip-plan.mjs is not an authorization mechanism or a route.
3. Read active project config from GET /v1/security/firewall/config/active, apply only one constrained PATCH /v1/security/firewall/config, and reread/verify the exact IP rule/version. Do not PUT the full config or modify rules outside this feature. The preflight version check alone is not atomic; serialize application actions, explicitly account for concurrent external changes and provider timeouts, and require a fresh confirmed review. Keep other existing policies and Resend/DNS intact.
4. Rehearse on a separate isolated Vercel project with synthetic/documentation addresses; demonstrate log → explicit owner confirmation → denial → remove; validate creator recovery, isolation, stale-token denial, self-block prevention, mismatched versions, and no alteration of unrelated rules. No production IP or DNS changes in this draft. Do not deploy an inactive control that suggests a network block already works.

Provider references:
- https://vercel.com/docs/vercel-firewall/vercel-waf/ip-blocking
- https://vercel.com/docs/vercel-firewall/vercel-waf/examples
- https://vercel.com/docs/rest-api/security/update-firewall-configuration
- https://vercel.com/docs/sign-in-with-vercel/scopes-and-permissions
- https://vercel.com/docs/accounts/access-tokens
