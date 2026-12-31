// PostgreSQL access. Keeps the small prepare(sql).get/all/run shape the app was written against (now async),
// applies the SQL files in migrations/ once each, and tells the database which shop each query acts for, so
// row-level security can refuse rows from other shops.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AsyncLocalStorage } from 'node:async_hooks';
import pg from 'pg';

const MIGRATIONS = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'migrations');
export const APP_ROLE = 'bookflow_app';
export const SHOP_TABLES = ['barbers', 'services', 'rewards', 'promos', 'bookings', 'blocks', 'busy', 'redemptions', 'points',
  'gift_cards', 'gift_moves', 'waitlist', 'events', 'qr_links', 'payments', 'subscriptions', 'invoices', 'invoice_lines', 'platform_payments',
  'service_categories', 'service_staff', 'products', 'customers', 'sales', 'sale_items', 'stock_moves',
  'recurring_expenses', 'expenses', 'commission_rules', 'cash_closings', 'goals', 'sms_templates', 'sms_log', 'product_photos', 'site_photos'];
// Shops that come from before plans existed (the SQLite copy, the demo seed) keep every feature and are not invoiced
// until the admin sets their billing start. Their hours have been in use, so they count as set.
export const ADOPT_SHOPS = `UPDATE shops SET hours_set = true;
  INSERT INTO subscriptions (shop_id, plan_id, status) SELECT s.id, p.id, 'active' FROM shops s, plans p
  WHERE p.code = 'pro' AND NOT EXISTS (SELECT 1 FROM subscriptions x WHERE x.shop_id = s.id)`;
export const PAY_STATUSES = ['unknown', 'unpaid', 'partially_paid', 'paid', 'partially_refunded', 'refunded'];
export const PAY_METHODS = ['cash', 'card', 'esewa', 'khalti', 'fonepay', 'bank', 'gift_card', 'other'];
export const SOURCES = ['unknown', 'online', 'walk_in', 'phone', 'staff'];
export const EVENTS = ['shop_viewed', 'service_selected', 'time_selected', 'booking_confirmed', 'booking_completed'];
export const CHANNELS = ['direct', 'qr', 'campaign', 'social', 'search', 'referral'];

// Values come back the way the SQLite app had them: counts and sums as numbers, days as 'YYYY-MM-DD',
// times as ISO strings in UTC.
const isoTime = pg.types.getTypeParser(1184);
const PARSERS = {
  20: Number, 1700: Number, // bigint and numeric (COUNT, SUM): far below 2^53 here
  1082: (v) => v, // date
  1184: (v) => isoTime(v).toISOString(), // timestamptz
};
const types = { getTypeParser: (oid, format) => PARSERS[oid] || pg.types.getTypeParser(oid, format) };

// Tables without an integer id column. INSERTs into any other table return the new id, like SQLite's lastInsertRowid.
const NO_ID = new Set(['sessions', 'kv', 'notify_log', 'schema_migrations', 'subscriptions', 'platform', 'service_staff', 'presets', 'sms_templates', 'product_photos', 'site_photos']);
const cache = new Map();
// SQLite-style ? placeholders become $1, $2... (never inside quoted strings).
function toPg(sql) {
  let out = cache.get(sql);
  if (out) return out;
  let n = 0, quoted = false;
  out = '';
  for (const ch of sql) {
    if (ch === "'") quoted = !quoted;
    out += ch === '?' && !quoted ? '$' + ++n : ch;
  }
  const ins = /^\s*INSERT\s+INTO\s+(\w+)/i.exec(out);
  if (ins && !NO_ID.has(ins[1]) && !/\bRETURNING\b/i.test(out)) out += ' RETURNING id';
  cache.set(sql, out);
  return out;
}

