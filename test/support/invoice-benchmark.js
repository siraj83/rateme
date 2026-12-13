const assert = require('node:assert/strict');
const { execFile, spawn } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const { performance } = require('node:perf_hooks');
const { setTimeout: delay } = require('node:timers/promises');
const { promisify } = require('node:util');
const { chromium } = require('playwright-core');

const exec = promisify(execFile);
const mode = process.env.INVOICE_BENCHMARK;
const read = file => fs.readFileSync(file, 'utf8').trim();
const elapsed = start => Math.round((performance.now() - start) * 10) / 10;
const quantile = (a, q) => {
    const sorted = a.toSorted((x, y) => x - y);
    return sorted[Math.ceil(sorted.length * q) - 1] ?? null;
};
function stats(values) {
    return { n: values.length, mean: values.length ? Math.round(values.reduce((a, b) => a + b, 0) / values.length) : null,
        p50: quantile(values, .5), p95: quantile(values, .95), p99: quantile(values, .99), max: quantile(values, 1) };
}

async function sandboxProbe(launch) {
    assert.notEqual(process.getuid(), 0, 'Chromium must run under a non-root runner account');
    const browser = await launch({ executablePath: process.env.CHROME_BIN, chromiumSandbox: true });
    try {
        const page = await browser.newPage();
        await page.goto('chrome://sandbox');
        const state = await page.locator('body').innerText();
        assert.match(state, /You are adequately sandboxed/);
        assert.match(state, /Seccomp-BPF sandbox\s+Yes/i);
        assert.match(state, /Layer 1 Sandbox\s+(Namespace|SUID)/i);
        return state;
    } finally { await browser.close(); }
}

function traceBrowser(launch, traces, slots) {
    return async function traced(options) {
        assert.equal(options.chromiumSandbox, true);
        const start = performance.now();
        const timing = {};
        traces.push(timing);
        slots.active++;
        slots.peak=Math.max(slots.active,slots.peak);
        try {
            const browser = await launch(options);
            timing.startup = elapsed(start);
            const newPage = browser.newPage.bind(browser);
            const close = browser.close.bind(browser);
            browser.newPage = async function (...args) {
                const page = await newPage(...args);
                const pdf = page.pdf.bind(page);
                page.pdf = async function (...pdfArgs) {
                    const begin = performance.now();
                    timing.page = elapsed(start) - timing.startup;
                    try { return await pdf(...pdfArgs); } finally { timing.pdf = elapsed(begin); }
                };
                return page;
            };
            let released=false;
            browser.close = async function (...args) {
                const begin = performance.now();
                try { return await close(...args); }
                finally { timing.cleanup = elapsed(begin); timing.total = elapsed(start); if(!released){released=true;slots.active--;} }
            };
            return browser;
        } catch (error) {
            timing.startup = elapsed(start);
            timing.error = error.name;
            slots.active--;
            throw error;
        }
    };
}

