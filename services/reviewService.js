const uuidPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

function isUuid(value) {
    return typeof value === 'string' && uuidPattern.test(value);
}

async function submitReview(db, productId, body) {
    const { branch_id: branch, device_token: device, idempotency_key: key } = body;
    const ratings = [body.taste_rating, body.presentation_rating, body.price_rating];
    const name = typeof body.customer_name === 'string' ? body.customer_name.trim() || null : null;
    const comment = typeof body.comment === 'string' ? body.comment.trim() : '';
    const visitDate = body.visit_date ?? null;
    if (![productId, branch, device, key].every(isUuid) ||
        ratings.some(rating => !Number.isInteger(rating) || rating < 1 || rating > 5) ||
        (name?.length ?? 0) > 100 || comment.length > 2000 ||
        (visitDate !== null && (typeof visitDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(visitDate)))) {
        return 'invalid';
    }

    const result = await db.query(
        `WITH eligible AS (
             SELECT p.id FROM products p JOIN branches b ON b.restaurant_id = p.restaurant_id
             WHERE p.id = $1 AND b.id = $2 AND p.is_visible AND b.is_active
         ), inserted AS (
             INSERT INTO reviews
               (product_id, branch_id, device_token, idempotency_key, rating,
                taste_rating, presentation_rating, price_rating, customer_name, comment, visit_date)
             SELECT id, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11 FROM eligible
             ON CONFLICT DO NOTHING RETURNING id
         )
         SELECT EXISTS (SELECT 1 FROM eligible) AS eligible,
                EXISTS (SELECT 1 FROM inserted) AS inserted`,
        [productId, branch, device, key, Math.round(ratings.reduce((a, b) => a + b) / 3),
            ...ratings, name, comment, visitDate]
    );
    if (result.rows[0].inserted) return 'created';

    const replay = await db.query(
        `SELECT 1 FROM reviews
         WHERE idempotency_key = $1 AND product_id = $2 AND branch_id = $3 AND device_token = $4
           AND taste_rating = $5 AND presentation_rating = $6 AND price_rating = $7
           AND customer_name IS NOT DISTINCT FROM $8::text AND comment = $9 AND visit_date IS NOT DISTINCT FROM $10::date`,
        [key, productId, branch, device, ...ratings, name, comment, visitDate]
    );
    if (replay.rowCount) return 'replayed';
    return result.rows[0].eligible ? 'conflict' : 'unavailable';
}

module.exports = { isUuid, submitReview };
