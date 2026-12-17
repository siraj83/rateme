const db = require('../db');

async function findSubscription(restaurantId, eligibleOnly, connection = db) {
    const result = await connection.query(
        `SELECT s.*, COALESCE(p.display_name, p.name) AS plan_name,
                p.price, p.max_products, p.max_reviews, p.max_branches,
                CASE WHEN s.status = 'trial' THEN LEAST(s.ends_at, s.trial_ends_at)
                     ELSE s.ends_at END AS effective_ends_at,
                CASE
                    WHEN s.status = 'trial' AND
                         (s.ends_at IS NULL AND s.trial_ends_at IS NULL
                          OR LEAST(s.ends_at, s.trial_ends_at) <= LOCALTIMESTAMP) THEN 'expired'
                    WHEN s.status = 'active' AND s.ends_at <= LOCALTIMESTAMP THEN 'expired'
                    WHEN (s.status = 'active' AND COALESCE(s.payment_status, 'pending') NOT IN ('paid', 'pending'))
                      OR (s.status = 'trial' AND COALESCE(s.payment_status, 'pending') <> 'pending') THEN 'suspended'
                    ELSE s.status
                END AS effective_status
         FROM subscriptions s LEFT JOIN plans p ON p.id = s.plan_id
         WHERE s.restaurant_id = $1
           AND (NOT $2 OR (
               (s.status = 'active' AND COALESCE(s.payment_status, 'pending') IN ('paid', 'pending')
                AND (s.ends_at IS NULL OR s.ends_at > LOCALTIMESTAMP))
               OR (s.status = 'trial' AND COALESCE(s.payment_status, 'pending') = 'pending'
                   AND LEAST(s.ends_at, s.trial_ends_at) > LOCALTIMESTAMP)
           ))
         ORDER BY s.created_at DESC NULLS LAST, s.id DESC LIMIT 1`,
        [restaurantId, eligibleOnly]
    );
    return result.rows[0] || null;
}

function getCurrentSubscription(restaurantId) {
    return findSubscription(restaurantId, true);
}

function getLatestSubscription(restaurantId) {
    return findSubscription(restaurantId, false);
}

async function canAddProduct(restaurantId, connection = db) {
    const subscription = await findSubscription(restaurantId, true, connection);

    if (!subscription) {
        return {
            ok: false,
            message: 'لا يوجد اشتراك فعال'
        };
    }

    if (subscription.max_products === null) {
        return {
            ok: true,
            subscription
        };
    }

    const countResult = await connection.query(
        `
    SELECT COUNT(*)
    FROM products
    WHERE restaurant_id = $1
    `,
        [restaurantId]
    );

    const productsCount = Number(countResult.rows[0].count);

    if (productsCount >= subscription.max_products) {
        return {
            ok: false,
            message: 'لقد وصلت إلى الحد الأقصى للمنتجات في باقتك'
        };
    }

    return {
        ok: true,
        subscription
    };
}

async function getBranchCounts(restaurantId, connection = db) {
    const result = await connection.query(
        `
        SELECT
            COUNT(*) FILTER (
                WHERE is_active IS TRUE
            )::int AS active_count,

            COUNT(*) FILTER (
                WHERE is_active IS FALSE
            )::int AS archived_count
        FROM branches
        WHERE restaurant_id = $1
        `,
        [restaurantId]
    );

    return {
        active: result.rows[0]?.active_count || 0,
        archived: result.rows[0]?.archived_count || 0
    };
}

async function canAddBranch(restaurantId, connection = db) {
    const subscription =
        await findSubscription(restaurantId, true, connection);

    if (!subscription) {
        return {
            ok: false,
            message: 'لا يوجد اشتراك نشط'
        };
    }

    const maxBranches =
        subscription.max_branches === null
            ? null
            : Number(subscription.max_branches);

    const branchCounts =
        await getBranchCounts(restaurantId, connection);

    if (
        maxBranches !== null &&
        branchCounts.active >= maxBranches
    ) {
        return {
            ok: false,
            message:
                'لقد وصلت إلى الحد الأقصى للفروع في باقتك'
        };
    }

    return {
        ok: true,
        active_branches_count: branchCounts.active,
        archived_branches_count: branchCounts.archived,
        max_branches: maxBranches
    };
}

async function getSubscriptionSummary(restaurantId) {
    const subscription = await getLatestSubscription(restaurantId);

    if (!subscription) {
        return {
            ok: false,
            message: 'لا يوجد اشتراك لهذا المطعم'
        };
    }

    const productsCountResult = await db.query(
        `
        SELECT COUNT(*)::int AS count
        FROM products
        WHERE restaurant_id = $1
        `,
        [restaurantId]
    );

    const productsCount =
        Number(productsCountResult.rows[0]?.count || 0);

    const branchCounts =
        await getBranchCounts(restaurantId);

    return {
        ok: true,

        plan_name: subscription.plan_name,
        price: subscription.price,
        status: subscription.effective_status,
        stored_status: subscription.status,
        payment_status: subscription.payment_status,
        trial_ends_at: subscription.trial_ends_at,
        starts_at: subscription.starts_at,
        ends_at: subscription.effective_ends_at,

        max_products: subscription.max_products,
        max_branches: subscription.max_branches,

        products_count: productsCount,

        // للتوافق مع الواجهة القديمة: يمثل النشط فقط
        branches_count: Number(branchCounts.active || 0),

        active_branches_count:
            Number(branchCounts.active || 0),

        archived_branches_count:
            Number(branchCounts.archived || 0)
    };
}

async function createTrial(client, restaurantId, planId) {
    await client.query(
        `INSERT INTO subscriptions
           (restaurant_id, plan_id, status, payment_status, starts_at, ends_at, trial_ends_at)
         SELECT $1, $2, 'trial', 'pending', LOCALTIMESTAMP, expiry, expiry
         FROM (
             SELECT LOCALTIMESTAMP + make_interval(days => COALESCE(
                 (SELECT trial_days FROM platform_settings ORDER BY created_at, id LIMIT 1), 14
             )) AS expiry
         ) AS trial`,
        [restaurantId, planId]
    );
}

module.exports = {
    createTrial,
    getCurrentSubscription,
    getLatestSubscription,
    getSubscriptionSummary,
    canAddProduct,
    canAddBranch
};