module.exports = async function benchmark({ base, db, admin, tenant, subscriptions }) {
    assert.ok(['standard', 'constrained'].includes(mode));
    const cg = path.join('/sys/fs/cgroup', read('/proc/self/cgroup').split('::')[1]);
    const metric = name => read(path.join(cg, name));
    const fields = name => Object.fromEntries(metric(name).split('\n').map(line => line.split(' ')));
    const cpu0 = +fields('cpu.stat').usage_usec;
    const oom0 = +fields('memory.events').oom_kill;
    const baselineMemory = +metric('memory.current');
    const profiles = () => fs.readdirSync(process.env.TMPDIR).filter(name => name.startsWith('playwright'));
    const baseline = profiles();
    const children = () => metric('cgroup.procs').split('\n').filter(pid => {
        try { return /^(chrome|chromium)/.test(read('/proc/' + pid + '/comm')) && !/\) Z /.test(read('/proc/' + pid + '/stat')); }
        catch { return false; }
    });
    const childBaseline = new Set(children());
    const launch = chromium.launch.bind(chromium);
    const result = { mode, node: process.version, limits: { cpu: metric('cpu.max'), memory: metric('memory.max') },
        sandbox: null, bursts: [], cold: [], faults: [], resources: {} };

    if (mode === 'constrained') {
        assert.equal(Number(result.limits.memory), 2 * 1024 ** 3);
        assert.match(result.limits.cpu, /^200000 100000$/);
    }
    const traces = [];
    const slots={active:0,peak:0};
    chromium.launch = traceBrowser(launch, traces, slots);
    const marker = 'InvoiceNotesEndMarker';
    const footer = 'ملاحظات عربية موسعة للفاتورة. ';
    const notes = footer.repeat(Math.floor((16384 - Buffer.byteLength(marker)) / Buffer.byteLength(footer))) + marker;
    let longestVerified = false;
    let pressure;
    let peakBrowsers = 0;
    let peakMemory = baselineMemory;
    const sample = setInterval(() => {
        peakBrowsers = Math.max(peakBrowsers, children().filter(p => !childBaseline.has(p)).length);
        peakMemory = Math.max(peakMemory, +metric('memory.current'));
    }, 250);
    const stagedPath = i => '/api/admin/subscriptions/' + subscriptions[i] + '/invoice';
    function request(url, cookie, signal) {
        return fetch(base + url, { signal: signal ?? AbortSignal.timeout(43000),
            headers: { cookie, 'x-forwarded-proto': 'https' } });
    }
    async function invoice(index, verify = false) {
        const start = performance.now();
        const response = await request(stagedPath(index), admin);
        const pdf = Buffer.from(await response.arrayBuffer());
        const entry = { status: response.status, ms: elapsed(start) };
        if (!response.ok) {
            entry.code = JSON.parse(pdf.toString()).code;
            return entry;
        }
        assert.equal(pdf.subarray(0,5).toString(), '%PDF-');
        assert.equal(response.headers.get('cache-control'), 'no-store');
        const timing = response.headers.get('server-timing');
        Object.assign(entry, Object.fromEntries([...timing.matchAll(/invoice_(\w+);dur=([\d.]+)/g)].map(m => [m[1], +m[2]])));
        assert.ok(Number.isFinite(entry.queue) && Number.isFinite(entry.execution));
        const file = path.join(process.env.TMPDIR, 'invoice-' + require('node:crypto').randomUUID() + '.pdf');
        try {
            fs.writeFileSync(file, pdf, { mode: 0o600 });
            const { stdout } = await exec('pdftotext', [file, '-'], { maxBuffer: 1024 * 1024 });
            assert.ok(stdout.includes(index ? 'InvoiceFixtureBeta' : 'InvoiceFixtureAlpha'));
            assert.ok(!stdout.includes(index ? 'InvoiceFixtureAlpha' : 'InvoiceFixtureBeta'));
            if (verify) {
                const {stdout:fonts} = await exec('pdffonts', [file]);
                assert.match(fonts, /Tajawal-Regular/);
                assert.match(fonts, /Tajawal-Bold/);
                assert.match(stdout, /[\u0600-\u06ff\ufe70-\ufeff]/u);
                if (verify === 'large') {
                    assert.match(stdout, new RegExp(marker));
                    assert.ok(stdout.split('\f').filter(x=>x.trim()).length > 1);
                    longestVerified = true;
                }
            }
        } finally { fs.rmSync(file, { force: true }); }
        return entry;
    }
    async function clean() {
        for (let i=0;i<30;i++) {
            if (children().every(p=>childBaseline.has(p)) && profiles().length === baseline.length) return;
            await delay(150);
        }
        assert.deepEqual(children().filter(p=>!childBaseline.has(p)), []);
        assert.deepEqual(profiles(), baseline);
    }
    async function wave(n, label, run) {
        const pulses = [];
        let stop = false;
        const pulse = (async()=>{
            while (!stop) {
                for (const [url,cookie] of [['/health',''],['/api/subscription',tenant]]) {
                    const start=performance.now();
                    try { const r=await request(url,cookie,AbortSignal.timeout(4000));await r.arrayBuffer();pulses.push({url,status:r.status,ms:elapsed(start)}); }
                    catch { pulses.push({url,status:0,ms:elapsed(start)}); }
                }
                await delay(400);
            }
        })();
        let requests;
        try { requests = await Promise.all(Array.from({length:n},(_,i)=>invoice(i%2, label==='large'?'large':i===0))); }
        finally { stop=true; await pulse; }
        await clean();
        result.bursts.push({n,label,run,requests,pulses});
    }
    try {
        result.sandbox = await sandboxProbe(launch);
        assert.equal((await request(stagedPath(0), tenant)).status,401);
        process.env.INVOICE_ENABLED='false';
        try {
            const disabled=await request(stagedPath(0),admin);
            assert.equal(disabled.status,503);
            assert.equal((await disabled.json()).code,'INVOICE_DISABLED');
        } finally { delete process.env.INVOICE_ENABLED; }
        if (mode==='constrained') {
            pressure=spawn(process.execPath,['-e',`
              const {Worker}=require('node:worker_threads');
              const memory=Buffer.alloc(384*1024*1024,1);
              setInterval(()=>{if(memory[0]!==1)process.exit(1)},1000);
              for(let i=0;i<2;i++) new Worker("setInterval(()=>{const end=Date.now()+60;while(Date.now()<end){}},200)",{eval:true});
              console.log('ready');
            `],{stdio:['ignore','pipe','inherit']});
            await Promise.race([once(pressure.stdout,'data'),once(pressure,'exit').then(()=>assert.fail('Pressure worker exited'))]);
        }
        for(let i=0;i<(mode==='standard'?20:6);i++){
            const j=traces.length;
            const response=await invoice(i%2, i===0);
            await clean();
            result.cold.push({response,phases:traces[j]});
        }
        for (const [label,footerValue,repeats] of [['normal',null,mode==='standard'?5:3],['large',notes,mode==='standard'?3:2]]) {
            await db.query('UPDATE platform_settings SET invoice_footer=$1',[footerValue]);
            for(const n of [1,3,5,10]) for(let i=0;i<repeats;i++) await wave(n,label,i+1);
        }
        assert.equal(longestVerified, true);
        await db.query('UPDATE platform_settings SET invoice_footer=NULL');

        // Insert a delay into this one synthetic launch to guarantee a real
        // HTTP timeout, then use the real renderer on the following request.
        let firstLaunch=true;
        chromium.launch = async opts => {
            if (!firstLaunch) return traceBrowser(launch,traces,slots)(opts);
            firstLaunch=false;
            await delay(13500);
            throw new Error('synthetic late browser startup');
        };
        const timed=await invoice(0);
        assert.equal(timed.status,504);
        assert.equal(timed.code,'INVOICE_EXECUTION_TIMEOUT');
        const recovered=await invoice(1);
        assert.equal(recovered.status,200);
        assert.ok(recovered.queue>=250, 'render slot released before timed-out work stopped');
        chromium.launch=traceBrowser(launch,traces,slots);
        await clean();
        result.faults.push('execution timeout and recovery');

        const active = new AbortController(), queued = new AbortController();
        const cancellation = (index, controller) => request(stagedPath(index),admin,controller.signal)
            .then(async r=>{await r.arrayBuffer();return r.status;}, e=>e.name);
        const a = cancellation(0,active);
        for(let i=0;i<30 && children().every(p=>childBaseline.has(p));i++) await delay(100);
        assert.ok(children().some(p=>!childBaseline.has(p)), 'Active Chromium required for abort verification');
        const b = cancellation(1,queued);
        await delay(100);
        queued.abort(); active.abort();
        assert.deepEqual(await Promise.all([a,b]),['AbortError','AbortError']);
        await clean();
        assert.equal((await invoice(0)).status,200);
        await clean();
        result.faults.push('active and queued HTTP abort and recovery');

        for (const { n, requests, pulses } of result.bursts) {
            assert.equal(requests.filter(r=>r.status===200).length,Math.min(n,5));
            assert.equal(requests.filter(r=>r.status===503&&r.code==='INVOICE_QUEUE_FULL'&&r.ms<=1000).length,Math.max(0,n-5));
            assert.ok(requests.filter(r=>r.status===200).every(r=>r.execution<=12000 && r.queue<=24000 && r.ms<=37000));
            assert.ok(pulses.length && pulses.every(p=>p.status===200));
            assert.ok(quantile(pulses.map(p=>p.ms),.95)<=1000);
        }
        assert.ok(result.cold.every(x=>x.response.status===200 && x.response.execution<=12000 &&
            ['startup','page','pdf','cleanup','total'].every(k=>Number.isFinite(x.phases?.[k]))));
        assert.equal(+fields('memory.events').oom_kill,oom0);
        assert.equal(slots.peak,1);
        assert.equal(slots.active,0);
        result.outcome='PASS';
    } catch (error) {
        result.outcome='FAIL';
        result.failure=error.message;
        throw error;
    } finally {
        chromium.launch=launch;
        clearInterval(sample);
        if (pressure && pressure.exitCode===null && pressure.signalCode===null) {
            const done=once(pressure,'exit'); pressure.kill(); await done;
        }
        result.resources={peakBrowsers,peakActiveRenderers:slots.peak,baselineMemory,peakMemory,afterMemory:+metric('memory.current'),
            cpuSeconds:(+fields('cpu.stat').usage_usec-cpu0)/1e6,oomKills:+fields('memory.events').oom_kill-oom0,
            residualBrowsers:children().filter(p=>!childBaseline.has(p)).length, residualProfiles:profiles().filter(p=>!baseline.includes(p)).length};
        result.summary={};
        for(const n of [1,3,5,10])for(const label of ['normal','large']){
            const waves=result.bursts.filter(x=>x.n===n&&x.label===label);
            const requests=waves.flatMap(x=>x.requests);
            const ok=requests.filter(x=>x.status===200);
            result.summary[label+n]={success:ok.length,rejected:requests.length-ok.length,
                response:stats(ok.map(x=>x.ms)),queue:stats(ok.map(x=>x.queue)),render:stats(ok.map(x=>x.render)),
                rejectedResponse:stats(requests.filter(x=>x.status!==200).map(x=>x.ms)),
                api:stats(waves.flatMap(x=>x.pulses.map(p=>p.ms)))};
        }
        result.coldPhases=Object.fromEntries(['startup','page','pdf','cleanup','total'].map(k=>[k,stats(result.cold.map(x=>x.phases?.[k]).filter(Number.isFinite))]));
        fs.writeFileSync('invoice-benchmark-results.json',JSON.stringify(result,null,2));
        console.log('INVOICE_RESULTS',JSON.stringify({mode,node:result.node,sandbox:!!result.sandbox,summary:result.summary,cold:result.coldPhases,resources:result.resources,outcome:result.outcome}));
    }
};
