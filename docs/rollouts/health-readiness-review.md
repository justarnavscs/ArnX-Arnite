# Review-only health and rendering fallback

No deployment, network calls, secrets, telemetry service, or database mutation.

- Integrate the client boundary once around App in src/main.jsx and provide React
  19 root callbacks for caught, uncaught and recoverable render errors. Only a
  fixed diagnostic message is emitted. This handles descendant render failures,
  not SSR, asynchronous callbacks, events, network failures, or errors before
  React initializes. No retry loop; fallback offers a same-origin home link.
- Operator runs node scripts/check-service-health-cli.mjs to obtain aggregate
  route reachability and configuration readiness. It probes only existing public
  URLs (no new function); never schedules, sends credentials or logs responses.
  A 200 HTML response is reachability, not authenticated or DB dependency proof.
  Optional features disabled produce attention, not false outage. Add separate
  isolated authenticated synthetic checks when safe. No periodic polling added.
- Run synthetic tests only: node --test tests/server/service-health.test.mjs.
  Also run node --test tests/server/render-failure.test.mjs (state/fallback/redacted diagnostic). Before merge, add client browser test of render failure including hydration,
  the fallback, and no error text/stack/private URL in logs.