export async function openDb(url, { migrate = true } = {}) {
  if (!url) throw new Error('DATABASE_URL is not set. See README: the app needs PostgreSQL.');
  const pool = new pg.Pool({ connectionString: url, types, max: Number(process.env.PG_POOL || 10) });
  pool.on('error', (e) => console.error('Postgres pool', e.message));
  if (migrate) await runMigrations(pool);

  // A superuser skips row-level security, so the app drops to a plain role on every connection when it can.
  const me = (await pool.query('SELECT rolsuper FROM pg_roles WHERE rolname = current_user')).rows[0];
  const hasRole = (await pool.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [APP_ROLE])).rowCount > 0;
  const dropTo = me?.rolsuper && hasRole ? APP_ROLE : null;
  if (me?.rolsuper && !hasRole) console.warn(`WARNING: role ${APP_ROLE} is missing, so row-level security is not enforced for this superuser connection.`);

  const als = new AsyncLocalStorage();
  const tenantOf = new WeakMap();
  const ready = new WeakSet();
  // shop: a shop id pins every query to that shop; null means all shops (admin, customers, visitors, jobs).
  const tenant = () => { const s = als.getStore(); return s && s.shop != null ? String(s.shop) : 'all'; };

  async function checkout() {
    const c = await pool.connect();
    if (!ready.has(c)) { if (dropTo) await c.query(`SET ROLE ${APP_ROLE}`); await c.query("SET TIME ZONE 'UTC'"); ready.add(c); }
    return c;
  }
  async function setTenant(c, t) {
    if (tenantOf.get(c) === t) return;
    await c.query("SELECT set_config('app.tenant', $1, false)", [t]);
    tenantOf.set(c, t);
  }
  async function exec(sql, args) {
    const text = toPg(sql);
    const store = als.getStore();
    if (store?.client) return store.client.query(text, args);
    const c = await checkout();
    try { await setTenant(c, tenant()); return await c.query(text, args); } finally { c.release(); }
  }

  const db = {
    pool,
    prepare: (sql) => ({
      get: async (...a) => (await exec(sql, a)).rows[0],
      all: async (...a) => (await exec(sql, a)).rows,
      run: async (...a) => { const r = await exec(sql, a); return { changes: r.rowCount, lastInsertRowid: r.rows[0]?.id }; },
    }),
    // Several statements, no parameters.
    exec: async (sql) => {
      const store = als.getStore();
      if (store?.client) return store.client.query(sql);
      const c = await checkout();
      try { await setTenant(c, tenant()); await c.query(sql); } finally { c.release(); }
    },
    // Runs fn with every query pinned to one shop (or null for all shops).
    scope: (shop, fn) => als.run({ shop }, fn),
    tenant,
    // One serializable transaction; any throw rolls it all back. Conflicts with a concurrent transaction are retried.
    async tx(fn) {
      const store = als.getStore();
      if (store?.client) return fn();
      for (let attempt = 1; ; attempt++) {
        const c = await checkout();
        try {
          await setTenant(c, tenant());
          await c.query('BEGIN ISOLATION LEVEL SERIALIZABLE');
          const out = await als.run({ ...store, client: c }, fn);
          await c.query('COMMIT');
          return out;
        } catch (e) {
          await c.query('ROLLBACK').catch(() => {});
          if ((e.code === '40001' || e.code === '40P01') && attempt < 6) { await new Promise((r) => setTimeout(r, attempt * 15 * Math.random())); continue; }
          throw e;
        } finally { c.release(); }
      }
    },
    close: () => pool.end(),
  };
  await seedShop(db);
  // Keep about 13 months of funnel events; reports never look further back than a year.
  await db.prepare("DELETE FROM events WHERE created_at < now() - interval '400 days'").run();
  return db;
}

export const tx = (db, fn) => db.tx(fn);

// Applies each migrations/NNN_name.sql once, in order, each in its own transaction. Safe to run on every start:
// an advisory lock stops two app instances migrating at the same moment.
// upTo: stop after this file (the SQLite copy loads its data into the first schema, then runs the rest).
export async function runMigrations(pool, { upTo = null } = {}) {
  const c = await pool.connect();
  try {
    await c.query('SELECT pg_advisory_lock(727274)');
    await c.query('CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())');
    const done = new Set((await c.query('SELECT name FROM schema_migrations')).rows.map((r) => r.name));
    for (const f of fs.readdirSync(MIGRATIONS).filter((x) => /^\d+_.+\.sql$/.test(x)).sort()) {
      if (done.has(f)) continue;
      await c.query('BEGIN');
      try {
        await c.query(fs.readFileSync(path.join(MIGRATIONS, f), 'utf8'));
        await c.query('INSERT INTO schema_migrations (name) VALUES ($1)', [f]);
        await c.query('COMMIT');
        console.log('Migrated', f);
      } catch (e) { await c.query('ROLLBACK'); throw new Error(`Migration ${f} failed: ${e.message}`); }
      if (f === upTo) break;
    }
    await grantAppRole(c);
  } finally {
    await c.query('SELECT pg_advisory_unlock(727274)').catch(() => {});
    c.release();
  }
}

