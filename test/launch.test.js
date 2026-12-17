const assert = require('node:assert/strict');
const { randomBytes, randomUUID, webcrypto } = require('node:crypto');
const { readFile } = require('node:fs/promises');
const { once } = require('node:events');
const { spawn, spawnSync } = require('node:child_process');
const { mkdtempSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join, resolve } = require('node:path');
const { test } = require('node:test');
const { runInNewContext } = require('node:vm');
const { submitReview } = require('../services/reviewService');

test('production startup validates the canonical origin and binds to loopback', async t => {
    const cwd = mkdtempSync(join(tmpdir(), 'rateme-startup-'));
    t.after(() => rmSync(cwd, { recursive: true }));
    const server = require.resolve('../server');
    const env = {
        NODE_ENV: 'production', PORT: '0', DOTENV_CONFIG_QUIET: 'true',
        SUPABASE_URL: 'https://fixture.invalid', SUPABASE_SERVICE_KEY: 'fixture-only'
    };
    const origin = 'https://rateme.example';
    for (const setting of [{}, { APP_ORIGIN: 'http://rateme.example' },
        { APP_ORIGIN: origin + '/api' }, { APP_ORIGIN: origin + '/' },
        { APP_ORIGIN: 'https://user@rateme.example' }, { APP_ORIGIN: origin + '?test=1' }]) {
        const result = spawnSync(process.execPath, [server], {
            cwd, env: { ...env, ...setting }, encoding: 'utf8', timeout: 5000
        });
        assert.equal(result.status, 1);
        assert.match(result.stderr, /APP_ORIGIN must/);
        assert.doesNotMatch(result.stdout, /listening/);
    }
    for (const host of ['0.0.0.0', '::', '192.0.2.10']) {
        const result = spawnSync(process.execPath, [server], {
            cwd, env: { ...env, APP_ORIGIN: origin, APP_BIND_HOST: host }, encoding: 'utf8', timeout: 5000
        });
        assert.equal(result.status, 1);
        assert.match(result.stderr, /Production APP_BIND_HOST must be loopback/);
        assert.doesNotMatch(result.stdout, /listening/);
    }

    const child = spawn(process.execPath, [server], { cwd, env: { ...env, APP_ORIGIN: origin } });
    t.after(async () => {
        if (child.exitCode !== null || child.signalCode !== null) return;
        const exited = once(child, 'exit');
        child.kill();
        await exited;
    });
    const port = await new Promise((resolve, reject) => {
        let output = '';
        const timeout = setTimeout(() => reject(new Error('Server did not start')), 5000);
        child.once('exit', code => {
            clearTimeout(timeout);
            reject(new Error(`Server exited early (${code})`));
        });
        child.stdout.on('data', chunk => {
            output += chunk;
            const bound = output.match(/Rate Me listening on 127\.0\.0\.1:(\d+)/);
            if (bound) {
                clearTimeout(timeout);
                resolve(bound[1]);
            }
        });
    });
    const response = await fetch(`http://127.0.0.1:${port}/`);
    assert.equal(response.status, 200);
});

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
        window: { location: { search: '' }, AppLocale: { REVIEWS: { SEND_ERROR: 'Try again' } }, addEventListener() {} },
        document: {
            getElementById: id => ({
                reviewForm: form,
                closeReview: { addEventListener() {} },
                reviewerName: { value: 'Fixture' },
                branchSelect: { value: 'branch' }
            })[id] || { value: '5' }
        },
        crypto: webcrypto, URLSearchParams, TextEncoder, localStorage: storage(), sessionStorage: storage(),
        showToast() {}, console,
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

