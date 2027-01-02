# Public repository: review and release checklist

This is a recommendation only: no repository/provider settings are changed.

At main `323bd05e`, the eleven checked GitHub Actions workflow definitions run
standard GitHub-hosted Ubuntu jobs, with contents read-only, pinned checkout and
setup-node, pull_request and limited main push events. No pull_request_target,
workflow_run, repository-secret reference, artifact uploads/downloads, or
self-hosted runners were identified. Two checkout steps retained the default
credential persistence; this draft explicitly disables it, matching the
remaining workflows. npm-ci/test commands execute contributor code, so keep
normal fork PRs isolated and unprivileged.

## GitHub

- Verify Settings > Actions > General requires approval for PR workflows from
  all outside collaborators; do not approve unexpected workflow changes.
- Keep read-only default token permissions; do not permit Actions to create or
  approve PRs unless a separately reviewed use case requires it. Never grant
  write tokens, environment credentials, private runner access or OIDC to
  untrusted fork code.
- Keep npm caches dependency-only and never cache or upload runtime secrets,
  backups, account records or provider state. Public action logs are public.
  Local provider integrations must generate disposable synthetic credentials,
  use isolated services, and avoid printing raw provider logs.
- The public applicable branch-rules endpoint returned an empty list. Legacy
  branch protection and repository Actions/approval settings were not
  independently verified: review those in repository Settings.
- Owner should decide whether to require pull requests, relevant passing checks,
  and disable force pushes/deletion for main. Confirm bypass and emergency
  rollback procedure before changing settings; do not lock the owner out.
  Protect workflow changes from unreviewed merge. No setting changes here.

## Vercel

- Verify Security > Git Fork Protection is enabled. The project metadata
  available in this review did not expose that setting. Do not authorize builds
  of unreviewed fork commits: they can execute arbitrary code and access build
  environment variables even when the deployed URL is protected.
- Protected preview URLs are separate from the build trust boundary. Keep
  production credentials production-only; preview should receive synthetic
  or least-privilege staging configuration, never real account data or
  production OAuth/database secrets. Review environment scope only, no secret
  values in logs, chat, source or CI. Do not expose deployment bypass tokens.
- Keep branches excluded from automatic Vercel deployment until reviewed.
  This review branch is excluded in its first commit. No build requested.

## Sources

- https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/enabling-features-for-your-repository/managing-github-actions-settings-for-a-repository
- https://docs.github.com/en/actions/reference/security/securely-using-pull_request_target
- https://docs.github.com/en/actions/reference/runners/github-hosted-runners
- https://vercel.com/docs/project-configuration/security-settings
- https://vercel.com/docs/git/vercel-for-github

Standard GitHub-hosted runners on public repositories are free under current
GitHub documentation. Larger runners or separate storage/products can have
charges; this review adds none. Current main push workflow records showed both
application and comment guard succeeded. Provider-native tests only run for
matching PR events; they were not demonstrated by those two push workflows.

## Reconciliation (27 December 2026)

Compared against main `dd9a34188931f4f450604b53a298d55f8b89dab1`.
The two target YAML files remain byte-identical to their reviewed base, aside
from the proposed two-line checkout settings. The new native avatar-capacity
workflow and modified native general-moderation workflow already explicitly
set `persist-credentials: false` (including the new hierarchy job). Preserve
all existing Vercel configuration; add only this draft branch exclusion.
Current-main application and comment-guard push runs 51965679001 and
51965679038 succeeded. This does not establish passing CI on the reconciled draft.
