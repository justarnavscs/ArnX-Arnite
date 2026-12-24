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

## Dormant request workflow

This draft adds an in-page creator-only network panel and an HTTP handler with a provider and durable ledger adapter boundary. The production handler currently always returns 503; it is not a live IP ban feature. It cannot be enabled by setting a general environment variable. Mock provider tests exercise the complete request/confirmation/readback contract, but do not establish provider capabilities.

Vercel documents permission-level OAuth resource access as [private beta](https://vercel.com/docs/sign-in-with-vercel/scopes-and-permissions). The least-privilege permission is the project Firewall permission only; no team-wide permission or broad personal access token should be added to Arnite. Current [firewall REST API guidance](https://vercel.com/docs/vercel-firewall/firewall-api) documents single-operation PATCH, but no documented atomic expected-version condition on project PATCH. A read-before-write is not atomic. Do not implement the conditionalPatch interface by checking the version and then sending an unconditional PATCH. The official CLI stages IP rules and publishes them separately; user review and publish remain required for a live firewall change.

Before enabling:
- Establish a dedicated least-privilege credential or equivalent independently isolated provider control with exact project and host. Confirm project-level permission in the actual account, with secure server-side token storage; never expose the token in browser or source.
- Prove an atomic expected-version and target rule condition, including edits from Vercel dashboard; if unavailable, restrict in-site operation to staging a reviewed request, with final publish in the independent hosting dashboard or supported provider-mediated authorization.
- Implement database adapter with private durable transactional rate limits even for creator: list 10/minute, change 1/minute and 5/hour; unique receipts scoped to creator/current auth.sessions row; only service-only functions; creator cannot mutate ledger or mark own evidence.
- Pin actual creator in database, check verified auth user/session row and current policy, require fresh server-recorded TOTP per sensitive operation. No user metadata, browser flag, or unsigned JWT claim is authorization.
- Obtain trusted ingress network identity from documented platform metadata; protect exact creator and separately verified recovery network IPs, including mapped IPv6. Missing independent recovery must reject. Avoid shared network bans where possible.
- Record server-side observed traffic and a review of the exact rule/version/IP tied to the live session; an arbitrary client boolean cannot satisfy the evidence requirement. Define retention and access to IP audit information before production.
- Persist global mutation lease before outbound operation and preserve unresolved lease across process restart. Timeout or any uncertain readback must not automatically retry, release lease, or claim success. Reconcile independently.
- Verify real provider in isolated preview/test project, require creator confirmation and independent recovery rehearsal before rollout; no real production IP mutation for a test.
