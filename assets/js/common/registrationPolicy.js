'use strict';

const RateMeRegistrationPolicy = {
    validNewPassword(value) {
        return typeof value === 'string' && [...value].length >= 8 &&
            new TextEncoder().encode(value).length <= 72 && /\p{L}/u.test(value) &&
            /[^\p{L}\s]/u.test(value);
    }
};

if (typeof module !== 'undefined') module.exports = RateMeRegistrationPolicy;
