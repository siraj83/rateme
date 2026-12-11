# RateMe — Codex working instructions

Before any task, read `docs/project-continuity.md`, `docs/production-preflight.md` and `docs/launch-reconciliation.md`. This repository has a multi-stage release: PR #1 into main remains Draft and production deployment is NOT authorized.

- Inspect branch, full HEAD SHA, `git status`, staged/unstaged/untracked changes and relevant PRs first. The production server checkout has had unpublished changes; never overwrite them. Use an isolated clean worktree for changes.
- Never run `git reset --hard`, `git clean -fd`, force push, automatic merge, production migrations, PM2 restart, proxy/credential changes, or production writes without a separate explicit authorization.
- Never disclose secrets, customer data, full env values, backups, raw object files or private server logs. The GitHub repository is public.
- Maintain HttpOnly/Secure cookie sessions with CSRF/Origin checks, tenant isolation and restricted database runtime; do not regress to browser localStorage auth or privileged runtime database roles.
- PR #7 adds HTTPS-origin/loopback startup checks; #9 patches npm dependencies; #11 adds frozen-by-default write freeze (migration 005); #12 adds independent payment-evidence approval and PgBouncer tests. **All are stacked Draft PRs, not merged or deployed as of 2026-12-11.** PR #12 runbooks now describe 001–005; review exact candidate tree before use. Hosted Supabase acceptance passed for the exact PR #12 candidate; see the latest hosted acceptance entry in project continuity.
- **Production NO-GO:** issue #6 has backup/restore rehearsal proof, but live DB role/TLS, bind/origin, off-host custody, write gating and reconciliation remain unresolved. Local Codex tests proved **candidate forward recovery on the migrated test DB** while legacy `main@16daf888` review writes failed; that test is **not** proof of compatibility with actual production checkout `2ecf882` plus unpublished changes. Do not roll back to legacy binary after migration or reopen writes before exhaustive payment-reference reconciliation and an actual fail-closed deployment gate. Non-root Snap Chromium Sandbox succeeded. PR #13 limits invoice rendering and passed its four standard GitHub-hosted benchmark jobs (including CPU/memory-constrained jobs). Treat host sizing and the one-enabled-worker routing as production checks. Never disable Sandbox.
- Run appropriate tests and record actual commands/results, full commit IDs, branch, new/modified paths, blocked items, and next safe action. Use redacted GitHub issues/PRs or `docs/project-continuity.md` for session handoff. Do not imply that VS Code chat transcript is synchronized with ChatGPT web.
- If present code or evidence conflicts with the continuity note, investigate and update the note with sourced corrections; do not silently assume the note is current.


### Synthetic Staging authorization

The owner designated the existing project **Rate Me Staging** (`iuevrjambjlamvekryzd`) as entirely synthetic. Within that project the standing authorization covers scoped fixture creation, edits and cleanup, documented fixture corrections, approved migrations, dedicated test roles and simulated payment/security/performance tests. Use recoverable checkpoints, validate target identity, keep RLS/TLS/Write Freeze enabled, and scope fault injection away from shared connections and state. Run destructive database fixtures only on a disposable local database.

A separately authenticated synthetic reviewer may simulate approval in Staging. Label it explicitly as simulated and keep the operator login distinct. Production financial evidence still requires independent human review. This authorization covers no production changes, paid or additional projects, or PR merges.


### Owner classification of precommercial fixtures

The owner confirmed that all currently stored Production and Staging data is synthetic and contains no real customer or financial operations. Treat the classification as applying to the current fixtures only. Production remains read-only until a separately authorized cutover; do not delete fixtures or alter the live service in advance. In an isolated rehearsal, a separate PostgreSQL reviewer login can simulate approval for these fixtures. Never treat that test approval as real finance evidence. Retain the independent human review and evidence procedure for future real payments. Do not weaken RLS, TLS, Write Freeze or the reconciliation functions.

### Owner-approved VPS operating envelope

Continue Clean Launch preparation with the existing VPS (2 logical cores, 1.92 GiB RAM, 4 GiB swap). A server upgrade is not a prerequisite. This owner decision is separate from capacity evidence. Keep one invoice-enabled process on the host, one active renderer, four waiting requests, 24 s queue wait and 12 s execution. Keep Chromium Sandbox enabled and use the resource-pressure guard to reject invoices temporarily while general API traffic remains available. Collect evidence during the authorized cutover. Avoid heavy jobs and backup overlap with invoice rendering. No live configuration, migration, cleanup, deployment or merge is authorized by this decision.
