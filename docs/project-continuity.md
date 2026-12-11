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
| Issue #6 | **OPEN / BLOCKER** | verified backup, isolated restore, operator/server/TLS role preflight; no production change |
| Issue #8 | **OPEN** | 17 old npm advisories (1 critical/15 high/1 moderate) initially recorded at PR #7 head; PR #9 reports zero in both audit scans **on its branch** — pending review/merge and production proof |

PR #9 reports the deployment's Chromium sandbox probe failed ("No usable sandbox"). This is an explicit **PRODUCTION NO-GO** until a non-root production deployment is verified to run Chromium **with sandbox enabled**, alongside issue #6 infrastructure gates. Do not turn off the sandbox to bypass the blocker.

Important: PR #9 is stacked on PR #7, itself stacked on readiness. A passing staged test is not proof that `main` or the production server has those patches.

## Production readiness and known differences
Read first: [Production preflight](production-preflight.md) and [Launch reconciliation](launch-reconciliation.md).
- Read-only inventory on 2026-12-10: PostgreSQL 17 ACTIVE_HEALTHY, **12** public base tables with RLS enabled and **zero** public RLS policies; runtime roles and migration ledger not yet present. Old production credentials must not be reused blindly with the new app.
- Live production DB has NOT been proved migrated to release schema; release migrations `001_launch_readiness.sql → 002_runtime_rls.sql → 003_server_sessions.sql → 004_session_readiness.sql` are only to be rehearsed on **private disposable clone** until separate approval. Readiness requires version ledger, restricted session visibility and `/health` canary.
- Production buckets identified by read-only metadata: `platform` (public), `rateme` (private), `rateme-images` (public); don't copy real objects to staging.
- Pending: exact live code/PM2/Nginx/config inspection without exposing values, encrypted DB backup, separate object-bytes backup, verified isolated restore, migration/release rehearsal and reversible cutover plan.
- The project has passed synthetic staging checks according to PR evidence, **not** a production launch.

## Non-negotiable operating safeguards for Codex and reviewers
- **Never** `git reset --hard`, `git clean -fd`, force push, bulk-stage via `git add -A` without explicit reviewed scope, modify dirty production checkout or overwrite unpublished work.
- **Never** merge PR #1, deploy, restart PM2, change Nginx/prod credentials/roles, run live migrations or mutate production data without a distinct explicit owner approval.
- Do not send secrets, database credentials, customer rows, attachments, raw logs, private backups or Storage objects to public GitHub/CI/staging.
- Use an isolated worktree; check `git status`, exact HEAD and diff before changes. Patch with scoped commits and draft PRs; tests and evidence first.
- Codex chat in VS Code is **not automatically readable** by a separate ChatGPT web chat. Persist meaningful decisions, verified commands/results, blockers and next-step handoffs in project docs/issues/PRs (redacted), and cite stable revisions.

## Next actions in priority order (no implicit permission to perform prod changes)
1. Review and validate PR #9 security patch evidence, package audit results and Chromium sandbox compatibility; maintain a NO-GO until sandbox proof.
2. Review PR #7 startup bind/origin protection and confirm stacking/CI at candidate SHA.
3. Execute only safe **read-only** production inventory under authorized Remote-SSH; preserve local staged/unstaged/untracked changes.
4. Prepare private, encrypted full DB and real Storage-object backup and **verified restore in isolated private clone**; rehearse reviewed migrations there.
5. Produce a signed-off operator gate list with PASS/FAIL and reversible release plan. Get separate explicit approval before PR #1 merge or any production mutation.

## Session handoff template (copy into PR descriptions / redacted Codex handoffs)
- Date/time (Libya); environment (local/staging/production-read-only); operator
- Source branch + complete HEAD SHA; dirty status, **without secret/file-content leaks**
- Intended task and decision/approval reference
- Changed paths / PR IDs and tests actually run with links
- Outcomes: VERIFIED / FAILED / PENDING / BLOCKED
- Security/deployment implications, rollback plan and **single next safe action**
