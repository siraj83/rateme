const { guardSql } = require('./writeFreeze');
const db = require('../db');

async function getDashboardStats() {
    const { rows: [stats] } = await db.query(`
        SELECT (SELECT COUNT(*) FROM restaurants) AS restaurants,
               (SELECT COUNT(*) FROM users) AS users,
               subscription_counts.*
        FROM (
            SELECT COUNT(*) FILTER (WHERE status = 'active') AS active_subscriptions,
                   COUNT(*) FILTER (WHERE status = 'expired') AS expired_subscriptions,
                   COUNT(*) FILTER (WHERE payment_status = 'pending') AS pending_payments
            FROM subscriptions
        ) AS subscription_counts
    `);

    return {
        restaurants: Number(stats.restaurants),
        users: Number(stats.users),
        active_subscriptions: Number(stats.active_subscriptions),
        expired_subscriptions: Number(stats.expired_subscriptions),
        pending_payments: Number(stats.pending_payments)
    };
}

async function getRestaurants() {
    const result = await db.query(`
  SELECT
    r.id AS restaurant_id,
    r.name AS restaurant_name,
    r.phone AS restaurant_phone,
    r.slug,
    r.logo_url,

    u.phone AS user_phone,

    s.id AS subscription_id,
    s.status AS subscription_status,
    s.payment_status,
    s.payment_reference,
    s.starts_at,
    s.ends_at,

    p.id AS plan_id,
    COALESCE(p.display_name, p.name) AS plan_name,
    p.price,

    COALESCE(pr.count, 0) AS products_count,
    COALESCE(b.count, 0) AS branches_count,
    COALESCE(rv.count, 0) AS reviews_count

  FROM restaurants r

  LEFT JOIN users u
    ON u.restaurant_id = r.id

  LEFT JOIN subscriptions s
    ON s.restaurant_id = r.id

  LEFT JOIN plans p
    ON p.id = s.plan_id

  LEFT JOIN (
    SELECT restaurant_id, COUNT(*) AS count FROM products GROUP BY restaurant_id
  ) pr ON pr.restaurant_id = r.id

  LEFT JOIN (
    SELECT restaurant_id, COUNT(*) AS count FROM branches GROUP BY restaurant_id
  ) b ON b.restaurant_id = r.id

  LEFT JOIN (
    SELECT p.restaurant_id, COUNT(*) AS count
    FROM reviews v JOIN products p ON p.id = v.product_id
    GROUP BY p.restaurant_id
  ) rv ON rv.restaurant_id = r.id

  ORDER BY r.created_at DESC
`);
    return result.rows;
}

async function getPlans() {
    const { rows } = await db.query(`
        SELECT p.*,
               (
                   SELECT json_agg(json_build_object('key', f.feature_key, 'value', f.feature_value))
                   FROM plan_features f
                   WHERE f.plan_id = p.id
               ) AS feature_rows
        FROM plans p
        ORDER BY p.price ASC
    `);

    return rows.map(({ feature_rows, ...plan }) => ({
        ...plan,
        features: (feature_rows || []).reduce((features, feature) => {
            features[feature.key] = feature.value;
            return features;
        }, {})
    }));
}

async function updatePlan(planId, data) {
    const {
        name,
        price,
        max_products,
        max_branches,
        max_reviews,
        is_active,
        features
    } = data;

    const result = await db.query(
        `
    UPDATE plans
    SET
      name = $1,
      price = $2,
      max_products = $3,
      max_branches = $4,
      max_reviews = $5,
      is_active = $6
    WHERE id = $7
    RETURNING *
    `,
        [
            name,
            price,
            max_products,
            max_branches,
            max_reviews,
            is_active,
            planId
        ]
    );

    const plan = result.rows[0];

    if (!plan) return null;

    if (features) {
        for (const [key, value] of Object.entries(features)) {
            await db.query(
                `
        INSERT INTO plan_features
        (
          plan_id,
          feature_key,
          feature_value
        )
        VALUES
        ($1,$2,$3)
        ON CONFLICT (plan_id, feature_key)
        DO UPDATE SET feature_value = EXCLUDED.feature_value
        `,
                [
                    planId,
                    key,
                    String(value)
                ]
            );
        }
    }

    return plan;
}

function subscriptionError(status, message) {
    return Object.assign(new Error(message), { status });
}

