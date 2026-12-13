const apiPath = /^\/api(?:\/|$)/i;
const privatePage = /^\/(?:admin|admin-login|dashboard|login|register)\/?$/i;
const publicRead = /^\/api\/(?:platform-branding|public\/restaurant\/[^/]+|products\/[^/]+\/rating-summary)\/?$/i;

module.exports = function sensitiveResponseCache(req, res, next) {
    const isRead = req.method === 'GET' || req.method === 'HEAD';
    const requestPath = req.path;
    if (privatePage.test(requestPath) ||
        (apiPath.test(requestPath) && !(isRead && publicRead.test(requestPath)))) {
        res.set('Cache-Control', 'no-store');
        if (isRead) {
            // Express and sendFile consult these validators independently of the response's cache policy.
            delete req.headers['if-none-match'];
            delete req.headers['if-modified-since'];
        }
    }
    next();
};
