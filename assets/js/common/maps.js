function isGoogleMapsUrl(value) {
    if (value == null || value === '') return true;
    if (typeof value !== 'string') return false;
    try {
        const url = new URL(value);
        if (url.protocol !== 'https:' || url.username || url.password || url.port) return false;
        if (url.hostname === 'maps.app.goo.gl') return url.pathname.length > 1;
        if (url.hostname === 'goo.gl') return url.pathname.startsWith('/maps/');
        if (url.hostname === 'maps.google.com') return true;
        return ['google.com', 'www.google.com'].includes(url.hostname) &&
            /^\/maps(?:\/|$)/.test(url.pathname);
    } catch {
        return false;
    }
}

if (typeof module !== 'undefined') module.exports = isGoogleMapsUrl;
