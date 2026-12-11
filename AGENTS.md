# RateMe — Codex working instructions

Before any task, read `docs/project-continuity.md`, `docs/production-preflight.md` and `docs/launch-reconciliation.md`. This repository has a multi-stage release: PR #1 into main remains Draft and production deployment is NOT authorized.

- Inspect branch, full HEAD SHA, `git status`, staged/unstaged/untracked changes and relevant PRs first. The production server checkout has had unpublished changes; never overwrite them. Use an isolated clean worktree for changes.
- Never run `git reset --hard`, `git clean -fd`, force push, automatic merge, production migrations, PM2 restart, proxy/credential changes, or production writes without a separate explicit authorization.
- Never disclose secrets, customer data, full env values, backups, raw object files or private server logs. The GitHub repository is public.
- Maintain HttpOnly/Secure cookie sessions with CSRF/Origin checks, tenant isolation and restricted database runtime; do not regress to browser localStorage auth or privileged runtime database roles.
- PR #7 provides loopback/HTTPS origin hardening; PR #9 provides dependency fixes, but both remain unmerged draft stacked PRs as of 2026-12-11.
- **Production NO-GO:** issue #6 contains proof of six encrypted backups, an isolated DB/Storage restore and migration rehearsal; but live DB role/TLS, process bind/origin, off-host key custody and rollback/write compatibility remain unresolved. Codex reported a **local** sandbox-enabled Chromium success with the Snap binary under a non-root account; this is NOT a production deployment proof. Do not disable Chromium sandbox.
- Run appropriate tests and record actual commands/results, full commit IDs, branch, new/modified paths, blocked items, and next safe action. Use redacted GitHub issues/PRs or `docs/project-continuity.md` for session handoff. Do not imply that VS Code chat transcript is synchronized with ChatGPT web.
- If present code or evidence conflicts with the continuity note, investigate and update the note with sourced corrections; do not silently assume the note is current.
