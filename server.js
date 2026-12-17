const { randomUUID } = require('node:crypto');
const { performance } = require('node:perf_hooks');
const { isUuid, submitReview } = require('./services/reviewService');
const express = require('express');
const { rateLimit } = require('express-rate-limit');
const cors = require('cors');
const sessions = require('./services/sessionService');
const db = require('./db');
const bcrypt = require('bcryptjs');
const isGoogleMapsUrl = require('./assets/js/common/maps');
const { normalizePhone, validNewPassword, parseProductPrice } = require('./services/inputValidation');
const WebSocket = require('ws');
const multer = require('multer');
const { createClient } = require('@supabase/supabase-js');
const subscriptionService = require('./services/subscriptionService');
const adminService = require('./services/adminService');
const writeFreeze = require('./services/writeFreeze');
const platformSettingsService = require('./services/platformSettingsService');
const { createInvoiceQueue, invoiceError } = require('./services/invoiceQueue');
const { renderInvoice } = require('./services/invoiceRenderer');
const invoiceResourceGuard = require('./services/invoiceResourceGuard');
const sensitiveResponseCache = require('./middleware/sensitiveResponseCache');
const invoiceQueue = createInvoiceQueue();
const app = express();
// الوثوق بـ Nginx المحلي فقط
app.set('trust proxy', 'loopback');
app.use(sensitiveResponseCache);
const path = require('path');

function createSlug(value) {
    return String(value || '')
        .trim()
        .toLowerCase()
        .replace(/[^\p{L}\p{N}]+/gu, '-')
        .replace(/^-+|-+$/g, '');
}

app.use((_req, res, next) => {
    res.set('Content-Security-Policy',
        "script-src 'self' https://cdn.jsdelivr.net https://unpkg.com; object-src 'none'; base-uri 'self'; frame-ancestors 'none'; form-action 'self'");
    res.set('X-Content-Type-Options', 'nosniff');
    next();
});

app.get('/', (req, res) => {
    res.sendFile(path.join(__dirname, 'views', 'landing', 'landing.html'));
});

app.get('/login', (req, res) => {
    res.sendFile(path.join(__dirname, 'views', 'auth', 'login.html'));
});

app.get('/register', (req, res) => {
    res.sendFile(path.join(__dirname, 'views', 'auth', 'register.html'));
});

app.get('/dashboard', (req, res) => {
    res.sendFile(path.join(__dirname, 'views', 'dashboard', 'index.html'));
});

app.get('/admin', (req, res) => {
    res.sendFile(path.join(__dirname, 'views', 'admin', 'admin.html'));
});

app.get('/admin-login', (req, res) => {
    res.sendFile(path.join(__dirname, 'views', 'admin', 'admin-login.html'));
});

app.get('/review', (req, res) => {
    res.sendFile(path.join(__dirname, 'views', 'review', 'review.html'));
});

app.get('/health', async (req, res) => {
    try {
        const result = await db.withContext({ scope: 'readiness' },
            () => db.query(`SELECT rateme_access.ready()
                AND rateme_access.release_validation_ready()
                AND row_security_active('rateme_access.sessions')
                AND has_table_privilege('rateme_access.sessions','SELECT')
                AND has_table_privilege('rateme_access.sessions','INSERT')
                AND has_table_privilege('rateme_access.sessions','DELETE') AS ready`));
        if (result.rows[0]?.ready !== true || !(await sessions.readiness())) {
            throw new Error('Database authorization unavailable');
        }

        res.status(200).json({
            success: true,
            status: 'ok'
        });

    } catch (error) {
        console.error('Health check failed:', error);

        res.status(503).json({
            success: false,
            status: 'unavailable'
        });
    }
});

async function createUniqueBranchSlug(client, restaurantId, branchName, excludedBranchId = null) {
    const baseSlug = createSlug(branchName) || 'branch';

    let candidate = baseSlug;
    let counter = 2;

    while (true) {
        const result = await client.query(
            `
            SELECT id
            FROM branches
            WHERE restaurant_id = $1
              AND slug = $2
              AND ($3::uuid IS NULL OR id <> $3)
            LIMIT 1
            `,
            [
                restaurantId,
                candidate,
                excludedBranchId
            ]
        );

        if (!result.rows.length) {
            return candidate;
        }

        candidate = `${baseSlug}-${counter}`;
        counter += 1;
    }
}

const upload = multer({
    storage: multer.memoryStorage(),

    limits: {
        fileSize: 5 * 1024 * 1024,
        files: 1
    },

    fileFilter: (req, file, cb) => {

        const allowedTypes = [
            'image/jpeg',
            'image/png',
            'image/webp'
        ];

        if (!allowedTypes.includes(file.mimetype)) {
            return cb(
                new Error('INVALID_IMAGE_TYPE')
            );
        }

        cb(null, true);
    }
});

function handleImageUpload(req, res, next) {

    upload.single('image')(
        req,
        res,
        (error) => {

            if (!error) {
                return next();
            }

            if (
                error instanceof multer.MulterError &&
                error.code === 'LIMIT_FILE_SIZE'
            ) {
                return res.status(413).json({
                    success: false,
                    message:
                        'حجم الصورة يتجاوز الحد المسموح (5MB).'
                });
            }

            if (error.message === 'INVALID_IMAGE_TYPE') {
                return res.status(415).json({
                    success: false,
                    message:
                        'يسمح فقط بصور JPG وPNG وWEBP.'
                });
            }

            return res.status(400).json({
                success: false,
                message:
                    'تعذر معالجة الملف المرفوع.'
            });
        }
    );
}

const supabase = createClient(
    process.env.SUPABASE_URL,
    process.env.SUPABASE_SERVICE_KEY,
    {
        realtime: {
            transport: WebSocket
        }
    }
);

const allowedCorsOrigins = new Set((process.env.CORS_ORIGINS || '').split(',').map(origin => origin.trim()).filter(Boolean));
app.use(cors({ origin: (origin, callback) => callback(null, allowedCorsOrigins.has(origin)) }));
app.use(express.json());
app.disable('x-powered-by');
app.use('/assets', express.static(path.join(__dirname, 'assets')));


const adminLoginLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 5,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    skipSuccessfulRequests: true,
    message: {
        success: false,
        message:
            'تم تجاوز عدد محاولات دخول المسؤول. يرجى المحاولة لاحقًا.'
    }
});

const restaurantLoginLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 10,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    skipSuccessfulRequests: true,
    message: {
        success: false,
        message:
            'عدد محاولات تسجيل الدخول كبير جدًا. يرجى الانتظار قليلًا قبل المحاولة مجددًا.'
    }
});

const registerLimiter = rateLimit({
    windowMs: 60 * 60 * 1000,
    limit: 10,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    message: {
        success: false,
        message:
            'تم تجاوز عدد طلبات إنشاء الحسابات المسموح به. يرجى المحاولة لاحقًا.'
    }
});

const safeMethods = new Set(['GET', 'HEAD', 'OPTIONS']);

