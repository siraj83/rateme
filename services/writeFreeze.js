const db = require('../db');

const guardSql = 'SELECT rateme_access.require_writes()';

function unavailable(res) {
    return res.set('Cache-Control', 'no-store').status(503).json({
        success: false,
        code: 'WRITE_FROZEN',
        message: 'الكتابة متوقفة مؤقتًا لإجراء الصيانة. حاول مرة أخرى لاحقًا.'
    });
}

async function requireOpen(_req, res, next) {
    try {
        await db.checkWriteGate(guardSql);
    } catch (error) {
        if (error.code !== 'RM503') console.error('Write gate unavailable:', error.code);
        return unavailable(res);
    }
    next();
}

function isUnavailable(error) {
    return ['RM503', '57P01', '57P02', '57P03', 'ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT'].includes(error.code)
        || error.code?.startsWith('08')
        || ['timeout exceeded when trying to connect', 'Connection terminated unexpectedly',
            'Client has encountered a connection error and is not queryable'].includes(error.message);
}

module.exports = { guardSql, unavailable, requireOpen, isUnavailable };