test('Chromium renders untrusted labels literally and blocks executable URLs', { skip: !process.env.CHROME_BIN || Boolean(process.env.INVOICE_BENCHMARK) }, async t => {
    const browser = await require('playwright-core').chromium.launch({ executablePath:process.env.CHROME_BIN });
    t.after(() => browser.close());
    const page = await browser.newPage();
    const fixture = 'https://browser-fixture.invalid/';
    await page.route(fixture, route => route.fulfill({
        contentType: 'text/html',
        body: '<main id="target"></main>'
    }));
    await page.goto(fixture);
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
        DO $$ BEGIN CREATE ROLE rateme_evidence_test LOGIN PASSWORD 'isolated-reviewer-fixture' NOBYPASSRLS;
        EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    `);
    await db.query(await readFile(require.resolve('../migrations/002_runtime_rls.sql'), 'utf8'));
    await db.query(await readFile(require.resolve('../migrations/003_server_sessions.sql'), 'utf8'));
    const readinessMigration = await readFile(require.resolve('../migrations/004_session_readiness.sql'), 'utf8');
    await db.query(readinessMigration);
    // Legacy reference was superseded before the payment ledger existed.
    const {rows:[legacy]} = await db.query(`
        WITH restaurant AS (INSERT INTO restaurants(name) VALUES ('Legacy fixture') RETURNING id),
        plan AS (INSERT INTO plans (name) VALUES ('legacy') RETURNING id)
        INSERT INTO subscriptions(restaurant_id, plan_id, status, payment_status, payment_reference)
        SELECT restaurant.id, plan.id, 'active', 'paid', 'legacy-renew' FROM restaurant, plan
        RETURNING *
    `);
    for (const reference of ['legacy-confirm', 'legacy-renew']) {
        await db.query(`INSERT INTO platform_activity_logs (restaurant_id, action, new_value)
            VALUES ($1, 'subscription_updated', $2)`,
        [legacy.restaurant_id, JSON.stringify({...legacy, payment_reference: reference})]);
    }
    const freezeMigration = await readFile(require.resolve('../migrations/005_write_freeze.sql'), 'utf8');
    await db.query(freezeMigration);
    const legacyLogins = [];
    for (const [phone, cost] of [['0910000823', 4], ['+218910000823', 11]]) {
        const { rows: [restaurant] } = await db.query(
            "INSERT INTO restaurants(name,slug) VALUES ('Legacy gate fixture',$1) RETURNING id", ['gate-' + randomUUID()]);
        const password_hash = await require('bcryptjs').hash('legacy-fixture-password', cost);
        const { rows: [user] } = await db.query(
            'INSERT INTO users (restaurant_id, phone, password_hash) VALUES ($1,$2,$3) RETURNING id',
            [restaurant.id, phone, password_hash]);
        legacyLogins.push({ phone, user: user.id, restaurant: restaurant.id });
    }
    await db.query(await readFile(require.resolve('../migrations/006_release_validation.sql'), 'utf8'));
    await db.query(await readFile(require.resolve('../migrations/007_account_authentication.sql'), 'utf8'));
    await db.query(`GRANT USAGE ON SCHEMA rateme_access TO rateme_evidence_test;
        GRANT EXECUTE ON FUNCTION rateme_access.approve_write_reconciliation(jsonb, jsonb, text, text)
        TO rateme_evidence_test`);
    const evidenceUrl = new URL(url);
    evidenceUrl.username = 'rateme_evidence_test';
    evidenceUrl.password = 'isolated-reviewer-fixture';
    const reviewer = new Pool({connectionString:evidenceUrl.toString()});
    t.after(() => reviewer.end());
    const rejectFrozen = {code: 'RM503'};
    async function financialManifest() {
        const {rows:[manifest]} = await db.query(`
            SELECT
                (SELECT coalesce(jsonb_agg(to_jsonb(op)), '[]')
                 FROM (SELECT payment_reference, subscription_id, action, plan_id
                       FROM subscription_payment_operations) AS op) AS operations,
                (SELECT coalesce(jsonb_agg(to_jsonb(s)), '[]')
                 FROM (SELECT id AS subscription_id, payment_reference, plan_id, status, payment_status, starts_at, ends_at
                       FROM subscriptions WHERE payment_reference IS NOT NULL OR payment_status IN ('paid', 'refunded')) AS s) AS current
        `, []);
        return manifest;
    }
    const resume = ({operations, current}) => db.query(
        'SELECT rateme_access.resume_writes($1, $2)', [JSON.stringify(operations), JSON.stringify(current)]);
    const approve = ({operations, current}, actor = reviewer, evidenceRef = 'receipt-fixtures/test-case') =>
        actor.query('SELECT rateme_access.approve_write_reconciliation($1, $2, $3, $4)',
            [JSON.stringify(operations), JSON.stringify(current), 'a'.repeat(64), evidenceRef]);
    const freeze = () => db.query('SELECT rateme_access.freeze_writes()');
    const importLegacy = (reference, action, plan = legacy.plan_id) => db.query(
        'SELECT rateme_access.import_legacy_payment($1, $2, $3, $4)', [reference, legacy.id, action, plan]);

    await t.test('default freeze requires exact current and historical payment reconciliation', async () => {
        await assert.rejects(db.query('DELETE FROM reviews WHERE false'), rejectFrozen);
        await assert.rejects(resume(await financialManifest()), rejectFrozen);
        const unapproved = await financialManifest();
        await assert.rejects(approve(unapproved, reviewer, 'db-export/only'), rejectFrozen);
        await approve(unapproved, db);
        await assert.rejects(resume(unapproved), /Independent approval/);
        await freeze();
        await assert.rejects(resume(unapproved), /Independent approval/);
        await assert.rejects(importLegacy('no-evidence', 'confirm'), rejectFrozen);
        await assert.rejects(importLegacy('legacy-renew', 'renew', randomUUID()), rejectFrozen);
        await importLegacy('legacy-renew', 'renew');
        // Latest state now has a ledger row, but the historical reference is still missing.
        const incomplete = await financialManifest();
        await approve(incomplete);
        await assert.rejects(resume(incomplete), /Unreconciled current or historical/);
        await importLegacy('legacy-confirm', 'confirm');
        await importLegacy('legacy-confirm', 'confirm');
        await assert.rejects(importLegacy('legacy-confirm', 'renew'), rejectFrozen);
        const manifest = await financialManifest();
        await assert.rejects(resume({...manifest, operations: manifest.operations.slice(1)}), rejectFrozen);
        const wrongStatus = {...manifest, current: [{...manifest.current[0], payment_status:'refunded'}]};
        await assert.rejects(resume(wrongStatus), /Independent approval/);
        await approve(wrongStatus);
        await assert.rejects(resume(wrongStatus), /manifest differs/);
        const wrongSubscription = {...manifest, operations: manifest.operations.map(op => ({...op, subscription_id:randomUUID()}))};
        await approve(wrongSubscription);
        await assert.rejects(resume(wrongSubscription), /manifest differs/);
        await assert.rejects(db.query('TRUNCATE reviews'), rejectFrozen);
        await assert.rejects(db.query("INSERT INTO platform_activity_logs(action) VALUES ('unexpected')"), rejectFrozen);
        await approve(manifest);
        await resume(manifest);
        await db.query(freezeMigration);
        await db.query('SELECT rateme_access.require_writes()');
        assert.deepEqual(await financialManifest(), manifest);
    });

    const runtimeUrl = new URL(url);
    if (process.env.TEST_PGBOUNCER_PORT) {
        assert.match(process.env.TEST_PGBOUNCER_PORT, /^[0-9]{1,5}$/);
        runtimeUrl.port = process.env.TEST_PGBOUNCER_PORT;
    }
    runtimeUrl.username = 'rateme_http_test';
    runtimeUrl.password = 'isolated-http-fixture';
    process.env.DATABASE_URL = runtimeUrl.toString();
    process.env.DATABASE_SSL = 'disable';
    process.env.JWT_SECRET = 'local-test-signing-key';
    process.env.SUPABASE_URL = 'https://staging-storage.invalid';
    process.env.SUPABASE_BUCKET = 'fixture-images';
    const storageCalls = [];
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (input, options) => {
        const url = new URL(typeof input === 'string' ? input : input.url || input);
        if (url.origin !== process.env.SUPABASE_URL) return originalFetch(input, options);
        storageCalls.push({ path: url.pathname, method: options.method, body: options.body });
        return Promise.resolve(Response.json(options.method === 'DELETE' ? [] : { Key: url.pathname }));
    };
    t.after(() => { globalThis.fetch = originalFetch; });
    process.env.SUPABASE_SERVICE_KEY = 'local-test-storage-key';
    const app = require('../server');
    const server = app.listen(0, '127.0.0.1');
    t.after(() => require('../db').end());
    t.after(() => new Promise(resolve => server.close(resolve)));
    await once(server, 'listening');
    const hash = await require('bcryptjs').hash('fixture-admin-password', 4);
    await db.query("INSERT INTO platform_admins (username,password_hash) VALUES ('fixture-admin',$1)", [hash]);
    const base = `http://127.0.0.1:${server.address().port}`;
    function cookies(response) {
        return response.headers.getSetCookie().filter(value => !value.includes('Expires=Thu, 01 Jan 1970'))
            .map(value => value.split(';')[0]).join('; ');
    }
    async function api(path, { method = 'GET', token, body, wrongOrigin, skipCsrf, wrongCsrf, requestHeaders, root = base } = {}) {
        const headers = { 'x-forwarded-proto': 'https', origin: wrongOrigin || root.replace('http:', 'https:'), ...requestHeaders };
        if (token) headers.cookie = token.cookie;
        if (body && !(body instanceof FormData)) headers['content-type'] = 'application/json';
        const bootstrap = ['/api/admin/login','/api/login','/api/register'].includes(path);
        if (!skipCsrf && method !== 'GET' && (token || bootstrap)) {
            const csr = await fetch(root + '/api/session/csrf/' + (bootstrap ? 'guest' : token.kind), {
                headers: { 'x-forwarded-proto': 'https', ...(token ? { cookie: token.cookie } : {}) }
            });
            if (csr.ok) {
                headers['x-csrf-token'] = wrongCsrf ? '0'.repeat(64) : (await csr.json()).csrfToken;
                if (bootstrap) headers.cookie = cookies(csr);
            }
        }
        const response = await fetch(root + path, { method, headers, body: body instanceof FormData ? body : body && JSON.stringify(body) });
        const content = response.headers.get('content-type') === 'application/pdf'
            ? Buffer.from(await response.arrayBuffer()) : await response.text();
        const kind = path.includes('/admin/login') ? 'admin' : 'restaurant';
        return { status: response.status, json: typeof content === 'string' && content ? JSON.parse(content) : null, pdf: Buffer.isBuffer(content) ? content : null,
            headers: response.headers, session: { kind, cookie: cookies(response) } };
    }
    const login = await api('/api/admin/login', {
        method: 'POST', body: { username: 'fixture-admin', password: 'fixture-admin-password' }
    });
    assert.equal(login.status, 200);
    assert.equal(login.json.token, undefined);
    assert.match(login.headers.get('set-cookie'), /HttpOnly; Secure; SameSite=Lax/);
    assert.equal(login.headers.get('cache-control'), 'no-store');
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

    await t.test('readiness requires scoped session visibility without returning session data', async () => {
        const base = await api('/health');
        assert.deepEqual(base.json, { success: true, status: 'ok' });
        const appDb = require('../db');
        assert.equal((await appDb.query('SELECT digest FROM rateme_access.sessions')).rowCount, 0);
        await db.query("ALTER POLICY rateme_session_read ON rateme_access.sessions USING (false)");
        try {
            const unavailable = await api('/health');
            assert.equal(unavailable.status, 503);
            assert.deepEqual(unavailable.json, { success: false, status: 'unavailable' });
        } finally {
            await db.query("ALTER POLICY rateme_session_read ON rateme_access.sessions USING (rateme_access.ctx('scope') = 'session' AND digest = rateme_access.ctx('target'))");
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

    await t.test('phone registration rejects concurrent equivalent numbers and accepts an eight-character password', async () => {
        const submit = phone => api('/api/register', { method: 'POST',
            body: { restaurant_name: 'Phone fixture', phone, password: 'أبتثجحخ١' } });
        const attempts = await Promise.all([submit('0960000498'), submit('+218 96 000 0498')]);
        assert.deepEqual(attempts.map(result => result.status).sort(), [200, 409]);
        assert.equal((await submit('٠٠٢١٨٩٦٠٠٠٠٤٩٨')).status, 409);
    });

    await t.test('legacy phone collisions keep exact identities and reject ambiguous representations', async () => {
        const normalizePhone = require('../services/inputValidation').normalizePhone;
        for (const phone of ['0910000823', '+218910000823', '٠٠٢١٨٩١٠٠٠٠٨٢٣', '۰۹۶۰۰۰۰۱۲۳', 'Invalid', ' '.repeat(31) + '0910000823']) {
            const { rows: [row] } = await db.query('SELECT rateme_access.canonical_phone($1) AS phone', [phone]);
            assert.equal(row.phone, normalizePhone(phone));
        }
        const key = normalizePhone(legacyLogins[0].phone);
        assert.equal((await db.query('SELECT phone FROM rateme_access.reserved_registration_phones WHERE phone=$1', [key])).rowCount, 1);
        const appDb = require('../db');
        for (const entry of legacyLogins) {
            const found = await appDb.withContext({ scope: 'restaurant_login', phone: entry.phone },
                () => appDb.query('SELECT id FROM rateme_access.restaurant_credentials()'));
            assert.deepEqual(found.rows, [{ id: entry.user }]);
        }
        const ambiguous = await appDb.withContext({ scope: 'restaurant_login', phone: '٠٩١٠٠٠٠٨٢٣' },
            () => appDb.query('SELECT id FROM rateme_access.restaurant_credentials()'));
        assert.equal(ambiguous.rowCount, 0);
    });

    const { rows: [subscription] } = await db.query('SELECT id FROM subscriptions WHERE restaurant_id = $1', [tenant.restaurant]);
    const { rows: [otherBranch] } = await db.query('SELECT id FROM branches WHERE restaurant_id = $1', [other.restaurant]);
    await t.test('admin statistics and plan reads preserve scoped results', async () => {
        await db.query(
            'INSERT INTO plan_features (plan_id, feature_key, feature_value) VALUES ($1, $2, $3)',
            [plan.id, 'qr_code', 'true']
        );
        try {
            const plans = await api('/api/admin/plans', { token: admin });
            assert.equal(plans.status, 200);
            assert.deepEqual(plans.json.plans.find(x => x.id === plan.id).features, { qr_code: 'true' });
            assert.ok(plans.json.plans.filter(x => x.id !== plan.id).every(x => Object.keys(x.features).length === 0));
            assert.ok(plans.json.plans.every((x, i, all) => i === 0 || Number(all[i - 1].price) <= Number(x.price)));
            const dashboard = await api('/api/admin/dashboard', { token: admin });
            assert.equal(dashboard.status, 200);
            const { rows: [expected] } = await db.query(`
                SELECT (SELECT COUNT(*)::int FROM restaurants) AS restaurants,
                       (SELECT COUNT(*)::int FROM users) AS users,
                       (SELECT COUNT(*)::int FROM subscriptions WHERE status = 'active') AS active_subscriptions,
                       (SELECT COUNT(*)::int FROM subscriptions WHERE status = 'expired') AS expired_subscriptions,
                       (SELECT COUNT(*)::int FROM subscriptions WHERE payment_status = 'pending') AS pending_payments
            `);
            assert.deepEqual(dashboard.json.stats, expected);
            for (const route of ['/api/admin/plans', '/api/admin/dashboard']) {
                assert.equal((await api(route, { token: tenant.token })).status, 401);
            }
        } finally {
            await db.query('DELETE FROM plan_features WHERE plan_id = $1 AND feature_key = $2', [plan.id, 'qr_code']);
        }
    });

    const { rows: [branch] } = await db.query('SELECT id FROM branches WHERE restaurant_id = $1', [tenant.restaurant]);
    const { rows: [product] } = await db.query("INSERT INTO products (restaurant_id, name) VALUES ($1, 'Fixture product') RETURNING id", [tenant.restaurant]);
    if (process.env.QA_PLAYWRIGHT_FIXTURE === '1') {
        await t.test('independent browser journeys on disposable PostgreSQL', async () => {
            await require('../qa/playwright/harness.cjs').fixtureAudit({ app, api, admin, tenant, other, product, branch, db, storageCalls });
        });
        return;
    }

    await t.test('V1.0.0 reads forward-migrated data and preserves session and finance controls',
        { skip: !process.env.V1_BASELINE_SOURCE }, async () => {
        const source = resolve(process.env.V1_BASELINE_SOURCE);
        const oldApp = require(join(source, 'server.js'));
        const oldServer = oldApp.listen(0, '127.0.0.1');
        await once(oldServer, 'listening');
        const root = 'http://127.0.0.1:' + oldServer.address().port;
        const { rows: [branch] } = await db.query('SELECT id FROM branches WHERE restaurant_id=$1', [tenant.restaurant]);
        const { rows: [fixture] } = await db.query(
            "INSERT INTO products(restaurant_id,name) VALUES ($1,'Legacy recovery fixture') RETURNING id",
            [tenant.restaurant]);
        const { rows: [review] } = await db.query(`
            INSERT INTO reviews(product_id,branch_id,device_token,idempotency_key,rating,
                taste_rating,presentation_rating,price_rating,customer_name)
            VALUES ($1,$2,$3,$4,5,5,5,5,NULL) RETURNING id
        `, [fixture.id, branch.id, randomUUID(), randomUUID()]);
        try {
            const oldLogin = await api('/api/login', { root, method: 'POST',
                body: { phone: legacyLogins[0].phone, password: 'legacy-fixture-password' } });
            assert.equal(oldLogin.status, 200);
            assert.equal((await api('/api/restaurant/me', { token: oldLogin.session })).status, 200);
            const path = '/api/products/' + fixture.id + '/reviews';
            assert.equal((await api(path, { root, token: tenant.token })).json.reviews[0].customer_name, null);
            await freeze();
            try {
                const frozen = await api('/api/admin/subscriptions/' + subscription.id, {
                    root, method: 'PUT', token: admin, body: { status: 'suspended' }
                });
                assert.equal(frozen.status, 503);
            } finally {
                const evidence = await financialManifest();
                await approve(evidence);
                await resume(evidence);
            }
            assert.equal((await api(path, { token: tenant.token })).json.reviews[0].id, review.id);
        } finally {
            await new Promise(resolve => oldServer.close(resolve));
            await require(join(source, 'db.js')).end();
            await db.query('DELETE FROM reviews WHERE id=$1', [review.id]);
            await db.query('DELETE FROM products WHERE id=$1', [fixture.id]);
        }
    });

    await t.test('account disable serializes against session issuance and leaves the other account usable', async () => {
        const [target, unaffected] = legacyLogins;
        const login = user => api('/api/login', { method: 'POST',
            body: { phone: user.phone, password: 'legacy-fixture-password' } });
        const prior = await login(target);
        assert.equal(prior.status, 200);
        const appDb = require('../db');
        const args = [target.user, target.restaurant, 'isolated-approval'];
        const disable = 'SELECT rateme_access.disable_restaurant_authentication($1,$2,$3) AS revoked';
        await assert.rejects(appDb.query(disable, args), { code: '42501' });
        await assert.rejects(db.query(disable, [target.user, unaffected.restaurant, 'wrong-identity']), { code: '22023' });
        const { rows: [sessionsBefore] } = await db.query(
            "SELECT count(*)::int AS count FROM rateme_access.sessions WHERE kind='restaurant' AND identity->>'user_id'=$1",
            [target.user]);
        assert.ok(sessionsBefore.count > 0);
        const operator = await db.connect();
        try {
            await operator.query('BEGIN');
            const { rows: [result] } = await operator.query(disable, args);
            assert.equal(result.revoked, sessionsBefore.count);
            const digest = randomBytes(32).toString('hex');
            const waiting = appDb.withContext({ scope: 'session', target: digest }, () => appDb.query(
                "INSERT INTO rateme_access.sessions VALUES ($1,'restaurant',$2,now()+interval '1 hour')",
                [digest, { user_id: target.user, restaurant_id: target.restaurant }]));
            const rejected = assert.rejects(waiting, { code: 'RM401' });
            let blocked = false;
            for (let attempt = 0; attempt < 100 && !blocked; attempt += 1) {
                const { rows: [state] } = await db.query(
                    'SELECT EXISTS (SELECT FROM pg_stat_activity WHERE $1 = ANY(pg_blocking_pids(pid))) AS blocked',
                    [operator.processID]);
                blocked = state.blocked;
                if (!blocked) await new Promise(resolve => setTimeout(resolve, 10));
            }
            await operator.query('COMMIT');
            await rejected;
            assert.equal(blocked, true);
        } finally {
            await operator.query('ROLLBACK');
            operator.release();
        }
        assert.equal((await summary(prior.session)).status, 401);
        assert.equal((await login(target)).status, 401);
        assert.equal((await login(unaffected)).status, 200);
        assert.equal((await db.query(disable, args)).rows[0].revoked, 0);
        assert.deepEqual((await db.query(
            'SELECT revoked_sessions,authorization_reference FROM rateme_access.account_authentication_audit WHERE user_id=$1',
            [target.user])).rows, [{ revoked_sessions: sessionsBefore.count, authorization_reference: 'isolated-approval' }]);
    });

    await t.test('readiness fails when a release migration marker is absent', async () => {
        await db.query("DELETE FROM public.rateme_schema_migrations WHERE version='006_release_validation'");
        try {
            assert.equal((await api('/health')).status, 503);
        } finally {
            await db.query("INSERT INTO public.rateme_schema_migrations(version) VALUES ('006_release_validation')");
        }
        assert.equal((await api('/health')).status, 200);
    });

    await t.test('all three plans enforce concurrent product and branch limits and validate branch Maps URLs', async () => {
        const routes = ['/api/products', '/api/branches'];
        const maps = 'https://maps.google.com/?q=Tripoli';
        const post = (route, name, url = maps) => api(route, { method: 'POST', token: tenant.token,
            body: { name, price: 0, google_maps_url: url } });
        const { rows: plans } = await db.query(`
            INSERT INTO plans(name,max_products,max_branches)
            VALUES ('basic',2,2), ('professional',2,2), ('restaurants',2,2)
            RETURNING id, name
        `);
        try {
            for (const plan of plans) {
                await db.query('UPDATE subscriptions SET plan_id=$1 WHERE id=$2', [plan.id, subscription.id]);
                assert.equal((await post(routes[1], 'invalid maps fixture', 'https://example.invalid')).status, 400);
                for (const route of routes) {
                    const attempts = await Promise.all([1,2].map(n => post(route, 'capacity ' + plan.name + ' ' + n)));
                    assert.deepEqual(attempts.map(result => result.status).sort(), [200,403]);
                    if (route === routes[1]) {
                        const branch = attempts.find(result => result.status === 200).json.branch;
                        const edit = url => api('/api/branches/' + branch.id, { method: 'PUT', token: tenant.token,
                            body: { name: branch.name, google_maps_url: url } });
                        assert.equal((await edit('https://example.invalid')).status, 400);
                        assert.equal((await edit(maps)).json.branch.google_maps_url, maps);
                    }
                }
                await db.query("DELETE FROM products WHERE restaurant_id=$1 AND name LIKE 'capacity %'", [tenant.restaurant]);
                await db.query("DELETE FROM branches WHERE restaurant_id=$1 AND name LIKE 'capacity %'", [tenant.restaurant]);
            }
        } finally {
            await db.query('UPDATE subscriptions SET plan_id=$1 WHERE id=$2', [plan.id, subscription.id]);
            await db.query('DELETE FROM plans WHERE id=ANY($1::uuid[])', [plans.map(plan => plan.id)]);
        }
    });

    await t.test('sensitive HTTP responses reject cache revalidation and retain session boundaries', async () => {
        for (const [path, token] of [
            ['/API/ADMIN/DASHBOARD/', admin],
            ['/API/RESTAURANT/ME/', tenant.token],
            ['/api/admin/restaurants', admin],
            ['/api/admin/plans', admin],
            ['/api/admin/platform-settings', admin],
            ['/api/subscription', tenant.token],
            ['/api/products', tenant.token],
            ['/api/branches', tenant.token],
            ['/api/dashboard/stats', tenant.token]
        ]) {
            const original = await api(path, { token });
            assert.equal(original.status, 200, path);
            assert.equal(original.headers.get('cache-control'), 'no-store', path);
            const requestHeaders = { 'if-none-match': original.headers.get('etag') || '*', 'cache-control': 'max-age=0' };
            const cached = await api(path, { token, requestHeaders });
            assert.equal(cached.status, 200, path);
            assert.deepEqual(cached.json, original.json);
            assert.equal(cached.headers.get('cache-control'), 'no-store', path);
            const unauthenticated = await api(path, { requestHeaders });
            assert.equal(unauthenticated.status, 401, path);
            assert.equal(unauthenticated.headers.get('cache-control'), 'no-store', path);
        }

        const head = await fetch(base + '/API/ADMIN/DASHBOARD/', {
            method: 'HEAD', headers: { cookie: admin.cookie, 'if-none-match': '*', 'cache-control': 'max-age=0' }
        });
        assert.equal(head.status, 200);
        assert.equal(head.headers.get('cache-control'), 'no-store');
        assert.equal(await head.text(), '');

        const privatePage = await fetch(base + '/ADMIN/', {
            headers: { 'if-modified-since': 'Thu, 01 Jan 2099 00:00:00 GMT', 'cache-control': 'max-age=0' }
        });
        assert.equal(privatePage.status, 200);
        assert.equal(privatePage.headers.get('cache-control'), 'no-store');
        assert.match(await privatePage.text(), /<html/i);

        const assetPath = base + '/assets/js/admin.js';
        const asset = await fetch(assetPath);
        assert.equal(asset.status, 200);
        assert.match(asset.headers.get('cache-control'), /public/);
        assert.ok(asset.headers.get('etag'));
        await asset.arrayBuffer();
        const revalidatedAsset = await fetch(assetPath, {
            headers: { 'if-none-match': asset.headers.get('etag'), 'cache-control': 'max-age=0' }
        });
        assert.equal(revalidatedAsset.status, 304);

        const adminService = require('../services/adminService');
        const stats = adminService.getDashboardStats;
        adminService.getDashboardStats = async () => { throw new Error('fixture dashboard error'); };
        try {
            const failed = await api('/api/admin/dashboard', { token: admin });
            assert.equal(failed.status, 500);
            assert.equal(failed.headers.get('cache-control'), 'no-store');
        } finally {
            adminService.getDashboardStats = stats;
        }
    });

    await t.test('CSRF, role isolation, expiry, and logout prevent session replay', async () => {
        const loginBody = { username: 'fixture-admin', password: 'fixture-admin-password' };
        const csrfRejected = await api('/api/admin/login', { method: 'POST', body: loginBody, skipCsrf: true });
        assert.equal(csrfRejected.status, 403);
        assert.equal(csrfRejected.headers.get('cache-control'), 'no-store');
        assert.equal((await api('/api/admin/login', { method: 'POST', body: loginBody, wrongOrigin: 'https://foreign.invalid' })).status, 403);
        const path = '/api/restaurant/me';
        for (const flags of [{skipCsrf:true}, {wrongCsrf:true}, {wrongOrigin:'https://foreign.invalid'}]) {
            assert.equal((await api(path,{method:'PUT',token:tenant.token,body:{name:'Blocked'},...flags})).status,403);
        }
        const body = { phone:'0910000001', password:'fixture-sign-in-password' };
        const fresh = await api('/api/login', { method:'POST', body });
        assert.equal(fresh.status,200);
        assert.equal((await api('/api/session/admin',{token:fresh.session})).status,401);
        assert.equal(fresh.headers.get('cache-control'), 'no-store');
        const subscriptionRead = await summary(fresh.session);
        const logout = await api('/api/session/restaurant/logout', { method: 'POST', token: fresh.session });
        assert.equal(logout.status, 204);
        assert.equal(logout.headers.get('cache-control'), 'no-store');
        const replay = await api('/api/subscription', {
            token: fresh.session, requestHeaders: { 'if-none-match': subscriptionRead.headers.get('etag') || '*', 'cache-control': 'max-age=0' }
        });
        assert.equal(replay.status, 401);
        assert.equal(replay.headers.get('cache-control'), 'no-store');

        const expired = await api('/api/login', { method:'POST', body });
        const raw = expired.session.cookie.split('=')[1];
        const digest = require('node:crypto').createHash('sha256').update(raw).digest('hex');
        await db.query("UPDATE rateme_access.sessions SET expires_at=now()-interval '1 second' WHERE digest=$1",[digest]);
        const expiredRead = await summary(expired.session);
        assert.equal(expiredRead.status, 401);
        assert.equal(expiredRead.headers.get('cache-control'), 'no-store');
        assert.equal((await summary(tenant.token)).status,200);
    });

    await t.test('image validation, WebP conversion, and cleanup ownership', async () => {
        const sharp = require('sharp');
        const image = sharp({ create: { width: 1500, height: 100, channels: 3, background: 'navy' } });
        const valid = await image.clone().png().toBuffer();
        function upload(bytes, type = 'image/png', flags = {}) {
            const body = new FormData();
            body.append('image', new Blob([bytes], { type }), 'fixture');
            return api('/api/upload-image', { method: 'POST', token: tenant.token, body, ...flags });
        }
        assert.equal((await upload(valid, 'image/png', { token: null })).status, 401);
        assert.equal((await upload(valid, 'image/png', { skipCsrf: true })).status, 403);
        assert.equal((await upload(Buffer.from('corrupted'))).status, 422);
        assert.equal((await upload(valid, 'image/gif')).status, 415);
        assert.equal((await upload(await image.clone().gif().toBuffer())).status, 415);
        assert.equal((await upload(Buffer.alloc(5 * 1024 * 1024 + 1))).status, 413);
        assert.equal(storageCalls.length, 0);
        const uploaded = await upload(valid);
        assert.equal(uploaded.status, 200);
        const ownUrl = uploaded.json.url;
        const ownPath = new URL(ownUrl).pathname.split('/fixture-images/')[1];
        assert.match(ownPath, new RegExp('^' + tenant.restaurant + '/products/'));
        const payload = storageCalls[0].body;
        const bytes = payload instanceof FormData
            ? Buffer.from(await [...payload.values()].find(value => value instanceof Blob).arrayBuffer())
            : Buffer.from(payload);
        const metadata = await sharp(bytes).metadata();
        assert.equal(metadata.format, 'webp');
        assert.equal(metadata.width, 1200);

        const foreignUrl = `https://staging-storage.invalid/storage/v1/object/public/fixture-images/${other.restaurant}/products/other.webp`;
        const create = await api('/api/products', {
            method: 'POST', token: tenant.token, body: { name: 'Image fixture', image_url: foreignUrl }
        });
        assert.equal(create.status, 200);
        const path = '/api/products/' + create.json.product.id;
        const replaced = await api(path, {
            method: 'PUT', token: tenant.token, body: { name: 'Image fixture', image_url: ownUrl }
        });
        assert.equal(replaced.status, 200);
        assert.equal(storageCalls.filter(call => call.method === 'DELETE').length, 0);
        const nextPath = `${tenant.restaurant}/products/replacement.webp`;
        const nextUrl = 'https://staging-storage.invalid/storage/v1/object/public/fixture-images/' + nextPath;
        assert.equal((await api(path, {
            method: 'PUT', token: tenant.token, body: { name: 'Image fixture', image_url: nextUrl }
        })).status, 200);
        assert.equal((await api(path, { method: 'DELETE', token: tenant.token })).status, 200);
        const removals = storageCalls.filter(call => call.method === 'DELETE');
        assert.deepEqual(removals.map(call => JSON.parse(call.body).prefixes), [[ownPath], [nextPath]]);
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

    if (process.env.INVOICE_BENCHMARK) {
        await t.test('qualify invoice HTTP performance on disposable PostgreSQL', async () => {
            const {rows:[secondary]} = await db.query(
                'SELECT id FROM subscriptions WHERE restaurant_id=$1', [other.restaurant]);
            await db.query("UPDATE restaurants SET name='InvoiceFixtureAlpha' WHERE id=$1", [tenant.restaurant]);
            await db.query("UPDATE restaurants SET name='InvoiceFixtureBeta' WHERE id=$1", [other.restaurant]);
            await require('./support/invoice-benchmark')({
                base, db, admin: admin.cookie, tenant: tenant.token.cookie,
                subscriptions: [subscription.id, secondary.id]
            });
        });
        return;
    }

    if (process.env.FINAL_ACCEPTANCE_TLS_DIR) {
        await t.test('production resource guard and browser interactions', async () => {
            await require('./support/final-acceptance')({
                app, api, admin, subscriptionId: subscription.id,
                summary: () => summary(tenant.token)
            });
        });
    }

    await t.test('low invoice headroom returns a retryable 503 without stopping other APIs', async () => {
        const guard = require('../services/invoiceResourceGuard');
        const original = guard.requireInvoiceResources;
        const originalNodeEnv = process.env.NODE_ENV;
        process.env.NODE_ENV = 'production';
        guard.requireInvoiceResources = async () => {
            throw require('../services/invoiceQueue').invoiceError('INVOICE_RESOURCES_BUSY', 503);
        };
        try {
            const response = await api(`/api/admin/subscriptions/${subscription.id}/invoice`, { token: admin });
            assert.equal(response.status, 503);
            assert.equal(response.json.code, 'INVOICE_RESOURCES_BUSY');
            assert.equal(response.headers.get('retry-after'), '5');
            assert.equal(response.headers.get('x-invoice-error'), 'INVOICE_RESOURCES_BUSY');
            assert.equal(response.headers.get('cache-control'), 'no-store');
            assert.equal((await api('/health')).status, 200);
            assert.equal((await summary(tenant.token)).status, 200);
        } finally {
            guard.requireInvoiceResources = original;
            if (originalNodeEnv === undefined) delete process.env.NODE_ENV;
            else process.env.NODE_ENV = originalNodeEnv;
        }
    });

    await t.test('administrator can render an invoice with real Chromium', { skip: !process.env.CHROME_BIN }, async () => {
        const path = `/api/admin/subscriptions/${subscription.id}/invoice`;
        assert.equal((await api(path, { token: tenant.token })).status, 401);
        const response = await api(path, { token: admin });
        assert.equal(response.status, 200);
        assert.match(response.headers.get('content-disposition'), /^attachment;/);
        assert.equal(response.headers.get('cache-control'), 'no-store');
        assert.match(response.headers.get('server-timing'), /invoice_queue;dur=.*invoice_render;dur=/);
        assert.equal(response.pdf.subarray(0, 5).toString(), '%PDF-');
        assert.ok(response.pdf.length > 1000);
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
        assert.equal((await db.query("SELECT * FROM subscription_payment_operations WHERE payment_reference LIKE 'test-%'")).rowCount, 2);
        assert.equal((await update(subscription.id, { ...renewal, action: 'confirm' })).status, 409);
        for (const payment_status of ['refunded', 'failed', 'pending']) {
            assert.equal((await update(subscription.id, { status: 'active', payment_status })).status, 409);
        }
        assert.equal((await update(subscription.id, { status: 'suspended', payment_status: 'refunded' })).status, 200);
        assert.equal((await summary(tenant.token)).json.subscription.status, 'suspended');
        assert.equal((await api(`/api/products/${product.id}`, { method: 'DELETE', token: tenant.token })).status, 403);
    });

    await t.test('expired subscription stays visible, blocks tenant writes, and still accepts public reviews', async () => {
        await db.query("UPDATE subscriptions SET status = 'active', ends_at = LOCALTIMESTAMP - INTERVAL '1 day' WHERE id = $1", [subscription.id]);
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

    await t.test('product deletion preserves existing reviews', async () => {
        const reviewCount = async () => (await db.query(
            'SELECT count(*)::int AS count FROM reviews WHERE product_id = $1', [product.id]
        )).rows[0].count;
        const before = await reviewCount();
        assert.ok(before > 0);
        const { rows: [previous] } = await db.query(
            'SELECT status, payment_status, ends_at FROM subscriptions WHERE id = $1', [subscription.id]
        );
        try {
            await db.query(
                "UPDATE subscriptions SET status = 'active', payment_status = 'paid', ends_at = LOCALTIMESTAMP + INTERVAL '1 day' WHERE id = $1",
                [subscription.id]
            );
            const response = await api(`/api/products/${product.id}`, { method: 'DELETE', token: tenant.token });
            assert.equal(response.status, 409);
            assert.equal(await reviewCount(), before);
        } finally {
            await db.query(
                'UPDATE subscriptions SET status = $1, payment_status = $2, ends_at = $3 WHERE id = $4',
                [previous.status, previous.payment_status, previous.ends_at, subscription.id]
            );
        }
    });

    await t.test('freeze drains admitted transactions, rejects new writers and preserves replay after restart', async () => {
        const productPath = `/api/products/${product.id}/reviews`;
        const review = {
            branch_id: branch.id, device_token: randomUUID(), idempotency_key: randomUUID(),
            taste_rating: 5, presentation_rating: 4, price_rating: 3, customer_name: 'Freeze fixture'
        };
        const submit = body => api(productPath, {method:'POST', body});
        const renewal = {action:'renew', payment_reference:'test-renewal', plan_id:plan.id};
        const refund = {status:'suspended', payment_status:'refunded'};
        const limited = new Pool({connectionString:runtimeUrl.toString()});
        t.after(() => limited.end());

        await assert.rejects(limited.query('SELECT rateme_access.freeze_writes()'), {code:'42501'});
        await assert.rejects(limited.query("SELECT rateme_access.approve_write_reconciliation('[]', '[]', NULL, NULL)"), {code:'42501'});
        await assert.rejects(limited.query("SELECT rateme_access.resume_writes('[]', '[]')"), {code:'42501'});
        await assert.rejects(limited.query("SELECT rateme_access.import_legacy_payment('x', NULL, 'confirm', NULL)"), {code:'42501'});
        await assert.rejects(limited.query('UPDATE rateme_access.write_freeze SET frozen=false'), {code:'42501'});

        const appDb = require('../db');
        const admitted = await appDb.withContext({scope:'review', product:product.id,
            branch:branch.id, request:review.idempotency_key}, () => appDb.connect());
        await assert.rejects(reviewer.query("SELECT rateme_access.resume_writes('[]','[]')"), {code:'42501'});
        await assert.rejects(limited.query('SELECT * FROM rateme_access.write_freeze_approvals'), {code:'42501'});
        const operator = await db.connect();
        const stale = await db.connect();
        let pending;
        try {
            await stale.query('BEGIN ISOLATION LEVEL REPEATABLE READ');
            await stale.query('SELECT payment_reference FROM subscriptions LIMIT 1');
            await admitted.query('BEGIN');
            assert.equal((await admitted.query(`
                INSERT INTO reviews(product_id, branch_id, device_token, idempotency_key, rating,
                                    taste_rating, presentation_rating, price_rating, customer_name, comment)
                VALUES ($1, $2, $3, $4, 4, $5, $6, $7, $8, '') RETURNING id`,
            [product.id, branch.id, review.device_token, review.idempotency_key, 5, 4, 3, review.customer_name])).rowCount,1);
            const {rows:[{pid}]} = await operator.query('SELECT pg_backend_pid() AS pid');
            await operator.query("SET lock_timeout = '5s'");
            pending = operator.query('SELECT rateme_access.freeze_writes()');
            pending.catch(() => {});
            const deadline = Date.now() + 3000;
            for (;;) {
                const {rows:[operatorState]} = await db.query(
                    'SELECT wait_event_type FROM pg_stat_activity WHERE pid=$1', [pid]);
                if (operatorState.wait_event_type === 'Lock') break;
                assert.ok(Date.now() < deadline, 'operator did not wait for the admitted write');
                await new Promise(resolve => setTimeout(resolve, 20));
            }
            const blocked = await Promise.all([submit(review), update(subscription.id, renewal), update(subscription.id, refund)]);
            for (const response of blocked) {
                assert.equal(response.status, 503);
                assert.equal(response.json.code, 'WRITE_FROZEN');
            }
            // This is the already-admitted transaction, not a new writer.
            await admitted.query('SELECT rateme_access.require_writes()');
            await admitted.query('COMMIT');
            await pending;
            await assert.rejects(stale.query('SELECT rateme_access.require_writes()'), rejectFrozen);
        } finally {
            await stale.query('ROLLBACK');
            stale.release();
            await admitted.query('ROLLBACK');
            admitted.release();
            try { await pending; } finally { operator.release(); }
        }
        const before = await financialManifest();
        const countReviews = async () => (await db.query('SELECT count(*)::int AS n FROM reviews')).rows[0].n;
        const reviewCount = await countReviews();
        await assert.rejects(limited.query("UPDATE subscriptions SET payment_status='refunded' WHERE false"), rejectFrozen);
        await assert.rejects(db.query('DELETE FROM branches WHERE id=$1', [branch.id]), rejectFrozen);
        assert.equal((await api('/health')).status, 200);
        assert.equal((await submit(review)).status, 503);
        assert.equal((await api('/api/register', {method:'POST', skipCsrf:true})).status, 503);
        assert.equal((await api(`/api/products/${product.id}`, {method:'DELETE'})).status, 503);
        assert.deepEqual(await financialManifest(), before);
        assert.equal(await countReviews(), reviewCount);

        // A different Express process uses the same database gate.
        const child = spawn(process.execPath, [require.resolve('../server')], {
            env: {...process.env, PORT:'0', NODE_ENV:'production', APP_ORIGIN:'https://fixture.invalid', DOTENV_CONFIG_QUIET:'true'}
        });
        try {
            const port = await new Promise((resolve, reject) => {
                const timer = setTimeout(() => reject(new Error('Second instance did not start')), 6000);
                child.once('exit', code => { clearTimeout(timer); reject(new Error('Second instance exited ' + code)); });
                child.stdout.on('data', value => {
                    const match = /listening on 127\.0\.0\.1:(\d+)/.exec(value);
                    if (match) { clearTimeout(timer); resolve(match[1]); }
                });
            });
            const request = () => fetch(`http://127.0.0.1:${port}${productPath}`, {
                method:'POST', headers:{'content-type':'application/json'}, body:JSON.stringify(review)
            });
            assert.equal((await request()).status, 503);
            await approve(before);
            const disconnected = await db.connect();
            disconnected.on('error', () => {});
            try {
                await disconnected.query('BEGIN');
                const {rows:[{pid}]} = await disconnected.query('SELECT pg_backend_pid() AS pid');
                await disconnected.query('SELECT rateme_access.resume_writes($1,$2)',
                    [JSON.stringify(before.operations), JSON.stringify(before.current)]);
                assert.equal((await request()).status, 503);
                assert.equal((await db.query('SELECT pg_terminate_backend($1,5000) AS killed',[pid])).rows[0].killed,true);
            } finally {
                disconnected.release(true);
            }
            assert.equal((await request()).status, 503);
            await resume(before);
            assert.equal((await request()).status, 200);
        } finally {
            if (child.exitCode === null && child.signalCode === null) {
                const exited = once(child, 'exit');
                child.kill();
                await exited;
            }
        }
        assert.equal((await update(subscription.id, renewal)).status, 200);
        assert.equal((await update(subscription.id, {...renewal, action:'confirm', payment_reference:'test-payment'})).status, 200);
        assert.equal(await countReviews(), reviewCount);
        assert.deepEqual(await financialManifest(), before);

        // Terminate a checked-out connection between queries. Its transport
        // error must not crash the process or leave the connection reusable.
        const leased = await require('../db').connect();
        try {
            await leased.query('BEGIN');
            const {rows:[{pid}]} = await leased.query('SELECT pg_backend_pid() AS pid');
            const {rows:[{terminated}]} = await db.query('SELECT pg_terminate_backend($1, 5000) AS terminated', [pid]);
            assert.equal(terminated, true);
            await assert.rejects(leased.query('SELECT 1'));
        } finally {
            leased.release(true);
        }

        await db.query('ALTER ROLE rateme_http_test NOLOGIN');
        try {
            await db.query("SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE usename='rateme_http_test'");
            const unavailable = await submit({...review, device_token:randomUUID(), idempotency_key:randomUUID()});
            assert.equal(unavailable.status, 503);
            assert.equal(unavailable.json.code, 'WRITE_FROZEN');
            assert.deepEqual(await financialManifest(), before);
            assert.equal(await countReviews(), reviewCount);
        } finally {
            await db.query('ALTER ROLE rateme_http_test LOGIN');
        }
        // Transaction poolers back off after a failed backend login.
        // Wait on read-only health before testing fault states separately.
        const recoveryDeadline = Date.now() + 30000;
        for (;;) {
            const ready = await api('/health');
            if (ready.status === 200) break;
            assert.equal(ready.status, 503);
            assert.ok(Date.now() < recoveryDeadline, 'runtime did not recover after login was restored');
            await new Promise(resolve => setTimeout(resolve, 750));
        }
        await db.query('DELETE FROM rateme_access.write_freeze');
        assert.equal((await submit(review)).status, 503);
        await db.query(freezeMigration);
        assert.equal((await submit(review)).status, 503);
        await approve(before);
        await resume(before);
        assert.equal((await submit(review)).status, 200);
        assert.equal(await countReviews(), reviewCount);
        assert.deepEqual(await financialManifest(), before);

        // Even an approved manifest cannot waive an unexplained conflict
        // between a subscription and the last recorded payment status.
        await db.query("UPDATE subscriptions SET payment_status='paid' WHERE id=$1",[subscription.id]);
        await freeze();
        const conflicting = await financialManifest();
        await approve(conflicting);
        await assert.rejects(resume(conflicting), /differs from latest activity/);
        assert.equal((await submit(review)).status, 503);
    });
    await t.test('the admin login limiter retains no-store', async () => {
        let result;
        for (let attempts = 0; attempts < 6; attempts++) {
            result = await api('/api/admin/login', { method: 'POST', skipCsrf: true });
            if (result.status === 429) break;
        }
        assert.equal(result.status, 429);
        assert.equal(result.headers.get('cache-control'), 'no-store');
    });

});
