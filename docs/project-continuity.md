# RateMe — project continuity / مراجعة منصة RateMe — الجزء الثاني

**Last evidence review:** 2026-12-11 (Africa/Tripoli). **Purpose:** carry forward decisions and verified status across ChatGPT / Codex sessions. This is a documentation-only handoff, **not production approval**. Update this file when evidence changes, with exact commit/PR/run IDs. Do not confuse reports from earlier chat sessions with currently verified GitHub state.

## Sources and precedence
1. **Current production evidence (read-only, authorized),** when available, determines what is actually live. Its unpublished staged/unstaged/untracked changes may differ from GitHub.
2. **GitHub PRs, source, CI runs and reviewed documentation** determine what is committed/tested, **not** what is live.
3. Previous ChatGPT conversation **"مراجعة منصة RateMe"** (reached maximum length) supplies history and accepted decisions. Current successor conversation: **"مراجعة منصة RateMe — الجزء الثاني"**. Full transcript was **not** automatically copied or audited line-by-line; avoid suggesting it was.
4. Always distinguish **VERIFIED / REPORTED / PENDING / BLOCKED** and cite the relevant SHA, issue or test.

## Project and development environment
- Repository: https://github.com/siraj83/rateme (default branch `main`); as checked 2026-12-11, GitHub reports repository visibility **public**. Do not commit customer data, passwords, secrets, raw backups or private configurations.
- Current implementation: JavaScript / Node.js + Express, Supabase PostgreSQL and Supabase Storage; Arabic RTL restaurant dashboard, public reviews, administrative functions, products/branches/QR, subscriptions and payments. Verify features against release candidate; do not infer production deployment.
- Development workflow: VS Code, Codex, Remote-SSH to Ubuntu server; work with **isolated clean worktrees** for release/security work. Production checkout `~/apps/rateme` has historically contained unpublished changes; NEVER assume a clean checkout or overwrite it.
- Earlier notes included migration from GoHighLevel to own Supabase DB, phone-based restaurant login, and interest in Capacitor for Android/iOS. Current launch/security code supersedes older JWT/localStorage or backend notes; mobile packaging is not a release authorization.

## Approved architectural/security choices
- Use **HttpOnly Secure host-only cookies** for restaurant/admin sessions rather than Web Storage Bearer JWT, with separate role boundaries, revocation/logout, SameSite and server-side CSRF and Origin verification. See issue #3 and the integrated PR #5; never regress to `localStorage` token handling.
- Remove unsafe HTML/event sinks, validate URLs and use safe DOM APIs; see issue #2 and integrated PR #5.
- Tenant isolation and least-privilege restricted DB runtime; the migration owner and runtime credentials must be separate. Never run the app with owner or BYPASSRLS credentials.
- Production Express must bind to loopback behind properly verified HTTPS reverse proxy; canonical HTTPS `APP_ORIGIN` mandatory. See PR #7.
- Production backups (DB **and actual Storage objects**), an isolated restore rehearsal, HTTPS/TLS / Nginx / proxy review, tests and explicit go/no-go precede any cutover.

## GitHub state verified on 2026-12-11
| Ref | State | Evidence |
| --- | --- | --- |
| `main` | `16daf8886ad778dd9eb3b231af937faadf994e60` | default branch; **not** approved to receive release PR #1 automatically |
| `launch/readiness` | `f9a78e0a1fd98e9b8585edfb8f0e812d81a851bc` | candidate from merged security reconciliation |
| PR #1 `launch/readiness → main` | **OPEN / DRAFT** | release implementation; merge/deploy NOT authorized |
| PR #5 `launch/security-reconciliation → launch/readiness` | **MERGED 2026-12-10** | preserved production-only features and hardened sessions/rendering |
| PR #7 `launch/preprod-hardening → launch/readiness` | **OPEN / DRAFT** at `dff45a77759114d4d6d0e47d10400412297df5c8` | loopback/HTTPS origin startup hardening; 15/15 CI tests reported in issue #8 |
| PR #9 `launch/dependency-audit → launch/preprod-hardening` | **OPEN / DRAFT** at `cb21c3b479c537ca2b24d7107d895911f10e5209` | npm advisory patches; Node 20.20.2/22.24.0 each 16 tests reported, staging smoke reported |
| PR #11 `launch/write-freeze → launch/dependency-audit` | **OPEN / DRAFT** at `769e2727c3850de9d319620ffa297e92bcb38e10` | migration 005, shared PostgreSQL freeze gate, guarded financial/review writes and reconciliation |
| Issue #6 | **OPEN / BLOCKER** | verified backup, isolated restore, operator/server/TLS role preflight; no production change |
| Issue #8 | **OPEN** | 17 old npm advisories (1 critical/15 high/1 moderate) initially recorded at PR #7 head; PR #9 reports zero in both audit scans **on its branch** — pending review/merge and production proof |

