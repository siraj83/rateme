# Rate Me — production preflight and recovery rehearsal

> **Status: PREPARE ONLY / NO PRODUCTION CUTOVER.** This document is an evidence checklist, not authorization to merge PR #1, apply migrations to the live project, change runtime credentials, touch PM2, or deploy.
>
> Candidate branch: `launch/readiness` (verify the live branch SHA and CI at execution time). PR #5 was merged internally; PR #1 into `main` remains Draft.

## 1. Read-only production inventory (verified 2026-12-10)

The live Supabase project reported PostgreSQL 17, `ACTIVE_HEALTHY`, and **12 base public tables**. All 12 have RLS enabled, **but there are zero `public` RLS policies**. The `rateme_runtime` group and application runtime roles are absent. The database has **not** received the four release migrations: the migration ledger, payment-operation table, and server-session table are absent. No customer rows or passwords were exported during this inventory.

The live storage buckets are named `platform` (public), `rateme` (private), and `rateme-images` (public). This is metadata only; their stored objects were not downloaded or changed.

A read-only catalog/type preflight found the expected existing types for `platform_settings.trial_days`, `subscriptions.trial_ends_at`, `reviews.device_token`, `reviews.idempotency_key`, and key UUID relations. The existing `reviews_idempotency_key_unique` and `one_active_subscription_per_restaurant` indexes are present. Read-only aggregate checks detected **zero duplicate non-null review idempotency keys** and **zero duplicate active/trial subscriptions per restaurant**. This is promising, **not proof** that live migrations will run or that the current live app uses a safe role.

**Blocking unknown:** live Express may be connecting as a privileged owner / `BYPASSRLS` role, or using an older authentication model. Never point the new app at that privileged runtime connection. Determine the exact live DB login by inspecting secret-safe configuration metadata on the host (never print or commit credentials); inspect `pg_roles`, effective grants and the live deployment topology. Do not change the active role during preflight.

## 2. Collect production environment evidence safely

With Codex through authorized Remote-SSH, **read-only**:
- Identify live service/process, git HEAD, uncommitted/untracked code, release directories, server runtime versions and lockfile. Do not reset/clean the live working tree.
- Inspect Nginx HTTPS terminator, proxy loopback/trust boundary, `Host` and `X-Forwarded-Proto` behavior, HSTS plan, port/firewall topology, canonical `APP_ORIGIN`, `DATABASE_SSL`, TLS CA validation, CORS origins, `SUPABASE_URL`, and the intended `SUPABASE_BUCKET`. Report only **present / absent / compliant**, not values of secrets.
- Verify `JWT_SECRET` is strong and server-only (used by current CSRF HMAC); cookies are host-only, HttpOnly, Secure, SameSite; do not store access tokens in Web Storage. Verify production-only configuration before any switch.
- Confirm the application bucket mapping and owner-scoped image keys against the existing three buckets. Preserve existing customer images and metadata. Do not assume staging bucket names apply in production.
- Verify least-privilege app role can be provisioned separately from a migration owner, with server-only password rotation plan and transaction-local `rateme.*` context. **Do not** grant `BYPASSRLS` to runtime or expose the Storage service credential to browsers.

## 3. Mandatory backup and restore proof before deployment

**Do not create a backup by inserting live customer rows into Staging, GitHub, CI logs or shared test fixtures.**

