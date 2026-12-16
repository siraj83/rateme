const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { readFile, mkdir, writeFile } = require('node:fs/promises');
const { once } = require('node:events');
const { createServer } = require('node:https');
const { join } = require('node:path');
const { chromium } = require('playwright-core');
const cfg = require('./config.cjs');

const clean = value => String(value).replace(/[&<>"']/g, c => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
})[c]);
const routeGroup = value => {
    const path = new URL(value).pathname;
    if (path.startsWith('/assets/')) return '/assets/*';
    if (path.startsWith('/api/public/restaurant/')) return '/api/public/restaurant/:slug';
    if (path.startsWith('/api/products/')) return '/api/products/:id/*';
    if (/^\/api\/admin\/subscriptions\//.test(path)) return '/api/admin/subscriptions/:id/*';
    return /^\/(?:admin(?:-login)?|dashboard|login|register|review|health|api\/(?:login|register|admin\/(?:login|dashboard|plans|restaurants|platform-settings)|restaurant\/me|branches|products|subscription|dashboard\/stats|session\/[a-z/]+))?$/.test(path)
        ? path : '/other';
};

async function audit(label, verify) {
    const out = join(cfg.artifacts, label);
    await mkdir(out, { recursive: true, mode: 0o700 });
    const entries = [], network = [], faults = [];
    let currentCheck;
    async function check(name, action) {
        currentCheck = name;
        const start = performance.now();
        try {
            await action();
            entries.push({ name, status: 'PASS', ms: Math.round(performance.now() - start) });
        } catch (error) {
            entries.push({
                name, status: 'FAIL', ms: Math.round(performance.now() - start),
                error: error.code || error.name || 'Error'
            });
        }
    }
    function capture(page, origin) {
        const context = () => ({ check: currentCheck, page: routeGroup(page.url()) });
        const source = value => {
            const match = /(?:\/assets\/js\/)([a-zA-Z0-9/_-]+\.js)(?::(\d+))?(?::(\d+))?/.exec(value || '');
            return match ? [match[1], match[2], match[3]].filter(Boolean).join(':') : undefined;
        };
        page.on('response', async response => {
            const url = new URL(response.url());
            const local = url.origin === origin;
            if (response.status() >= 400) {
                faults.push({ type: 'http-error', scope: local ? 'application' : 'external',
                    route: local ? routeGroup(url) : 'external-resource', status: response.status(),
                    resourceType: response.request().resourceType(), ...context() });
            }
            if (!local) return;
            const req = response.request();
            await response.finished().catch(() => {});
            const timing = req.timing();
            network.push({ method: req.method(), route: routeGroup(url), status: response.status(),
                ms: timing.responseEnd < 0 ? null : Math.round(timing.responseEnd) });
        });
        page.on('requestfailed', request => {
            const local = new URL(request.url()).origin === origin;
            const reason = request.failure()?.errorText || '';
            const category = /ERR_ABORTED/.test(reason) ? 'aborted'
                : /ERR_(?:CONNECTION|NAME|TIMED_OUT|CERT)/.test(reason) ? 'transport' : 'other';
            faults.push({ type: 'requestfailed', category, scope: local ? 'application' : 'external',
                route: local ? routeGroup(request.url()) : 'external-resource', resourceType: request.resourceType(), ...context() });
        });
        page.on('pageerror', error => faults.push({ type: 'pageerror',
            category: ['Error', 'TypeError', 'ReferenceError', 'SyntaxError'].includes(error.name) ? error.name : 'other',
            source: source(error.stack), ...context() }));
        page.on('console', message => {
            if (message.type() !== 'error') return;
            const detail = message.text();
            const category = /font|OTS parsing/i.test(detail) ? 'font'
                : /content security policy/i.test(detail) ? 'csp'
                : /failed to load resource|net::/i.test(detail) ? 'resource' : 'unclassified';
            const location = message.location();
            const transport = /net::(ERR_[A-Z_]+)/.exec(detail)?.[1];
            faults.push({ type: 'console-error', category, source: source(location.url),
                transport: ['ERR_ABORTED', 'ERR_NAME_NOT_RESOLVED', 'ERR_CONNECTION_REFUSED',
                    'ERR_CERT_AUTHORITY_INVALID', 'ERR_INTERNET_DISCONNECTED', 'ERR_FAILED'].includes(transport)
                    ? transport : undefined, ...context() });
        });
    }
    let browser;
    try {
        assert.ok(cfg.chrome, 'CHROME_BIN required');
        browser = await chromium.launch({ executablePath: cfg.chrome, chromiumSandbox: true });
        const version = await browser.newPage();
        try {
            await version.goto('chrome://sandbox');
            assert.match(await version.locator('body').innerText(), /Seccomp-BPF sandbox\s+Yes/i);
        } finally {
            await version.close();
        }
        await verify({ browser, check, capture, out });
    } finally {
        await browser?.close();
        const result = { label, entries, network, faults, slowRequests: network.filter(x => x.ms > cfg.budgetMs) };
        await writeFile(join(out, 'result.json'), JSON.stringify(result, null, 2));
        const rows = entries.map(x => '<tr><td>' + clean(x.name) + '</td><td>' + clean(x.status) +
            '</td><td>' + x.ms + '</td><td>' + clean(x.error || '') + '</td></tr>').join('');
        await writeFile(join(out, 'index.html'), '<!doctype html><meta charset="utf-8"><title>RateMe QA</title>' +
            '<h1>RateMe QA — ' + clean(label) + '</h1><table><thead><tr><th>Check</th><th>Status</th>' +
            '<th>ms</th><th>Error type</th></tr></thead><tbody>' + rows + '</tbody></table>' +
            '<p>Redacted browser evidence and requests above 6 seconds are in result.json.</p>');
        console.log('QA measured slow requests', JSON.stringify(result.slowRequests));
        console.log('QA redacted browser faults', JSON.stringify(result.faults.reduce((out, x) => {
            const key = [x.type, x.scope, x.category, x.status].filter(Boolean).join('/');
            out[key] = (out[key] || 0) + 1;
            return out;
        }, {})));
        console.log('QA sanitized isolated JavaScript faults',
            JSON.stringify(faults.filter(fault => fault.type === 'pageerror' || fault.category === 'unclassified')));
        for (const x of entries) console.log('QA', x.status, x.name, x.ms + ' ms', x.error || '');
    }
    assert.ok(entries.length && entries.every(x => x.status === 'PASS'), 'One or more browser checks failed; inspect QA report');
}

async function geometry(page) {
    return page.evaluate(() => ({
        width: innerWidth,
        content: document.documentElement.scrollWidth,
        direction: getComputedStyle(document.body).direction
    }));
}

async function publicAudit() {
    const origin = 'https://rateme.ly';
    await audit('public-production', async ({ browser, check, capture, out }) => {
        // Public and read-only. No accounts, cookies supplied by a fixture, or mutation calls.
        for (const [label, size] of Object.entries(cfg.viewports)) {
            const context = await browser.newContext({ viewport: size, isMobile: size.width <= 768,
                hasTouch: size.width <= 768, serviceWorkers: 'block' });
            try {
                await context.route('**/*', r => ['GET', 'HEAD'].includes(r.request().method()) ? r.continue() : r.abort());
                const page = await context.newPage();
                capture(page, origin);
                for (const route of ['/', '/register', '/login', '/admin-login']) {
                    await check(label + ' ' + route, async () => {
                        assert.equal((await page.goto(origin + route, { waitUntil: 'domcontentloaded', timeout: cfg.timeout })).status(), 200);
                        const g = await geometry(page);
                        if (g.content > g.width + 1) {
                            await page.screenshot({ path: join(out, label + '-' + (route.slice(1) || 'home') + '-overflow.png') });
                        }
                        assert.equal(g.direction, 'rtl');
                        assert.ok(g.content <= g.width + 1, 'Horizontal overflow');
                    });
                }
            } finally {
                await context.close();
            }
        }
    });
}

async function fixtureAudit({ app, api, admin, tenant, other, product, branch, db, storageCalls }) {
    assert.equal(process.env.QA_PLAYWRIGHT_FIXTURE, '1');
    assert.equal(new URL(process.env.TEST_DATABASE_URL).hostname, '127.0.0.1');
    const tls = process.env.FINAL_ACCEPTANCE_TLS_DIR;
    const server = createServer({
        key: await readFile(join(tls, 'key.pem')),
        cert: await readFile(join(tls, 'cert.pem'))
    }, app);
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const origin = 'https://127.0.0.1:' + server.address().port;
    try {
        await audit('isolated-fixtures', async ({ browser, check, capture, out }) => {
            async function open(viewport = cfg.viewports.laptop) {
                const context = await browser.newContext({ ignoreHTTPSErrors: true,
                    viewport, serviceWorkers: 'block' });
                const page = await context.newPage();
                page.setDefaultTimeout(cfg.timeout);
                capture(page, origin);
                return { context, page };
            }
            async function signIn(page, kind) {
                const platform = kind === 'admin';
                await page.goto(origin + (platform ? '/admin-login' : '/login'));
                await page.locator(platform ? '#username' : '#phone').fill(platform ? 'fixture-admin' : '0910000001');
                await page.locator('#password').fill(platform ? 'fixture-admin-password' : 'fixture-sign-in-password');
                await Promise.all([
                    page.waitForURL(platform ? '**/admin' : '**/dashboard'),
                    page.locator(platform ? '#adminLoginBtn' : '#loginBtn').click()
                ]);
            }
            async function endpoint(context, path, status) {
                const response = await context.request.get(origin + path, { headers: { 'if-none-match': '*' } });
                assert.equal(response.status(), status);
                assert.equal(response.headers()['cache-control'], 'no-store');
                return response;
            }
            for (const [label, viewport] of Object.entries(cfg.viewports)) {
                await check('isolated public pages RTL and width ' + label, async () => {
                    const context = await browser.newContext({ ignoreHTTPSErrors: true, viewport });
                    try {
                        const page = await context.newPage();
                        capture(page, origin);
                        for (const route of ['/', '/register', '/login', '/admin-login']) {
                            assert.equal((await page.goto(origin + route, { waitUntil: 'domcontentloaded' })).status(), 200);
                            const bounds = await geometry(page);
                            assert.equal(bounds.direction, 'rtl');
                            assert.ok(bounds.content <= bounds.width + 1);
                        }
                    } finally { await context.close(); }
                });
            }
            await check('restaurant sign-in, protected reads, UI navigation and logout', async () => {
                const { context, page } = await open();
                try {
                    await signIn(page, 'restaurant');
                    for (const section of ['restaurantSection', 'branchesSection', 'productsSection']) {
                        await page.locator('[data-section=' + section + ']').click();
                        await page.locator('#' + section).waitFor({ state: 'visible' });
                    }
                    for (const path of ['/api/restaurant/me', '/api/branches', '/api/products', '/api/subscription']) {
                        await endpoint(context, path, 200);
                    }
                    assert.ok((await context.cookies()).some(x => x.httpOnly && x.secure));
                    await endpoint(context, '/api/admin/dashboard', 401);
                    await Promise.all([page.waitForURL('**/login'), page.locator('#logoutBtn').click()]);
                    await endpoint(context, '/api/products', 401);
                } finally { await context.close(); }
            });
            await check('admin sign-in, billing/settings reads and logout', async () => {
                const { context, page } = await open();
                try {
                    await signIn(page, 'admin');
                    for (const path of ['/api/admin/dashboard', '/api/admin/plans', '/api/admin/platform-settings']) {
                        await endpoint(context, path, 200);
                    }
                    await endpoint(context, '/api/products', 401);
                    await Promise.all([page.waitForURL('**/admin-login'), page.locator('#logoutBtn').click()]);
                    await endpoint(context, '/api/admin/dashboard', 401);
                } finally { await context.close(); }
            });
            await check('saving restaurant name updates the heading without reloading', async () => {
                const { context, page } = await open();
                try {
                    await signIn(page, 'restaurant');
                    await page.locator('[data-section=restaurantSection]').click();
                    const name = page.locator('#restaurantName');
                    await page.waitForFunction(() => Boolean(document.querySelector('#restaurantName')?.value));
                    await name.fill('Synthetic renamed restaurant');
                    const [response] = await Promise.all([
                        page.waitForResponse(r => r.request().method() === 'PUT' && r.url().endsWith('/api/restaurant/me')),
                        page.locator('#saveRestaurantBtn').click()
                    ]);
                    assert.equal(response.status(), 200);
                    await page.getByRole('heading', { name: /Synthetic renamed restaurant/ }).waitFor();
                } finally { await context.close(); }
            });
            await check('hidden product status remains visible to its owner', async () => {
                const { context, page } = await open();
                await db.query('UPDATE products SET is_visible=false WHERE id=$1', [product.id]);
                try {
                    await signIn(page, 'restaurant');
                    await page.locator('[data-section=productsSection]').click();
                    const badge = page.getByRole('row').filter({ hasText: 'Fixture product' }).getByText(/مخفي/);
                    await badge.waitFor({ state: 'attached' });
                    if (!await badge.isVisible()) {
                        await page.screenshot({ path: join(out, 'hidden-product-status.png') });
                    }
                    assert.ok(await badge.isVisible(), 'The hidden item must display a status badge');
                } finally {
                    await context.close();
                    await db.query('UPDATE products SET is_visible=true WHERE id=$1', [product.id]);
                }
            });
            async function registerInBrowser(context, page, phone, password) {
                await page.goto(origin + '/register?plan=basic');
                await page.locator('#restaurantName').fill('Synthetic QA registration');
                await page.locator('#phone').fill(phone);
                await page.locator('#password').fill(password);
                await page.locator('#confirmPassword').fill(password);
                const [created] = await Promise.all([
                    page.waitForResponse(r => r.request().method() === 'POST' && r.url().endsWith('/api/register')),
                    page.locator('#registerBtn').click()
                ]);
                return created.status();
            }
            await check('registration, automatic main branch, configured seven-day trial and duplicate phone', async () => {
                await db.query('UPDATE platform_settings SET trial_days=7');
                const { context, page } = await open();
                try {
                    assert.equal(await registerInBrowser(context, page, '0910000113', 'Synthetic-QA-431!'), 200);
                    await page.waitForURL('**/dashboard');
                    const list = await (await endpoint(context, '/api/branches', 200)).json();
                    assert.equal(list.branches.filter(x => x.is_main).length, 1);
                    const trial = (await (await endpoint(context, '/api/subscription', 200)).json()).subscription;
                    assert.equal(trial.status, 'trial');
                    assert.equal((Date.parse(trial.ends_at) - Date.parse(trial.starts_at)) / 86400000, 7);
                    const second = await open();
                    try {
                      assert.equal(await registerInBrowser(second.context, second.page, '0910000113', 'Synthetic-QA-431!'), 409);
                    } finally { await second.context.close(); }
                } finally { await context.close(); }
            });
            for (const [name, phone, password] of [
                ['invalid phone', 'bad-phone', 'Synthetic-QA-431!'],
                ['weak password', '0910000114', 'x']
            ]) {
                await check('registration rejects ' + name, async () => {
                    const { context, page } = await open();
                    try {
                        const status = name === 'weak password'
                            ? (await api('/api/register', { method: 'POST', body: {
                                restaurant_name: 'Synthetic invalid QA', phone, password
                            } })).status
                            : await registerInBrowser(context, page, phone, password);
                        console.log('QA synthetic registration validation', name, status);
                        assert.ok([400, 422].includes(status), 'Expected validation to reject synthetic input');
                    } finally { await context.close(); }
                });
            }
            await check('owner product price edit and cross-tenant read/write isolation', async () => {
                const { context, page } = await open();
                try {
                    await signIn(page, 'restaurant');
                    await page.locator('[data-section=productsSection]').click();
                    await page.locator('#productsTableBody [data-action=openEditModal]').first().click();
                    await page.locator('#prodPrice').fill('12.35');
                    const [response] = await Promise.all([
                        page.waitForResponse(r => r.request().method() === 'PUT' && r.url().endsWith('/api/products/' + product.id)),
                        page.locator('#productForm button[type=submit]').click()
                    ]);
                    assert.equal(response.status(), 200);
                    const own = await endpoint(context, '/api/products', 200);
                    assert.equal(Number((await own.json()).products.find(x => x.id === product.id).price), 12.35);
                    const foreignProducts = await api('/api/products', { token: other.token });
                    assert.ok(!foreignProducts.json.products.some(x => x.id === product.id));
                    const update = await api('/api/products/' + product.id, {
                        method: 'PUT', token: other.token,
                        body: { name: 'Synthetic blocked cross-tenant update', price: 5, is_visible: true }
                    });
                    assert.equal(update.status, 404);
                } finally { await context.close(); }
            });
            await check('restaurant login failures use the same public response', async () => {
                const attempt = phone => api('/api/login', {
                    method: 'POST', body: { phone, password: 'synthetic-wrong-password' }
                });
                const samples = { existing: [], unknown: [] };
                for (let pair = 0; pair < 4; pair += 1) {
                    const kinds = pair % 2 ? ['unknown', 'existing'] : ['existing', 'unknown'];
                    const responses = {};
                    for (const kind of kinds) {
                        const start = performance.now();
                        responses[kind] = await attempt(kind === 'existing' ? '0910000001' : '0910000999');
                        samples[kind].push(Math.round(performance.now() - start));
                        assert.equal(responses[kind].status, 401);
                    }
                    assert.deepEqual(responses.existing.json, responses.unknown.json);
                }
                console.log('QA isolated login timings ms', JSON.stringify(samples));
            });
            await check('trial expiry returned by API is visible to the owner', async () => {
                const { context, page } = await open();
                try {
                    assert.equal(await registerInBrowser(context, page, '0910000116', 'Synthetic-QA-431!'), 200);
                    await page.waitForURL('**/dashboard');
                    const trial = (await (await endpoint(context, '/api/subscription', 200)).json()).subscription;
                    assert.equal(trial.status, 'trial');
                    assert.ok(Number.isFinite(Date.parse(trial.ends_at)));
                    await page.locator('[data-section=restaurantSection]').click();
                    const box = page.locator('#subscriptionInfo');
                    await box.getByText('تجريبي', { exact: true }).waitFor();
                    assert.match(await box.innerText(), /ينتهي|متبق|تاريخ الانتهاء|أيام/);
                } finally { await context.close(); }
            });
            await check('restaurant profile rejects and does not store a non-URL map field', async () => {
                const options = { token: tenant.token };
                const current = await api('/api/restaurant/me', options);
                assert.equal(current.status, 200);
                const original = current.json.restaurant;
                const save = body => api('/api/restaurant/me', { ...options, method: 'PUT', body });
                try {
                    const result = await save({ ...original, google_maps_url: 'not a url' });
                    const after = await api('/api/restaurant/me', options);
                    assert.equal(after.status, 200);
                    const persisted = after.json.restaurant.google_maps_url === 'not a url';
                    console.log('QA restaurant map field HTTP/persisted', result.status, persisted);
                    assert.ok([400, 422].includes(result.status) && !persisted);
                } finally {
                    assert.equal((await save(original)).status, 200);
                }
            });
            await check('branch names remain unique for concurrent whitespace and case variants', async () => {
                const create = (name, token = tenant.token) => api('/api/branches', {
                    method: 'POST', token, body: { name }
                });
                const results = await Promise.all([create('Synthetic same-name branch'), create(' synthetic   SAME-NAME branch ')]);
                assert.deepEqual(results.map(result => result.status).sort(), [200, 409]);
                const branch = results.find(result => result.status === 200).json.branch;
                const rename = name => api('/api/branches/' + branch.id, {
                    method: 'PUT', token: tenant.token, body: { name }
                });
                assert.equal((await rename(branch.name)).json.branch.slug, branch.slug);
                const second = await create('Other synthetic branch');
                assert.equal(second.status, 200);
                assert.equal((await rename(second.json.branch.name)).status, 409);
                assert.equal((await create(branch.name, other.token)).status, 200);
            });
            for (const [label, size] of Object.entries(cfg.viewports)) {
                await check('authenticated dashboard layout ' + label, async () => {
                    const { context, page } = await open();
                    try {
                        await page.setViewportSize(size);
                        await signIn(page, 'restaurant');
                        await endpoint(context, '/api/dashboard/stats', 200);
                        const bounds = await geometry(page);
                        assert.equal(bounds.direction, 'rtl');
                        assert.ok(bounds.content <= bounds.width + 1, 'Horizontal overflow');
                    } finally { await context.close(); }
                });
            }
            const links = {};
            const qrCases = [
                ['restaurant', '[data-section=qrSection]', '#restaurantQrContainer', '#downloadQrBtn'],
                ['branch', '.branch-qr-btn', '#qrContainer', '#downloadBranchQrBtn']
            ];
            for (const [kind, trigger, container, button] of qrCases) {
                await check(kind + ' QR render, image decode and download', async () => {
                    const { context, page } = await open();
                    try {
                        await signIn(page, 'restaurant');
                        if (kind === 'branch') await page.locator('[data-section=branchesSection]').click();
                        await page.locator(trigger).first().click();
                        await page.locator(container + ' canvas, ' + container + ' svg').first().waitFor({ state: 'visible' });
                        const qr = join(out, kind + '-qr.png');
                        const [download] = await Promise.all([page.waitForEvent('download'), page.locator(button).click()]);
                        assert.match(download.suggestedFilename(), /\.png$/i);
                        await download.saveAs(qr);
                        const url = new URL(execFileSync('zbarimg', ['--quiet', '--raw', qr], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim());
                        assert.equal(url.origin, origin);
                        assert.equal(url.pathname, '/review');
                        assert.ok(url.searchParams.get('slug'));
                        assert.equal(url.searchParams.has('branch'), kind === 'branch');
                        links[kind] = url.href;
                    } finally { await context.close(); }
                });
            }
            await check('customer validation, review submit, duplicate and analytics', async () => {
                const profile = await api('/api/restaurant/me', { token: tenant.token });
                const fallback = origin + '/review?slug=' + encodeURIComponent(profile.json.restaurant.slug);
                const { context, page } = await open();
                try {
                    await page.goto(links.branch || links.restaurant || fallback);
                    await page.locator('[data-action=openReviewModal]').first().click();
                    assert.equal(await page.getByLabel('اسمك (اختياري)').evaluate(x => x.validity.valueMissing), false);
                    await page.getByLabel('اسمك (اختياري)').fill('   ');
                    if (await page.locator('#branchSelect').isVisible()) await page.locator('#branchSelect').selectOption({ index: 1 });
                    const [sent] = await Promise.all([
                        page.waitForResponse(r => r.request().method() === 'POST' && r.url().endsWith('/reviews')),
                        page.locator('#reviewForm button[type=submit]').click()
                    ]);
                    assert.equal(sent.status(), 200);
                    await page.locator('#thankYouModal').waitFor({ state: 'visible' });
                    await page.reload();
                    await page.locator('[data-action=openReviewModal]').first().click();
                    await page.getByLabel('اسمك (اختياري)').fill('');
                    if (await page.locator('#branchSelect').isVisible()) await page.locator('#branchSelect').selectOption({ index: 1 });
                    const [duplicate] = await Promise.all([
                        page.waitForResponse(r => r.request().method() === 'POST' && r.url().endsWith('/reviews')),
                        page.locator('#reviewForm button[type=submit]').click()
                    ]);
                    assert.equal(duplicate.status(), 409);
                    await page.locator('#toast-container .toast').waitFor({ state: 'visible' });
                    const anonymous = await api('/api/products/' + product.id + '/reviews', { token: tenant.token });
                    assert.equal(anonymous.status, 200);
                    assert.equal(anonymous.json.reviews[0].customer_name, null);
                    const rated = await api('/api/products/' + product.id + '/rating-summary');
                    assert.equal(Number(rated.json.summary.total_reviews), 1);
                    for (const field of ['avg_taste', 'avg_presentation', 'avg_price', 'avg_rating']) {
                        assert.equal(Number(rated.json.summary[field]), 5);
                    }
                    const stats = await api('/api/dashboard/stats', { token: tenant.token });
                    assert.equal(Number(stats.json.stats.total_reviews), 1);
                    const point = await api('/api/dashboard/branch-stats', { token: tenant.token });
                    assert.equal(Number(point.json.branches.find(x => x.id === branch.id).avg_rating), 5);
                    assert.equal((await api('/api/admin/dashboard', { token: admin })).status, 200);
                } finally { await context.close(); }
            });
            await check('public review footer image decodes and renders', async () => {
                const { context, page } = await open();
                try {
                    assert.ok(links.restaurant, 'Requires the exported synthetic restaurant QR');
                    await page.goto(links.restaurant, { waitUntil: 'load' });
                    const logo = page.locator('footer').getByRole('img', { name: 'Rate Me' });
                    assert.ok(await logo.evaluate(image => image.complete && image.naturalWidth > 0));
                } finally { await context.close(); }
            });
            await check('Arabic review comment placeholder is correctly worded', async () => {
                const { context, page } = await open();
                try {
                    assert.ok(links.restaurant, 'Requires the exported synthetic restaurant QR');
                    await page.goto(links.restaurant);
                    await page.locator('[data-action=openReviewModal]').first().click();
                    const comment = page.locator('#reviewComment');
                    await comment.waitFor({ state: 'visible' });
                    assert.doesNotMatch(await comment.getAttribute('placeholder'), /رأيك وجد المنتج/);
                } finally { await context.close(); }
            });
            for (const [label, params] of [
                ['missing restaurant', ''],
                ['unknown restaurant', '?slug=synthetic-unknown-qa'],
                ['unknown branch', null]
            ]) {
                await check('invalid review link displays explanatory state: ' + label, async () => {
                    const { context, page } = await open();
                    try {
                        const url = new URL('/review' + (params || ''), origin);
                        if (params === null) {
                            const own = await api('/api/restaurant/me', { token: tenant.token });
                            url.searchParams.set('slug', own.json.restaurant.slug);
                            url.searchParams.set('branch', 'synthetic-unknown-branch');
                        }
                        await page.goto(url.href);
                        await page.getByRole('alert').filter({ hasText: /غير صالح|غير موجود/ })
                            .waitFor({ state: 'visible' });
                        assert.equal(await page.locator('[data-action=openReviewModal]').count(), 0);
                    } finally { await context.close(); }
                });
            }
            await check('mixed historical and new review averages without early rounding', async () => {
                const { randomUUID } = require('node:crypto');
                const historical = [1, 2, 2];
                await db.query(`
                    INSERT INTO reviews(product_id,branch_id,device_token,idempotency_key,rating,
                        taste_rating,presentation_rating,price_rating,customer_name,created_at)
                    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'Synthetic historical QA',now()-interval '3 days')
                `, [product.id, branch.id, randomUUID(), randomUUID(), Math.round(5/3), ...historical]);
                const productSummary = await api('/api/products/' + product.id + '/rating-summary');
                const result = productSummary.json.summary;
                const expected = (5 + 5 + 5 + historical.reduce((sum, value) => sum + value, 0)) / 6;
                const rounded = Math.round(expected * 100) / 100;
                assert.equal(Number(result.total_reviews), 2);
                assert.equal(Number(result.avg_taste), 3);
                assert.equal(Number(result.avg_presentation), 3.5);
                assert.equal(Number(result.avg_price), 3.5);
                const restaurant = (await api('/api/dashboard/stats', { token: tenant.token })).json;
                const branches = (await api('/api/dashboard/branch-stats', { token: tenant.token })).json.branches;
                assert.equal(Number(restaurant.stats.total_reviews), 2);
                assert.equal(restaurant.bestProduct.name, 'Fixture product');
                console.log('QA analytics overall actual/expected', Number(result.avg_rating), rounded,
                    'restaurant', Number(restaurant.stats.avg_rating),
                    'branch', Number(branches.find(x => x.id === branch.id).avg_rating));
                assert.deepEqual({
                    product: Number(result.avg_rating),
                    restaurant: Number(restaurant.stats.avg_rating),
                    branch: Number(branches.find(x => x.id === branch.id).avg_rating)
                }, { product: rounded, restaurant: rounded, branch: rounded });
            });
            await check('weighted branches, empty products, best product and date filters', async () => {
                const { randomUUID } = require('node:crypto');
                const { rows: [point] } = await db.query(
                    "INSERT INTO branches (restaurant_id,name,slug) VALUES ($1,'Synthetic weighted branch','weighted-qa') RETURNING id",
                    [tenant.restaurant]);
                const { rows: [best, empty] } = await db.query(
                    "INSERT INTO products (restaurant_id,name) VALUES ($1,'Synthetic best product'),($1,'Synthetic empty product') RETURNING id",
                    [tenant.restaurant]);
                await db.query(`
                    INSERT INTO reviews(product_id,branch_id,device_token,idempotency_key,rating,
                        taste_rating,presentation_rating,price_rating,customer_name,created_at)
                    VALUES ($1,$2,$3,$4,5,5,5,5,'Synthetic old review',now()-interval '40 days')
                `, [best.id, point.id, randomUUID(), randomUUID()]);
                const { context, page } = await open();
                try {
                    await signIn(page, 'restaurant');
                    const get = async path => (await endpoint(context, path, 200)).json();
                    const dashboard = await get('/api/dashboard/stats');
                    const branches = await get('/api/dashboard/branch-stats');
                    const publicSummary = await context.request.get(origin + '/api/products/' + empty.id + '/rating-summary');
                    assert.equal(publicSummary.status(), 200);
                    const unrated = await publicSummary.json();
                    const oldReviews = '/api/products/' + best.id + '/reviews';
                    const all = await get(oldReviews);
                    const filtered = await get(oldReviews + '?period=month');
                    assert.deepEqual({
                        restaurant: Number(dashboard.stats.avg_rating),
                        best: dashboard.bestProduct.name,
                        originalBranch: Number(branches.branches.find(item => item.id === branch.id).avg_rating),
                        otherBranch: Number(branches.branches.find(item => item.id === point.id).avg_rating),
                        unrated: unrated.summary.avg_rating,
                        all: all.reviews.length,
                        filtered: filtered.reviews.length
                    }, { restaurant: 3.89, best: 'Synthetic best product', originalBranch: 3.33,
                        otherBranch: 5, unrated: null, all: 1, filtered: 0 });
                } finally { await context.close(); }
            });
            await check('reject negative product price on creation and update', async () => {
                const path = '/api/products/' + product.id;
                const body = { name: 'Synthetic negative price QA', price: -5, is_visible: true };
                const create = await api('/api/products', { method: 'POST', token: tenant.token, body });
                const update = await api(path, { method: 'PUT', token: tenant.token, body });
                const own = await api('/api/products', { token: tenant.token });
                assert.equal(own.status, 200);
                const persisted = own.json.products.filter(item => Number(item.price) === -5).length;
                console.log('QA negative price synthetic HTTP create/update/persisted', create.status, update.status, persisted);
                assert.deepEqual({
                    createRejected: [400, 422].includes(create.status),
                    updateRejected: [400, 422].includes(update.status),
                    persisted
                }, { createRejected: true, updateRejected: true, persisted: 0 });
            });

            await check('administrator confirms all plans, retries payment, renews, downloads and refunds', async () => {
                const { context, page } = await open();
                const products = [
                    ['basic', 'أساسية', 19.25],
                    ['professional', 'احترافية', 37.25],
                    ['restaurants', 'سلاسل المطاعم', 73.25]
                ];
                const targets = [];
                for (const [plan, label, price] of products) {
                    if (plan === 'basic') await db.query('UPDATE plans SET display_name=$1,price=$2 WHERE name=$3', [label, price, plan]);
                    else await db.query('INSERT INTO plans(name,display_name,price) VALUES($1,$2,$3)', [plan, label, price]);
                    const name = 'Synthetic billing ' + plan;
                    const { rows: [target] } = await db.query(`
                        WITH restaurant AS (INSERT INTO restaurants(name,slug) VALUES($1,$2) RETURNING id)
                        INSERT INTO subscriptions(restaurant_id,plan_id,status,payment_status)
                        SELECT restaurant.id,p.id,'pending','pending' FROM restaurant CROSS JOIN plans p WHERE p.name=$2
                        RETURNING id, plan_id
                    `, [name, plan]);
                    targets.push({ ...target, name, price });
                }
                try {
                    await signIn(page, 'admin');
                    await page.locator('[data-section=restaurantsSection]').click();
                    const modal = page.locator('#subscriptionModal');
                    const row = target => page.getByRole('row').filter({ hasText: target.name });
                    async function submit(target, action, reference, status = 200, refund = false) {
                        await row(target).getByRole('button', { name: 'إدارة' }).click();
                        await modal.getByRole('button', { name: 'الاشتراك', exact: true }).click();
                        await modal.locator('#subscriptionPlan').selectOption(target.plan_id);
                        await modal.getByLabel('عملية الدفع').selectOption(action);
                        await modal.locator('#paymentReference').fill(reference);
                        if (refund) {
                            await modal.locator('#subscriptionStatus').selectOption('suspended');
                            await modal.locator('#paymentStatus').selectOption('refunded');
                        }
                        const reload = status === 200 ? page.waitForResponse(r =>
                            r.request().method() === 'GET' && r.url().endsWith('/api/admin/restaurants')) : null;
                        const [response] = await Promise.all([
                            page.waitForResponse(r => r.request().method() === 'PUT' && r.url().endsWith('/api/admin/subscriptions/' + target.id)),
                            modal.getByRole('button', { name: 'حفظ التغييرات' }).click()
                        ]);
                        assert.equal(response.status(), status);
                        if (reload) await reload;
                        else await modal.locator('#closeSubscriptionModal').click();
                        await modal.waitFor({ state: 'hidden' });
                        return (await response.json()).subscription;
                    }
                    for (const [i, target] of targets.entries()) {
                        const confirmed = await submit(target, 'confirm', 'synthetic-browser-payment-' + i);
                        assert.equal(confirmed.status, 'active');
                        assert.equal(confirmed.payment_status, 'paid');
                    }
                    const basic = targets[0];
                    const renewalTarget = targets[1];
                    const other = targets[2];
                    await submit(other, 'renew', 'synthetic-browser-payment-0', 409);
                    const repeated = await submit(basic, 'confirm', 'synthetic-browser-payment-0');
                    assert.equal(repeated.payment_status, 'paid');
                    const renewed = await submit(renewalTarget, 'renew', 'synthetic-browser-renewal');
                    const replayed = await submit(renewalTarget, 'renew', 'synthetic-browser-renewal');
                    assert.equal(replayed.ends_at, renewed.ends_at);
                    const [download, pdf] = await Promise.all([
                        page.waitForEvent('download', { timeout: 30000 }),
                        page.waitForResponse(r => r.url().endsWith('/api/admin/subscriptions/' + renewalTarget.id + '/invoice'), { timeout: 30000 }),
                        row(renewalTarget).getByRole('button', { name: 'فاتورة' }).click()
                    ]);
                    assert.equal(pdf.status(), 200);
                    assert.match(download.suggestedFilename(), /\.pdf$/i);
                    const bytes = await pdf.body();
                    assert.equal(bytes.subarray(0, 5).toString(), '%PDF-');
                    const contents = execFileSync('pdftotext', ['-', '-'], { input: bytes, encoding: 'utf8' });
                    assert.match(contents, /[\u0600-\u06ff]/u);
                    assert.ok(contents.includes(renewalTarget.price.toFixed(2)));
                    const refunded = await submit(renewalTarget, '', 'synthetic-browser-renewal', 200, true);
                    assert.deepEqual([refunded.status, refunded.payment_status], ['suspended', 'refunded']);
                    const operations = await db.query("SELECT count(*)::int AS total FROM subscription_payment_operations WHERE payment_reference LIKE 'synthetic-browser-%'");
                    assert.equal(operations.rows[0].total, 4);
                    assert.equal((await api('/api/admin/subscriptions/' + basic.id + '/invoice', { token: tenant.token })).status, 401);
                } finally { await context.close(); }
            });
            await check('restaurant logo uploads, persists, replaces and removes through the browser', async () => {
                const { context, page } = await open();
                const sharp = require('sharp');
                const start = storageCalls.length;
                const keyOf = value => new URL(value).pathname.split('/fixture-images/')[1];
                try {
                    await context.route('https://staging-storage.invalid/**', async route => {
                        const key = keyOf(route.request().url());
                        const upload = storageCalls.slice(start).find(call => call.method === 'POST' && call.path.endsWith('/' + key));
                        if (!upload) return route.abort();
                        const bytes = upload.body instanceof FormData
                            ? Buffer.from(await [...upload.body.values()].find(value => value instanceof Blob).arrayBuffer())
                            : Buffer.from(upload.body);
                        assert.equal((await sharp(bytes).metadata()).format, 'webp');
                        await route.fulfill({ contentType: 'image/webp', body: bytes });
                    });
                    await signIn(page, 'restaurant');
                    const showRestaurant = () => page.locator('[data-section=restaurantSection]').click();
                    await showRestaurant();
                    await page.waitForFunction(() => Boolean(document.querySelector('#restaurantName')?.value));
                    const file = page.locator('#restaurantLogoFile');
                    const submit = () => page.locator('#saveRestaurantBtn').click();
                    for (const [name, mimeType, buffer, message] of [
                        ['invalid.gif', 'image/gif', Buffer.from('synthetic'), /صيغة الملف غير مدعومة/],
                        ['oversized.png', 'image/png', Buffer.alloc(5 * 1024 * 1024 + 1), /حجم الصورة يتجاوز/]
                    ]) {
                        await file.setInputFiles({ name, mimeType, buffer });
                        await submit();
                        await page.getByText(message).waitFor({ state: 'visible' });
                    }
                    assert.equal(storageCalls.length, start);
                    async function save() {
                        const [response] = await Promise.all([
                            page.waitForResponse(r => r.request().method() === 'PUT' && r.url().endsWith('/api/restaurant/me')),
                            submit()
                        ]);
                        assert.equal(response.status(), 200);
                        return (await response.json()).restaurant;
                    }
                    async function putLogo(color) {
                        const buffer = await sharp({ create: { width: 80, height: 80, channels: 3, background: color } }).png().toBuffer();
                        await file.setInputFiles({ name: 'logo.png', mimeType: 'image/png', buffer });
                        return save();
                    }
                    const first = await putLogo('navy');
                    const decoded = id => page.waitForFunction(selector => {
                        const image = document.querySelector(selector);
                        return image?.complete && image.naturalWidth === 80;
                    }, id);
                    await decoded('#restaurantLogoPreview');
                    await page.reload();
                    await showRestaurant();
                    await decoded('#restaurantLogoPreview');
                    await page.goto(origin + '/review?slug=' + encodeURIComponent(first.slug));
                    await decoded('#restaurantLogo');
                    await page.goto(origin + '/dashboard');
                    await showRestaurant();
                    await decoded('#restaurantLogoPreview');
                    const second = await putLogo('orange');
                    assert.notEqual(first.logo_url, second.logo_url);
                    await page.getByRole('checkbox', { name: 'إزالة الشعار الحالي عند الحفظ' }).check();
                    assert.equal((await save()).logo_url, null);
                    const removals = storageCalls.slice(start).filter(call => call.method === 'DELETE')
                        .flatMap(call => JSON.parse(call.body).prefixes);
                    assert.deepEqual(removals, [first, second].map(item => keyOf(item.logo_url)));
                } finally { await context.close(); }
            });
            await check('browser uploads, replaces and removes a product image in disposable Storage', async () => {
                const { context, page } = await open();
                const sharp = require('sharp');
                const name = 'Synthetic product image QA';
                const storedBytes = async call => call.body instanceof FormData
                    ? Buffer.from(await [...call.body.values()].find(value => value instanceof Blob).arrayBuffer())
                    : Buffer.from(call.body);
                const start = storageCalls.length;
                try {
                    await context.route('https://staging-storage.invalid/**', async route => {
                        const key = new URL(route.request().url()).pathname.split('/fixture-images/')[1];
                        const upload = storageCalls.slice(start).find(call => call.method === 'POST' && call.path.endsWith('/' + key));
                        if (!upload) return route.abort();
                        await route.fulfill({ contentType: 'image/webp', body: await storedBytes(upload) });
                    });
                    await signIn(page, 'restaurant');
                    await page.locator('[data-section=productsSection]').click();
                    await page.getByRole('button', { name: 'إضافة منتج' }).click();
                    const modal = page.locator('#productModal');
                    await modal.locator('#prodName').fill(name);
                    await modal.locator('#prodPrice').fill('0');
                    const row = page.getByRole('row').filter({ hasText: name });
                    async function saveImage(color, method) {
                        const buffer = await sharp({ create: { width: 1500, height: 100, channels: 3, background: color } }).png().toBuffer();
                        await modal.locator('input[type=file]').setInputFiles({ name: 'fixture.png', mimeType: 'image/png', buffer });
                        const [saved] = await Promise.all([
                            page.waitForResponse(response => response.request().method() === method &&
                                new URL(response.url()).pathname.startsWith('/api/products')),
                            modal.getByRole('button', { name: 'حفظ المنتج' }).click()
                        ]);
                        assert.equal(saved.status(), 200);
                        const { product: item } = await saved.json();
                        assert.equal(Number(item.price), 0);
                        const key = new URL(item.image_url).pathname.split('/fixture-images/')[1];
                        const savedCall = storageCalls.slice(start).find(call => call.method === 'POST' && call.path.endsWith('/' + key));
                        assert.ok(savedCall);
                        const meta = await sharp(await storedBytes(savedCall)).metadata();
                        assert.deepEqual([meta.format, meta.width], ['webp', 1200]);
                        await modal.waitFor({ state: 'hidden' });
                        await page.waitForFunction(url => [...document.images].some(image =>
                            image.src === url && image.complete && image.naturalWidth === 1200), item.image_url);
                        return item;
                    }
                    const first = await saveImage('navy', 'POST');
                    await row.getByRole('button', { name: 'تعديل' }).click();
                    const second = await saveImage('orange', 'PUT');
                    assert.notEqual(first.image_url, second.image_url);
                    await row.getByRole('button', { name: 'حذف', exact: true }).click();
                    const [removed] = await Promise.all([
                        page.waitForResponse(response => response.request().method() === 'DELETE' &&
                            response.url().endsWith('/api/products/' + second.id)),
                        page.locator('#confirmModal').getByRole('button', { name: 'نعم، احذف' }).click()
                    ]);
                    assert.equal(removed.status(), 200);
                    const removals = storageCalls.slice(start).filter(call => call.method === 'DELETE')
                        .flatMap(call => JSON.parse(call.body).prefixes);
                    assert.deepEqual(removals, [first, second].map(item => new URL(item.image_url).pathname.split('/fixture-images/')[1]));
                } finally { await context.close(); }
            });

            await check('Arabic plan names match from landing to registration', async () => {
                const { context, page } = await open();
                try {
                    for (const [plan, label] of [['basic', 'الأساسية'], ['professional', 'الاحترافية'], ['restaurants', 'سلاسل المطاعم']]) {
                        await page.goto(origin);
                        await page.getByRole('heading', { name: label, exact: true }).waitFor({ state: 'visible' });
                        await page.locator('a[href="/register?plan=' + plan + '"]').click();
                        await page.waitForURL('**/register?plan=' + plan);
                        assert.equal(await page.locator('#selectedPlanName').textContent(), label);
                    }
                } finally { await context.close(); }
            });

            await check('review ordering uses original scores and Tripoli dates straddle midnight', async () => {
                const { context, page } = await open();
                const { randomUUID } = require('node:crypto');
                const { rows: [fixture] } = await db.query(
                    "INSERT INTO products(restaurant_id,name) VALUES($1,'Synthetic midnight product') RETURNING id",
                    [tenant.restaurant]);
                const times = ['2026-12-16T21:59:00Z', '2026-12-16T22:01:00Z'];
                await db.query(`
                    INSERT INTO reviews(product_id,branch_id,device_token,idempotency_key,rating,
                        taste_rating,presentation_rating,price_rating,customer_name,created_at)
                    VALUES ($1,$2,$3,$4,4,4,4,5,NULL,$5),
                           ($1,$2,$6,$7,4,4,4,3,'Synthetic named reviewer',$8)`,
                    [fixture.id, branch.id, randomUUID(), randomUUID(), times[0], randomUUID(), randomUUID(), times[1]]);
                try {
                    const path = '/api/products/' + fixture.id + '/reviews';
                    const read = sort => api(path + '?sort=' + sort, { token: tenant.token });
                    const high = (await read('highest')).json.reviews;
                    const low = (await read('lowest')).json.reviews;
                    assert.deepEqual(high.map(review => Number(review.rating)), [4.33, 3.67]);
                    assert.deepEqual(low.map(review => Number(review.rating)), [3.67, 4.33]);
                    await signIn(page, 'restaurant');
                    await page.locator('[data-section=productsSection]').click();
                    await page.getByRole('row').filter({ hasText: 'Synthetic midnight product' })
                        .getByRole('button', { name: 'التقييمات' }).click();
                    const modal = page.locator('#reviewsModal');
                    await modal.getByText('عميل بدون اسم', { exact: true }).waitFor();
                    await modal.getByText('Synthetic named reviewer', { exact: true }).waitFor();
                    const dates = await page.evaluate(values => values.map(value => new Date(value)
                        .toLocaleString('ar-LY', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Africa/Tripoli' })), times);
                    assert.notEqual(dates[0].split('،')[0], dates[1].split('،')[0]);
                    for (const date of dates) await modal.getByText(date, { exact: true }).waitFor();
                } finally { await context.close(); }
            });

            await check('central administration restaurants table and cards stay reachable across viewport sizes', async () => {
                const { context, page } = await open();
                try {
                    await signIn(page, 'admin');
                    await page.locator('[data-section=restaurantsSection]').click();
                    for (const viewport of Object.values(cfg.viewports)) {
                        await page.setViewportSize(viewport);
                        const card = page.locator('#restaurantsSection .card').first();
                        const wrapper = page.locator(viewport.width > 768 ? '.admin-table-responsive' : '#adminRestaurantsMobileList');
                        await wrapper.waitFor({ state: 'visible' });
                        const bounds = await card.boundingBox();
                        assert.ok(bounds.x >= -1 && bounds.x + bounds.width <= viewport.width + 1);
                        const action = wrapper.getByRole('button', { name: viewport.width > 768 ? 'إدارة' : 'إدارة الاشتراك', exact: true }).first();
                        await action.scrollIntoViewIfNeeded();
                        await action.click({ trial: true });
                        const actionBounds = await action.boundingBox();
                        assert.ok(actionBounds.x >= -1 && actionBounds.x + actionBounds.width <= viewport.width + 1);
                    }
                } finally { await context.close(); }
            });
            await check('desktop product controls remain in bounds at all widths and effective zoom levels', async () => {
                const { context, page } = await open();
                const fixtureName = 'طبق القبول العربي';
                const longName = fixtureName + ' ' + 'ساندويتش مشوي بالتوابل والأعشاب '.repeat(8);
                const { rows: [item] } = await db.query(
                    'INSERT INTO products(restaurant_id,name,price,is_visible) VALUES($1,$2,123.45,false) RETURNING id',
                    [tenant.restaurant, longName]);
                await db.query(`INSERT INTO reviews(product_id,branch_id,device_token,idempotency_key,rating,
                    taste_rating,presentation_rating,price_rating,customer_name)
                    VALUES($1,$2,$3,$4,4,5,4,3,'Synthetic layout')`,
                [item.id, branch.id, require('node:crypto').randomUUID(), require('node:crypto').randomUUID()]);
                try {
                    await signIn(page, 'restaurant');
                    await page.locator('[data-section=productsSection]').click();
                    const add = page.getByRole('button', { name: 'إضافة منتج' });
                    const desktopRow = page.getByRole('row').filter({ hasText: fixtureName });
                    const mobileCard = page.locator('#productsMobileList .mobile-product-card').filter({ hasText: fixtureName });
                    await page.setViewportSize({ width: 1024, height: 768 });
                    await desktopRow.waitFor();
                    await page.evaluate(() => document.body.classList.remove('restaurant-dashboard'));
                    await page.screenshot({ path: join(out, 'bug-18-before-1024.png') });
                    await page.evaluate(() => document.body.classList.add('restaurant-dashboard'));

                    const physical = [[1920,1080],[1600,900],[1536,864],[1440,900],[1366,768],[1280,720],[1024,768]];
                    const sizes = physical.flatMap(([width, height]) => [100,125,150].map(zoom => ({
                        width: Math.round(width * 100 / zoom), height: Math.round(height * 100 / zoom), label: width + '@' + zoom
                    })));
                    sizes.push(...[820, 900, 768, 390, 360].map(width => ({ width, height: 800, label: String(width) })));
                    for (const { width, height, label } of sizes) {
                        await page.setViewportSize({ width, height });
                        const bounds = await page.evaluate(() => {
                            const rect = selector => document.querySelector(selector).getBoundingClientRect().toJSON();
                            const wrapper = document.querySelector('#products .table-responsive');
                            return { add: rect('#addProductBtn'), main: rect('.main'), card: rect('#products'),
                                sidebar: rect('.sidebar'), wrapper: wrapper.getBoundingClientRect().toJSON(),
                                overflow: wrapper.scrollWidth > wrapper.clientWidth,
                                scrollable: getComputedStyle(wrapper).overflowX === 'auto',
                                edge: document.documentElement.clientWidth, rtl: getComputedStyle(document.body).direction };
                        });
                        assert.equal(bounds.rtl, 'rtl');
                        const inside = (rect, left, right) => rect.left >= left - 1 && rect.right <= right + 1;
                        assert.ok(inside(bounds.add, 0, bounds.edge), 'Add Product clipped ' + label);
                        assert.ok(inside(bounds.card, bounds.main.left, bounds.main.right), 'Product card exceeds main ' + label);
                        assert.ok(inside(bounds.card, 0, bounds.edge), 'Product card clipped ' + label);
                        if (width > 992) assert.ok(bounds.main.right <= bounds.sidebar.left + 1, 'Sidebar overlaps ' + label);
                        if (width > 768) {
                            assert.ok(inside(bounds.wrapper, bounds.card.left, bounds.card.right), 'Wrapper exceeds card ' + label);
                            if (bounds.overflow) assert.ok(bounds.scrollable, 'Table overflow is not scrollable ' + label);
                        }
                        const product = width > 768 ? desktopRow : mobileCard;
                        await product.getByText(/مخفي/).waitFor({ state: 'visible' });
                        for (const name of ['تعديل', 'حذف', 'التقييمات']) {
                            const button = product.getByRole('button', { name: new RegExp(name) });
                            await button.scrollIntoViewIfNeeded();
                            await button.click({ trial: true });
                            const rect = await button.boundingBox();
                            const container = await (width > 768
                                ? page.locator('#products .table-responsive')
                                : page.locator('#products')).boundingBox();
                            assert.ok(rect.x >= container.x - 2 &&
                                rect.x + rect.width <= Math.min(bounds.edge, container.x + container.width) + 2,
                            name + ' clipped ' + label);
                        }
                        if (['1920@100','1024@100','1280@150','390'].includes(label)) {
                            await add.scrollIntoViewIfNeeded();
                            await page.screenshot({ path: join(out, 'bug-18-after-' + label.replace('@','-') + '.png') });
                        }
                    }
                    console.log('QA products layout variants passed', sizes.length);
                } finally { await context.close(); }
            });

        });
    } finally {
        await new Promise(resolve => server.close(resolve));
    }
}

module.exports = { fixtureAudit };
if (require.main === module) publicAudit().catch(() => { process.exitCode = 1; });
