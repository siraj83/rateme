# Dependency review for Issue #8

Baseline: dff45a7. Both audit commands returned 17 findings (1 critical, 15 high, 1 moderate). npm counts affected packages and propagated findings, rather than one entry per advisory. The full and production scans after targeted changes both returned zero.

## Affected packages and application exposure

| Package | Baseline | Severity | Fixed version or removal | Application path and prerequisites |
|---|---|---|---|---|
| @puppeteer/browsers (transitive) | 1.9.1 | high | Removed with Puppeteer | Propagated via extract-zip, proxy-agent, tar-fs; browser tooling chain removed. |
| basic-ftp (transitive) | 5.3.1 | high | Removed with Puppeteer | Puppeteer proxy/PAC/download chain. Requires FTP handling of hostile server responses or FTP parameters; no app FTP route identified. |
| body-parser (transitive) | 1.20.5 | high | 1.20.9 | Public express.json intake. Preconditions are parser configuration or compressed request body handling. High priority for live HTTP. |
| extract-zip (transitive) | 2.0.1 | high | Removed with Puppeteer | Puppeteer browser install/cache extraction; requires a crafted archive reaching the installer, not invoice HTML. |
| get-uri (transitive) | 6.0.5 | high | Removed with Puppeteer | Propagated via basic-ftp; browser tooling chain removed. |
| ip-address (transitive) | 10.2.0 | high | 10.7.4 | express-rate-limit IPv6 normalization. Classifier bypass reports require affected classification/allowlist usage; parse CPU findings require untrusted input reaching the parser. |
| js-yaml (transitive) | 4.3.0 | high | Removed with Puppeteer | Puppeteer configuration dependency. Requires attacker-controlled YAML input to the vulnerable YAML loader; no app YAML upload identified. |
| multer (direct) | 2.2.0 | high | 2.5.0 | Authenticated upload after session and CSRF checks. Multipart field limits and aborted upload prerequisites vary; memory storage and the synchronous filter limit disk/async cases. |
| pac-proxy-agent (transitive) | 7.2.0 | high | Removed with Puppeteer | Propagated via get-uri; browser tooling chain removed. |
| proxy-addr (transitive) | 2.0.7 | critical | 2.0.8 | Express trust proxy / req.ip and rate limiting. Advisory needs a mapped IPv6 trust subnet; loopback proxy use alone does not establish exploitability. |
| proxy-agent (transitive) | 6.3.1 | high | Removed with Puppeteer | Propagated via pac-proxy-agent; browser tooling chain removed. |
| puppeteer (direct) | 21.11.0 | high | Removed with Puppeteer | Propagated via @puppeteer/browsers, puppeteer-core; browser tooling chain removed. |
| puppeteer-core (transitive) | 21.11.0 | high | Removed with Puppeteer | Propagated via @puppeteer/browsers, ws; browser tooling chain removed. |
| qs (transitive) | 6.15.3 | moderate | 6.16.1 | Express query parsing; comma stringify advisory needs the corresponding serialization mode, not established here. |
| sharp (direct) | 0.32.6 | high | 0.35.6 | Authenticated image upload supplies bytes to native decoders. Format checks after metadata do not protect every metadata decoder. HEIF/SVG reach depends on the bundled codec and input; no exploitation established. |
| tar-fs (transitive) | 2.1.5, 3.0.4 | high | Removed with Puppeteer | Browser archive extraction; requires a crafted archive. Not reached by rendering app-generated invoice HTML. |
| ws (direct) | 8.16.0, 8.21.0 | high | 8.23.0 | Browser automation and Supabase Realtime transport. Relevant to connected peers and WebSocket message processing; no public application WebSocket server found. |

## Individual npm advisories and proposed fixes

### basic-ftp

puppeteer 19.8.0 (npm suggestion, not automatically applied). Selected resolution is in the table above.