const administrativePaymentTransitions = {
    pending: ['pending', 'failed'],
    failed: ['failed', 'pending'],
    paid: ['paid', 'refunded'],
    refunded: ['refunded']
};

function validateNonPaymentUpdate(old, status, paymentStatus) {
    const nextStatus = status ?? old.status;
    const previousPayment = old.payment_status ?? 'pending';
    const nextPayment = paymentStatus ?? previousPayment;
    const activates = ['active', 'trial'].includes(nextStatus) && nextStatus !== old.status;
    const changesPayment = nextPayment !== previousPayment;
    const invalidPaymentTransition = changesPayment &&
        !administrativePaymentTransitions[previousPayment]?.includes(nextPayment);
    const leavesAccessAfterReversal = ['active', 'trial'].includes(nextStatus) &&
        ['failed', 'refunded'].includes(nextPayment);
    const changesLegacyPayment = nextStatus === 'active' && old.status === 'active' && changesPayment;
    if (activates || invalidPaymentTransition || leavesAccessAfterReversal || changesLegacyPayment) {
        throw subscriptionError(409, 'استخدم عملية الدفع للتفعيل، وعلّق الاشتراك أو أنهه عند عكس الدفع.');
    }
}

async function updateSubscription(subscriptionId, data, adminId, pool = db) {
    const { action, status, payment_status: paymentStatus, plan_id: planId, ends_at: endsAt } = data;
    const reference = typeof data.payment_reference === 'string' ? data.payment_reference.trim() : '';
    if (action !== undefined && (!['confirm', 'renew'].includes(action) || !reference || reference.length > 120)) {
        throw subscriptionError(400, 'اختر عملية دفع وأدخل مرجعًا صالحًا.');
    }
    if ((status && !['active', 'trial', 'pending', 'expired', 'suspended'].includes(status)) ||
        (paymentStatus && !['pending', 'paid', 'failed', 'refunded'].includes(paymentStatus))) {
        throw subscriptionError(400, 'حالة الاشتراك أو الدفع غير صالحة.');
    }

    const client = await pool.connect();
    let discard = false;
    try {
        await client.query('BEGIN');
        await client.query(guardSql);
        const { rows: [locked] } = await client.query(
            "SELECT *, to_char(ends_at, 'YYYY-MM-DD') AS ends_at_date FROM subscriptions WHERE id = $1 FOR UPDATE", [subscriptionId]
        );
        if (!locked) {
            await client.query('ROLLBACK');
            return null;
        }

        const { ends_at_date: oldEndDate, ...old } = locked;
        let updated;
        if (action) {
            const targetPlan = planId || old.plan_id;
            if (!targetPlan) throw subscriptionError(400, 'اختر باقة للاشتراك.');
            const claim = await client.query(
                `INSERT INTO subscription_payment_operations (payment_reference, subscription_id, action, plan_id)
                 VALUES ($1, $2, $3, $4)
                 ON CONFLICT (payment_reference) DO NOTHING RETURNING payment_reference`,
                [reference, subscriptionId, action, targetPlan]
            );
            if (!claim.rowCount) {
                const { rows: [operation] } = await client.query(
                    'SELECT subscription_id, action, plan_id FROM subscription_payment_operations WHERE payment_reference = $1',
                    [reference]
                );
                if (operation.subscription_id !== old.id || operation.action !== action || operation.plan_id !== targetPlan) {
                    throw subscriptionError(409, 'مرجع الدفع مستخدم في عملية أخرى.');
                }
                await client.query('COMMIT');
                return old;
            }

            const legacy = await client.query(
                "SELECT 1 FROM subscriptions WHERE payment_reference = $1 AND payment_status = 'paid' LIMIT 1",
                [reference]
            );
            if (legacy.rowCount) throw subscriptionError(409, 'مرجع الدفع مرتبط بدفعة مؤكدة.');
            const mayConfirm = ['pending', 'trial', 'active', 'expired', 'suspended'].includes(old.status) &&
                old.payment_status !== 'paid';
            const mayRenew = ['active', 'expired'].includes(old.status) && old.payment_status === 'paid';
            if (action === 'confirm' ? !mayConfirm : !mayRenew) {
                throw subscriptionError(409, 'عملية الدفع لا تتوافق مع حالة الاشتراك.');
            }

            // Existing Rate Me plans use an annual term.
            const result = await client.query(
                `UPDATE subscriptions
                 SET status = 'active', payment_status = 'paid', payment_reference = $1,
                     plan_id = $2,
                     starts_at = CASE WHEN $3 = 'renew' AND ends_at > LOCALTIMESTAMP
                                      THEN starts_at ELSE LOCALTIMESTAMP END,
                     ends_at = (CASE WHEN $3 = 'renew'
                                    THEN GREATEST(ends_at, LOCALTIMESTAMP)
                                    ELSE LOCALTIMESTAMP END) + INTERVAL '1 year'
                 WHERE id = $4 RETURNING *`,
                [reference, targetPlan, action, subscriptionId]
            );
            updated = result.rows[0];
        } else {
            validateNonPaymentUpdate(old, status, paymentStatus);
            if (['active', 'trial'].includes(old.status)) {
                const changesEnd = endsAt && endsAt !== oldEndDate;
                if (changesEnd || (planId && planId !== old.plan_id)) {
                    throw subscriptionError(409, 'استخدم عملية دفع لتغيير مدة الاشتراك الساري أو باقته.');
                }
            }
            const result = await client.query(
                `UPDATE subscriptions SET status = COALESCE($1, status),
                     payment_status = COALESCE($2, payment_status), plan_id = COALESCE($3, plan_id),
                     ends_at = CASE WHEN $4::date IS DISTINCT FROM ends_at::date
                                    THEN COALESCE($4::date, ends_at) ELSE ends_at END
                 WHERE id = $5 RETURNING *`,
                [status || null, paymentStatus || null, planId || null, endsAt || null, subscriptionId]
            );
            updated = result.rows[0];
        }

        const changes = buildSubscriptionChanges(old, updated);
        if (action || changes.length) {
            await logActivity({
                adminId,
                restaurantId: updated.restaurant_id,
                action: 'subscription_updated',
                oldValue: old,
                newValue: { subscription: updated, changes, payment_action: action }
            }, client);
        }
        await client.query('COMMIT');
        return updated;
    } catch (error) {
        try { await client.query('ROLLBACK'); } catch { discard = true; }
        throw error;
    } finally {
        client.release(discard);
    }
}

