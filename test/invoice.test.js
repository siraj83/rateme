const assert = require('node:assert/strict');
const { AsyncLocalStorage } = require('node:async_hooks');
const { setTimeout: delay } = require('node:timers/promises');
const { test } = require('node:test');
const { createInvoiceQueue } = require('../services/invoiceQueue');
const { renderInvoice } = require('../services/invoiceRenderer');

function deferred() {
    let resolve;
    const promise = new Promise(done => { resolve = done; });
    return { promise, resolve };
}

test('invoice queue caps admission, keeps caller context, and rejects expired waiters', async () => {
    const scope = new AsyncLocalStorage();
    const queue = createInvoiceQueue({ capacity: 2, waitMs: 50, executionMs: 3000 });
    const hold = deferred();
    const active = queue(() => hold.promise);
    const abort = new AbortController();
    const cancelled = queue(() => assert.fail('aborted waiter started'), abort.signal);
    const expired = queue(() => assert.fail('expired waiter started'));
    await assert.rejects(queue(() => assert.fail('overloaded request started')), { code: 'INVOICE_QUEUE_FULL' });
    abort.abort();
    await assert.rejects(cancelled, { code: 'INVOICE_ABORTED' });
    await assert.rejects(expired, { code: 'INVOICE_QUEUE_TIMEOUT' });

    const second = scope.run('second requester', () => queue(() => scope.getStore()));
    hold.resolve('first requester');
    assert.equal((await active).value, 'first requester');
    assert.equal((await second).value, 'second requester');
});

test('deadline and client abort reject promptly while cleanup retains the browser slot', async () => {
    for (const [cancel, code] of [[false, 'INVOICE_EXECUTION_TIMEOUT'], [true, 'INVOICE_ABORTED']]) {
        const queue = createInvoiceQueue({ capacity: 1, executionMs: 30, waitMs: 3000 });
        const started = deferred();
        const cleanup = deferred();
        const controller = new AbortController();
        const active = queue(async ({ signal }) => {
            started.resolve(signal);
            await cleanup.promise;
            signal.throwIfAborted();
        }, controller.signal);
        const signal = await started.promise;
        let ran = false;
        const next = queue(() => { ran = true; });
        if (cancel) controller.abort();
        await assert.rejects(active, { code });
        assert.equal(signal.aborted, true);
        assert.equal(ran, false);
        cleanup.resolve();
        await next;
        assert.equal(ran, true);
    }
});

const input = { inv: { restaurant_name: 'مطعم اختبار' }, settings: {}, invoiceNo: 'INV-TEST', currency: 'د.ل' };
const options = () => ({ signal: new AbortController().signal, timeout: 1000 });

test('renderer closes Chromium after failure and refuses oversized HTML before launch', async () => {
    let closes = 0;
    const crash = {
        async launch(config) {
            assert.equal(config.chromiumSandbox, true);
            return {
                newPage: async () => ({ route: async () => {}, setContent: async () => { throw Error('Browser crashed'); } }),
                close: async () => { closes++; }
            };
        }
    };
    await assert.rejects(renderInvoice(input, options(), crash), /Browser crashed/);
    assert.equal(closes, 1);
    const oversized = { ...input, settings: { invoice_footer: '<'.repeat(500000) } };
    await assert.rejects(renderInvoice(oversized, options(), { launch: () => assert.fail('Oversized browser launch') }), {
        code: 'INVOICE_TOO_LARGE'
    });
});

test('renderer cleans up a launch that resolves after cancellation', async () => {
    const launch = deferred();
    const active = deferred();
    let closes = 0;
    const controller = new AbortController();
    const rendering = renderInvoice(input, { signal: controller.signal, timeout: 1000 }, {
        launch() { active.resolve(); return launch.promise; }
    });
    await active.promise;
    controller.abort();
    launch.resolve({ close: async () => { closes++; }, newPage: () => assert.fail('Cancelled request used browser') });
    await assert.rejects(rendering, { name: 'AbortError' });
    assert.equal(closes, 1);
    await delay(0);
});


test('extended Arabic invoice notes remain complete on a separate print page', () => {
    const template = require('../templates/pdf/invoiceTemplate');
    const notes = 'ملاحظات طويلة للفاتورة. '.repeat(20) + '<آخر سطر>';
    const html = template({ ...input, settings: { invoice_footer: notes } });
    assert.match(html, /ترد الملاحظات الكاملة في الصفحة التالية/);
    assert.match(html, /class="invoice-continuation"/);
    assert.match(html, /&lt;آخر سطر&gt;/);
    assert.equal((html.match(/&lt;آخر سطر&gt;/g) || []).length, 1);
});
