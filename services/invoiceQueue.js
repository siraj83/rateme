const { AsyncResource } = require('node:async_hooks');
const { performance } = require('node:perf_hooks');

function invoiceError(code, status) {
    return Object.assign(new Error(code), { code, status });
}

function createInvoiceQueue({ capacity = 4, waitMs = 24000, executionMs = 12000 } = {}) {
    const waiting = [];
    let active = false;

    function start(job) {
        active = true;
        clearTimeout(job.timer);
        const started = performance.now();
        const controller = new AbortController();
        job.cancel = error => {
            controller.abort(error);
            job.reject(error);
        };
        const timer = setTimeout(() => job.cancel(invoiceError('INVOICE_EXECUTION_TIMEOUT', 504)), executionMs);
        Promise.resolve().then(() => {
            controller.signal.throwIfAborted();
            return job.work({ signal: controller.signal, timeout: executionMs });
        }).then(value => job.resolve({
            value,
            queueMs: started - job.queued,
            executionMs: performance.now() - started
        }), job.reject).finally(() => {
            clearTimeout(timer);
            job.detach();
            // Keep the slot until the renderer has actually cleaned up.
            active = false;
            if (waiting.length) start(waiting.shift());
        });
    }

    return function submit(work, signal) {
        if (signal?.aborted) return Promise.reject(invoiceError('INVOICE_ABORTED', 499));
        if (active && waiting.length >= capacity) return Promise.reject(invoiceError('INVOICE_QUEUE_FULL', 503));

        return new Promise((resolve, reject) => {
            const job = {
                work: AsyncResource.bind(work), resolve, reject, queued: performance.now(),
                detach: () => signal?.removeEventListener('abort', abort)
            };
            function abort() { job.cancel(invoiceError('INVOICE_ABORTED', 499)); }
            signal?.addEventListener('abort', abort, { once: true });
            if (!active) return start(job);

            job.cancel = error => {
                clearTimeout(job.timer);
                waiting.splice(waiting.indexOf(job), 1);
                job.detach();
                reject(error);
            };
            waiting.push(job);
            job.timer = setTimeout(() => job.cancel(invoiceError('INVOICE_QUEUE_TIMEOUT', 503)), waitMs);
        });
    };
}

module.exports = { createInvoiceQueue, invoiceError };
