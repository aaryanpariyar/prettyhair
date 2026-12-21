// Each test file gets its own empty PostgreSQL database, made on the server named by TEST_DATABASE_URL
// (default: a local server on port 5432 with the postgres user) and dropped again when the file ends.
import path from 'node:path';
import crypto from 'node:crypto';
import pg from 'pg';

export const SERVER = process.env.TEST_DATABASE_URL || 'postgres://postgres@127.0.0.1:5432/postgres';
const made = [];

export async function freshDb() {
  const name = 'bf_test_' + crypto.randomBytes(6).toString('hex');
  const c = new pg.Client(SERVER);
  await c.connect();
  try { await c.query(`CREATE DATABASE ${name}`); } finally { await c.end(); }
  const u = new URL(SERVER);
  u.pathname = '/' + name;
  made.push(name);
  return u.toString();
}

export async function dropDbs() {
  const c = new pg.Client(SERVER);
  await c.connect();
  try { for (const n of made.splice(0)) await c.query(`DROP DATABASE IF EXISTS ${n} WITH (FORCE)`); } finally { await c.end(); }
}

export const testConfig = async (extra = {}) => ({
  port: 0, host: '127.0.0.1', databaseUrl: await freshDb(), publicDir: path.resolve('public'), backupDir: path.resolve('data', 'test-backups'),
  secure: false, trustProxy: false, origin: '', production: false, rateFactor: 100, ...extra,
});

// Stops an app made in a test: its server, then its database connections.
export async function stop(app) {
  app.server.close();
  app.server.closeAllConnections?.();
  await app.db.close();
}
