# Independent Playwright QA

Runtime baseline: `v1.0.0` / `fa1d42102bada15578234996db4a9adf3d2dcf0b`. Use Node.js 22, Playwright Core from the lockfile, Chromium with Sandbox, and `zbarimg` for decoding exported QR images.

The [QA workflow](../../.github/workflows/playwright-qa.yml) runs:
- Anonymous, read-only browser navigation against the public deployment in five viewports. The browser route interceptor blocks mutation methods.
- Authenticated owner/admin and separate anonymous customer contexts against a fresh PostgreSQL 17 fixture database and an actual Express HTTPS listener. The existing integration harness validates a disposable loopback database before schema creation. HTTPS test certificates are throwaway values. Login credentials in this harness belong to the disposable fixture database.
- The repository's existing API/DB regression suite also runs independently through its standard workflow.

Artifacts contain an HTML report, synthetic QR images, screenshots of failures and sanitized network timing/error summaries. The report keeps status codes, timings, methods and categorized routes. It excludes cookies, headers, payloads, query strings, URLs with row identifiers and authenticated Playwright traces. Use the private Staging secret store for a separately controlled hosted test.

Production: run no authenticated or mutation checks until an approved QA account is supplied through a protected channel. Staging: verify the project identity and restricted Runtime through TLS before testing. Keep financial or destructive fixtures in a disposable database when no independent hosted write window is available.
