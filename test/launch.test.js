const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { readFile } = require('node:fs/promises');
const { test } = require('node:test');
const { submitReview } = require('../services/reviewService');

test('invalid review input is rejected before querying the database', async () => {
    assert.equal(await submitReview({}, randomUUID(), { taste_rating: 6 }), 'invalid');
});

const connectionString = process.env.TEST_DATABASE_URL;

test('launch rules on PostgreSQL', { skip: !connectionString }, async t => {
    const url = new URL(connectionString);
    assert.ok(['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) && url.pathname === '/rateme_test');
    const { Pool } = require('pg');
    const { updateSubscription } = require('../services/adminService');
    const { createTrial } = require('../services/subscriptionService');
    const db = new Pool({ connectionString, max: 24 });
    t.after(() => db.end());
    await db.query(await readFile(require.resolve('./schema.sql'), 'utf8'));
    await db.query(await readFile(require.resolve('../migrations/001_launch_readiness.sql'), 'utf8'));

    const restaurant = randomUUID();
    const branch = randomUUID();
    const product = randomUUID();
    const plan = randomUUID();
    await db.query('INSERT INTO plans (id) VALUES ($1)', [plan]);
    await db.query('INSERT INTO branches (id, restaurant_id) VALUES ($1, $2)', [branch, restaurant]);
    await db.query('INSERT INTO products (id, restaurant_id) VALUES ($1, $2)', [product, restaurant]);

    await t.test('trial defaults to 14 days and uses the configured duration', async () => {
        await createTrial(db, restaurant, plan);
        await db.query('INSERT INTO platform_settings (trial_days) VALUES (21)');
        await createTrial(db, randomUUID(), plan);
        const { rows } = await db.query(
            'SELECT EXTRACT(DAY FROM ends_at - starts_at)::int AS days FROM subscriptions ORDER BY days'
        );
        assert.deepEqual(rows.map(row => row.days), [14, 21]);
    });

    await t.test('renewal extends the current end once, including concurrent retries', async () => {
        const { rows: [subscription] } = await db.query('SELECT id FROM subscriptions WHERE restaurant_id = $1', [restaurant]);
        const payment = { action: 'confirm', payment_reference: 'test-payment', plan_id: plan };
        await Promise.all(Array.from({ length: 20 }, () => updateSubscription(subscription.id, payment, null, db)));
        const expected = await db.query("SELECT ends_at + INTERVAL '1 year' AS end_date FROM subscriptions WHERE id = $1", [subscription.id]);
        const renewal = { action: 'renew', payment_reference: 'test-renewal', plan_id: plan };
        const retries = await Promise.all(Array.from({ length: 20 }, () => updateSubscription(subscription.id, renewal, null, db)));
        assert.ok(retries.every(row => +row.ends_at === +expected.rows[0].end_date));
        const { rows: [count] } = await db.query('SELECT count(*)::int AS count FROM subscription_payment_operations');
        assert.equal(count.count, 2);
        await assert.rejects(updateSubscription(subscription.id, { ...renewal, action: 'confirm' }, null, db), { status: 409 });
        await db.query("UPDATE subscriptions SET status = 'expired', ends_at = LOCALTIMESTAMP - INTERVAL '1 day' WHERE id = $1", [subscription.id]);
    });

    await t.test('expired restaurant accepts reviews, with one per browser and Tripoli day', async () => {
        const review = {
            branch_id: branch, device_token: randomUUID(), idempotency_key: randomUUID(),
            taste_rating: 5, presentation_rating: 4, price_rating: 3, customer_name: 'Test Reviewer'
        };
        const outcomes = await Promise.all(Array.from({ length: 20 }, () => submitReview(db, product, {
            ...review, idempotency_key: randomUUID()
        })));
        assert.equal(outcomes.filter(result => result === 'created').length, 1);
        assert.equal(outcomes.filter(result => result === 'conflict').length, 19);
        const { rows: [stored] } = await db.query(
            "SELECT idempotency_key, review_day = (now() AT TIME ZONE 'Africa/Tripoli')::date AS tripoli FROM reviews"
        );
        assert.equal(stored.tripoli, true);
        assert.equal(await submitReview(db, product, { ...review, idempotency_key: stored.idempotency_key }), 'replayed');
        assert.equal(await submitReview(db, product, { ...review, device_token: randomUUID() }), 'created');
        assert.equal(await submitReview(db, product, { ...review, branch_id: randomUUID() }), 'unavailable');
    });
});
