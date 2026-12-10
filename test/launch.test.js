const assert = require('node:assert/strict');
const { randomUUID, webcrypto } = require('node:crypto');
const { readFile } = require('node:fs/promises');
const { once } = require('node:events');
const { test } = require('node:test');
const { runInNewContext } = require('node:vm');
const { submitReview } = require('../services/reviewService');

test('invalid review input is rejected before querying the database', async () => {
    assert.equal(await submitReview({}, randomUUID(), { taste_rating: 6 }), 'invalid');
});

test('review form ignores a double submit and reuses the request ID after a failed send', async () => {
    let submit;
    let finish;
    const posted = [];
    const button = { disabled: false };
    const storage = () => {
        const map = new Map();
        return { getItem: key => map.get(key), setItem: (key, value) => map.set(key, value) };
    };
    const form = {
        addEventListener: (_, listener) => { submit = listener; },
        querySelector: () => button
    };
    runInNewContext(await readFile(require.resolve('../assets/js/review.js'), 'utf8'), {
        window: { location: { search: '' }, addEventListener() {} },
        document: {
            getElementById: id => ({
                reviewForm: form,
                closeReview: { addEventListener() {} },
                reviewerName: { value: 'Fixture' },
                branchSelect: { value: 'branch' }
            })[id] || { value: '5' }
        },
        crypto: webcrypto, URLSearchParams, TextEncoder, localStorage: storage(), sessionStorage: storage(),
        Locale: { REVIEWS: { SEND_ERROR: 'Try again' } }, showToast() {}, console,
        fetch: (_url, request) => {
            posted.push(JSON.parse(request.body));
            return new Promise(resolve => {
                finish = () => resolve({ json: async () => ({ success: false }) });
            });
        }
    });
    const event = { preventDefault() {} };
    async function waitForPost(count) {
        for (let attempts = 0; attempts < 100 && posted.length < count; attempts++) {
            await new Promise(resolve => setTimeout(resolve, 5));
        }
        assert.equal(posted.length, count);
    }
    const first = submit(event);
    assert.equal(button.disabled, true);
    await submit(event);
    await waitForPost(1);
    finish();
    await first;
    assert.equal(button.disabled, false);
    const retry = submit(event);
    await waitForPost(2);
    assert.equal(posted[0].idempotency_key, posted[1].idempotency_key);
    finish();
    await retry;
});

test('Chromium renders untrusted labels literally and blocks executable URLs', { skip: !process.env.CHROME_BIN }, async t => {
    const browser = await require('puppeteer').launch({ executablePath:process.env.CHROME_BIN, headless:'new', args:['--no-sandbox'] });
    t.after(() => browser.close());
    const page = await browser.newPage();
    await page.goto('http://127.0.0.1').catch(() => {});
    await page.setContent('<main id="target"></main>');
    await page.addScriptTag({ path:require.resolve('../assets/js/common/markup.js') });
    const result = await page.evaluate(() => {
        const text = '<img src=x onerror="window.executed=true">';
        const value = '" onclick="window.executed=true';
        const target = document.querySelector('#target');
        renderMarkup(target, safeMarkup`<b>${text}</b><a href="${'javascript:window.executed=true'}" title="${value}">go</a>`);
        target.querySelector('a').click();
        return { literal:target.querySelector('b').textContent === text,
            rejected:!target.querySelector('a').hasAttribute('href'),
            handler:target.querySelector('[onclick],[onerror]') !== null, executed:Boolean(window.executed) };
    });
    assert.deepEqual(result,{literal:true,rejected:true,handler:false,executed:false});
});

