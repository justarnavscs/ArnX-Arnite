# Arnite encrypted recovery: operator preview

This is an **application-schema logical export**, not high availability, a full Supabase backup, or an installed scheduled job. It can help restore Arnite data after an incident. It does not make sign-in stay up during a Supabase outage. Nothing is deployed, linked, exported, scheduled, or switched to another account by adding these files.

Supabase [does not automatically back up Free projects](https://supabase.com/kb/faqs/platform/free-plan-backups) and recommends regular [off-site logical backups](https://supabase.com/docs/guides/platform/backups). The [migration guide](https://supabase.com/docs/guides/platform/migrating-within-supabase/backup-restore) covers additional requirements for a complete move. Confirm the project and provider availability before an incident, not after.

## Prove the operator flow with synthetic data

Use a trusted machine on which Python 3.10+, [age 1.3.2 or newer supported release](https://github.com/FiloSottile/age/releases) including age-inspect, and matching PostgreSQL client/server binaries are on PATH. Run as a non-root user:

```
bash scripts/recovery/synthetic-drill.sh
```

The drill starts its own temporary local PostgreSQL server on a private Unix socket with TCP disabled. It writes only synthetic records, generates ephemeral test identities, encrypts an application-schema archive, checks no-clobber/wrong-key/corruption behavior, and restores into a second disposable database. The final check compares sample rows and makes sure the fixture's Auth object stayed out and RLS still denies a low-privilege reader. The drill does not reuse the operator's libpq environment or contact Supabase. Use an encrypted local temp volume and close the drill before reporting a full result. These checks do not exercise hosted Supabase Auth, OAuth, R2, or the actual production schema.

## Before the first real backup

1. **Confirm the scope with the owner.** The utility exports the \`public\`, \`arnite_private\`, and \`arnite_newsletter\` schemas, including their rows and database grants. These schemas can hold personal information and private security state. Do not treat them as public, and do not run it in CI, upload it to a repository, give it to a third party, or copy a production archive into this chat. Inventory the schemas and related objects before using it.
2. Choose a trusted, encrypted operator computer; an access-controlled private destination separate from the database provider; a documented expiry/deletion policy; and a named recovery operator. Generate an owner-managed **hybrid X25519 + ML-KEM-768 age key pair** using `age-keygen -pq` on that machine. Store the private recovery key separately from both the destination and automated runner. Keep a protected second copy, offline access instructions, and a recipient-rotation plan. An export runner only needs the public age recipient, not the private identity. Write access to the backup destination remains privileged: recipient encryption alone does **not** prove who produced an archive. Record a checksum in a separate trusted log and require trusted provenance before restoring.
3. Create an owner-only [libpq service file](https://www.postgresql.org/docs/current/libpq-pgservice.html) and PostgreSQL password file outside the checkout. Use the exact verified host/project and database role, no password in the service stanza or command line, and \`sslmode=verify-full\` with the correct CA bundle. Check the documented direct or session-pooler connection from the trusted host; do not use a transaction pooler. Keep the export role limited to the agreed scope where the provider supports it. It must be able to complete a consistent export; a permission failure should stop the backup rather than silently omitting rows. Match the client's PostgreSQL major version to the server (or use a compatible newer client).
4. Create one archive on the trusted host and verify that it decrypts before copying the encrypted file to the approved destination. Confirm off-site retention and read it back to compare the separately recorded checksum. Alert on stale/missing backups. A provisional target is a daily logical export with up to a day of data loss, not point-in-time recovery; agree the actual cadence, retention and exposure rules before scheduling. Do not copy any real records on the basis of this document alone.

```sh
python3 scripts/recovery/arnite-backup.py backup \
  --service arnite-approved-export --service-file /secure/pg-service.conf \
  --pass-file /secure/pgpass --recipient '<owner-public-age1pq1-recipient>' \
  --output /secure/arnite-YYYY-MM-DD.dump.age

python3 scripts/recovery/arnite-backup.py verify \
  --identity-file /separate/secure/arnite.agekey \
  --archive /secure/arnite-YYYY-MM-DD.dump.age \
  --scratch /encrypted-local/recovery --encrypted-scratch
```

The output is streamed directly through age; a failed export, encryption, or post-quantum inspection does not publish an archive. New exports accept only one native `age1pq1` hybrid recipient; classical-only recipients and plugins are not accepted. Verification requires the age-inspect post-quantum indicator by default. For existing trusted classical archives only, explicitly add `--allow-legacy-recovery` to the verify command, retaining the original owner-held recovery identity. This does not upgrade previously captured ciphertext; after a successful controlled restore, create a new hybrid archive. Never delete the legacy keys or originals before independently proving recovery. Use the official current patched age tool, and verify distribution provenance. Use a local filesystem supporting atomic hard links. Verification fully authenticates the ciphertext with age, opens the archive with `pg_restore --list`, and **does not write to any database**. It temporarily decrypts into owner-only files on the supplied encrypted volume. The flag is an operator assertion, not an encryption detector. After a hard shutdown, review the encrypted scratch location and remove any abandoned verify directories as the recovery operator; do not assume secure overwriting on SSDs.

## Rehearse a real recovery in a separate, isolated environment

- Prepare a new target with matching or compatible Postgres/Supabase versions and required extensions, roles, schemas, and grants before applying data. Do not point an app or join a real account to it; block outbound email, OAuth callbacks, push, jobs, and public access. After verifying archive origin and its whole ciphertext, apply it only to the explicitly reviewed disposable target, using `pg_restore --single-transaction --exit-on-error` where compatible. Do not add `--clean` or `--create` against a live project. Review SQL/ACLs and restore ordering, revoke unintended default target grants, rerun migrations/tests as appropriate, and verify counts, RLS, owner recovery and a few real end-to-end flows safely.
- **Auth is a separate recovery decision.** The utility excludes `auth`, `storage`, `vault`, managed extensions and cluster-wide role definitions/passwords. Some Arnite rows reference `auth.users`; the app archive alone cannot restore those records into an empty hosted Auth. Test a sanctioned Auth recovery or identity-rebinding path in the isolated target before making continuity claims. Reconfigure OAuth/secrets separately through their trusted owners. Do not promise users can sign in after restoring only this archive.
- **Object bytes are separate.** Supabase Storage covers and any future R2 avatars are not inside the archive. Recover them using separately approved object manifests and backup/restore paths. Never republish already-deleted private avatars or expired object identifiers. Verify exact content types and bytes before re-enabling traffic.
- **Reconcile time-sensitive state before traffic.** A snapshot predating a deletion, suspension, role change, newsletter unsubscribe, or push opt-out can roll back that state. Preserve required revocations/deletion and opt-out records under the agreed minimization policy; validate and replay them, do not resurrect sessions, and keep sends stopped until verified. Keep the old production alias unchanged until a separate authorized cutover.

### Restore preflight: public schema collision

The archive explicitly includes a CREATE SCHEMA public entry. PostgreSQL's database templates can already define public, so a blind restore into a new database can fail. The disposable fixture removes only its empty template-created public schema with RESTRICT before restoring. For a hosted or pre-initialized recovery target, inspect the archive table of contents and map or exclude conflicting schema entries as part of a reviewed recovery plan; never drop public, use --clean blindly, or restore over production.
