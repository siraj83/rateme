# Invoice limits and release preparation

Each enabled Express process admits one invoice and queues at most four more. Queue admission expires after 24 seconds and execution after 12 seconds. A full or expired queue responds 503 and includes `Retry-After`; an execution timeout responds 504. A disconnected caller is removed from the queue or aborts its active generation. The slot stays occupied until cleanup completes, even when the caller already received an error. Each invoice gets a fresh sandboxed Chromium process and page. The response disables caching and carries queue, Chromium render and total execution durations in `Server-Timing`.

Invoice notes have a 16 KiB input limit and long notes print on separate pages with the signature and footer in flow. Invoice HTML is capped at 384 KiB and the response at 2 MiB. Public Storage logos are fetched separately with a 1.5-second timeout, limited to 256 KiB input and 1 megapixel, then resized and embedded. A missing or rejected logo falls back to the text layout. Chromium has JavaScript and service workers disabled on the invoice page and is denied network requests. Fonts are embedded from the repository.

The limit is per process. On a shared host sized like the test machine, route invoice requests to one enabled process and set `INVOICE_ENABLED=false` for standby processes or other workers that may receive invoice traffic. A disabled process returns 503. Verify this routing and the reverse-proxy response timeout before release. Set the proxy timeout above the queue plus execution budget with allowance for authentication and network overhead. Benchmark simultaneous browsers on dedicated resources before allowing more than one active generator on the same host.

## Stacked review and release gates

Review from the deepest child toward the release branch. Preserve branch commits with fast-forward updates where possible, or retarget and rerun CI if the chosen merge method changes ancestry. The application stack is invoice performance → PR #12 → PR #11 → PR #9 → PR #7 → PR #1. Bring in documentation-only PR #10 before the final PR #1 decision. Never infer live deployment from a successful merge or staging run.

| Issue #6 gate | Evidence or required decision |
| --- | --- |
| Current app and operator inventory | Preserve the exact deployed artifact and all staged, unstaged and untracked changes in a private encrypted checkpoint. Compare capabilities and approve the specific cutover artifact. |
| Backup and restore | Issue #6 records a successful production-shaped restore rehearsal. Before cutover, capture a fresh private encrypted DB/configuration/Storage checkpoint, verify integrity/restore, and assign off-host archive and separately protected key custody. |
| Migrations and roles | Rehearse 001–005 and freeze/restore procedures with the exact candidate. Provision distinct Runtime, Migrator, Operator and evidence Reviewer roles. Prove grants and RLS with the actual runtime. |
| Transport and ingress | Approve verified database TLS, canonical HTTPS APP_ORIGIN, loopback-only Express, trusted Nginx forwarding and HSTS policy. Validate the external block on the Express port and the invoice routing and timeout. |
| Finance and write freeze | Reconcile every real payment reference against independent records. Require human independent approval. Stop ingress, drain writes, commit freeze, apply migrations and validate closed state before controlled reopen and replay checks. |
| Forward recovery | Keep the current migrated database and cutover ledger. Freeze again on acceptance failure, preserve post-cutover writes and restart only a tested compatible artifact. Repeat reconciliation and independent approval before writes resume. |
| Monitoring | Watch invoice 503/504, queue/render durations, CPU/RAM and Chromium cleanup, plus health, CSRF/login, payment replays, review submission and denied direct ingress. Assign a recovery owner and stop thresholds before enabling public writes. |

The established Staging baseline for PR #12 is recorded in the project continuity note. The invoice change has its own acceptance and capacity measurements.

## Qualification protocol on GitHub standard runners

`Invoice performance` runs on free GitHub-hosted Ubuntu 24.04 with Node 20/22 and a disposable PostgreSQL 17 service. The runner verifies Chromium's actual namespace or SUID and Seccomp-BPF status before test requests. The standard matrix uses 20 clean browser launches per Node version (no browser process or profile reused; OS page caches are not explicitly flushed). Each version uses five normal and three near-limit Arabic-notes bursts at each of 1, 3, 5 and 10 concurrent HTTP clients. The constrained matrix uses six cold attempts, three normal bursts and two large bursts at each level. Nearest-rank P99 with fewer than 100 observations is a tail sample, not a production percentile guarantee.

The production inventory observed two logical CPUs, about 1.92 GiB physical RAM, 4 GiB swap and Linux 6.8.0-11-generic. The constrained workflow caps the entire benchmark/app/browser cgroup at 2 GiB and two CPU equivalents, then holds 384 MiB of resident synthetic memory and introduces two CPU duty-cycle workers. PostgreSQL runs in a separate service container, and the hosted runner's kernel, swap, CPU speed and cold caches can differ from production. This is a controlled approximation.

Acceptance was fixed before submitting the workflow:

- Every ordinary admitted invoice must succeed, use one active renderer at most, complete within 12 s execution, spend at most 24 s waiting and finish the HTTP request within 37 s. For 10 clients, exactly five are served and five must return queue-full 503 within 1 s.
- Health and authenticated subscription reads must always return 200 throughout each burst, with a combined sampled P95 at most 1 s. Each returned PDF must contain its own fixture label and exclude the other fixture's label. Large notes must include the final marker and both embedded Tajawal fonts.
- Cold samples require successful rendering with all phases recorded. Injected deadline and active/queued client cancellation must recover, preserving the active slot until the failed work stops. No OOM kills, lingering Chromium processes or new Playwright profiles after cleanup.
- Keep one invoice-enabled Express process per host until validated under host resource constraints. A disabled process must return 503 to an authenticated invoice request, independent of proxy routing.

For review only, expose the designated invoice worker on a loopback port and direct the case-insensitive invoice location in Nginx to that worker. Keep all other PM2 instances at `INVOICE_ENABLED=false` and prevent direct ingress to each backend port. Recommended initial proxy read timeout is 45 s (24 s queue + 12 s execution + auth/network margin), subject to the benchmark results. Alert separately on regular `INVOICE_QUEUE_FULL`, `INVOICE_QUEUE_TIMEOUT` and `INVOICE_EXECUTION_TIMEOUT`. A burst test does not authorize scaling browser concurrency.
