# Rate Me release reconciliation

> Pre-production proof checklist: [Production preflight and recovery rehearsal](production-preflight.md). The preflight is read-only against live services; any live migration, deployment or merge of PR #1 requires a separate explicit approval.

## Release inputs

- Production checkout HEAD `2ecf882`, with staged, unstaged and untracked source inventoried separately.
- GitHub `main` at `16daf88` and reviewed `launch/readiness` at `5a86fc5`.
- Security/reconciliation PR #5 was merged into `launch/readiness` at `8f8c4679ac89684fa762c13e70353b9f862c2953`. PR #1 into `main` remains a draft and must not be merged or deployed without a separate authorization.

A private backup was restored to a separate directory and all 49 inventoried source files matched byte for byte. The private backup keeps staged and unstaged patches separately. Production environment files, ignored uploads, dependency trees and database data are outside the source backup and release tree. The untracked Landing backup stays private.

## Reconciliation

- Baseline already contained the dashboard split for products, branches, reviews, navigation and QR, the Landing implementation and the current route/view structure. Compare worker source and Git revisions without relying on unpublished commit ancestry.
- Carried forward venue-facing pending/expired subscription messages, the missing admin pending option and meaningful API errors in upload and product editing.
- Retained atomic payment/refund/renewal, reviewed trial default and RLS. Earlier production variants used different payment, trial and review rules. Keep the reviewed behavior and its SQL backstops.
- Kept static serving scoped to assets and preserved verified TLS and database readiness. Old production static-root serving, broad CORS and rollback of reviewed auth were excluded. Image cleanup now validates the storage origin, tenant and object name.
- The private comparison inventory is generated from normalized source bytes across the restored source copy and both Git revisions. It contains paths and classifications only.

## Production gate and rollback

1. Obtain an explicit go/no-go and review the exact Git tree against this reconciliation. Confirm the approved release artifact reflects the operator's remaining production-only changes. Inventory application settings separately through the authorized operator and verify HTTPS, the trusted proxy boundary, the configured canonical `APP_ORIGIN`, a strong server-only CSRF signing secret, and the authorized Storage bucket configuration.
2. Take a database backup and preserve the exact running application artifact and process configuration. Verify restoration into a disposable database. Recheck TLS and app-role grants on staging using the exact candidate. Prove Storage upload and old-image cleanup against a dedicated synthetic bucket before approving production.
3. **Migration sequence is mandatory for the cookie-session release:** audit the target schema and existing `public.rateme_schema_migrations` history with the migration owner; confirm the base Rate Me tables exist and all migration preconditions are satisfied. Provision the `rateme_runtime` group as unprivileged `NOLOGIN NOBYPASSRLS` before 002; use distinct deployment/migrator and server-only runtime credentials. During the separately approved maintenance window, apply only missing reviewed migrations **in order:** `001_launch_readiness.sql` → `002_runtime_rls.sql` → `003_server_sessions.sql` → `004_session_readiness.sql`. Do not copy Staging data, credentials or test roles to production. Do not switch to the new app if any migration or permission check fails.
4. **Readiness gate after migrations, before the application switch:** verify all four application migration version entries, relevant table and session RLS policies, effective runtime grants and `rateme_access.sessions` visibility under the real restricted app role. The `004` migration installs the non-authenticating `readiness` canary (digest of 64 zeroes); the current `/health` requires this canary. Without 004, `/health` must be expected to return **503**. Confirm a new app session can be created/read/revoked, that logout invalidates it, and that `/health` returns **200** only after the permissions/canary checks succeed. Prove the 200→503→200 negative permission/canary test in Staging, **never** by deliberately revoking privileges on a live production system. Then run real cookie/CSRF login, admin payment/renewal, public reviews and Storage ownership smoke tests with safe synthetic data. Existing clients must sign in again to obtain cookie sessions.
5. Switch the application only after approval. Watch login/CSRF status codes, renewal replays, public review submission and upload errors. Expired session rows can be removed by the authorized database owner on a scheduled maintenance cadence. Treat runtime DB credentials as server-only; arbitrary backend SQL can forge custom GUC context.
6. **Rollback condition:** if any 001–004 migration, session readiness, admin/restaurant login, payment integrity or authorization check fails, stop the cutover. Do not automatically roll back additive migrations or drop the sessions/readiness canary. If a cutover has already occurred, pause payment and review writes, capture the post-cutover ledger and review state, then switch back to the prior known-good compatible application artifact. Preserve the additive sessions table and financial ledger. Reconcile post-cutover operations before any database restore and before resuming writes. Rotate the staging or production credential if exposure is suspected through the respective environment owner.

## Release evidence after PR #5 integration

- CI must be green on the **new** `launch/readiness` commit (including documentation updates), not only on PR #5's previous head.
- Re-run hosted Staging acceptance on the exact release candidate: restricted runtime role, TLS (pooler client and PostgreSQL legs), session cookie attributes and expiry, CSRF denial, logout replay prevention, tenant isolation, XSS, registration, trial/renew/refund idempotency, image upload → public WebP URL → tenant-scoped delete, QR and `/health` readiness. Check for no leaked secrets and no leftover synthetic Storage objects.
- Do not interpret successful CI or Staging as production deployment authorization. Production DB backup **and a tested restore**, pre/post-change state reconciliation, proxy HTTPS and canonical `APP_ORIGIN`, server-only Storage secret, rollback owner, and an explicit go/no-go remain hard release gates.