function authenticateKind(kind) {
    return async (req, res, next) => {
        try {
            const decoded = await sessions.read(req, kind);
            if (!decoded) return res.status(401).json({ success: false, message: 'انتهت صلاحية الجلسة.' });
            const proceed = () => {
                if (kind === 'restaurant') {
                    req.user = decoded;
                    return db.withContext({ scope: 'tenant', tenant: decoded.restaurant_id }, next);
                }
                req.admin = decoded;
                const path = req.route.path;
                const context = { scope: 'admin_read', actor: decoded.admin_id };
                if (req.method === 'PUT' && path === '/api/admin/subscriptions/:id') {
                    if (!isUuid(req.params.id)) return res.status(400).json({ success: false });
                    context.scope = 'payment';
                    context.target = req.params.id;
                    context.payment = typeof req.body?.payment_reference === 'string' ? req.body.payment_reference.trim() : '';
                } else if (path.endsWith('/activity')) {
                    context.scope = 'activity';
                    context.tenant = isUuid(req.params.id) ? req.params.id : '';
                } else if (req.method === 'PUT' && path === '/api/admin/plans/:id') {
                    context.scope = 'plan_write';
                    context.target = isUuid(req.params.id) ? req.params.id : '';
                } else if (req.method === 'PUT' && path === '/api/admin/platform-settings') {
                    context.scope = 'settings_write';
                }
                db.withContext(context, next);
            };
            if (safeMethods.has(req.method)) return proceed();
            sessions.protect(kind)(req, res, proceed);
        } catch (error) {
            console.error('Session lookup failed:', error.code);
            res.status(503).json({ success: false, message: 'تعذّر التحقق من الجلسة.' });
        }
    };
}

const authenticate = authenticateKind('restaurant');
const authenticateAdmin = authenticateKind('admin');
app.get('/api/session/csrf/:kind', sessions.csrf);
app.get('/api/session/restaurant', authenticate, (req, res) =>
    res.set('Cache-Control', 'no-store').json({ success: true, user: req.user }));
app.get('/api/session/admin', authenticateAdmin, (req, res) =>
    res.set('Cache-Control', 'no-store').json({ success: true, admin: req.admin }));
for (const kind of ['restaurant', 'admin']) {
    app.post(`/api/session/${kind}/logout`, sessions.protect(kind), async (req, res) => {
        try {
            await sessions.revoke(req, res, kind);
            res.status(204).end();
        } catch (error) {
            console.error('Session revoke failed:', error.code);
            res.sendStatus(503);
        }
    });
}

app.get('/api/platform-branding', (_req, _res, next) => db.withContext({ scope: 'branding' }, next), async (req, res) => {
    try {
        const settings =
            await platformSettingsService.getSettings();

        res.json({
            success: true,
            branding: {
                platform_name:
                    settings?.platform_name ||
                    'Rate Me',

                platform_name_ar:
                    settings?.platform_name_ar ||
                    'قيمني',

                logo_url:
                    settings?.logo_url ||
                    null
            }
        });

    } catch (error) {
        console.error(
            'Platform branding error:',
            error
        );

        res.status(500).json({
            success: false,
            message:
                'تعذر تحميل هوية المنصة'
        });
    }
});

// Admin
app.post('/api/admin/login', adminLoginLimiter, sessions.protect('guest'), async (req, res) => {
    try {
        const { username, password } = req.body;

        const result = await db.withContext({ scope: 'admin_login', username },
            () => db.query('SELECT * FROM rateme_access.admin_credentials()'));

        if (result.rows.length === 0) {
            return res.status(401).json({
                success: false,
                message: 'بيانات الدخول غير صحيحة'
            });
        }

        const admin = result.rows[0];

        const passwordValid = await bcrypt.compare(
            password,
            admin.password_hash
        );

        if (!passwordValid) {
            return res.status(401).json({
                success: false,
                message: 'بيانات الدخول غير صحيحة'
            });
        }


        const identity = { admin_id: admin.id, id: admin.id, username: admin.username };
        await sessions.issue(req, res, 'admin', identity);
        res.json({ success: true, admin: { id: admin.id, username: admin.username } });

    } catch (error) {
        console.error(error);
        res.status(500).json({
            success: false,
            message: 'تعذّر تنفيذ الطلب.'
        });
    }
});


app.get('/api/admin/dashboard', authenticateAdmin, async (req, res) => {
    try {
        const stats = await adminService.getDashboardStats();

        res.json({
            success: true,
            stats
        });

    } catch (error) {
        res.status(500).json({
            success: false,
            message: 'تعذّر تنفيذ الطلب.'
        });
    }
});


app.get('/api/admin/restaurants', authenticateAdmin, async (req, res) => {
    try {
        const restaurants = await adminService.getRestaurants();

        res.json({
            success: true,
            restaurants
        });

    } catch (error) {
        res.status(500).json({
            success: false,
            message: 'تعذّر تنفيذ الطلب.'
        });
    }
});


app.get('/api/admin/plans', authenticateAdmin, async (req, res) => {
    try {
        const plans = await adminService.getPlans();

        res.json({
            success: true,
            plans
        });

    } catch (error) {
        res.status(500).json({
            success: false,
            message: 'تعذّر تنفيذ الطلب.'
        });
    }
});


app.put('/api/admin/subscriptions/:id', writeFreeze.requireOpen, authenticateAdmin, async (req, res) => {
    try {
        const subscription = await adminService.updateSubscription(
            req.params.id,
            req.body,
            req.admin.admin_id
        );

        if (!subscription) {
            return res.status(404).json({
                success: false,
                message: 'Subscription not found'
            });
        }

        res.json({
            success: true,
            subscription
        });

    } catch (error) {
        if (writeFreeze.isUnavailable(error)) return writeFreeze.unavailable(res);
        if (error.status) return res.status(error.status).json({ success: false, message: error.message });
        console.error('Subscription update failed:', error.code);
        res.status(500).json({ success: false, message: 'تعذّر تحديث الاشتراك.' });
    }
});

const missingRestaurantPasswordHash = bcrypt.hashSync(require('node:crypto').randomUUID(), 10);

app.post('/api/login', restaurantLoginLimiter, sessions.protect('guest'), async (req, res) => {
    try {
        const { phone, password } = req.body;

        const literalPhone = typeof phone === 'string' ? phone : '';
        const result = await db.withContext({ scope: 'restaurant_login', phone: literalPhone },
            () => db.query('SELECT * FROM rateme_access.restaurant_credentials()'));
        const user = result.rows.length === 1 ? result.rows[0] : undefined;
        const submitted = typeof password === 'string' ? password : '';
        const passwordValid = await bcrypt.compare(submitted, user?.password_hash || missingRestaurantPasswordHash);
        if (!user || typeof password !== 'string' || !passwordValid) {
            return res.status(401).json({ success: false, message: 'بيانات الدخول غير صحيحة' });
        }

        const subscription = await db.withContext({ scope: 'tenant', tenant: user.restaurant_id },
            () => subscriptionService.getLatestSubscription(user.restaurant_id));


        const identity = {
                id: user.id,
                phone: user.phone,
                email: user.email,
                restaurant_id: user.restaurant_id,
                restaurant_name: user.restaurant_name,
                slug: user.slug,
                logo_url: user.logo_url,
                plan_name: subscription?.plan_name || 'غير محددة'
        };
        await sessions.issue(req, res, 'restaurant', { ...identity, user_id: user.id });
        res.json({ success: true, user: identity });

    } catch (error) {
        if (error.code === 'RM401') {
            return res.status(401).json({ success: false, message: 'بيانات الدخول غير صحيحة' });
        }
        console.error(error.code);

        res.status(500).json({
            success: false,
            message: 'تعذّر تنفيذ الطلب.'
        });
    }
});

