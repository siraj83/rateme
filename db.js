require('dotenv').config();

const { AsyncLocalStorage } = require('node:async_hooks');
const { Pool } = require('pg');

const pool = new Pool({
  connectionTimeoutMillis: 5000,
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.DATABASE_SSL === 'disable' ? false : {
    rejectUnauthorized: true,
    ...(process.env.DATABASE_CA_CERT ? { ca: process.env.DATABASE_CA_CERT } : {})
  }
});
pool.on('error', error => console.error('Idle database connection failed:', error.code));
// pg reports transport errors to query promises, but a checked-out client can
// also emit an error between queries when the pool's idle listener is detached.
pool.on('connect', client => client.on('error', () => {}));
const scope = new AsyncLocalStorage();
const keys = ['scope', 'tenant', 'actor', 'phone', 'username', 'slug', 'product', 'branch', 'request', 'payment', 'target'];

function withContext(context, callback) {
  return scope.run(context, callback);
}

async function begin(client, context) {
  await client.query('BEGIN');
  await client.query('SET LOCAL search_path = pg_catalog, public, pg_temp');
  await client.query(
    'SELECT pg_catalog.set_config(setting, value, true) FROM unnest($1::text[], $2::text[]) AS config(setting, value)',
    [keys.map(key => 'rateme.' + key), keys.map(key => {
      const value = String(context?.[key] ?? '');
      return ['tenant', 'actor', 'product', 'branch', 'request', 'target'].includes(key) ? value.toLowerCase() : value;
    })]
  );
}

async function query(...args) {
  const context = scope.getStore();
  const client = await pool.connect();
  let discard = false;
  try {
    await begin(client, context);
    const result = await client.query(...args);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    try { await client.query('ROLLBACK'); } catch { discard = true; }
    throw error;
  } finally {
    client.release(discard);
  }
}

async function checkWriteGate(sql) {
  const client = await pool.connect();
  let discard = false;
  try {
    await client.query({ text: sql, query_timeout: 5000 });
  } catch (error) {
    discard = error.code !== 'RM503';
    throw error;
  } finally {
    client.release(discard);
  }
}

async function connect() {
  const context = scope.getStore();
  const client = await pool.connect();
  return {
    query(sql, ...args) {
      return sql === 'BEGIN' ? begin(client, context) : client.query(sql, ...args);
    },
    release: discard => client.release(discard)
  };
}

async function withRestaurantCapacity(restaurantId, callback) {
  const client = await connect();
  let discard = false;
  try {
    await client.query('BEGIN');
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended('rateme.capacity:' || $1::text, 0))", [restaurantId]);
    const result = await callback(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    try { await client.query('ROLLBACK'); } catch { discard = true; }
    throw error;
  } finally {
    client.release(discard);
  }
}

module.exports = { withRestaurantCapacity, query, connect, checkWriteGate, withContext, end: () => pool.end() };