**Chromium sandbox update — Codex report received 2026-12-11:** a standalone Chromium binary failed with `No usable sandbox` for the non-root `rateme` account, with `unshare EPERM` / AppArmor `unprivileged_userns` restrictions. The same account reportedly succeeded with **`/snap/bin/chromium` 158.0.8127.88** at `chromiumSandbox: true`: `chrome://sandbox` showed PID, network and Seccomp-BPF enabled; a synthetic Arabic/Tajawal PDF and an authorized test invoice worked on an isolated PostgreSQL clone. Tests reportedly achieved **16 PASS, 0 FAIL, 0 SKIP** with Sandbox on each of Node 20.20.2 and 22.24.0. **This is operator-reported local evidence** (not a committed artifact or production deployment test); GitHub CI success at [run 48737835327](https://github.com/siraj83/rateme/actions/runs/48737835327) was independently checked. The effective production `CHROME_BIN` remains unset, and production's actual non-root configured runtime has not been validated after an approved cutover. **PRODUCTION NO-GO remains**. Never bypass sandbox protection.

Important: PR #9 is stacked on PR #7, itself stacked on readiness. A passing staged test is not proof that `main` or the production server has those patches.

## Production readiness and known differences
Read first: [Production preflight](production-preflight.md) and [Launch reconciliation](launch-reconciliation.md).
- Read-only inventory on 2026-12-10: PostgreSQL 17 ACTIVE_HEALTHY, **12** public base tables with RLS enabled and **zero** public RLS policies; runtime roles and migration ledger not yet present. Old production credentials must not be reused blindly with the new app.
- Live production DB has NOT been proved migrated to release schema; release migrations `001_launch_readiness.sql → 002_runtime_rls.sql → 003_server_sessions.sql → 004_session_readiness.sql` are only to be rehearsed on **private disposable clone** until separate approval. Readiness requires version ledger, restricted session visibility and `/health` canary.
- Production buckets identified by read-only metadata: `platform` (public), `rateme` (private), `rateme-images` (public); don't copy real objects to staging.
- **Verified GitHub evidence, Issue #6 comment 7595395416 (2026-12-10):** read-only live checkout inventory identified PM2 Node 20 legacy checkout `2ecf882` (23 staged, 23 unstaged and 2 untracked paths), wildcard bind `*:3000`, absent canonical `APP_ORIGIN`, absent HSTS in observed response, owner/BYPASSRLS production DB login, disabled strict DB certificate verification and unverified backend TLS on the pooler path. Wildcard bind does **not** prove external port reachability, which remains untested. No live changes were made.
- **Verified GitHub evidence, same comment:** six encrypted private backup archives and checksums were verified, including PostgreSQL logical DB/roles/schema and **actual Storage object bytes** (21 objects from three buckets). PostgreSQL 17 private tmpfs restore and sampled private Storage restoration passed; migrations 001–004 passed on disposable clone with restricted non-owner, NOBYPASSRLS runtime after explicit `public` schema USAGE bootstrap. These are **rehearsal proofs**, not a current point-in-time cutover backup or confirmation of off-host key custody.
- **BLOCKED:** the old release's review INSERT shape fails after migration 001. Do not reopen review/payment writes after rollback to old binary until a **tested compatibility/forward-fix plan** preserving post-cutover reviews and payments is proven; do not blindly restore DB or remove additive migrations.
- **Codex-reported additional read-only checks 2026-12-11:** real Nginx → `127.0.0.1:3000` returned HTTP 200; TLS 1.2/1.3 passed and 1.0/1.1 refused; live Express still binds `*:3000`, and `APP_ORIGIN` and `CHROME_BIN` were absent. Chromium concurrent resource/load testing is pending. Independent GitHub evidence of these new host checks was not posted at the time of this note.
- Pending production gates: approved runtime/migrator roles and verified DB TLS on both hops; safe `APP_BIND_HOST`/HTTPS `APP_ORIGIN`/`CHROME_BIN` config behind checked Nginx, external :3000 reachability and HSTS policy; backup/key off-host custody, a fresh cutover checkpoint, proven review/payment-compatible rollback and explicit authorized release decision.
- The project has passed synthetic staging checks according to PR evidence, **not** a production launch.

## Isolated rollback & invoice load rehearsal — Codex-reported 2026-12-11

**Evidence level: OPERATOR-REPORTED / not independently reproduced or uploaded to GitHub.** Worktree `/home/rateme/rateme-rollback-load`, candidate `cb21c3b479c537ca2b24d7107d895911f10e5209`; isolated temporary PostgreSQL/network/synthetic test records. Local `/tmp/rateme-rollback-load.*` log paths are **not available via GitHub**. No tracked source changes or new PR; no production mutation.

- **Migration and forward recovery: PASS in this isolated simulation.** Migrations `001→004` preserved synthetic prior reviews/idempotency, subscription state and activity. New reviews/payments/renewals succeeded on the migrated database; after review/payment reconciliation the **candidate application**, not the legacy binary, resumed with no duplicate renewal and rejected a reused payment reference for a distinct operation with HTTP 409.
- **Legacy binary rollback: FAIL / UNSAFE.** The legacy test comparator was `main@16daf8886ad778dd9eb3b231af937faadf994e60`, **not** the actual live checkout `2ecf882` plus unpublished staged/unstaged/untracked changes. Legacy `/health` returned 200 even while review summaries returned zero, admin login failed and old review INSERT failed with PostgreSQL `23502`. An old privileged subscription update could mutate the visible payment reference without ledger parity; simulated update was rolled back. **Never rely on legacy `/health` as post-migration readiness or resume legacy writes.**
- **Historical payment-reference reconciliation: conditionally PASS for synthetic receipts only.** Prior overwritten reference plus renewal reference had to be explicitly reconciled against test receipts/activity. Replays did not extend subscription again; conflict used HTTP 409. **Production acceptance remains PENDING** until an authoritative, privacy-preserving source of real historical receipts/ledger links and exhaustive discrepancy handling is approved. Missing/ambiguous references must keep payment/review writes blocked.
- **Write gate: simulation PASS, production-cutover implementation NOT TESTED.** Isolated test gate returned 503 on mismatch, then allowed review/renewal exactly once after reconciliation; it does **not** establish that the actual deployable Nginx/app/worker/DB write paths are quiesced. Before release, prove fail-closed gating for every relevant endpoint and background writer, with explicit drain/freeze/verification/controlled reopen and a separate approval.
- **Sandbox-enabled Chromium sequential load: PASS but limited.** `/snap/bin/chromium`, non-root with `chromiumSandbox: true`; 8 of 8 synthetic Arabic/Tajawal invoices at concurrency 1, response 2.66–5.13s (mean 3.35s, observed P95 5.13s). Peak 315–336 MiB PSS per browser invocation, sampled 2.55–3.64 CPU seconds/request and ~10–11 Chromium subprocesses during an invocation; cleanup passed. Suite reportedly 16/16 with no skips. The 8-sample P95 is **not** a production performance SLO.
- **Concurrent loads 3/5/10: NOT RUN / RESOURCE-BLOCKED**, not test failures. Estimated memory 1,158/1,931/3,862 MiB respectively while available memory ~1,018 MiB and safety reserve 512 MiB. Provisional **one active invoice per instance** and **12s execution deadline** are hypotheses to validate with queued-request behavior, explicit cancellation/cleanup, worst-case PDF inputs and dedicated higher-memory load tests. Do not imply these limits were production-tested.

### Updated go/no-go evidence requirements
1. Implement and test **real deployable write freeze/gate** on the exact release tree with synthetic data. Fail closed (503) for review/payment/renewal and asynchronous paths on any mismatch, race, error or ambiguous reference; prove atomicity, replay/idempotency and reopening only after reviewed reconciliation. Keep public reads working where safe.
2. Prove authoritative historical payment-reference reconciliation without copying real customer/payment data into public GitHub or shared staging; document how discrepancies and legacy overwrites are handled with independent checks and operator approval.
3. Use the **candidate version on the migrated DB as the tested recovery path**, not the old binary or a blind DB restore. Prepare precise application rollback/forward-fix steps; preserve ledger/reviews and pause writes until reconciliation. Reconcile production checkout `2ecf882` unpublished modifications separately.
4. Benchmark sandbox-enabled Chromium with memory headroom at 3/5/10 concurrency; implement/verify bounded queue, 429/503 policies as appropriate, explicit timeout abort and browser teardown; stress PDFs with Arabic fonts, test failure handling. Keep temporary concurrency 1 only as a conservative proposal pending approval.
5. Independently satisfy remaining live configuration/cutover controls: `APP_ORIGIN`, `APP_BIND_HOST`, `CHROME_BIN`, Nginx external-port exposure/HSTS, restricted DB runtime and both-hop TLS, off-host backup/key custody, fresh consistent release checkpoint, explicit go/no-go. **PRODUCTION NO-GO**.

## Write freeze implementation — PR #11, verified GitHub evidence 2026-12-11

- [Draft PR #11](https://github.com/siraj83/rateme/pull/11) at `769e2727c3850de9d319620ffa297e92bcb38e10` is **stacked on #9**, not merged or deployed. [CI run 48746194409](https://github.com/siraj83/rateme/actions/runs/48746194409) concluded **success on that exact SHA**. PR reports plain `npm test` on Node 20 and 22 with 16 passed and two browser skips; isolated Chromium Sandbox run reportedly achieved 18/18 (PR body documents Node 22, operator separately reports both versions). npm audit/full production-only reportedly zero on PR branch.
- Files changed: `migrations/005_write_freeze.sql`, `services/writeFreeze.js`, `server.js`, `db.js`, `services/adminService.js`, `test/launch.test.js`, `docs/write-freeze.md`, `docs/production-preflight.md`.
- Migration `005_write_freeze.sql` establishes a **frozen-by-default** PostgreSQL shared gate; statement triggers protect `reviews`, `subscriptions`, `subscription_payment_operations` and `platform_activity_logs` (including TRUNCATE), and Express translates gate/DB availability failures to **503 `WRITE_FROZEN`** on protected routes. Operator-only `freeze_writes`, `import_legacy_payment` and `resume_writes` reconcile the ledger/current subscription/historical activity with independently approved manifests; app runtime must not be owner or `BYPASSRLS`.
- In the supplied report, synthetic isolated PostgreSQL tests passed: 001–005/reapply 005, draining admitted writers, rejecting queued writes across two processes, unavailable state/pool connection, mismatch refusing resumption, and idempotent review/renewal after explicit reopen. **This is local/rehearsal evidence, not hosted Staging or live production acceptance.**
- **Remaining hard gates:** hosted synthetic Staging rehearsal using actual restricted runtime role and real pooler/proxy network paths; authoritative privately handled historical payment-reference reconciliation; cutover ingress/write drain and operator-controlled reopen; independent review of trigger permissions and writer inventory; off-host backup/key custody, live bind/origin/TLS/DB-role checks, and an explicit signed-off go/no-go. Do NOT apply migration 005 to production before the authorized freeze/cutover procedure.
- **Documentation discrepancy for review:** `docs/production-preflight.md` links to migration 005 but its original numbered release steps still describe applying only `001→004` and checking four ledger versions. Harmonize the runbook for `001→005`, including frozen-by-default and operator reconciliation, before staging sign-off.
- **Do not confuse health with write readiness:** `/health` may return 200 while `WRITE_FROZEN` blocks writes. An approved release plan must explicitly verify both.

## Non-negotiable operating safeguards for Codex and reviewers
- **Never** `git reset --hard`, `git clean -fd`, force push, bulk-stage via `git add -A` without explicit reviewed scope, modify dirty production checkout or overwrite unpublished work.
- **Never** merge PR #1, deploy, restart PM2, change Nginx/prod credentials/roles, run live migrations or mutate production data without a distinct explicit owner approval.
- Do not send secrets, database credentials, customer rows, attachments, raw logs, private backups or Storage objects to public GitHub/CI/staging.
- Use an isolated worktree; check `git status`, exact HEAD and diff before changes. Patch with scoped commits and draft PRs; tests and evidence first.
- Codex chat in VS Code is **not automatically readable** by a separate ChatGPT web chat. Persist meaningful decisions, verified commands/results, blockers and next-step handoffs in project docs/issues/PRs (redacted), and cite stable revisions.

## Next actions in priority order (no implicit permission to perform prod changes)
1. Review PR #11 migration 005, permissions and fail-closed writer inventory locally; **update the production runbook to 001→005 and frozen-by-default** on a reviewable draft branch. No live migration.
2. Prepare safe **synthetic hosted Staging** acceptance (not production) with actual restricted runtime identity and real connection-pooler behavior, operator-only freeze/resume, dual-instance drain, connection-loss recovery and 503 behavior. Execute only with existing staging authorization; no real customer data.
3. Define an independent and privacy-preserving owner-approved historical reference attestation process; unresolved or conflicting references keep `WRITE_FROZEN` active. Do not infer completeness merely from exported DB rows.
4. Benchmark sandbox-enabled `/snap/bin/chromium` invoice concurrency 3/5/10 in a dedicated sufficiently sized environment, with queueing, hard timeout cancellation, memory caps and cleanup. Use concurrency=1 only as a temporary planning assumption.
5. Review stacked PRs #7/#9/#11, production ingress/TLS/least-privilege credentials/backup custody, and deployment/write-freeze cutover. Keep `2ecf882` unpublished changes untouched. Seek separate explicit owner approval before any production mutation, merge of PR #1, PM2, Nginx, role/credential or database changes.

## Session handoff template (copy into PR descriptions / redacted Codex handoffs)
- Date/time (Libya); environment (local/staging/production-read-only); operator
- Source branch + complete HEAD SHA; dirty status, **without secret/file-content leaks**
- Intended task and decision/approval reference
- Changed paths / PR IDs and tests actually run with links
- Outcomes: VERIFIED / FAILED / PENDING / BLOCKED
- Security/deployment implications, rollback plan and **single next safe action**
