// Copies the live SQLite database into a new, empty PostgreSQL database, then checks the copy.
//
//   DATABASE_URL=postgres://... node scripts/sqlite-to-pg.js /data/barber.db          copy, check, commit
//   DATABASE_URL=postgres://... node scripts/sqlite-to-pg.js /data/barber.db --check  only compare the two
//   or set IMPORT_SQLITE=/data/barber.db on the app: it copies once on its first start on PostgreSQL.
//
// The SQLite file is never written: it is snapshotted with VACUUM INTO, and the snapshot is brought up to the
// latest SQLite schema (any release since the first one works) before copying. Everything is copied in one
// PostgreSQL transaction; if any count or money total differs afterwards, nothing is kept.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import pg from 'pg';
import { openDb as openSqlite } from './lib/sqlite-db.js';
import { runMigrations } from '../src/db.js';

// Parents before children, so foreign keys hold at every step.
const TABLES = ['shops', 'users', 'sessions', 'barbers', 'services', 'rewards', 'promos', 'bookings', 'blocks', 'redemptions', 'points',
  'audit', 'gift_cards', 'gift_moves', 'waitlist', 'kv', 'push_subs', 'notifications', 'notify_log', 'events', 'qr_links', 'payments'];

// Figures compared per shop between the two databases. Each query runs unchanged on SQLite and PostgreSQL.
const CHECKS = {
  bookings: "SELECT shop_id AS s, status AS k, COUNT(*) AS n, SUM(price) AS a, SUM(paid_amount) AS b, SUM(refunded_amount) AS c, SUM(discount) AS d FROM bookings GROUP BY shop_id, status",
  payments: 'SELECT shop_id AS s, kind AS k, COUNT(*) AS n, SUM(amount) AS a FROM payments GROUP BY shop_id, kind',
  points: 'SELECT shop_id AS s, kind AS k, COUNT(*) AS n, SUM(delta) AS a FROM points GROUP BY shop_id, kind',
  gift_cards: 'SELECT shop_id AS s, active AS k, COUNT(*) AS n, SUM(amount) AS a, SUM(balance) AS b FROM gift_cards GROUP BY shop_id, active',
  redemptions: 'SELECT shop_id AS s, status AS k, COUNT(*) AS n, SUM(cost) AS a FROM redemptions GROUP BY shop_id, status',
};

// A consistent snapshot of the live file, upgraded to the newest SQLite schema. The original is only read.
export function snapshot(file) {
  if (!fs.existsSync(file)) throw new Error(`No SQLite file at ${file}`);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bookflow-copy-'));
  const copy = path.join(dir, 'snapshot.db');
  const src = new DatabaseSync(file, { readOnly: true });
  src.prepare('VACUUM INTO ?').run(copy);
  src.close();
  return { db: openSqlite(copy), cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

const norm = (rows) => JSON.stringify(rows.map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, v == null ? null : String(v)])))
  .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))));

// Every difference between the snapshot and PostgreSQL; empty means the copy is complete.
// Money columns. PostgreSQL keeps them in paisa once 003_business.sql has run; SQLite always had whole rupees.
const MONEY = { bookings: ['a', 'b', 'c', 'd'], payments: ['a'], gift_cards: ['a', 'b'] };

export async function compare(lite, c) {
  const problems = [];
  const paisa = (await c.query("SELECT 1 FROM schema_migrations WHERE name = '003_business.sql'")).rowCount > 0;
  for (const t of TABLES) {
    const a = lite.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get().n, b = Number((await c.query(`SELECT COUNT(*) AS n FROM ${t}`)).rows[0].n);
    if (a !== b) problems.push(`${t}: ${a} rows in SQLite, ${b} in PostgreSQL`);
  }
  for (const [name, sql] of Object.entries(CHECKS)) {
    const rows = (await c.query(sql)).rows;
    if (paisa) for (const r of rows) for (const k of MONEY[name] ?? []) if (r[k] != null) r[k] = Number(r[k]) / 100;
    const a = norm(lite.prepare(sql).all()), b = norm(rows);
    if (a !== b) problems.push(`${name} totals differ:\n  SQLite ${a}\n  PostgreSQL ${b}`);
  }
  // Every held time (booking or block) in SQLite is held in PostgreSQL, over the same minutes.
  const held = lite.prepare(`SELECT barber_id AS barber, date, COALESCE(booking_id, 0) AS booking, COALESCE(block_id, 0) AS block, MIN(minute) AS start, COUNT(*) AS steps
    FROM slots GROUP BY barber_id, date, booking_id, block_id`).all();
  const busy = (await c.query(`SELECT barber_id AS barber, to_char(date, 'YYYY-MM-DD') AS date, COALESCE(booking_id, 0) AS booking, COALESCE(block_id, 0) AS block,
    start_min AS start, (end_min - start_min) / s.step_min AS steps FROM busy JOIN shops s ON s.id = busy.shop_id`)).rows;
  if (norm(held) !== norm(busy)) problems.push(`held times differ: ${held.length} in SQLite slots, ${busy.length} in busy`);
  return problems;
}

