# ArnX inference guard

One shared, standalone security service for the AI environment handling ArnX, ShopX and Fetchbox. It is intentionally outside the web bundle. Installing the portfolio, checking out this branch or visiting the site does not enable enforcement. The service has no access to customer databases and makes no outbound requests.

The guard checks for private random markers in signed Claude Enterprise inference hook frames. It checks JSON strings and keys, including escaped text, tool results and file names. When the service receives a base64 file frame it also checks the decoded bytes. It returns an opaque reference and a generic denial on a match. Stderr records the time, event and reference only. Forward those events to your existing monitoring system if you want notifications. Configure proxies and host telemetry to omit request bodies and credentials.

## Run the tests

Use Node.js 24 on Linux. No packages or account credentials are needed. From this directory run:

    node --test guard.test.mjs

Tests use disposable synthetic keys, temporary private directories and loopback HTTP. No live credentials or markers are checked in.

## Place markers

Use a trusted administrator account on a host you control. Create two new, unrelated private directories outside every checkout and public web root. Put the second directory just beyond the boundary that agents must not cross. Do not point the tool at any directory needed for normal operations. Existing registry files are never overwritten.

    umask 077
    mkdir -m 700 "$HOME/arnx-policy" "$HOME/arnx-restricted"
    node cli.mjs init "$HOME/arnx-policy/registry" "$HOME/arnx-restricted"

This writes three independent 128-bit markers, each in a filename and in its file contents. Keep the registry accessible only to the policy service or trusted administrator. Keep marker files out of the sandbox and shared project directories. A marker is an inert tripwire, never a usable credential. For separate environments use independent keys and registries. If initialization fails partway, inventory the newly created files privately before retrying with new paths.

## Local integration

A trusted agent runner can check a final JSON request or tool-result object immediately before forwarding it. Run this command from the guard directory:

    node cli.mjs check "$HOME/arnx-policy/registry" < request.json

Only exit code 0 means forward. Code 2 means policy denial. Any other exit or timeout means stop on error. Pipe the exact final request through stdin without saving prompts on disk in normal operation. The runner must control the check and prevent direct access to the model. The CLI alone does not intercept any API traffic.

## Claude Enterprise deployment

1. Provision a separate Linux host with a public IPv4 address, HTTPS hostname and Node 24 at /usr/bin/node. Create a dedicated system user and group named arnx-guard. Install the three .mjs runtime files in /opt/arnx-guard as root-owned read-only code. Copy the registry securely to /etc/arnx-guard/registry, mode 0600, owned by arnx-guard. Set the parent directory to root:arnx-guard mode 0750. Keep the decoy files at the restricted boundary.
2. Use the sample Caddyfile on a direct public edge with ARNX_HOOK_HOST set to your dedicated hostname. Confirm the current Anthropic egress ranges against the linked documentation before deployment. Do not put a second proxy in front of this remote_ip rule. Expose HTTPS on 443, keep 8000 on loopback and disable body logging. Preserve raw, uncompressed POST bodies up to 64 MiB with no redirects.
3. As an authorized Claude Enterprise owner, configure the final endpoint https://YOUR-HOST/inference in Organization settings under Inference hooks. Keep enforcement off for setup. Store the generated signing secret in the host's secret manager or root-only /etc/arnx-guard/signing.env as HONEYTOKENS_SECRET followed by an equals sign and the issued value. Do not put it in chat, Git, Vite variables or command arguments.
4. Install arnx-guard.service under /etc/systemd/system, then run systemctl daemon-reload and systemctl enable --now arnx-guard. The handler listens only on 127.0.0.1:8000. Use Test connection. Expect allow. Validate a disposable marker in a controlled test workspace, verify the deny event and rotate the test marker before use. Check the organization's data handling policy before routing any real transcripts.
5. Enable verdict enforcement for the intended scope and choose Block the request on failures if required by your policy. Enable tool-call validation and file checks separately if desired. Monitor service availability, circuit-breaker status and denial events. Test an outage before a broad rollout. A non-200 is a delivery failure, never a policy verdict. An organization that allows failures can let an unchecked request through.
6. For signing-key rollover, configure the new and previous values separated by a space inside a quoted environment value, restart the server, then remove the previous key after in-flight deliveries settle and restart. For marker rollover, generate a replacement set in a new protected directory, temporarily combine the two registries using private files with correct ownership, restart, remove retired decoys, then replace the registry with only the new set and restart. Never reuse markers across tenants.

The listener admits two simultaneous body reads and verifies raw-body HMAC-SHA256 signatures with a five-minute clock tolerance. Keep system time synchronized. A valid retry can produce another denial event. Signed malformed JSON, malformed file encodings and JSON trees over 500,000 entries are denied. Unknown event types are screened using the same text rules. Keep one instance per organization. Benchmark with representative traffic before expanding the rollout.

## Scope

The guard only sees data actually routed through it. It does not watch filesystem reads, decrypt archives, identify visitors, stop independent AI systems or prevent public source inspection. An omitted marker cannot trigger it. Standard access controls, isolation and least privilege remain necessary. There is no automated third-party alert delivery or client-side tracking.

- [Anthropic research](https://www.anthropic.com/research/honeytokens)
- [Integration contract](https://platform.claude.com/docs/en/manage-claude/inference-hooks-endpoint)
- [Reference deployment notes](https://github.com/anthropics/honeytokens)