app.get('/api/subscription', authenticate, async (req, res) => {
    try {
        const summary =
            await subscriptionService.getSubscriptionSummary(
                req.user.restaurant_id
            );

        if (!summary.ok) {
            return res.status(404).json({
                success: false,
                message: summary.message
            });
        }

        return res.json({
            success: true,
            subscription: summary
        });

    } catch (error) {
        console.error('Subscription API error:', error);

        return res.status(500).json({
            success: false,
            message: 'تعذّر تنفيذ الطلب.'
        });
    }
});

// Delete Old Image if Changeed
async function deleteImageFromStorage(imageUrl, restaurantId) {
    if (!imageUrl) return;
    try {
        const bucket = process.env.SUPABASE_BUCKET;
        const url = new URL(imageUrl);
        const storage = new URL(process.env.SUPABASE_URL);
        const prefix = `/storage/v1/object/public/${bucket}/${restaurantId}/products/`;
        if (!bucket || storage.protocol !== 'https:' || url.origin !== storage.origin || !url.pathname.startsWith(prefix)) return;
        const name = url.pathname.slice(prefix.length);
        if (!/^[a-z0-9-]+\.webp$/i.test(name)) return;
        const { error } = await supabase.storage.from(bucket).remove([`${restaurantId}/products/${name}`]);
        if (error) console.warn('Image removal failed:', error.statusCode);
    } catch {
        console.warn('Image removal could not validate the stored URL');
    }
}

// Add Products
async function requireActiveSubscription(req, res, next) {
    try {
        const subscription = await subscriptionService.getCurrentSubscription(req.user.restaurant_id);
        if (!subscription) {
            return res.status(403).json({ success: false, message: 'يلزم اشتراك سارٍ.' });
        }
        next();
    } catch (error) {
        console.error('Subscription lookup failed:', error.code);
        res.status(500).json({ success: false, message: 'تعذّر التحقق من الاشتراك.' });
    }
}

// Keep legacy ratings for rows whose original dimensions are unavailable.
const overallReviewRating = 'COALESCE((r.taste_rating::numeric + r.presentation_rating + r.price_rating) / 3, r.rating::numeric)';

app.post('/api/products', authenticate, async (req, res) => {
    try {
        const {
            name,
            price,
            image_url,
            is_visible
        } = req.body;

        if (!name) {
            return res.status(400).json({
                success: false,
                message: 'Product name is required'
            });
        }

        const validPrice = parseProductPrice(price === undefined ? 0 : price);
        if (validPrice === null) {
            return res.status(400).json({ success: false, message: 'أدخل سعراً صالحاً غير سالب.' });
        }

        const outcome = await db.withRestaurantCapacity(req.user.restaurant_id, async client => {
            const productCheck = await subscriptionService.canAddProduct(
                req.user.restaurant_id, client
            );

            if (!productCheck.ok) return productCheck;

            const result = await client.query(
                `
                INSERT INTO products
                (
                    restaurant_id,
                    name,
                    price,
                    image_url,
                    is_visible
                )
                VALUES
                ($1,$2,$3,$4,$5)
                RETURNING *
                `,
                [
                    req.user.restaurant_id,
                    name,
                    validPrice,
                    image_url || null,
                    is_visible !== false
                ]
            );

            return { ok: true, product: result.rows[0] };
        });
        if (!outcome.ok) return res.status(403).json({ success: false, message: outcome.message });

        res.json({
            success: true,
            product: outcome.product
        });

    } catch (error) {
        console.error('Add product error:', error);

        res.status(500).json({
            success: false,
            message: 'تعذّر تنفيذ الطلب.'
        });
    }
});

// Get Products
app.get('/api/products', authenticate, async (req, res) => {
    try {
        const result = await db.query(
            `
            SELECT
                p.id,
                p.restaurant_id,
                p.name,
                p.price,
                p.image_url,
                p.created_at,
                p.is_visible,
                ROUND(AVG(${overallReviewRating}), 2) AS avg_rating,
                ROUND(AVG(r.taste_rating), 2) AS avg_taste,
                ROUND(AVG(r.presentation_rating), 2) AS avg_presentation,
                ROUND(AVG(r.price_rating), 2) AS avg_price,
                COUNT(r.id) AS total_reviews
            FROM products p
            LEFT JOIN reviews r
                ON r.product_id = p.id
            WHERE p.restaurant_id = $1
            GROUP BY p.id
            ORDER BY AVG(${overallReviewRating}) DESC NULLS LAST, total_reviews DESC, p.id
            `,
            [req.user.restaurant_id]
        );

        res.json({
            success: true,
            products: result.rows
        });

    } catch (error) {
        res.status(500).json({
            success: false,
            message: 'تعذّر تنفيذ الطلب.'
        });
    }
});

app.put('/api/products/:id', authenticate, requireActiveSubscription, async (req, res) => {
    try {
        const {
            name,
            price,
            image_url
        } = req.body;

        const validPrice = price === undefined ? null : parseProductPrice(price);
        if (price !== undefined && validPrice === null) {
            return res.status(400).json({ success: false, message: 'أدخل سعراً صالحاً غير سالب.' });
        }

        const is_visible =
            req.body.is_visible === true ||
            req.body.is_visible === 'true';

        const oldProduct = await db.query(
            `
            SELECT image_url
            FROM products
            WHERE id = $1
            AND restaurant_id = $2
            `,
            [
                req.params.id,
                req.user.restaurant_id
            ]
        );

        const result = await db.query(
            `
            UPDATE products
            SET
                name = $1,
                price = COALESCE($2, price),
                image_url = $3,
                is_visible = $4
            WHERE id = $5
            AND restaurant_id = $6
            RETURNING *
            `,
            [
                name,
                validPrice,
                image_url,
                is_visible,
                req.params.id,
                req.user.restaurant_id
            ]
        );

        if (result.rows.length === 0) {
            return res.status(404).json({
                success: false,
                message: 'Product not found or not allowed'
            });
        }

        if (
            oldProduct.rows.length > 0 &&
            oldProduct.rows[0].image_url &&
            oldProduct.rows[0].image_url !== image_url
        ) {
            await deleteImageFromStorage(oldProduct.rows[0].image_url, req.user.restaurant_id);
        }

        res.json({
            success: true,
            product: result.rows[0]
        });

    } catch (error) {
        console.error(error);
        res.status(500).json({
            success: false,
            message: 'تعذّر تنفيذ الطلب.'
        });
    }
});

