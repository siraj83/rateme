const { readFile } = require('node:fs/promises');
const path = require('node:path');
const { invoiceError } = require('./invoiceQueue');

const cgroupRoot = '/sys/fs/cgroup';
const memoryFloor = 850 * 1024 * 1024;
const maxCpuPressure = 80;
const maxMemoryPressure = 10;

function pressure(text, kind) {
    const value = Number(new RegExp('^' + kind + ' avg10=(\\d+(?:\\.\\d+)?) ', 'm').exec(text)?.[1]);
    if (!Number.isFinite(value) || value > 100) throw new Error('Invalid pressure sample');
    return value;
}

function bytes(text) {
    const value = Number(text);
    if (!/^\d+$/.test(text.trim()) || !Number.isSafeInteger(value)) throw new Error('Invalid memory sample');
    return value;
}

async function getCgroupSamples(read) {
    const raw = await read('/proc/self/cgroup');
    const entry = /^0::(\/[^\n]*)$/m.exec(raw)?.[1];
    if (!entry || entry.split('/').includes('..')) throw new Error('Invalid cgroup v2 path');
    const leaf = path.resolve(cgroupRoot, '.' + entry);
    const groups = [];
    for (let dir = leaf; ; dir = path.dirname(dir)) {
        groups.push(dir);
        if (dir === cgroupRoot) break;
    }
    const limits = await Promise.all(groups.map(async dir => {
        let limit;
        try {
            limit = (await read(path.join(dir, 'memory.max'))).trim();
        } catch (error) {
            // The controller is absent for unlimited ancestors outside a service.
            if (error.code === 'ENOENT' && dir !== leaf) return Infinity;
            throw error;
        }
        return limit === 'max' ? Infinity : bytes(limit) - bytes(await read(path.join(dir, 'memory.current')));
    }));
    const cpu = pressure(await read(path.join(leaf, 'cpu.pressure')), 'some');
    return { limits, cpu };
}

async function requireInvoiceResources({
    platform = process.platform,
    read = name => readFile(name, 'utf8')
} = {}) {
    try {
        if (platform !== 'linux') throw new Error('Linux resource samples required');
        const [memory, cpu, reclaim, cgroup] = await Promise.all([
            read('/proc/meminfo'), read('/proc/pressure/cpu'),
            read('/proc/pressure/memory'), getCgroupSamples(read)
        ]);
        const available = bytes(/^MemAvailable:\s+(\d+)\s+kB$/m.exec(memory)?.[1] ?? '') * 1024;
        if (Math.min(available, ...cgroup.limits) >= memoryFloor &&
            Math.max(pressure(cpu, 'some'), cgroup.cpu) < maxCpuPressure &&
            pressure(reclaim, 'full') < maxMemoryPressure) return;
    } catch {
        // Leave the rest of the app available when the resource state is unknown.
    }
    throw invoiceError('INVOICE_RESOURCES_BUSY', 503);
}

module.exports = { requireInvoiceResources };