async function getRestaurantActivityLogs(restaurantId) {
    const result = await db.query(
        `
    SELECT
      l.*,
      a.username AS admin_username
    FROM platform_activity_logs l
    LEFT JOIN platform_admins a
      ON a.id = l.admin_id
    WHERE l.restaurant_id = $1
    ORDER BY l.created_at DESC
    LIMIT 50
    `,
        [restaurantId]
    );

    return result.rows;
}

async function logActivity({
    adminId,
    restaurantId,
    action,
    oldValue = null,
    newValue = null
}, client = db) {
    await client.query(
        `
    INSERT INTO platform_activity_logs
    (
      admin_id,
      restaurant_id,
      action,
      old_value,
      new_value
    )
    VALUES
    ($1,$2,$3,$4,$5)
    `,
        [
            adminId,
            restaurantId,
            action,
            oldValue,
            newValue
        ]
    );
}

function buildSubscriptionChanges(oldSub, newSub) {

    const changes = [];

    if (oldSub.plan_id !== newSub.plan_id) {

        changes.push({
            field: 'plan',
            old: oldSub.plan_id,
            new: newSub.plan_id
        });

    }

    if (oldSub.payment_status !== newSub.payment_status) {

        changes.push({
            field: 'payment_status',
            old: oldSub.payment_status,
            new: newSub.payment_status
        });

    }

    if (oldSub.status !== newSub.status) {

        changes.push({
            field: 'subscription_status',
            old: oldSub.status,
            new: newSub.status
        });

    }

    const oldEndDate = oldSub.ends_at
        ? new Date(oldSub.ends_at).toISOString().slice(0, 10)
        : null;

    const newEndDate = newSub.ends_at
        ? new Date(newSub.ends_at).toISOString().slice(0, 10)
        : null;

    if (oldEndDate !== newEndDate) {
        changes.push({
            field: 'ends_at',
            old: oldEndDate,
            new: newEndDate
        });
    }

    if (
        (oldSub.payment_reference || '') !==
        (newSub.payment_reference || '')
    ) {

        changes.push({
            field: 'payment_reference',
            old: oldSub.payment_reference,
            new: newSub.payment_reference
        });

    }

    return changes;

}

module.exports = {
    getDashboardStats,
    getRestaurants,
    getPlans,
    updateSubscription,
    logActivity,
    getRestaurantActivityLogs,
    updatePlan
};