app.delete('/api/products/:id', writeFreeze.requireOpen, authenticate, requireActiveSubscription, async (req, res) => {
    try {
        const result = await db.query(
            `
            DELETE FROM products
            WHERE id = $1 AND restaurant_id = $2
            RETURNING image_url
            `,
            [
                req.params.id,
                req.user.restaurant_id
            ]
        );

        if (result.rows.length === 0) {
            return res.status(404).json({
                success: false,
                message: 'Product not found or not allowed'
            });
        }

        await deleteImageFromStorage(result.rows[0].image_url, req.user.restaurant_id);
        res.json({
            success: true
        });

    } catch (error) {
        if (writeFreeze.isUnavailable(error)) return writeFreeze.unavailable(res);
        if (error.code === '23503' && error.constraint === 'reviews_product_id_fkey') {
            return res.status(409).json({
                success: false,
                message: 'لا يمكن حذف منتج له تقييمات. يمكنك إخفاؤه من صفحة التقييم.'
            });
        }
        console.error(error);
        res.status(500).json({
            success: false,
            message: 'تعذّر تنفيذ الطلب.'
        });
    }
});

// Restaurants show
app.get('/api/restaurant/me', authenticate, async (req, res) => {
    try {
        const result = await db.query(
            `
            SELECT
                id,
                name,
                slug,
                logo_url,
                description,
                address,
                google_maps_url,
                phone,
                created_at
            FROM restaurants
            WHERE id = $1
            `,
            [req.user.restaurant_id]
        );

        if (result.rows.length === 0) {
            return res.status(404).json({
                success: false,
                message: 'Restaurant not found'
            });
        }

        res.json({
            success: true,
            restaurant: result.rows[0]
        });

    } catch (error) {
        res.status(500).json({
            success: false,
            message: 'تعذّر تنفيذ الطلب.'
        });
    }
});
// UPDATE restaurants
app.put('/api/restaurant/me', authenticate, async (req, res) => {
    try {
        const {
            name,
            logo_url,
            description,
            address,
            phone,
            google_maps_url
        } = req.body;
        if (!isGoogleMapsUrl(google_maps_url)) {
            return res.status(400).json({ success: false, message: 'أدخل رابط HTTPS صالحاً من خرائط Google.' });
        }


        const oldRestaurant = await db.query(
            `
            SELECT logo_url
            FROM restaurants
            WHERE id = $1
            `,
            [req.user.restaurant_id]
        );

        const result = await db.query(
            `
            UPDATE restaurants
            SET
                name = $1,
                logo_url = $2,
                description = $3,
                address = $4,
                phone = $5,
                google_maps_url = $6
            WHERE id = $7
            RETURNING *
            `,
            [
                name.trim(),
                logo_url,
                description || null,
                address || null,
                phone || null,
                google_maps_url || null,
                req.user.restaurant_id
            ]
        );

        if (
            oldRestaurant.rows.length > 0 &&
            oldRestaurant.rows[0].logo_url &&
            oldRestaurant.rows[0].logo_url !== logo_url
        ) {
            await deleteImageFromStorage(oldRestaurant.rows[0].logo_url, req.user.restaurant_id);
        }

        res.json({
            success: true,
            restaurant: result.rows[0]
        });

    } catch (error) {
        res.status(500).json({
            success: false,
            message: 'تعذّر تنفيذ الطلب.'
        });
    }
});

// add review
const reviewLimiter = rateLimit({
    windowMs: 60_000,
    limit: 60,
    keyGenerator: req => req.body.device_token.toLowerCase(),
    standardHeaders: 'draft-8',
    legacyHeaders: false
});

function requireReviewBrowser(req, res, next) {
    if (!isUuid(req.body?.device_token)) {
        return res.status(400).json({ success: false, message: 'معرّف المتصفح غير صالح.' });
    }
    next();
}

app.post('/api/products/:id/reviews', requireReviewBrowser, reviewLimiter, writeFreeze.requireOpen, async (req, res) => {
    try {
        const outcome = await db.withContext({
            scope: 'review',
            product: isUuid(req.params.id) ? req.params.id : '',
            branch: isUuid(req.body?.branch_id) ? req.body.branch_id : '',
            request: isUuid(req.body?.idempotency_key) ? req.body.idempotency_key : ''
        }, () => submitReview(db, req.params.id, req.body));
        if (outcome === 'created' || outcome === 'replayed') {
            return res.json({ success: true });
        }
        const failures = {
            invalid: [400, 'بيانات التقييم غير صالحة.'],
            unavailable: [404, 'المنتج أو الفرع غير متاح للتقييم.'],
            conflict: [409, 'أُرسل تقييم لهذا المنتج اليوم أو استُخدم معرّف الطلب سابقًا.']
        };
        const [status, message] = failures[outcome];
        res.status(status).json({ success: false, message });
    } catch (error) {
        if (writeFreeze.isUnavailable(error)) return writeFreeze.unavailable(res);
        if (['22007', '22008'].includes(error.code)) {
            return res.status(400).json({ success: false, message: 'تاريخ الزيارة غير صالح.' });
        }
        console.error('Review submission failed:', error.code);
        res.status(500).json({ success: false, message: 'تعذّر إرسال التقييم.' });
    }
});
// averge review
app.get('/api/products/:id/rating-summary',
    (req, _res, next) => db.withContext({ scope: 'rating', product: isUuid(req.params.id) ? req.params.id : '' }, next), async (req, res) => {
    try {
        const result = await db.query(
            `
            SELECT
                ROUND(AVG(${overallReviewRating}), 2) AS avg_rating,
                ROUND(AVG(taste_rating), 2) AS avg_taste,
                ROUND(AVG(presentation_rating), 2) AS avg_presentation,
                ROUND(AVG(price_rating), 2) AS avg_price,
                COUNT(*) AS total_reviews
            FROM reviews r
            WHERE product_id = $1
            `,
            [req.params.id]
        );

        res.json({
            success: true,
            summary: result.rows[0]
        });

    } catch (error) {
        res.status(500).json({
            success: false,
            message: 'تعذّر تنفيذ الطلب.'
        });
    }
});

// public restaurant
app.get('/api/public/restaurant/:slug',
    (req, _res, next) => db.withContext({ scope: 'public_slug', slug: req.params.slug }, next), async (req, res) => {
    try {
        const restaurantResult = await db.query(
            `
            SELECT
                id,
                name,
                slug,
                logo_url,
                description,
                address,
                google_maps_url
            FROM restaurants
            WHERE slug = $1
            `,
            [req.params.slug]
        );

        if (restaurantResult.rows.length === 0) {
            return res.status(404).json({
                success: false,
                message: 'المطعم المطلوب غير موجود'
            });
        }

        const restaurant = restaurantResult.rows[0];

        let selectedBranch = null;

        const requestedBranchSlug =
            String(req.query.branch || '').trim();

        if (requestedBranchSlug) {
            const selectedBranchResult = await db.query(
                `
                SELECT
                    id,
                    name,
                    slug,
                    address,
                    google_maps_url,
                    is_main
                FROM branches
                WHERE restaurant_id = $1
                AND slug = $2
                AND is_active = TRUE
                LIMIT 1
                `,
                [
                    restaurant.id,
                    requestedBranchSlug
                ]
            );

            if (!selectedBranchResult.rows.length) {
                return res.status(404).json({
                    success: false,
                    message: 'الفرع المطلوب غير موجود'
                });
            }

            selectedBranch = selectedBranchResult.rows[0];
        }

        const productsResult = await db.query(
            `
            SELECT
                p.*,
                ROUND(AVG(${overallReviewRating}), 2) AS avg_rating,
                COUNT(r.id) AS total_reviews
            FROM products p
            LEFT JOIN reviews r
                ON r.product_id = p.id
            WHERE p.restaurant_id = $1
            AND p.is_visible = true
            GROUP BY p.id
            ORDER BY p.created_at DESC
            `,
            [restaurant.id]
        );

        const branchesResult = await db.query(
            `
            SELECT
                id,
                name,
                slug,
                address,
                google_maps_url,
                is_main
            FROM branches
            WHERE restaurant_id = $1
                AND is_active = true
            ORDER BY is_main DESC, created_at ASC
            `,
            [restaurant.id]
        );

        res.json({
            success: true,
            restaurant,
            selected_branch: selectedBranch,
            products: productsResult.rows,
            branches: branchesResult.rows
        });

    } catch (error) {
        console.error(error);

        res.status(500).json({
            success: false,
            message: 'تعذّر تنفيذ الطلب.'
        });
    }
});

