(function () {
    const trusted = new WeakMap();
    const substitutions = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;', '`': '&#96;', '=': '&#61;' };
    const actions = new Set([
        'openSubscriptionEditor', 'downloadInvoice', 'openPlanEditor', 'copyAdminReviewLink',
        'openEditModal', 'deleteProduct', 'showReviews', 'copyBranchReviewLink', 'openBranchQR',
        'openBranchEditModal', 'deleteBranch', 'openReviewModal', 'closeReviewsModal', 'closeThankYouModal'
    ]);

    function escape(value) {
        return String(value ?? '').replace(/[&<>"'`=]/g, char => substitutions[char]);
    }

    function encode(value) {
        if (Array.isArray(value)) return value.map(encode).join('');
        return (value && trusted.get(value)) ?? escape(value);
    }

    function safeMarkup(strings, ...values) {
        const fragment = Object.freeze({});
        trusted.set(fragment, strings.reduce((html, part, i) => html + part + (i < values.length ? encode(values[i]) : ''), ''));
        return fragment;
    }

    function safeWebUrl(value, allowTelephone = false) {
        if (typeof value !== 'string' || !value.trim()) return '';
        if (allowTelephone && /^tel:\+?[0-9 ()-]{3,24}$/.test(value)) return value;
        try {
            const url = new URL(value, location.origin);
            if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) return '';
            return url.href;
        } catch {
            return '';
        }
    }

    function renderMarkup(target, value) {
        if (!target) return;
        if (value instanceof DocumentFragment) return target.replaceChildren(value.cloneNode(true));
        if (!Array.isArray(value) && !(value && trusted.has(value))) {
            target.textContent = String(value ?? '');
            return;
        }

        const template = document.createElement('template');
        template.innerHTML = encode(value);
        for (const element of template.content.querySelectorAll('[src], [href]')) {
            for (const name of ['src', 'href']) {
                if (!element.hasAttribute(name)) continue;
                const valid = safeWebUrl(element.getAttribute(name), name === 'href');
                if (valid) element.setAttribute(name, valid);
                else element.removeAttribute(name);
            }
            if (element.target === '_blank') element.rel = 'noopener noreferrer';
        }
        target.replaceChildren(template.content);
    }

    function snapshotMarkup(target) {
        if (!target) return;
        const fragment = document.createDocumentFragment();
        fragment.append(...Array.from(target.childNodes, child => child.cloneNode(true)));
        return fragment;
    }

    document.addEventListener('click', event => {
        const control = event.target.closest?.('[data-action]');
        if (!control) return;
        const { action, arg } = control.dataset;
        if (action === 'notice') return window.alert(arg);
        if (actions.has(action) && typeof window[action] === 'function') window[action](arg);
    });

    Object.assign(window, { safeMarkup, renderMarkup, snapshotMarkup, safeWebUrl });
})();