- [basic-ftp: Quadratic-time CPU denial of service in Client.list() Unix directory-listing parser (RE_LINE backtracking)](https://github.com/advisories/GHSA-c475-qrg2-pj4r) — high, affected <=6.2.0.
- [basic-ftp: Uncaught TypeError in MLSD directory-listing parser via __proto__ fact name causes DoS in Client.list()](https://github.com/advisories/GHSA-5pm8-86m8-9m6r) — moderate, affected <=6.2.3.
- [basic-ftp: Uncaught exception crashes the Node.js process when a password (or resumed-download path) contains CR/LF](https://github.com/advisories/GHSA-r4jh-29pc-gfqr) — moderate, affected <=6.2.2.

### body-parser

npm reported an in-range fix. Selected resolution is in the table above.

- [body-parser vulnerable to denial of service when invalid limit value silently disables size enforcement](https://github.com/advisories/GHSA-v422-hmwv-36x6) — low, affected <1.20.6.
- [body-parser vulnerable to Denial of Service via trailing bytes after a compressed request body](https://github.com/advisories/GHSA-27r3-jxmh-p828) — high, affected <1.20.9.

### extract-zip

puppeteer 19.8.0 (npm suggestion, not automatically applied). Selected resolution is in the table above.

- [extract-zip unvalidated symlink path traversal](https://github.com/advisories/GHSA-jmr9-qjv8-65gv) — high, affected <=2.0.1.
- [extract-zip allows arbitrary file writes through symlink archive entries](https://github.com/advisories/GHSA-7pqw-9j4j-h8q3) — high, affected <=2.0.1.

### ip-address

npm reported an in-range fix. Selected resolution is in the table above.

- [ip-address: Address4 decodes leading-zero octets as decimal while resolvers decode them as octal, allowing SSRF and trust-boundary bypass](https://github.com/advisories/GHSA-mwp4-54f8-5fhr) — high, affected <=10.3.0.
- [ip-address: a CIDR suffix on the parsed address suppresses special-use classification and can bypass SSRF and trust-boundary checks](https://github.com/advisories/GHSA-4xrf-jv44-h6hh) — moderate, affected >=10.1.1 <=10.2.1.
- [ip-address: misclassification of IPv4-mapped/NAT64 IPv6 addresses can bypass SSRF and trust-boundary checks](https://github.com/advisories/GHSA-22jq-vg5j-6vgg) — moderate, affected >=10.1.1 <=10.2.0.
- [ip-address: Address6.isLinkLocal() recognizes fe80::/64 rather than fe80::/10, allowing SSRF and trust-boundary bypass to on-link hosts](https://github.com/advisories/GHSA-rpw4-54j3-4h4q) — moderate, affected <=10.5.0.
- [ip-address: no classifier recognizes the NAT64 local-use range 64:ff9b:1::/48, allowing SSRF and trust-boundary bypass](https://github.com/advisories/GHSA-2vr4-cq9g-pvrc) — moderate, affected >=10.2.0 <=10.5.0.
- [ip-address: isInSubnet() and isHostInSubnet() compare addresses of different families as if they shared an address space, allowing an allowlist check to admit an address outside its range](https://github.com/advisories/GHSA-j6r3-76f7-8jcv) — moderate, affected <=10.7.0.
- [ip-address: Address6 builds a parse diagnostic proportional to the input with no length bound, allowing a single long string to stall or crash the process](https://github.com/advisories/GHSA-h3mg-xc3c-68pw) — moderate, affected <=10.7.0.
- [ip-address: Address6 matches a zone identifier in quadratic time ahead of its length limit, allowing a single long string to stall the process](https://github.com/advisories/GHSA-rxp7-6hxx-x8q5) — moderate, affected <=10.7.3.

### js-yaml

npm reported an in-range fix. Selected resolution is in the table above.

- [JS-YAML: Quadratic CPU consumption in !!omap resolution (3.x and 4.x) — CVE-2026-59870 fix not backported](https://github.com/advisories/GHSA-5p4m-2wfm-xmqj) — high, affected >=4.0.0 <4.3.1.
- [js-yaml: maxTotalMergeKeys does not limit CPU use for empty merge sources](https://github.com/advisories/GHSA-2883-xcg3-v3hh) — high, affected >=4.0.0 <4.3.2.

### multer

npm reported an in-range fix. Selected resolution is in the table above.

- [multer vulnerable to Denial of Service via crafted multipart field names](https://github.com/advisories/GHSA-wc9g-mqfw-jrwm) — high, affected <2.3.0.
- [multer vulnerable to Denial of Service via file descriptor leak on aborted uploads](https://github.com/advisories/GHSA-qfvm-cv95-jqjf) — high, affected =2.2.0.
- [multer vulnerable to file size limit bypass via async fileFilter race condition](https://github.com/advisories/GHSA-qvfw-j98x-7q72) — low, affected <2.3.0.
- [multer vulnerable to Denial of Service via oversized array index in field names](https://github.com/advisories/GHSA-535w-7cp7-47q4) — high, affected <2.3.0.
- [multer vulnerable to Denial of Service via orphaned disk writes on aborted uploads](https://github.com/advisories/GHSA-3pph-fpjx-jg34) — moderate, affected >=2.2.0 <2.4.0.
- [multer vulnerable to Denial of Service via a pending asynchronous fileFilter after request teardown](https://github.com/advisories/GHSA-q7qp-rjg7-q26m) — high, affected >=2.0.0 <2.5.0.

### proxy-addr

npm reported an in-range fix. Selected resolution is in the table above.

- [proxy-addr vulnerable to IP spoofing via IPv4-mapped IPv6 trust subnet](https://github.com/advisories/GHSA-jqcg-44mw-7w3h) — critical, affected >=1.1.0 <2.0.8.

### qs

npm reported an in-range fix. Selected resolution is in the table above.

- [qs array-limit bypass via bracket-key comma parsing](https://github.com/advisories/GHSA-x5fp-wj9c-mxmx) — moderate, affected >=6.14.2 <=6.15.3.
- [qs: Denial of Service via Attacker Controlled isBuffer](https://github.com/advisories/GHSA-4mjr-xmp4-gh2g) — moderate, affected >=2.2.5 <6.16.0.
- [qs : qs.stringify with arrayFormat 'comma' throws an uncaught TypeError on array elements carrying a non-callable own toString (DoS)](https://github.com/advisories/GHSA-6pq8-jhm2-2vcw) — moderate, affected >=6.7.0 <=6.16.0.

### sharp

sharp 0.35.6 (npm suggestion, not automatically applied). Selected resolution is in the table above.

- [sharp inherited vulnerabilities in libvips: CVE-2026-33327, CVE-2026-33328, CVE-2026-35590, CVE-2026-35591](https://github.com/advisories/GHSA-f88m-g3jw-g9cj) — high, affected <0.35.0.
- [sharp: Vulnerabilities in libheif: GHSA-g89c-p67h-r497 and GHSA-2jg2-4ch7-h545](https://github.com/advisories/GHSA-rgj7-g3m4-5g8c) — high, affected <0.35.4.
- [sharp : Vulnerability in librsvg dependency CVE-2026-96889](https://github.com/advisories/GHSA-wq5f-xc86-pv6w) — high, affected <0.35.5.

### tar-fs

puppeteer 19.8.0 (npm suggestion, not automatically applied). Selected resolution is in the table above.

- [tar-fs has a symlink validation bypass if destination directory is predictable with a specific tarball](https://github.com/advisories/GHSA-vj76-c3g6-qr5v) — high, affected >=3.0.0 <3.1.1.
- [tar-fs can extract outside the specified dir with a specific tarball](https://github.com/advisories/GHSA-8cj5-5rvv-wf4v) — high, affected >=3.0.0 <3.0.9.
- [tar-fs Vulnerable to Link Following and Path Traversal via Extracting a Crafted tar File](https://github.com/advisories/GHSA-pq67-2wwv-3xjx) — high, affected >=3.0.0 <3.0.7.

### ws

puppeteer 19.8.0 (npm suggestion, not automatically applied). Selected resolution is in the table above.

- [ws affected by a DoS when handling a request with many HTTP headers](https://github.com/advisories/GHSA-3h5v-q93c-6h6q) — high, affected >=8.0.0 <8.17.1.
- [ws: Uninitialized memory disclosure](https://github.com/advisories/GHSA-58qx-3vcg-4xpx) — moderate, affected >=8.0.0 <8.20.1.
- [ws: Memory exhaustion DoS from tiny fragments and data chunks](https://github.com/advisories/GHSA-96hv-2xvq-fx4p) — high, affected >=8.0.0 <8.21.0.
- [ws: Memory exhaustion DoS via unbounded automatic pong responses](https://github.com/advisories/GHSA-37g9-w4hg-h9qr) — high, affected >=8.0.0 <8.23.0.

## Compatibility and deployment

- Kept Express 4; pinned patched HTTP dependencies via targeted overrides. Regression focus is parser and request identity compatibility.
- Upgraded Sharp within major 0 to a release supporting Node 20.9+ and 22. Test native loads, corrupt files, size/pixel limits and actual WebP conversion. Multer stays on major 2.
- Replaced Puppeteer with playwright-core. The npm browser installer and its archive/FTP/proxy chain are removed. Playwright uses an operator-provisioned Chromium (CHROME_BIN or existing system path), with Chromium sandbox required when NODE_ENV=production. Verify the production browser artifact and host sandbox in approved preflight. Exercise actual PDF generation through the authenticated route. Browser binary advisories are outside npm audit.
- No production change or force fix.

## Regression evidence and remaining gate

- Node 20.20.2 and 22.24.0: clean installs and 16 tests on each, including real Chromium PDF generation, PostgreSQL RLS, sessions, CSRF, subscriptions and the Sharp upload/cleanup path.
- Hosted Staging: HTTPS invoice PDF, refund, session revocation, multipart authorization, 12 concurrent renewals and Chromium image conversion/replacement passed with synthetic data.
- Sandbox-enabled non-root probe using the development headless Chromium binary reported `No usable sandbox`. The candidate requires the sandbox in production. Provision and verify a supported managed Chromium binary in the production runtime before approval; the successful development and Staging PDF checks do not validate that deployment configuration.
- No unresolved npm findings in the tested lockfile. Continue the separate infrastructure gates from Issue #6.