// get reviews for restaurant owner
app.get(
    '/api/products/:id/reviews',
    authenticate,
    async (req, res) => {
        try {
            const {
                period = 'all',
                sort = 'newest'
            } = req.query;

            const productId = req.params.id;
            const restaurantId = req.user.restaurant_id;

            const check = await db.query(
                `
                SELECT id
                FROM products
                WHERE id = $1
                    AND restaurant_id = $2
                `,
                [
                    productId,
                    restaurantId
                ]
            );

            if (check.rows.length === 0) {
                return res.status(404).json({
                    success: false,
                    code: 'PRODUCT_NOT_FOUND'
                });
            }

            let dateFilter = '';

            if (period === 'week') {
                dateFilter = `
                    AND r.created_at >= NOW() - INTERVAL '7 days'
                `;
            } else if (period === 'month') {
                dateFilter = `
                    AND r.created_at >= NOW() - INTERVAL '30 days'
                `;
            } else if (period === 'three_months') {
                dateFilter = `
                    AND r.created_at >= NOW() - INTERVAL '90 days'
                `;
            }

            let orderBy = 'r.created_at DESC';

            if (sort === 'highest') {
                orderBy = `
                    ${overallReviewRating} DESC,
                    r.created_at DESC
                `;
            } else if (sort === 'lowest') {
                orderBy = `
                    ${overallReviewRating} ASC,
                    r.created_at DESC
                `;
            }

            const result = await db.query(
                `
                SELECT
                    r.id,
                    r.customer_name,
                    r.taste_rating,
                    r.presentation_rating,
                    r.price_rating,
                    ROUND(${overallReviewRating}, 2) AS rating,
                    r.comment,
                    r.visit_date,
                    r.created_at,
                    r.branch_id,
                    b.name AS branch_name
                FROM reviews r
                LEFT JOIN branches b
                    ON b.id = r.branch_id
                WHERE r.product_id = $1
                  ${dateFilter}
                ORDER BY ${orderBy}
                `,
                [
                    productId
                ]
            );

            return res.json({
                success: true,
                reviews: result.rows
            });

        } catch (error) {
            console.error(
                'Get product reviews error:',
                error
            );

            return res.status(500).json({
                success: false,
                code: 'SERVER_ERROR'
            });
        }
    }
);

// Dashboard
app.get('/api/dashboard/stats', authenticate, async (req, res) => {
    try {
        const restaurantId = req.user.restaurant_id;

        const stats = await db.query(
            `
            SELECT
                COUNT(DISTINCT p.id) AS total_products,
                COUNT(r.id) AS total_reviews,
                ROUND(AVG(${overallReviewRating}), 2) AS avg_rating,
                ROUND(AVG(r.taste_rating), 2) AS avg_taste,
                ROUND(AVG(r.presentation_rating), 2) AS avg_presentation,
                ROUND(AVG(r.price_rating), 2) AS avg_price
            FROM products p
            LEFT JOIN reviews r
                ON r.product_id = p.id
            WHERE p.restaurant_id = $1
            `,
            [restaurantId]
        );

        const bestProduct = await db.query(
            `
            SELECT
                p.name,
                ROUND(AVG(${overallReviewRating}),2) AS avg_rating
            FROM products p
            JOIN reviews r
                ON r.product_id = p.id
            WHERE p.restaurant_id = $1
            GROUP BY p.id,p.name
            ORDER BY AVG(${overallReviewRating}) DESC NULLS LAST, p.id
            LIMIT 1
            `,
            [restaurantId]
        );

        res.json({
            success: true,
            stats: stats.rows[0],
            bestProduct: bestProduct.rows[0] || null
        });

    } catch (error) {
        res.status(500).json({
            success: false,
            message: 'تعذّر تنفيذ الطلب.'
        });
    }
});

app.get('/api/dashboard/branch-stats', authenticate, async (req, res) => {
    try {
        const result = await db.query(
            `
            SELECT
                b.id,
                b.name,
                COUNT(r.id) AS total_reviews,
                ROUND(AVG(${overallReviewRating}), 2) AS avg_rating,
                ROUND(AVG(r.taste_rating), 2) AS avg_taste,
                ROUND(AVG(r.presentation_rating), 2) AS avg_presentation,
                ROUND(AVG(r.price_rating), 2) AS avg_price
            FROM branches b
            LEFT JOIN reviews r
                ON r.branch_id = b.id
            WHERE b.restaurant_id = $1
            AND b.is_active = TRUE
            GROUP BY b.id, b.name
            ORDER BY AVG(${overallReviewRating}) DESC NULLS LAST, total_reviews DESC, b.id
            `,
            [req.user.restaurant_id]
        );

        res.json({
            success: true,
            branches: result.rows
        });

    } catch (error) {
        console.error(error);
        res.status(500).json({
            success: false,
            message: 'تعذّر تنفيذ الطلب.'
        });
    }
});