// The plain role the app runs as, so row-level security applies. Made when the connecting user may make roles;
// roles are shared by every database on the server, so parallel test databases may race to make it.
async function grantAppRole(c) {
  await c.query(`DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${APP_ROLE}')
       AND (SELECT rolsuper OR rolcreaterole FROM pg_roles WHERE rolname = current_user) THEN
      CREATE ROLE ${APP_ROLE} NOLOGIN;
    END IF;
  EXCEPTION WHEN duplicate_object OR unique_violation THEN NULL;
  END $$`);
  if (!(await c.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [APP_ROLE])).rowCount) return;
  await c.query(`GRANT USAGE ON SCHEMA public TO ${APP_ROLE};
    GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ${APP_ROLE};
    GRANT USAGE, SELECT, UPDATE ON ALL SEQUENCES IN SCHEMA public TO ${APP_ROLE};
    REVOKE ALL ON schema_migrations FROM ${APP_ROLE};`);
}

export function slugify(s) {
  return String(s || '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
}

// The first shop, its menu, products and rewards, on an empty database. No people's accounts are seeded.
async function seedShop(db) {
  if (await db.prepare('SELECT 1 FROM shops').get()) return;
  await db.tx(async () => {
    await db.prepare(`INSERT INTO shops (id, slug, name, tagline, address, phone, google_place_id, open_min, close_min, tz, currency)
      VALUES (1, 'pretty-hair', 'Pretty Hair Unisex Salon', 'Hair, beard, colour, facials and bridal', 'Chakrapath, Kathmandu 44600', '+977 971-4093466', 'ChIJhx9RHisZ6zkRlXv_zxmtTY4', 480, 1140, 'Asia/Kathmandu', 'Rs')`).run();
    // The prices below are guesses, so a live shop takes no online bookings until its owner has checked them.
    if (process.env.NODE_ENV === 'production') await db.exec('UPDATE shops SET paused = 1 WHERE id = 1');
    await db.exec("SELECT setval(pg_get_serial_sequence('shops', 'id'), 1)");
    const b = db.prepare('INSERT INTO barbers (name, sort, shop_id) VALUES (?, ?, 1)');
    await b.run('Raju Khan', 1);
    await b.run('Binod Thakur', 2);
    // Price 0 shows as "Ask at the counter" until the owner sets one.
    await db.exec("INSERT INTO products (shop_id, name, price) VALUES (1, 'Shampoo', 0), (1, 'Hair mask', 0), (1, 'Hair serum', 0)");
    const groups = [['Hair', 'कपाल'], ['Beard', 'दाह्री'], ['Colour', 'रङ'], ['Skin and facial', 'छाला र फेसियल'], ['Bridal', 'दुलही सिँगार']], cat = [];
    for (const [i, g] of groups.entries()) cat.push((await db.prepare('INSERT INTO service_categories (shop_id, name, name_ne, sort) VALUES (1, ?, ?, ?)').run(...g, i)).lastInsertRowid);
    // A starting menu, prices in paisa (Rs 500 = 50000). price_set = false: a guess, so the website shows TODO until the owner confirms it.
    const s = db.prepare('INSERT INTO services (name, name_ne, blurb, mins, price, points, sort, category_id, shop_id, price_set) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, false)');
    await s.run('Haircut', 'कपाल काट्ने', 'Consultation, wash, cut and style.', 30, 50000, 40, 1, cat[0]);
    await s.run('Beard trim', 'दाह्री मिलाउने', 'Shape, line-up and hot towel finish.', 30, 30000, 25, 2, cat[1]);
    await s.run('Haircut and beard', 'कपाल र दाह्री', 'The full service, cut plus beard.', 60, 70000, 65, 3, cat[0]);
    await s.run('Hot towel shave', 'हट टावल सेभ', 'Straight razor shave with hot towels.', 30, 40000, 30, 4, cat[1]);
    const r = db.prepare('INSERT INTO rewards (name, cost, shop_id) VALUES (?, ?, 1)');
    await r.run('Free beard trim', 150);
    await r.run('Free haircut', 300);
    await r.run('Free haircut and beard', 500);
    await db.exec(ADOPT_SHOPS);
  });
}
