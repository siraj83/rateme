# Invoice worker deployment proposal

Review only. Coordinate this configuration with the approved TLS virtual host and cutover plan. The hosted benchmark passed with these application limits. Production still requires the approved topology and an operator check of workload headroom.

Give invoice traffic its own loopback upstream. The application also rejects invoice requests in general API workers, so an alternate proxy route or a direct local request to an API worker cannot launch Chromium there.

```nginx
# In the approved HTTPS virtual host, ahead of competing regex locations.
location ~* ^/api/admin/subscriptions/[^/]+/invoice/?$ {
    proxy_pass http://127.0.0.1:3001;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_set_header X-Forwarded-Host $host;
    proxy_set_header X-Forwarded-For $remote_addr;
    proxy_read_timeout 45s;
}
```

The forwarded-address line assumes this Nginx is the trusted public edge. If there is an upstream proxy, first approve the real-IP trust configuration. Keep the public API upstream separate.

For PM2 review, use the existing private role/TLS and application secret injection. Set these overrides explicitly, with `APP_ORIGIN` set to the same approved canonical HTTPS origin for both processes:

| Process | Binding | Options |
| --- | --- | --- |
| General Express workers | `127.0.0.1:3000` | `NODE_ENV=production`, `APP_BIND_HOST=127.0.0.1`, `PORT=3000`, `INVOICE_ENABLED=false` on every worker. |
| Dedicated invoice worker | `127.0.0.1:3001` | `exec_mode=fork`, `instances=1`, `NODE_ENV=production`, `APP_BIND_HOST=127.0.0.1`, `PORT=3001`, `INVOICE_ENABLED=true`, verified `CHROME_BIN`. |

Run Chromium under the non-root service account. Do not overlap old and new invoice workers during reload or recovery. Drain the old worker, stop it, and verify that exactly one enabled process exists before routing requests. Confirm both listener bindings and no external access to either backend port. Probe the general workers directly with authorized test requests, including case and trailing-slash variants, and require `503 INVOICE_DISABLED`. These are proposed checks for a separately authorized deployment.

Use a single enabled process per host. Qualify on at least the tested 2 GiB workload budget and two CPU equivalents while retaining capacity for PostgreSQL and other services. The 2 GiB test cap is a demonstrated configuration, not the minimum proven safe. Monitor queue-full 503, queue expiry, execution 504, active-browser process count, available RAM, OOM events and proxy latency separately. The 45-second Nginx read timeout allows the 24-second queue and 12-second execution budgets plus transport and authentication margin. It does not extend application execution time.

Example PM2 process shape for the authorized operator. Replace the artifact path and inject approved private settings outside this file.

```js
const script = '/path/to/approved-release/server.js';
const shared = { NODE_ENV: 'production', APP_BIND_HOST: '127.0.0.1' };

module.exports = {
  apps: [
    { name: 'rateme-api', script, exec_mode: 'fork', instances: 1,
      env: { ...shared, PORT: '3000', INVOICE_ENABLED: 'false' } },
    { name: 'rateme-invoice', script, exec_mode: 'fork', instances: 1,
      env: { ...shared, PORT: '3001', INVOICE_ENABLED: 'true', CHROME_BIN: '/snap/bin/chromium' } }
  ]
};
```

Validate this topology with a process inventory, loopback/outside reachability checks, direct 503 tests against disabled workers, and a stop-first renderer switch before authorizing any public deployment. A staging or CI result cannot verify future PM2 settings on production.
