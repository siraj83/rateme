const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { once } = require('node:events');
const { readFile } = require('node:fs/promises');
const { createServer } = require('node:https');
const { join } = require('node:path');
const { chromium } = require('playwright-core');

async function checkBrowser(app) {
    const dir = process.env.FINAL_ACCEPTANCE_TLS_DIR;
    const server = createServer({
        key: await readFile(join(dir, 'key.pem')),
        cert: await readFile(join(dir, 'cert.pem'))
    }, app);
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const origin = 'https://127.0.0.1:' + server.address().port;
    let browser;
    try {
        browser = await chromium.launch({
            executablePath: process.env.CHROME_BIN, chromiumSandbox: true
        });
        const context = await browser.newContext({ ignoreHTTPSErrors: true });
        await context.route('**/*', route => route.request().url().startsWith(origin + '/')
            ? route.continue() : route.abort());
        const page = await context.newPage();
        await page.goto('chrome://sandbox');
        const sandbox = await page.locator('body').innerText();
        assert.match(sandbox, /You are adequately sandboxed/);
        assert.match(sandbox, /Seccomp-BPF sandbox\s+Yes/i);

        await page.goto(origin + '/login');
        await page.locator('#phone').fill('0910000001');
        await page.locator('#password').fill('fixture-sign-in-password');
        await Promise.all([page.waitForURL('**/dashboard'), page.locator('#loginBtn').click()]);
        for (const section of ['branchesSection', 'productsSection']) {
            await page.locator(`[data-section="${section}"]`).click();
            await page.locator('#' + section).waitFor({ state: 'visible' });
        }
        assert.equal((await context.request.get(origin + '/api/admin/dashboard')).status(), 401);
        assert.ok((await context.cookies()).some(cookie => cookie.httpOnly && cookie.secure));
        await Promise.all([page.waitForURL('**/login'), page.locator('#logoutBtn').click()]);
        assert.equal((await context.request.get(origin + '/api/products')).status(), 401);

        await page.goto(origin + '/admin-login');
        await page.locator('#username').fill('fixture-admin');
        await page.locator('#password').fill('fixture-admin-password');
        await Promise.all([
            page.waitForURL('**/admin'), page.locator('button[type=submit]').click()
        ]);
        assert.equal((await context.request.get(origin + '/api/admin/dashboard')).status(), 200);
        await Promise.all([page.waitForURL('**/admin-login'), page.locator('#logoutBtn').click()]);
        assert.equal((await context.request.get(origin + '/api/admin/dashboard')).status(), 401);
        console.log('Playwright: sandbox, restaurant login and navigation, admin isolation and both logouts PASS');
    } finally {
        try {
            await browser?.close();
        } finally {
            await new Promise(resolve => server.close(resolve));
        }
    }
}

module.exports = async function finalAcceptance({ app, api, admin, subscriptionId, summary }) {
    const cgroup = '/system.slice/rateme-final-fixture.service';
    assert.equal((await readFile('/proc/self/cgroup', 'utf8')).trim(), '0::' + cgroup);
    const root = '/sys/fs/cgroup' + cgroup;
    const limitFile = join(root, 'memory.max');
    const currentFile = join(root, 'memory.current');
    const originalLimit = Number(await readFile(limitFile, 'utf8'));
    const eventsFile = join(root, 'memory.events');
    const oomKills = async () => /^oom_kill (\d+)$/m.exec(await readFile(eventsFile, 'utf8'))[1];
    const beforeOom = await oomKills();
    assert.equal(originalLimit, 2 * 1024 ** 3);
    const setLimit = value => execFileSync('sudo', ['-n', 'tee', limitFile], {
        input: String(value), stdio: ['pipe', 'ignore', 'pipe']
    });
    const originalEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    const invoice = () => api(`/api/admin/subscriptions/${subscriptionId}/invoice`, { token: admin });
    async function checkInvoice() {
        const response = await invoice();
        assert.equal(response.status, 200, JSON.stringify(response.json));
        assert.equal(response.pdf.subarray(0, 5).toString(), '%PDF-');
    }
    try {
        await checkBrowser(app);
        await checkInvoice();
        const lowLimit = Number(await readFile(currentFile, 'utf8')) + 650 * 1024 ** 2;
        assert.ok(lowLimit < originalLimit);
        try {
            setLimit(lowLimit);
            assert.ok(lowLimit - Number(await readFile(currentFile, 'utf8')) < 850 * 1024 ** 2);
            const response = await invoice();
            assert.equal(response.status, 503);
            assert.equal(response.json.code, 'INVOICE_RESOURCES_BUSY');
            assert.equal(response.headers.get('retry-after'), '5');
            assert.equal((await api('/health')).status, 200);
            assert.equal((await summary()).status, 200);
        } finally {
            setLimit(originalLimit);
        }
        await checkInvoice();
        assert.equal(await oomKills(), beforeOom);
        console.log('Linux cgroup v2 and kernel PSI: PDF 200, low-headroom 503, health/API 200, recovered PDF 200, no OOM kills');
    } finally {
        if (originalEnv === undefined) delete process.env.NODE_ENV;
        else process.env.NODE_ENV = originalEnv;
    }
};