1. Take a fresh, permissioned, **encrypted** PostgreSQL backup in private storage; record time, Postgres version, artifact sizes, cryptographic hashes and retention/owner. Use the current [Supabase backup/restore CLI guidance](https://supabase.com/docs/guides/platform/migrating-within-supabase/backup-restore). Discover the installed CLI syntax with `supabase --help` and `supabase db dump --help`; use secure secret injection, not a connection string printed in history or process logs. Ensure schema, roles and data are backed up as applicable.
2. Include **a separate inventory and private backup of actual Supabase Storage objects** plus integrity hashes for the live buckets. Postgres contains `storage.buckets` and `storage.objects` metadata, **not the file bytes**. See [Supabase Storage Download Objects](https://supabase.com/docs/guides/storage/management/download-objects). Preserve access controls and mapping, never copy live Storage objects into a public Staging bucket.
3. Back up the **exact running app source/artifact**, private environment configuration, lockfile, reverse-proxy configuration and PM2 process definition. Never commit, attach, or paste those secrets.
4. Restore into a **private disposable environment isolated from production and publicly accessible services** using approved tooling and an appropriate Postgres version/extensions. Check that table definitions, constraints, indexes, triggers, and representative aggregate record counts match the backup manifest. Verify restoration of a small approved Storage-object sample using checksums in a *private* test bucket/environment.
5. On the disposable copy, rehearse migration prerequisites and `001 → 002 → 003 → 004 → 005` with a dedicated migration owner and restricted runtime group. Validate owner-vs-app-role privileges, `/health` 200 and the session canary, cookie/CSRF authentication, review uniqueness, renew/refund idempotency, and tenant isolation. Time migrations/locks using **only** the disposable copy, and verify a reversible application cutover. Do not accidentally route any test to production.
6. Keep only **redacted evidence** in PR #1: artifact hashes/size, completion/restore status, timestamps, test counts, PASS/FAIL, documented exceptions. No raw backups, credentials, real customer records, image contents or identifying logs.

**Stop conditions:** failure to verify backup or restore, missing Storage-object bytes, incompatible preexisting schema/data, untrusted TLS/proxy, permission escalation, missing migration role or canary, failed behavioral acceptance, or ambiguous production-working-tree changes.

## 4. Post-reconciliation release gate (not executed here)

For a release that includes migration 005, use the [write freeze cutover procedure](write-freeze.md) to drain writes and verify financial reconciliation before reopening ingress.

- Reconfirm the exact `launch/readiness` SHA, GitHub Actions PASS, and hosted Staging app/Chromium/Storage acceptance on the **same application-code tree**. Documentation-only changes do not require duplicating every browser flow, but preserve the prior evidence and run targeted smoke checks.
- Use a maintenance window **only after explicit go/no-go**. Stop write ingress and legacy workers, then drain active write transactions; take a point-in-time backup and capture checkpoints. Provision non-bypass runtime credentials and migrator role; apply **only missing** reviewed migrations in order `001→002→003→004→005`, with group `rateme_runtime` provisioned before 002. All five versions must appear in `rateme_schema_migrations`. Migration 005 starts frozen. Verify that a non-owner, non-BYPASSRLS runtime role cannot change that state or approve/resume writes.
- A green `/health` does not establish that writes are open. Check real `rateme_access.sessions` restricted-role reads, readiness canary (non-authenticating), `/health` 200, authenticated admin/restaurant login and logout/CSRF, public reviews and payment lifecycle; verify Storage upload / owner-scoped delete without deleting customer objects.
- Keep public write ingress closed until the historical and current payment manifests have independent approval, resumption succeeds, and controlled probes verify a new review and a renewal plus exact retries. Deploy immutable tested code/config; monitor errors, payment references and review events. Expect legacy Bearer-token clients to reauthenticate for cookie sessions.
- **Forward recovery:** if resumption or application acceptance fails, keep write ingress closed and commit a freeze before stopping or replacing the candidate. Preserve all five migrations, review request keys and the current payment ledger. Restart only a tested compatible artifact against the current database, take a new reconciliation checkpoint, obtain new independent approval, and repeat the controlled write/retry probes. Never restore an older snapshot over newer operations.

## 5. Evidence / approvals

| Gate | Status (2026-12-10) | Proof required |
|---|---|---|
| PR #5 security reconciliation integrated | PASS | Merge commit `8f8c4679` |
| CI on integrated candidate | PASS for latest tested SHA | GitHub Actions run; recheck current SHA |
| Hosted Staging app/TLS/RLS/session/Storage | PASS reported | Preserve staged acceptance evidence; no raw secrets |
| Live schema preflight | READ-ONLY PASS with differences | Catalog overview and type/index checks |
| Exact live app/proxy/secret-safe config inventory | PENDING | Remote-SSH report, redacted |
| Encrypted live DB backup | PENDING | Verified hash, private location and manifest |
| Separate Storage-object backup | PENDING | Object counts, checksums, private recoverability |
| Restore rehearsal (DB + approved Storage sample) | PENDING | Restoration + integrity PASS |
| Migrations and app dry-run on isolated production copy | PENDING | PASS/FAIL with rollback rehearsal |
| PR #1 → main | **NOT AUTHORIZED** | Separate explicit approval |
| Production migration/PM2/deploy | **NOT AUTHORIZED** | Separate explicit go/no-go |

No production data, files, roles, bucket objects or service processes should be changed by this preflight review.