const connectionString = process.env.TEST_DATABASE_URL;
test('launch rules on PostgreSQL and the real HTTP app', { skip: !connectionString }, async t => {
    const url = new URL(connectionString);
    assert.ok(['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) && url.pathname === '/rateme_test');
    const { Pool } = require('pg');
    const db = new Pool({ connectionString, max: 24 });
    t.after(() => db.end());
    const schema = await readFile(require.resolve('./schema.sql'), 'utf8');
    const migration = await readFile(require.resolve('../migrations/001_launch_readiness.sql'), 'utf8');
    await db.query(schema);

    await t.test('migration preserves existing UUIDs and remains safe to run again', async () => {
        const oldKey = randomUUID();
        const oldBrowser = randomUUID();
        await db.query('INSERT INTO reviews (rating, idempotency_key, device_token) VALUES (5, $1, $2)', [oldKey, oldBrowser]);
        await db.query(migration);
        await db.query(migration);
        const { rows: [review] } = await db.query('SELECT device_token, review_day FROM reviews WHERE idempotency_key = $1', [oldKey]);
        assert.deepEqual(review, { device_token: oldBrowser, review_day: null });
        const { rows: [version] } = await db.query('SELECT COUNT(*)::int AS count FROM rateme_schema_migrations');
        assert.equal(version.count, 1);
    });

    await t.test('migration provisions missing columns and rejects a wrong same-name index', async () => {
        const database = 'rateme_missing_' + randomUUID().replaceAll('-', '');
        await db.query(`CREATE DATABASE ${database}`);
        const legacyUrl = new URL(url);
        legacyUrl.pathname = '/' + database;
        const legacy = new Pool({ connectionString: legacyUrl.toString() });
        try {
            await legacy.query(schema);
            await legacy.query(`
                DROP INDEX reviews_idempotency_key_unique;
                ALTER TABLE reviews DROP COLUMN idempotency_key;
                ALTER TABLE reviews DROP COLUMN device_token;
                ALTER TABLE platform_settings DROP COLUMN trial_days;
                ALTER TABLE subscriptions DROP COLUMN trial_ends_at;
                CREATE INDEX reviews_idempotency_key_unique ON reviews (rating)
            `);
            const client = await legacy.connect();
            try {
                await assert.rejects(client.query(migration), /Incompatible review uniqueness index/);
                await client.query('ROLLBACK');
            } finally {
                client.release();
            }
            assert.equal((await legacy.query("SELECT to_regclass('public.rateme_schema_migrations') AS marker")).rows[0].marker, null);
            await legacy.query('DROP INDEX reviews_idempotency_key_unique');
            await legacy.query(migration);
            await legacy.query(migration);
            assert.equal((await legacy.query('INSERT INTO platform_settings DEFAULT VALUES RETURNING trial_days')).rows[0].trial_days, 14);
            assert.equal((await legacy.query('SELECT trial_ends_at FROM subscriptions')).rowCount, 0);
        } finally {
            await legacy.end();
            await db.query(`DROP DATABASE ${database}`);
        }
    });

    assert.equal(url.search, '', 'Fixture DSN must not override the loopback connection');
    await db.query(`
        DO $$ BEGIN CREATE ROLE rateme_runtime NOLOGIN NOBYPASSRLS;
        EXCEPTION WHEN duplicate_object THEN NULL; END $$;
        DO $$ BEGIN CREATE ROLE rateme_http_test LOGIN PASSWORD 'isolated-http-fixture' NOBYPASSRLS;
        EXCEPTION WHEN duplicate_object THEN NULL; END $$;
        GRANT rateme_runtime TO rateme_http_test;
    `);
    await db.query(await readFile(require.resolve('../migrations/002_runtime_rls.sql'), 'utf8'));
    await db.query(await readFile(require.resolve('../migrations/003_server_sessions.sql'), 'utf8'));
    const runtimeUrl = new URL(url);
    runtimeUrl.username = 'rateme_http_test';
    runtimeUrl.password = 'isolated-http-fixture';
    process.env.DATABASE_URL = runtimeUrl.toString();
    process.env.DATABASE_SSL = 'disable';
    process.env.JWT_SECRET = 'local-test-signing-key';
    process.env.SUPABASE_URL = 'http://127.0.0.1:1';
    process.env.SUPABASE_SERVICE_KEY = 'local-test-storage-key';
    const app = require('../server');
    const server = app.listen(0, '127.0.0.1');
    t.after(() => require('../db').end());
    t.after(() => new Promise(resolve => server.close(resolve)));
    await once(server, 'listening');
    const hash = await require('bcryptjs').hash('fixture-admin-password', 4);
    await db.query("INSERT INTO platform_admins (username,password_hash) VALUES ('fixture-admin',$1)", [hash]);
    const base = `http://127.0.0.1:${server.address().port}`;
    const origin = base.replace('http:', 'https:');
    function cookies(response) {
        return response.headers.getSetCookie().filter(value => !value.includes('Expires=Thu, 01 Jan 1970'))
            .map(value => value.split(';')[0]).join('; ');
    }
    async function api(path, { method = 'GET', token, body, wrongOrigin, skipCsrf, wrongCsrf } = {}) {
        const headers = { 'x-forwarded-proto': 'https', origin: wrongOrigin || origin };
        if (token) headers.cookie = token.cookie;
        if (body) headers['content-type'] = 'application/json';
        const bootstrap = ['/api/admin/login','/api/login','/api/register'].includes(path);
        if (!skipCsrf && method !== 'GET' && (token || bootstrap)) {
            const csr = await fetch(base + '/api/session/csrf/' + (bootstrap ? 'guest' : token.kind), {
                headers: { 'x-forwarded-proto': 'https', ...(token ? { cookie: token.cookie } : {}) }
            });
            if (csr.ok) {
                headers['x-csrf-token'] = wrongCsrf ? '0'.repeat(64) : (await csr.json()).csrfToken;
                if (bootstrap) headers.cookie = cookies(csr);
            }
        }
        const response = await fetch(base + path, { method, headers, body: body && JSON.stringify(body) });
        const content = await response.text();
        const kind = path.includes('/admin/login') ? 'admin' : 'restaurant';
        return { status: response.status, json: content ? JSON.parse(content) : null,
            headers: response.headers, session: { kind, cookie: cookies(response) } };
    }
    const login = await api('/api/admin/login', {
        method: 'POST', body: { username: 'fixture-admin', password: 'fixture-admin-password' }
    });
    assert.equal(login.status, 200);
    assert.equal(login.json.token, undefined);
    assert.match(login.headers.get('set-cookie'), /HttpOnly; Secure; SameSite=Lax/);
    const admin = login.session;
    await t.test('readiness fails when a required runtime grant is removed', async () => {
        assert.equal((await api('/health')).status, 200);
        await db.query('REVOKE INSERT ON subscription_payment_operations FROM rateme_runtime');
        try {
            assert.equal((await api('/health')).status, 503);
        } finally {
            await db.query('GRANT INSERT ON subscription_payment_operations TO rateme_runtime');
        }
        assert.equal((await api('/health')).status, 200);
    });

    async function register(phone) {
        const result = await api('/api/register', {
            method: 'POST', body: { restaurant_name: 'Fixture', phone, password: 'fixture-sign-in-password' }
        });
        assert.equal(result.status, 200, JSON.stringify(result.json));
        assert.equal(result.json.token, undefined);
        return { token: result.session, restaurant: result.json.user.restaurant_id };
    }
    function summary(token) { return api('/api/subscription', { token }); }
    function update(id, body, token = admin) {
        return api(`/api/admin/subscriptions/${id}`, { method: 'PUT', token, body });
    }

    const { rows: [plan] } = await db.query("INSERT INTO plans (name) VALUES ('basic') RETURNING id");
    const tenant = await register('0910000001');
    const trial = (await summary(tenant.token)).json.subscription;
    assert.equal(trial.status, 'trial');
    assert.equal((Date.parse(trial.ends_at) - Date.parse(trial.starts_at)) / 86400000, 14);
    await db.query('INSERT INTO platform_settings (trial_days) VALUES (21)');
    const other = await register('0910000002');
    const otherTrial = (await summary(other.token)).json.subscription;
    assert.equal((Date.parse(otherTrial.ends_at) - Date.parse(otherTrial.starts_at)) / 86400000, 21);

    const { rows: [subscription] } = await db.query('SELECT id FROM subscriptions WHERE restaurant_id = $1', [tenant.restaurant]);
    const { rows: [otherBranch] } = await db.query('SELECT id FROM branches WHERE restaurant_id = $1', [other.restaurant]);
    const { rows: [branch] } = await db.query('SELECT id FROM branches WHERE restaurant_id = $1', [tenant.restaurant]);
    const { rows: [product] } = await db.query("INSERT INTO products (restaurant_id, name) VALUES ($1, 'Fixture product') RETURNING id", [tenant.restaurant]);
    await t.test('CSRF, role isolation, expiry, and logout prevent session replay', async () => {
        const loginBody = { username: 'fixture-admin', password: 'fixture-admin-password' };
        assert.equal((await api('/api/admin/login', { method: 'POST', body: loginBody, skipCsrf: true })).status, 403);
        assert.equal((await api('/api/admin/login', { method: 'POST', body: loginBody, wrongOrigin: 'https://foreign.invalid' })).status, 403);
        const path = '/api/restaurant/me';
        for (const flags of [{skipCsrf:true}, {wrongCsrf:true}, {wrongOrigin:'https://foreign.invalid'}]) {
            assert.equal((await api(path,{method:'PUT',token:tenant.token,body:{name:'Blocked'},...flags})).status,403);
        }
        const body = { phone:'0910000001', password:'fixture-sign-in-password' };
        const fresh = await api('/api/login', { method:'POST', body });
        assert.equal(fresh.status,200);
        assert.equal((await api('/api/session/admin',{token:fresh.session})).status,401);
        assert.equal((await api('/api/session/restaurant/logout',{method:'POST',token:fresh.session})).status,204);
        assert.equal((await summary(fresh.session)).status,401);

        const expired = await api('/api/login', { method:'POST', body });
        const raw = expired.session.cookie.split('=')[1];
        const digest = require('node:crypto').createHash('sha256').update(raw).digest('hex');
        await db.query("UPDATE rateme_access.sessions SET expires_at=now()-interval '1 second' WHERE digest=$1",[digest]);
        assert.equal((await summary(expired.session)).status,401);
        assert.equal((await summary(tenant.token)).status,200);
    });

    await t.test('runtime role cannot enumerate credentials, bypass tenant scope or alter the payment ledger', async () => {
        const appDb = require('../db');
        assert.equal((await appDb.query('SELECT id FROM restaurants')).rowCount, 0);
        assert.equal((await appDb.query('SELECT * FROM rateme_access.admin_credentials()')).rowCount, 0);
        await assert.rejects(appDb.query('SELECT password_hash FROM users'), { code: '42501' });
        const tenantContext = { scope: 'tenant', tenant: other.restaurant };
        await appDb.withContext(tenantContext, async () => {
            assert.equal((await appDb.query('SELECT id FROM products WHERE id=$1',[product.id])).rowCount, 0);
            assert.equal((await appDb.query('SELECT id FROM subscriptions WHERE id=$1',[subscription.id])).rowCount, 0);
            assert.equal((await appDb.query('SELECT id FROM restaurants')).rowCount, 1);
            assert.equal((await appDb.query('SELECT payment_reference FROM subscription_payment_operations')).rowCount, 0);
            await assert.rejects(appDb.query("DELETE FROM subscription_payment_operations WHERE true"), { code: '42501' });
        });
        assert.equal((await appDb.query('SELECT id FROM restaurants')).rowCount, 0);
    });

    await t.test('pending and legacy active subscriptions have separate display and eligibility', async () => {
        await db.query("UPDATE subscriptions SET status = 'pending' WHERE id = $1", [subscription.id]);
        const pending = await summary(tenant.token);
        assert.equal(pending.status, 200);
        assert.equal(pending.json.subscription.status, 'pending');
        assert.equal((await api(`/api/products/${product.id}`, { method: 'DELETE', token: tenant.token })).status, 403);
        assert.equal((await update(subscription.id, { status: 'active' })).status, 409);
        assert.equal((await update(subscription.id, { status: 'suspended', payment_status: 'refunded' })).status, 409);
        await db.query("UPDATE subscriptions SET status = 'active', payment_status = NULL WHERE id = $1", [subscription.id]);
        assert.equal((await update(subscription.id, { status: 'active', payment_status: 'pending' })).status, 200);
        assert.equal((await update(subscription.id, { status: 'active', ends_at: '2099-01-01' })).status, 409);
        assert.equal((await api(`/api/products/${product.id}`, { method: 'DELETE', token: other.token })).status, 404);
        assert.equal((await summary(admin)).status, 401);
        assert.equal((await update(subscription.id, { status: 'suspended' }, other.token)).status, 401);
    });

    await t.test('administrator confirms and renews once under concurrent HTTP retries', async () => {
        const payment = { action: 'confirm', payment_reference: 'test-payment', plan_id: plan.id };
        const confirms = await Promise.all(Array.from({ length: 20 }, () => update(subscription.id, payment)));
        assert.ok(confirms.every(result => result.status === 200), JSON.stringify(confirms[0]));
        const { rows: [expected] } = await db.query("SELECT ends_at + INTERVAL '1 year' AS end_date FROM subscriptions WHERE id = $1", [subscription.id]);
        const renewal = { action: 'renew', payment_reference: 'test-renewal', plan_id: plan.id };
        const retries = await Promise.all(Array.from({ length: 20 }, () => update(subscription.id, renewal)));
        assert.ok(retries.every(result => result.status === 200 && Date.parse(result.json.subscription.ends_at) === +expected.end_date), JSON.stringify(retries[0]));
        assert.equal((await db.query('SELECT * FROM subscription_payment_operations')).rowCount, 2);
        assert.equal((await update(subscription.id, { ...renewal, action: 'confirm' })).status, 409);
        for (const payment_status of ['refunded', 'failed', 'pending']) {
            assert.equal((await update(subscription.id, { status: 'active', payment_status })).status, 409);
        }
        assert.equal((await update(subscription.id, { status: 'suspended', payment_status: 'refunded' })).status, 200);
        assert.equal((await summary(tenant.token)).json.subscription.status, 'suspended');
        assert.equal((await api(`/api/products/${product.id}`, { method: 'DELETE', token: tenant.token })).status, 403);
    });

    await t.test('expired subscription stays visible, blocks tenant writes, and still accepts public reviews', async () => {
        await db.query("UPDATE subscriptions SET status = 'active', payment_status = 'paid', ends_at = LOCALTIMESTAMP - INTERVAL '1 day' WHERE id = $1", [subscription.id]);
        const expired = await summary(tenant.token);
        assert.equal(expired.status, 200);
        assert.equal(expired.json.subscription.status, 'expired');
        assert.equal(expired.json.subscription.stored_status, 'active');
        assert.equal((await api(`/api/products/${product.id}`, { method: 'DELETE', token: tenant.token })).status, 403);

        const review = {
            branch_id: branch.id, device_token: randomUUID(), idempotency_key: randomUUID(),
            taste_rating: 5, presentation_rating: 4, price_rating: 3, customer_name: 'Test Reviewer'
        };
        const submit = body => api(`/api/products/${product.id}/reviews`, { method: 'POST', body });
        const outcomes = await Promise.all(Array.from({ length: 20 }, () => submit({ ...review, idempotency_key: randomUUID() })));
        assert.equal(outcomes.filter(result => result.status === 200).length, 1);
        assert.equal(outcomes.filter(result => result.status === 409).length, 19);
        const { rows: [stored] } = await db.query(
            "SELECT idempotency_key, review_day = (now() AT TIME ZONE 'Africa/Tripoli')::date AS tripoli FROM reviews WHERE product_id = $1", [product.id]
        );
        assert.equal(stored.tripoli, true);
        assert.equal((await submit({ ...review, idempotency_key: stored.idempotency_key })).status, 200);
        assert.equal((await submit({ ...review, device_token: randomUUID() })).status, 200);
        assert.equal((await submit({ ...review, branch_id: otherBranch.id })).status, 404);
    });
});
