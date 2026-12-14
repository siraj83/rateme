'use strict';

function normalizePhone(value) {
    if (typeof value !== 'string' || value.length > 40) return null;
    const digits = value.trim().replace(/[٠-٩۰-۹]/g, digit => String(digit.charCodeAt(0) & 15))
        .replace(/[ ()-]/g, '');
    const match = /^(?:0|\+218|00218)(9[1-5][0-9]{7})$/.exec(digits);
    return match ? '0' + match[1] : null;
}

function validNewPassword(value) {
    return typeof value === 'string' && [...value].length >= 12 &&
        Buffer.byteLength(value, 'utf8') <= 72 && /\p{L}/u.test(value) &&
        /[^\p{L}\s]/u.test(value);
}

function parseProductPrice(value) {
    if (typeof value === 'string' && !/^\d+(?:\.\d+)?$/.test(value.trim())) return null;
    if (typeof value !== 'number' && typeof value !== 'string') return null;
    const price = Number(value);
    return Number.isFinite(price) && price >= 0 ? price : null;
}

module.exports = { normalizePhone, validNewPassword, parseProductPrice };