// Upload Image
app.post('/api/upload-image', authenticate, requireActiveSubscription, handleImageUpload, async (req, res) => {
    try {
        const sharp = require('sharp');

        if (!req.file) {
            return res.status(400).json({
                success: false,
                message: 'No image uploaded'
            });
        }

        const safeFileName = `${randomUUID()}.webp`;
        const fileName = `${req.user.restaurant_id}/products/${safeFileName}`;


        // التحقق من محتوى الصورة الفعلي
        const MAX_IMAGE_PIXELS = 100_000_000;
        let imageMetadata;

        try {
            imageMetadata = await sharp(
                req.file.buffer,
                { limitInputPixels: MAX_IMAGE_PIXELS }
            ).metadata();

        } catch (error) {
            return res.status(422).json({
                success: false,
                message:
                    'الملف غير صالح أو ليس صورة يمكن قراءتها. يرجى اختيار صورة أخرى.'
            });
        }

        // التحقق من الصيغة الحقيقية
        const allowedFormats = [
            'jpeg',
            'png',
            'webp'
        ];

        if (!allowedFormats.includes(imageMetadata.format)) {
            return res.status(415).json({
                success: false,
                message:
                    'صيغة الصورة الفعلية غير مدعومة. يرجى استخدام JPG أو PNG أو WEBP.'
            });
        }

        // التحقق من أبعاد الصورة
        const width = imageMetadata.width;
        const height = imageMetadata.height;

        if (
            !Number.isInteger(width) ||
            !Number.isInteger(height) ||
            width <= 0 ||
            height <= 0
        ) {
            return res.status(422).json({
                success: false,
                message:
                    'تعذر قراءة أبعاد الصورة. يرجى اختيار صورة أخرى.'
            });
        }

        // رفض الصور المتحركة متعددة الإطارات
        if ((imageMetadata.pages || 1) > 1) {
            return res.status(415).json({
                success: false,
                message:
                    'الصور المتحركة غير مدعومة. يرجى اختيار صورة ثابتة.'
            });
        }

        // حماية السيرفر من الصور شديدة الدقة

        if (width * height > MAX_IMAGE_PIXELS) {
            return res.status(422).json({
                success: false,
                message:
                    'دقة الصورة كبيرة جدًا. يرجى تقليل أبعاد الصورة ثم المحاولة مجددًا.'
            });
        }

        // التأكد من سلامة بيانات الصورة
        // ثم ضغطها وتحويلها إلى WebP
        let compressedImage;

        try {
            compressedImage = await sharp(
                req.file.buffer,
                {
                    limitInputPixels: MAX_IMAGE_PIXELS,
                    failOn: 'warning'
                }
            )
                .rotate()
                .resize({
                    width: 1200,
                    withoutEnlargement: true
                })
                .webp({
                    quality: 80
                })
                .toBuffer();

        } catch (error) {

            console.warn(
                'Invalid uploaded image:',
                error.message
            );

            return res.status(422).json({
                success: false,
                message:
                    'الصورة غير صالحة أو تالفة. يرجى إعادة حفظها أو اختيار صورة أخرى.'
            });
        }



        const storageUrl = new URL(process.env.SUPABASE_URL);
        if (storageUrl.protocol !== 'https:') {
            return res.status(503).json({ success: false, message: 'تخزين الصور غير متاح.' });
        }
        const { error } = await supabase.storage
            .from(process.env.SUPABASE_BUCKET)
            .upload(fileName, compressedImage, {
                contentType: 'image/webp',
                upsert: false
            });


        if (error) {
            return res.status(500).json({
                success: false,
                message: 'تعذّر تنفيذ الطلب.'
            });
        }

        const { data } = supabase.storage
            .from(process.env.SUPABASE_BUCKET)
            .getPublicUrl(fileName);

        res.json({
            success: true,
            url: data.publicUrl
        });

    } catch (error) {
        console.error('Upload image error:', error);

        res.status(500).json({
            success: false,
            message: 'تعذّر تنفيذ الطلب.'
        });
    }
});

// Register
app.post('/api/register', registerLimiter, writeFreeze.requireOpen, sessions.protect('guest'), (req, _res, next) => {
    const phone = normalizePhone(req.body?.phone);
    if (!phone || !validNewPassword(req.body?.password)) {
        return _res.status(400).json({ success: false,
            message: 'أدخل رقم هاتف ليبي صالحاً وكلمة مرور من 8 محارف على الأقل، تضم حروفاً وأرقاماً أو رموزاً.' });
    }
    req.body.phone = phone;
    req.registrationId = randomUUID();
    db.withContext({ scope: 'register', tenant: req.registrationId,
        phone }, next);
}, async (req, res) => {
    let client;
    let discard = false;
    try {
        const {
            restaurant_name,
            phone,
            email,
            password,
            plan_name
        } = req.body;

        if (!restaurant_name || !phone || !password) {
            return res.status(400).json({
                success: false,
                message: 'اسم المطعم ورقم الهاتف وكلمة المرور مطلوبة'
            });
        }

        const selectedPlanName = plan_name || 'basic';

        const passwordHash = await bcrypt.hash(password, 10);
        client = await db.connect();
        await client.query('BEGIN');
        await client.query(writeFreeze.guardSql);

        const existingUser = await client.query(
            `
            SELECT id
            FROM users
            WHERE phone = $1
            LIMIT 1
            `,
            [phone]
        );

        if (existingUser.rows.length > 0) {
            await client.query('ROLLBACK');
            return res.status(409).json({
                success: false,
                message: 'رقم الهاتف مستخدم مسبقاً'
            });
        }

        const selectedPlanResult = await client.query(
            `
            SELECT id, name, display_name
            FROM plans
            WHERE name = $1
            AND is_active = true
            LIMIT 1
            `,
            [selectedPlanName]
        );

        if (selectedPlanResult.rows.length === 0) {
            await client.query('ROLLBACK');
            return res.status(400).json({
                success: false,
                message: 'الباقة المختارة غير صحيحة'
            });
        }

        const slug = 'restaurant-' + req.registrationId;

        const restaurantResult = await client.query(
            `
                INSERT INTO restaurants
                (
                    id,
                    name,
                    slug,
                    phone
                )
                VALUES
                ($1,$2,$3,$4)
                RETURNING *
                `,
            [
                req.registrationId,
                restaurant_name,
                slug,
                phone
            ]
        );

        const restaurant = restaurantResult.rows[0];

        const mainBranchSlug = await createUniqueBranchSlug(
            client,
            restaurant.id,
            'الفرع الرئيسي'
        );

        const mainBranchResult = await client.query(
            `
            INSERT INTO branches
            (
                restaurant_id,
                name,
                slug,
                is_main,
                created_at
            )
            VALUES
            ($1, $2, $3, TRUE, NOW())
            RETURNING *
            `,
            [
                restaurant.id,
                'الفرع الرئيسي',
                mainBranchSlug
            ]
        );

        const mainBranch = mainBranchResult.rows[0];

        const userResult = await client.query(
            `
            INSERT INTO users
            (
                restaurant_id,
                email,
                phone,
                password_hash,
                phone_verified
            )
            VALUES
            ($1,$2,$3,$4,$5)
            RETURNING id, phone, email
            `,
            [
                restaurant.id,
                email || null,
                phone,
                passwordHash,
                false
            ]
        );

        await subscriptionService.createTrial(client, restaurant.id, selectedPlanResult.rows[0].id);

        const user = userResult.rows[0];


        await client.query('COMMIT');

        const identity = {
                id: user.id,
                phone: user.phone,
                email: user.email,
                restaurant_id: restaurant.id,
                restaurant_name: restaurant.name,
                slug: restaurant.slug,
                logo_url: restaurant.logo_url,
                plan_name: selectedPlanResult.rows[0].display_name || selectedPlanResult.rows[0].name
        };
        await sessions.issue(req, res, 'restaurant', { ...identity, user_id: user.id });
        res.json({ success: true, user: identity });

    } catch (error) {
        try { await client?.query('ROLLBACK'); } catch { discard = true; }
        if (writeFreeze.isUnavailable(error)) return writeFreeze.unavailable(res);

        if (error.code === '23505' && error.constraint === 'reserved_registration_phones_pkey') {
            return res.status(409).json({ success: false, message: 'رقم الهاتف مستخدم مسبقاً' });
        }
        console.error('Registration failed:', error.code);
        res.status(500).json({
            success: false,
            message: 'تعذّر تنفيذ الطلب.'
        });

    } finally {
        client?.release(discard);
    }
});

