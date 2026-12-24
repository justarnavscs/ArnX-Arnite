# Owner traffic snapshot (private, disabled by default)

No new visitor request, collector, credential or third-party transfer. The existing native Vercel Web Analytics collection is unchanged. The dashboard supplies aggregate counts for explicitly opted-in public-reading pages, not all traffic. Provider plan is free Hobby (50,000 shared events/month and one-month reporting window). Do not use a Vercel project-wide write token or undocumented endpoints.

## Release boundaries

- The additive SQL proposal creates one private RLS-enabled row, disabled by default. No old functions/policies/roles change. No anonymous or client writes, service-role grant, public collector, row-level visitor data, identifiers or logs.
- The read RPC uses the installed pinned-original-Owner check, current account policy, signed live AAL2 provider session and verified TOTP. Authenticated non-owner roles including Co-owner are denied. The public wrapper is security invoker, authenticated execute only.
- Activate only after isolated tests, exact deployed source, reviewed SQL and explicit release approval. Keep both database enabled flag and production-only VITE_ARNITE_OWNER_TRAFFIC_SNAPSHOT_ENABLED off until review. Signed-in original-Owner test and provider-sync workflow must be checked. No secret env vars required.
- A separately authorized operator may enable only the singleton flag. Store a snapshot only through the restricted private record function; it rejects out-of-bounds, stale or future data and refuses disabled/older updates.

## Verified periodic aggregate sync

Authorized official browser page: https://vercel.com/justarnavscs-projects/arnite/analytics. No search for raw records, event logs, user/device/referrer/region details, hidden/internal endpoints, or credentials.

1. Check signed-in project scope and visible official Analytics dashboard. Select **Production** (not All Environments/Preview) and **Last 7 Days** using the actual filter controls. Wait for both selected controls and aggregate header buttons to settle.
2. Read only the exact visible **Visitors** and **Page Views** header totals. Accept exact nonnegative integer labels with standard thousands separators only. Never infer zero from missing, loading, blank, error, or rounded (e.g. 1.2K) display. Ensure visitors <= page views and each <= 1,000,000,000. Record the UTC moment of this successful verified observation.
3. Write only fixed aggregate counts and verified observation timestamp through the private operator function, e.g. parameterized `select arnite_private.record_traffic_analytics_snapshot($1,$2,$3)`. This is **one latest aggregate row**, not a dated event log. No query strings, URLs, free-form labels or account details are stored. Confirm routine returned true and verify stored aggregate-only row.
4. If signed-in scope/filter/values cannot be verified, write nothing. The previous snapshot remains; the Admin panel displays exact Last verified and warns if older than 30 hours. No fabricated zeros or counts. If access or explicit user permission is revoked, stop the sync.

Suggested cadence: once daily, or hourly if expressly needed and authorized. No new paid service or automation credential. This is a periodic verified snapshot, not a live stream. The separate official dashboard remains the source of truth. Owner's app session is protected independently of Vercel's browser session.
