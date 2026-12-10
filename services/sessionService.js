const { createHash, createHmac, randomBytes, timingSafeEqual } = require('node:crypto');
const db = require('../db');

const cookieNames = { restaurant: '__Host-rateme-restaurant', admin: '__Host-rateme-admin', guest: '__Host-rateme-csrf' };
const cookieOptions = { httpOnly: true, secure: true, sameSite: 'lax', path: '/' };
const sessionSeconds = { restaurant: 7 * 86400, admin: 8 * 3600 };
const secretPattern = /^[0-9a-f]{64}$/;

function cookie(req, kind) {
    const prefix = cookieNames[kind] + '=';
    const value = req.get('cookie')?.split(';').map(part => part.trim()).find(part => part.startsWith(prefix))?.slice(prefix.length);
    return value && secretPattern.test(value) ? value : null;
}

function csrfToken(kind, value) {
    return createHmac('sha256', process.env.JWT_SECRET).update(kind + ':' + value).digest('hex');
}

function sameOrigin(req) {
    try {
        const expected = process.env.APP_ORIGIN || `https://${req.get('host')}`;
        const provenance = req.get('origin') || req.get('referer');
        return req.secure && !!provenance && new URL(provenance).origin === new URL(expected).origin;
    } catch {
        return false;
    }
}

function protect(kind) {
    return (req, res, next) => {
        const value = cookie(req, kind);
        const presented = req.get('x-csrf-token');
        if (!sameOrigin(req) || !value || !secretPattern.test(presented || '') ||
            !timingSafeEqual(Buffer.from(presented), Buffer.from(csrfToken(kind, value)))) {
            return res.status(403).json({ success: false, message: 'طلب غير مصرح به.' });
        }
        next();
    };
}

function csrf(req, res) {
    const kind = req.params.kind;
    if (!Object.hasOwn(cookieNames, kind) || !req.secure ||
        (req.get('origin') && !sameOrigin(req)) || req.get('sec-fetch-site') === 'cross-site') {
        return res.sendStatus(403);
    }
    let value = cookie(req, kind);
    if (!value && kind === 'guest') {
        value = randomBytes(32).toString('hex');
        res.cookie(cookieNames.guest, value, { ...cookieOptions, maxAge: 30 * 60 * 1000 });
    }
    if (!value) return res.sendStatus(401);
    res.set('Cache-Control', 'no-store').json({ csrfToken: csrfToken(kind, value) });
}

function sessionQuery(value, query, params = []) {
    const digest = createHash('sha256').update(value).digest('hex');
    return db.withContext({ scope: 'session', target: digest }, () => db.query(query, [digest, ...params]));
}

async function read(req, kind) {
    const value = cookie(req, kind);
    if (!value) return null;
    const result = await sessionQuery(value,
        'SELECT identity FROM rateme_access.sessions WHERE digest = $1 AND kind = $2 AND expires_at > now()', [kind]);
    return result.rows[0]?.identity ?? null;
}

async function revoke(req, res, kind) {
    const value = cookie(req, kind);
    if (value) await sessionQuery(value, 'DELETE FROM rateme_access.sessions WHERE digest = $1 AND kind = $2', [kind]);
    res.clearCookie(cookieNames[kind], cookieOptions);
}

async function issue(req, res, kind, identity) {
    await revoke(req, res, kind);
    const value = randomBytes(32).toString('hex');
    await sessionQuery(value,
        'INSERT INTO rateme_access.sessions (digest, kind, identity, expires_at) VALUES ($1,$2,$3,now() + make_interval(secs => $4))',
        [kind, identity, sessionSeconds[kind]]);
    res.cookie(cookieNames[kind], value, { ...cookieOptions, maxAge: sessionSeconds[kind] * 1000 });
    res.set('Cache-Control', 'no-store');
}

async function readiness() {
    const digest = '0'.repeat(64);
    const probe = await db.withContext({ scope: 'session', target: digest }, () => db.query(
        `SELECT EXISTS (SELECT 1 FROM rateme_access.sessions
              WHERE digest = $1 AND kind = 'readiness' AND identity = '{}'::jsonb
                AND expires_at = 'infinity') AS ready`,
        [digest]
    ));
    return probe.rows[0]?.ready === true;
}

module.exports = { csrf, protect, read, revoke, issue, readiness };
