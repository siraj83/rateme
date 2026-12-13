(function () {
    async function request(kind, url, options = {}) {
        const target = new URL(url, window.location.origin);
        if (target.origin !== window.location.origin) throw new Error('External session request');
        const headers = new Headers(options.headers);
        const method = (options.method || 'GET').toUpperCase();
        if (!['GET', 'HEAD', 'OPTIONS'].includes(method)) {
            const response = await fetch('/api/session/csrf/' + kind, { credentials: 'same-origin', cache: 'no-store' });
            if (!response.ok) return response;
            headers.set('X-CSRF-Token', (await response.json()).csrfToken);
        }
        return fetch(target, { ...options, method, headers, credentials: 'same-origin' });
    }

    async function logout(kind) {
        const result = await request(kind, '/api/session/' + kind + '/logout', { method: 'POST' });
        if (!result.ok && result.status !== 401) throw new Error('تعذّر تسجيل الخروج.');
        location.replace(kind === 'admin' ? '/admin-login' : '/login');
    }

    // Clear credentials left by the previous bearer-token client.
    for (const key of ['token', 'user', 'adminToken', 'adminUser']) {
        try { localStorage.removeItem(key); } catch { /* Storage may be disabled. */ }
    }
    window.RateMeSession = { request, logout };
})();
