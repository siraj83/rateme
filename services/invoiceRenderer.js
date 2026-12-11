const { chromium } = require('playwright-core');
const { performance } = require('node:perf_hooks');
const generateInvoiceTemplate = require('../templates/pdf/invoiceTemplate');
const { invoiceError } = require('./invoiceQueue');

const maxLogoBytes = 256 * 1024;
const maxNotesBytes = 16 * 1024;
const maxHtmlBytes = 384 * 1024;
const maxPdfBytes = 2 * 1024 * 1024;

async function loadLogo(value, signal) {
    let stream;
    try {
        const url = new URL(value);
        const storage = new URL(process.env.SUPABASE_URL);
        if (url.protocol !== 'https:' || url.origin !== storage.origin || url.username || url.password ||
            !url.pathname.startsWith('/storage/v1/object/public/')) return '';
        const response = await fetch(url, { redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(1500)]) });
        stream = response.body;
        if (!response.ok || !stream || Number(response.headers.get('content-length')) > maxLogoBytes) return '';
        const chunks = [];
        let size = 0;
        for await (const chunk of stream) {
            size += chunk.length;
            if (size > maxLogoBytes) return '';
            chunks.push(chunk);
        }
        const logo = await require('sharp')(Buffer.concat(chunks), { limitInputPixels: 1_000_000 })
            .resize(256, 256, { fit: 'inside', withoutEnlargement: true }).webp().toBuffer();
        return logo.length <= 24 * 1024 ? 'data:image/webp;base64,' + logo.toString('base64') : '';
    } catch {
        return '';
    } finally {
        if (stream && !stream.locked) await stream.cancel().catch(() => {});
    }
}

async function renderInvoice({ inv, settings, invoiceNo, currency }, { signal, timeout }, browserType = chromium) {
    const started = performance.now();
    const remaining = () => {
        signal.throwIfAborted();
        const time = Math.floor(timeout - (performance.now() - started));
        if (time <= 0) throw invoiceError('INVOICE_EXECUTION_TIMEOUT', 504);
        return time;
    };
    // Reject oversized text before an external fetch or a browser launch.
    if (Buffer.byteLength(String(settings?.invoice_footer ?? '')) > maxNotesBytes) {
        throw invoiceError('INVOICE_TOO_LARGE', 422);
    }
    const input = { inv, settings, invoiceNo, currency };
    let html = generateInvoiceTemplate(input);
    if (Buffer.byteLength(html) > maxHtmlBytes) throw invoiceError('INVOICE_TOO_LARGE', 422);
    const platformLogo = await loadLogo(settings?.logo_url, signal);
    if (platformLogo) html = generateInvoiceTemplate({ ...input, platformLogo });
    if (Buffer.byteLength(html) > maxHtmlBytes) throw invoiceError('INVOICE_TOO_LARGE', 422);

    const browser = await browserType.launch({
        executablePath: process.env.CHROME_BIN || '/usr/bin/chromium-browser',
        chromiumSandbox: true,
        timeout: remaining()
    });
    let closed;
    const close = () => closed ??= browser.close();
    const abort = () => { close().catch(() => {}); };
    signal.addEventListener('abort', abort, { once: true });
    try {
        const time = remaining();
        const page = await browser.newPage({ javaScriptEnabled: false, serviceWorkers: 'block' });
        await page.route('**/*', route => route.abort());
        await page.setContent(html, { waitUntil: 'load', timeout: time });
        await page.evaluate(() => document.fonts.ready.then(() => undefined));
        const pdf = await page.pdf({ format: 'A4', printBackground: true, preferCSSPageSize: true });
        signal.throwIfAborted();
        if (pdf.length > maxPdfBytes) throw invoiceError('INVOICE_TOO_LARGE', 422);
        return { pdf, renderMs: performance.now() - started };
    } finally {
        signal.removeEventListener('abort', abort);
        await close();
    }
}

module.exports = { renderInvoice };