export async function copy(file, url, { log = console.log } = {}) {
  const { db: lite, cleanup } = snapshot(file);
  const pool = new pg.Pool({ connectionString: url, max: 1 });
  try {
    // The data goes into the first schema, the one SQLite matches; the later migrations then convert it like any other data.
    await runMigrations(pool, { upTo: '001_init.sql' });
    const c = await pool.connect();
    try {
      await c.query("SELECT set_config('app.tenant', 'all', false)");
      if ((await c.query('SELECT 1 FROM shops UNION ALL SELECT 1 FROM users LIMIT 1')).rowCount) throw new Error('The PostgreSQL database already has data. Copy only into a new, empty database.');
      await c.query('BEGIN');
      for (const t of TABLES) {
        const pgCols = new Set((await c.query('SELECT column_name FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = $1', [t])).rows.map((r) => r.column_name));
        let cols = lite.prepare(`PRAGMA table_info(${t})`).all().map((x) => x.name).filter((x) => pgCols.has(x));
        let rows = lite.prepare(`SELECT ${cols.join(', ')} FROM ${t}`).all();
        // gift_moves had no shop of its own in SQLite: it is the card's shop.
        if (t === 'gift_moves') {
          const shopOf = new Map(lite.prepare('SELECT id, shop_id FROM gift_cards').all().map((g) => [g.id, g.shop_id]));
          rows = rows.map((r) => ({ ...r, shop_id: shopOf.get(r.card_id) }));
          cols = [...cols, 'shop_id'];
        }
        for (let i = 0; i < rows.length; i += 500) {
          const part = rows.slice(i, i + 500), args = [];
          const values = part.map((r) => `(${cols.map((k) => { args.push(r[k] === '' && /(_at|^expires|^starts|^ends)$/.test(k) ? null : r[k]); return '$' + args.length; }).join(', ')})`);
          await c.query(`INSERT INTO ${t} (${cols.join(', ')}) VALUES ${values.join(', ')}`, args);
        }
        if (pgCols.has('id')) await c.query(`SELECT setval(pg_get_serial_sequence('${t}', 'id'), GREATEST((SELECT MAX(id) FROM ${t}), 1))`);
        log(`${t.padEnd(17)} ${rows.length}`);
      }
      // Held times: SQLite kept one row per time step; PostgreSQL keeps one range per booking or block.
      const held = lite.prepare(`SELECT sl.barber_id, sl.date, sl.booking_id, sl.block_id, MIN(sl.minute) AS start_min, MAX(sl.minute) + s.step_min AS end_min, b.shop_id, s.tz
        FROM slots sl JOIN barbers b ON b.id = sl.barber_id JOIN shops s ON s.id = b.shop_id GROUP BY sl.barber_id, sl.date, sl.booking_id, sl.block_id`).all();
      for (const h of held) {
        await c.query(`INSERT INTO busy (shop_id, barber_id, date, start_min, end_min, during, booking_id, block_id)
          VALUES ($1, $2, $3, $4, $5, tstzrange(($3::date + make_interval(mins => $4)) AT TIME ZONE $6, ($3::date + make_interval(mins => $5)) AT TIME ZONE $6), $7, $8)`,
        [h.shop_id, h.barber_id, h.date, h.start_min, h.end_min, h.tz, h.booking_id, h.block_id]);
      }
      log(`${'busy (from slots)'.padEnd(17)} ${held.length}`);
      const problems = await compare(lite, c);
      if (problems.length) throw new Error('The copy does not match, so nothing was kept:\n' + problems.join('\n'));
      await c.query('COMMIT');
      log('Copied and checked: every row count and money total matches.');
    } catch (e) { await c.query('ROLLBACK').catch(() => {}); throw e; } finally { c.release(); }
    await runMigrations(pool);
    const c2 = await pool.connect();
    try {
      await c2.query("SELECT set_config('app.tenant', 'all', false)");
      const problems = await compare(lite, c2);
      if (problems.length) throw new Error('The later migrations changed the copied data:\n' + problems.join('\n'));
    } finally { c2.release(); }
    log('Later migrations applied, and everything still matches.');
  } finally { await pool.end(); lite.close(); cleanup(); }
}

// For the first start on PostgreSQL (IMPORT_SQLITE=/data/barber.db): copies the SQLite data if the database is
// still empty, and does nothing on later starts. A failed copy keeps nothing and stops the app from starting.
export async function pgIsEmpty(url) {
  const c = new pg.Client(url);
  await c.connect();
  try {
    if (!(await c.query("SELECT to_regclass('shops') AS t")).rows[0].t) return true;
    const [, shops] = await c.query("SELECT set_config('app.tenant', 'all', false); SELECT 1 FROM shops LIMIT 1");
    return shops.rowCount === 0;
  } finally { await c.end(); }
}

export async function importOnce(file, url) {
  if (!(await pgIsEmpty(url))) { console.log('IMPORT_SQLITE: PostgreSQL already has data, nothing to import. You can remove IMPORT_SQLITE.'); return; }
  console.log(`IMPORT_SQLITE: copying ${file} into PostgreSQL...`);
  await copy(file, url);
}

export async function check(file, url) {
  const { db: lite, cleanup } = snapshot(file);
  const c = new pg.Client(url);
  await c.connect();
  try { await c.query("SELECT set_config('app.tenant', 'all', false)"); return await compare(lite, c); } finally { await c.end(); lite.close(); cleanup(); }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [file, flag] = process.argv.slice(2);
  if (!file || !process.env.DATABASE_URL) { console.error('Usage: DATABASE_URL=postgres://... node scripts/sqlite-to-pg.js /path/to/barber.db [--check]'); process.exit(1); }
  try {
    if (flag === '--check') {
      const problems = await check(file, process.env.DATABASE_URL);
      console.log(problems.length ? problems.join('\n') : 'Match: every row count and money total is the same.');
      process.exit(problems.length ? 2 : 0);
    }
    await copy(file, process.env.DATABASE_URL);
  } catch (e) { console.error(e.message); process.exit(1); }
}