// Branches
app.get('/api/branches', authenticate, async (req, res) => {
    try {
        const includeArchived =
            req.query.include_archived === 'true';
        const result = await db.query(
            `
            SELECT
                id,
                name,
                slug,
                address,
                google_maps_url,
                is_active,
                is_main
            FROM branches
            WHERE restaurant_id = $1
                ${includeArchived ? '' : 'AND is_active = TRUE'}
            ORDER BY is_main DESC, created_at ASC
            `,
            [req.user.restaurant_id]
        );

        res.json({
            success: true,
            branches: result.rows
        });

    } catch (error) {
        res.status(500).json({
            success: false,
            message: 'تعذّر تنفيذ الطلب.'
        });
    }
});


app.post('/api/branches', authenticate, async (req, res) => {
    try {
        const {
            name: submittedName,
            address,
            google_maps_url
        } = req.body;
        const name = typeof submittedName === 'string' ? submittedName.normalize('NFC').replace(/\s+/gu, ' ').trim() : '';
        if (!name) return res.status(400).json({ success: false, message: 'اسم الفرع مطلوب' });
        if (!isGoogleMapsUrl(google_maps_url)) {
            return res.status(400).json({ success: false, message: 'أدخل رابط HTTPS صالحاً من خرائط Google.' });
        }


        const outcome = await db.withRestaurantCapacity(req.user.restaurant_id, async client => {
            const branchCheck = await subscriptionService.canAddBranch(
                req.user.restaurant_id, client
            );

            if (!branchCheck.ok) return branchCheck;

            const branchSlug = await createUniqueBranchSlug(
                client,
                req.user.restaurant_id,
                name
            );

            const result = await client.query(
                `
                INSERT INTO branches
                (
                    restaurant_id,
                    name,
                    slug,
                    address,
                    google_maps_url
                )
                VALUES
                ($1,$2,$3,$4,$5)
                RETURNING *
                `,
                [
                    req.user.restaurant_id,
                    name,
                    branchSlug,
                    address || null,
                    google_maps_url || null
                ]
            );

            return { ok: true, branch: result.rows[0] };
        });
        if (!outcome.ok) return res.status(403).json({ success: false, message: outcome.message });

        res.json({
            success: true,
            branch: outcome.branch
        });

    } catch (error) {
        if (error.code === '23505' && ['branches_unique_normalized_name', 'branches_restaurant_id_slug_key'].includes(error.constraint)) {
            return res.status(409).json({ success: false, message: 'يوجد فرع بهذا الاسم داخل المطعم.' });
        }
        res.status(500).json({
            success: false,
            message: 'تعذّر تنفيذ الطلب.'
        });
    }
});

app.put('/api/branches/:id', authenticate, requireActiveSubscription, async (req, res) => {
    try {
        const {
            name: submittedName,
            address,
            google_maps_url
        } = req.body;
        const name = typeof submittedName === 'string' ? submittedName.normalize('NFC').replace(/\s+/gu, ' ').trim() : '';
        if (!name) return res.status(400).json({ success: false, message: 'اسم الفرع مطلوب' });
        if (!isGoogleMapsUrl(google_maps_url)) {
            return res.status(400).json({ success: false, message: 'أدخل رابط HTTPS صالحاً من خرائط Google.' });
        }


        if (!name?.trim()) {
            return res.status(400).json({
                success: false,
                message: 'اسم الفرع مطلوب'
            });
        }

        const result = await db.query(
            `
      UPDATE branches
      SET
        name = $1,
        address = $2,
        google_maps_url = $3,
        updated_at = NOW()
      WHERE id = $4
        AND restaurant_id = $5
      RETURNING *
      `,
            [
                name,
                address || null,
                google_maps_url || null,
                req.params.id,
                req.user.restaurant_id
            ]
        );

        if (!result.rows.length) {
            return res.status(404).json({
                success: false,
                message: 'الفرع غير موجود'
            });
        }

        res.json({
            success: true,
            branch: result.rows[0]
        });

    } catch (error) {
        if (error.code === '23505' && ['branches_unique_normalized_name', 'branches_restaurant_id_slug_key'].includes(error.constraint)) {
            return res.status(409).json({ success: false, message: 'يوجد فرع بهذا الاسم داخل المطعم.' });
        }
        console.error('Update branch error:', error);

        res.status(500).json({
            success: false,
            message: 'تعذّر تنفيذ الطلب.'
        });
    }
});

app.delete('/api/branches/:id', writeFreeze.requireOpen, authenticate, requireActiveSubscription, async (req, res) => {
    let client;
    let discard = false;
    try {
        client = await db.connect();
        await client.query('BEGIN');
        await client.query(writeFreeze.guardSql);

        const branchResult = await client.query(
            `
      SELECT
        id,
        name,
        is_main,
        is_active
      FROM branches
      WHERE id = $1
        AND restaurant_id = $2
      FOR UPDATE
      `,
            [
                req.params.id,
                req.user.restaurant_id
            ]
        );

        if (!branchResult.rows.length) {
            await client.query('ROLLBACK');

            return res.status(404).json({
                success: false,
                message: 'الفرع غير موجود'
            });
        }

        const branch = branchResult.rows[0];

        if (branch.is_main) {
            await client.query('ROLLBACK');

            return res.status(403).json({
                success: false,
                message: 'لا يمكن حذف أو تعطيل الفرع الرئيسي'
            });
        }

        const dependenciesResult = await client.query(
            `
            SELECT COUNT(*)::int AS reviews_count
            FROM reviews
            WHERE branch_id = $1
            `,
            [branch.id]
        );

        const reviewsCount =
            dependenciesResult.rows[0].reviews_count;

        const hasRelatedData = reviewsCount > 0;

        if (hasRelatedData) {
            await client.query(
                `
                UPDATE branches
                SET
                is_active = FALSE,
                updated_at = NOW()
                WHERE id = $1
                `,
                [branch.id]
            );

            await client.query('COMMIT');

            return res.json({
                success: true,
                archived: true,
                message:
                    'تمت أرشفة الفرع مع الاحتفاظ بتقييماته السابقة'
            });
        }

        await client.query(
            `
            DELETE FROM branches
            WHERE id = $1
            `,
            [branch.id]
        );

        await client.query('COMMIT');

        res.json({
            success: true,
            archived: false,
            message: 'تم حذف الفرع'
        });

    } catch (error) {
        try { await client?.query('ROLLBACK'); } catch { discard = true; }
        if (writeFreeze.isUnavailable(error)) return writeFreeze.unavailable(res);

        console.error('Delete branch error:', error);

        res.status(500).json({
            success: false,
            message: 'تعذّر تنفيذ الطلب.'
        });

    } finally {
        client?.release(discard);
    }
});

