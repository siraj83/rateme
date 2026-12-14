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
    async function check(name, action) {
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
        page.on('response', async response => {
            const url = new URL(response.url());
            const local = url.origin === origin;
            if (response.status() >= 400) {
                faults.push({ type: 'http-error', scope: local ? 'application' : 'external',
                    route: local ? routeGroup(url) : 'external-resource', status: response.status() });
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
                route: local ? routeGroup(request.url()) : 'external-resource' });
        });
        page.on('pageerror', () => faults.push({ type: 'pageerror' }));
        page.on('console', message => {
            if (message.type() !== 'error') return;
            const detail = message.text();
            const category = /font|OTS parsing/i.test(detail) ? 'font'
                : /content security policy/i.test(detail) ? 'csp'
                : /failed to load resource|net::/i.test(detail) ? 'resource' : 'unclassified';
            faults.push({ type: 'console-error', category });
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
                    const own = await api('/api/restaurant/me', { token: tenant.token });
                    const customer = await api('/api/public/restaurant/' + encodeURIComponent(own.json.restaurant.slug));
                    assert.equal(customer.status, 200);
                    assert.ok(!customer.json.products.some(item => item.id === product.id));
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
                        const status = await registerInBrowser(context, page, phone, password);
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
                const existing = await attempt('0910000001');
                const unknown = await attempt('0910000999');
                assert.equal(existing.status, 401);
                assert.equal(unknown.status, 401);
                const identical = existing.json.message === unknown.json.message;
                console.log('QA isolated login failure messages identical', identical);
                assert.ok(identical, 'Login failures should not reveal whether the account exists');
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
            await check('observe duplicate branch name behavior on isolated fixtures', async () => {
                const body = { name: 'Synthetic same-name branch' };
                const create = () => api('/api/branches', { method: 'POST', token: tenant.token, body });
                const first = await create();
                const second = await create();
                console.log('QA duplicate branch name HTTP', first.status, second.status);
                assert.equal(first.status, 200);
                assert.ok([200, 400, 403, 409].includes(second.status));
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
                    assert.equal(await page.locator('#reviewerName').evaluate(x => x.validity.valueMissing), true);
                    await page.locator('#reviewerName').fill('Synthetic Browser QA');
                    if (await page.locator('#branchSelect').isVisible()) await page.locator('#branchSelect').selectOption({ index: 1 });
                    const [sent] = await Promise.all([
                        page.waitForResponse(r => r.request().method() === 'POST' && r.url().endsWith('/reviews')),
                        page.locator('#reviewForm button[type=submit]').click()
                    ]);
                    assert.equal(sent.status(), 200);
                    await page.locator('#thankYouModal').waitFor({ state: 'visible' });
                    await page.reload();
                    await page.locator('[data-action=openReviewModal]').first().click();
                    await page.locator('#reviewerName').fill('Synthetic Browser QA');
                    if (await page.locator('#branchSelect').isVisible()) await page.locator('#branchSelect').selectOption({ index: 1 });
                    const [duplicate] = await Promise.all([
                        page.waitForResponse(r => r.request().method() === 'POST' && r.url().endsWith('/reviews')),
                        page.locator('#reviewForm button[type=submit]').click()
                    ]);
                    assert.equal(duplicate.status(), 409);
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
                    assert.ok(await comment.isVisible());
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
                            url.searchParams.set('branch', '99999999');
                        }
                        const request = params === '' ? null : page.waitForResponse(response =>
                            new URL(response.url()).pathname.startsWith('/api/public/restaurant/'));
                        await page.goto(url.href);
                        if (request) assert.equal((await request).status(), 404);
                        assert.equal(await page.locator('[data-action=openReviewModal]').count(), 0);
                        const explanation = page.getByText(/رابط المطعم غير صحيح|لم يتم العثور على المطعم|الفرع المطلوب غير موجود/).first();
                        assert.ok(await explanation.isVisible(), 'Expected a visible and specific explanation for the invalid link');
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
            for (const imageType of ['logo', 'product']) {
                await check('browser upload and replacement of synthetic ' + imageType + ' image', async () => {
                    const { context, page } = await open();
                    const sharp = require('sharp');
                    const logo = imageType === 'logo';
                    const recordPath = logo ? '/api/restaurant/me' : '/api/products/' + product.id;
                    const options = { token: tenant.token };
                    const current = await api(logo ? recordPath : '/api/products', options);
                    const original = logo ? current.json.restaurant : current.json.products.find(x => x.id === product.id);
                    const field = logo ? 'logo_url' : 'image_url';
                    const file = logo ? '#restaurantLogoFile' : '#prodImageFile';
                    const save = logo ? '#saveRestaurantBtn' : '#productForm button[type=submit]';
                    const saved = [];
                    try {
                        await signIn(page, 'restaurant');
                        await page.locator(logo ? '[data-section=restaurantSection]' : '[data-section=productsSection]').click();
                        for (const color of ['navy', 'orange']) {
                            if (!logo) await page.locator('#productsTableBody [data-action=openEditModal]').first().click();
                            const png = await sharp({ create: { width: 1500, height: 100, channels: 3, background: color } }).png().toBuffer();
                            const priorCalls = storageCalls.length;
                            await page.locator(file).setInputFiles({ name: 'synthetic.png', mimeType: 'image/png', buffer: png });
                            const [response] = await Promise.all([
                                page.waitForResponse(r => r.request().method() === 'PUT' && new URL(r.url()).pathname === recordPath),
                                page.locator(save).click()
                            ]);
                            assert.equal(response.status(), 200);
                            const write = storageCalls.slice(priorCalls).find(call => call.method === 'POST');
                            assert.ok(write);
                            const contents = write.body instanceof FormData
                                ? Buffer.from(await [...write.body.values()].find(value => value instanceof Blob).arrayBuffer())
                                : Buffer.from(write.body);
                            const metadata = await sharp(contents).metadata();
                            assert.equal(metadata.format, 'webp');
                            assert.equal(metadata.width, 1200);
                            const state = await api(logo ? recordPath : '/api/products', options);
                            const record = logo ? state.json.restaurant : state.json.products.find(x => x.id === product.id);
                            assert.match(record[field], /\.webp$/);
                            saved.push(record[field]);
                        }
                        assert.notEqual(saved[0], saved[1]);
                        const firstObject = new URL(saved[0]).pathname.split('/fixture-images/')[1];
                        assert.ok(storageCalls.some(call => call.method === 'DELETE' &&
                            JSON.parse(call.body).prefixes.includes(firstObject)));
                    } finally {
                        await context.close();
                        const restored = await api(recordPath, { ...options, method: 'PUT', body: original });
                        assert.equal(restored.status, 200);
                    }
                });
            }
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

        });
    } finally {
        await new Promise(resolve => server.close(resolve));
    }
}

module.exports = { fixtureAudit };
if (require.main === module) publicAudit().catch(() => { process.exitCode = 1; });
