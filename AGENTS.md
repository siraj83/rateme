# RateMe — Codex working instructions

Before any task, read `docs/project-continuity.md`, `docs/production-preflight.md` and `docs/launch-reconciliation.md`. This repository has a multi-stage release: PR #1 into main remains Draft and production deployment is NOT authorized.

- Inspect branch, full HEAD SHA, `git status`, staged/unstaged/untracked changes and relevant PRs first. The production server checkout has had unpublished changes; never overwrite them. Use an isolated clean worktree for changes.
- Never run `git reset --hard`, `git clean -fd`, force push, automatic merge, production migrations, PM2 restart, proxy/credential changes, or production writes without a separate explicit authorization.
- Never disclose secrets, customer data, full env values, backups, raw object files or private server logs. The GitHub repository is public.
- Maintain HttpOnly/Secure cookie sessions with CSRF/Origin checks, tenant isolation and restricted database runtime; do not regress to browser localStorage auth or privileged runtime database roles.
- PR #7 provides loopback/HTTPS origin hardening; PR #9 provides dependency fixes, but both remain unmerged draft stacked PRs as of 2026-12-11.
- **Production NO-GO:** issue #6 has backup/restore rehearsal proof, but live DB role/TLS, bind/origin, off-host custody, write gating and reconciliation remain unresolved. Local Codex tests proved **candidate forward recovery on the migrated test DB** while legacy `main@16daf888` review writes failed; that test is **not** proof of compatibility with actual production checkout `2ecf882` plus unpublished changes. Do not roll back to legacy binary after migration or reopen writes before exhaustive payment-reference reconciliation and an actual fail-closed deployment gate. Non-root Snap Chromium Sandbox succeeded locally, but 3/5/10 invoice concurrency tests were resource-blocked. Never disable Sandbox.
- Run appropriate tests and record actual commands/results, full commit IDs, branch, new/modified paths, blocked items, and next safe action. Use redacted GitHub issues/PRs or `docs/project-continuity.md` for session handoff. Do not imply that VS Code chat transcript is synchronized with ChatGPT web.
- If present code or evidence conflicts with the continuity note, investigate and update the note with sourced corrections; do not silently assume the note is current.