app.put(
    '/api/branches/:id/reactivate',
    authenticate,
    async (req, res) => {
        try {
            const outcome = await db.withRestaurantCapacity(req.user.restaurant_id, async client => {
                const branchResult = await client.query(
                    `
                    SELECT
                        id,
                        name,
                        is_active
                    FROM branches
                    WHERE id = $1
                      AND restaurant_id = $2
                      AND is_active = FALSE
                    LIMIT 1
                    `,
                    [
                        req.params.id,
                        req.user.restaurant_id
                    ]
                );

                if (!branchResult.rows.length) {
                    return { status: 404, message: 'الفرع المؤرشف غير موجود' };
                }

                const branchCheck =
                    await subscriptionService.canAddBranch(
                        req.user.restaurant_id, client
                    );

                if (!branchCheck.ok) {
                    return { status: 403, message: branchCheck.message };
                }

                const result = await client.query(
                    `
                    UPDATE branches
                    SET
                        is_active = TRUE,
                        updated_at = NOW()
                    WHERE id = $1
                      AND restaurant_id = $2
                      AND is_active = FALSE
                    RETURNING *
                    `,
                    [
                        req.params.id,
                        req.user.restaurant_id
                    ]
                );

                return { branch: result.rows[0] };
            });
            if (outcome.status) return res.status(outcome.status).json({ success: false, message: outcome.message });

            res.json({
                success: true,
                branch: outcome.branch,
                message: 'تمت إعادة تنشيط الفرع'
            });

        } catch (error) {
            console.error(
                'Reactivate branch error:',
                error
            );

            res.status(500).json({
                success: false,
                message:
                    'تعذر إعادة تنشيط الفرع'
            });
        }
    }
);

app.get('/api/admin/restaurants/:id/activity', authenticateAdmin, async (req, res) => {
    try {
        const logs = await adminService.getRestaurantActivityLogs(req.params.id);

        res.json({
            success: true,
            logs
        });

    } catch (error) {
        res.status(500).json({
            success: false,
            message: 'تعذّر تنفيذ الطلب.'
        });
    }
});

app.put('/api/admin/plans/:id', authenticateAdmin, async (req, res) => {
    try {
        const plan = await adminService.updatePlan(
            req.params.id,
            req.body
        );

        if (!plan) {
            return res.status(404).json({
                success: false,
                message: 'Plan not found'
            });
        }

        res.json({
            success: true,
            plan
        });

    } catch (error) {
        console.error(error);
        res.status(500).json({
            success: false,
            message: 'تعذّر تنفيذ الطلب.'
        });
    }
});

app.get('/api/admin/subscriptions/:id/invoice', authenticateAdmin, async (req, res) => {
    const controller = new AbortController();
    const disconnected = () => controller.abort();
    res.once('close', disconnected);
    try {
        if (res.destroyed) return;
        if (process.env.INVOICE_ENABLED === 'false') throw invoiceError('INVOICE_DISABLED', 503);
        const { value, queueMs, executionMs } = await invoiceQueue(async ({ signal, timeout }) => {
            const started = performance.now();
            const result = await db.query(
                `
          SELECT
            s.id AS subscription_id,
            s.starts_at,
            s.ends_at,
            s.payment_status,
            s.payment_reference,

            r.name AS restaurant_name,
            r.phone AS restaurant_phone,

            u.phone AS user_phone,

            p.display_name AS plan_name,
            p.price
          FROM subscriptions s
          JOIN restaurants r
            ON r.id = s.restaurant_id
          LEFT JOIN users u
            ON u.restaurant_id = r.id
          JOIN plans p
            ON p.id = s.plan_id
          WHERE s.id = $1
          `,
                [req.params.id]
            );
            if (!result.rows.length) throw invoiceError('INVOICE_NOT_FOUND', 404);
            signal.throwIfAborted();
            const settings = await platformSettingsService.getSettings();
            signal.throwIfAborted();
            if (process.env.NODE_ENV === 'production') await invoiceResourceGuard.requireInvoiceResources();
            signal.throwIfAborted();
            const invoiceNo = (settings?.invoice_prefix || 'INV') + '-' +
                new Date().getFullYear() + '-' + randomUUID();
            const invoice = await renderInvoice({
                inv: result.rows[0], settings, invoiceNo, currency: settings?.currency || 'د.ل'
            }, { signal, timeout: timeout - (performance.now() - started) });
            return { ...invoice, invoiceNo };
        }, controller.signal);
        if (res.destroyed) return;
        const filename = value.invoiceNo.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 160);
        res.set({
            'Cache-Control': 'no-store',
            'Content-Type': 'application/pdf',
            'Content-Disposition': `attachment; filename="rateme-invoice-${filename}.pdf"`,
            'Server-Timing': `invoice_queue;dur=${queueMs.toFixed(1)}, invoice_render;dur=${value.renderMs.toFixed(1)}, invoice_execution;dur=${executionMs.toFixed(1)}`
        }).send(value.pdf);
    } catch (error) {
        if (res.destroyed || controller.signal.aborted) return;
        const status = error.status || 500;
        if (status === 503) res.set('Retry-After', '5');
        res.set('X-Invoice-Error', status === 500 ? 'INVOICE_FAILED' : error.code);
        if (status === 500) console.error('Invoice generation failed:', error.code || error.name);
        res.set('Cache-Control', 'no-store').status(status).json({
            success: false,
            code: status === 500 ? 'INVOICE_FAILED' : error.code,
            message: status === 503 ? 'خدمة الفواتير مشغولة مؤقتًا. حاول مرة أخرى لاحقًا.' : 'تعذّر توليد الفاتورة.'
        });
    } finally {
        res.removeListener('close', disconnected);
    }
});

app.get('/api/admin/platform-settings', authenticateAdmin, async (req, res) => {
    try {
        const settings = await platformSettingsService.getSettings();

        res.json({
            success: true,
            settings
        });

    } catch (error) {
        res.status(500).json({
            success: false,
            message: 'تعذّر تنفيذ الطلب.'
        });
    }
});


app.put('/api/admin/platform-settings', authenticateAdmin, async (req, res) => {
    try {
        const settings = await platformSettingsService.updateSettings(req.body);

        res.json({
            success: true,
            settings
        });

    } catch (error) {
        if (error.status) return res.status(error.status).json({ success: false, message: error.message });
        res.status(500).json({
            success: false,
            message: 'تعذّر تنفيذ الطلب.'
        });
    }
});

if (require.main === module) {
    const port = process.env.PORT || 3000;
    // A reverse proxy on the same machine should be the only ingress to Express.
    const bindHost = process.env.APP_BIND_HOST || '127.0.0.1';
    if (process.env.NODE_ENV === 'production') {
        let origin;
        try {
            origin = new URL(process.env.APP_ORIGIN);
        } catch {
            throw new Error('APP_ORIGIN must be configured as an HTTPS origin');
        }
        if (origin.protocol !== 'https:' || origin.origin !== process.env.APP_ORIGIN || origin.username || origin.password) {
            throw new Error('APP_ORIGIN must be the exact external HTTPS origin');
        }
        if (bindHost !== '127.0.0.1' && bindHost !== '::1') {
            throw new Error('Production APP_BIND_HOST must be loopback behind Nginx');
        }
    }
    const listener = app.listen(port, bindHost, () => {
        const { address, port: listeningPort } = listener.address();
        console.log(`Rate Me listening on ${address}:${listeningPort}`);
    });
}

module.exports = app;
