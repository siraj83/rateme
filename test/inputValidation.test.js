const assert = require('node:assert/strict');
const { test } = require('node:test');
const { normalizePhone, validNewPassword, parseProductPrice } = require('../services/inputValidation');

test('normalizes supported Libyan phone formats', () => {
    for (const phone of ['0910000001', '+218 91 000 0001', '٠٩١٠٠٠٠٠٠١', '۰۰۲۱۸۹۱۰۰۰۰۰۰۱']) {
        assert.equal(normalizePhone(phone), '0910000001');
    }
    for (const phone of ['bad-phone', '091000000', '+441234567890', {}, null]) {
        assert.equal(normalizePhone(phone), null);
    }
});

test('requires strong new passwords within the bcrypt byte limit', () => {
    assert.equal(validNewPassword('Synthetic-QA-431!'), true);
    assert.equal(validNewPassword('abcdefg1'), true);
    assert.equal(validNewPassword('أبتثجحخ١'), true);
    assert.equal(validNewPassword('abcdef1'), false);
    for (const password of ['x', 'abcdefghijkl', '123456789012', 'a1'.repeat(37), null]) {
        assert.equal(validNewPassword(password), false);
    }
});

test('accepts zero and decimal product prices and rejects invalid values', () => {
    assert.equal(parseProductPrice(0), 0);
    assert.equal(parseProductPrice('12.35'), 12.35);
    for (const price of [-5, '-5', '', 'NaN', '0x10', '1e3', Infinity, null, true, []]) {
        assert.equal(parseProductPrice(price), null);
    }
});
