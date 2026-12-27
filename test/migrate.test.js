// Moving the live shop from SQLite to PostgreSQL: nothing lost, money totals equal, held times still held,
// the SQLite file untouched, and the app runs on the copy.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import pg from 'pg';
import { openDb as openOldDb } from './fixtures/db-eb7328d.js';
import { openDb as openSqlite } from '../scripts/lib/sqlite-db.js';
import { copy, check } from '../scripts/sqlite-to-pg.js';
import { createApp } from '../src/app.js';
import { hashPassword } from '../src/security.js';
import { shopNow, addDays } from '../src/time.js';
import { testConfig, freshDb, stop, dropDbs } from './helpers.js';

after(dropDbs);
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'copy-'));
after(() => fs.rmSync(dir, { recursive: true, force: true }));
const sha = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
const quiet = { log: () => {} };
const PW = 'correct-horse-1';

test('the release now in production (one shop) copies across whole, and the app runs on the copy', async () => {
  const file = path.join(dir, 'prod.db');
  const old = openOldDb(file);
  old.prepare("UPDATE shop SET name = 'Iris Salon', notice = 'Closed Saturday' WHERE id = 1").run();
  const hash = await hashPassword(PW);
  const user = (role, email) => Number(old.prepare('INSERT INTO users (role, name, email, phone, password_hash) VALUES (?, ?, ?, ?, ?)').run(role, `${role} ${email}`, email, '9800000000', hash).lastInsertRowid);
  const cust = user('customer', 'cust@m.local'), owner = user('owner', 'owner@m.local');
  user('customer', 'other@m.local');
  const today = shopNow('Asia/Kathmandu').date, soon = addDays(today, 2);
  const booking = (ref, date, start, mins, price, status) => Number(old.prepare(`INSERT INTO bookings (ref, customer_id, barber_id, service_id, service, date, start_min, mins, price, points, status)
    VALUES (?, ?, 1, 1, 'Haircut', ?, ?, ?, ?, 40, ?)`).run(ref, cust, date, start, mins, price, status).lastInsertRowid);
  const done = booking('OLD001', addDays(today, -3), 600, 30, 500, 'completed');
  const ahead = booking('OLD002', soon, 660, 60, 700, 'booked');
  booking('OLD003', addDays(today, -1), 600, 30, 500, 'cancelled');
  const slot = old.prepare('INSERT INTO slots (barber_id, date, minute, booking_id, block_id) VALUES (?, ?, ?, ?, ?)');
  slot.run(1, addDays(today, -3), 600, done, null);
  slot.run(1, soon, 660, ahead, null); slot.run(1, soon, 690, ahead, null);
  const block = Number(old.prepare("INSERT INTO blocks (barber_id, date, start_min, mins, reason) VALUES (2, ?, 600, 60, 'Lunch')").run(soon).lastInsertRowid);
  slot.run(2, soon, 600, null, block); slot.run(2, soon, 630, null, block);
  old.prepare("INSERT INTO points (customer_id, delta, kind, label, booking_id) VALUES (?, 40, 'visit', 'Haircut', ?)").run(cust, done);
  old.prepare("INSERT INTO redemptions (code, customer_id, reward_id, reward, cost) VALUES ('ABCDE', ?, 1, 'Free beard trim', 150)").run(cust);
  old.prepare("INSERT INTO audit (user_id, action, detail) VALUES (?, 'login', '')").run(owner);
  old.prepare("INSERT INTO notifications (user_id, title, body) VALUES (?, 'Hi', 'There')").run(cust);
  old.close();
  const before = sha(file);

  const url = await freshDb();
  await copy(file, url, quiet);
  assert.equal(sha(file), before, 'the SQLite file is never written');
  assert.deepEqual(await check(file, url), [], 'counts, money totals and held times all match');

  const c = new pg.Client(url); await c.connect();
  await c.query("SELECT set_config('app.tenant', 'all', false)");
  const one = async (sql, ...a) => (await c.query(sql, a)).rows[0];
  const shop = await one('SELECT * FROM shops');
  assert.equal(shop.id, 1); assert.equal(shop.name, 'Pretty Hair Unisex Salon', 'renamed by 006'); assert.equal(shop.notice, 'Closed Saturday'); assert.equal(shop.slug, 'iris-salon');
  assert.deepEqual((await c.query('SELECT name FROM barbers WHERE active = 1 ORDER BY id')).rows.map((x) => x.name), ['Raju Khan', 'Binod Thakur']);
  assert.deepEqual((await c.query('SELECT name FROM products ORDER BY name')).rows.map((x) => x.name), ['Hair mask', 'Hair serum', 'Shampoo']);
  const b = await one("SELECT * FROM bookings WHERE ref = 'OLD001'");
  assert.equal(b.shop_id, 1); assert.equal(b.price, 50000, 'Rs 500 becomes 50000 paisa'); assert.equal(b.payment_status, 'unknown', 'no payments invented'); assert.equal(b.source, 'unknown');
  assert.equal((await one('SELECT COUNT(*)::int AS n FROM busy')).n, 3, 'two bookings and one block still hold their times');
  assert.deepEqual(await one('SELECT start_min, end_min FROM busy WHERE booking_id = $1', ahead), { start_min: 660, end_min: 720 });
  await c.end();

  // The app starts on the copy: old logins work, new rows get new ids, and held times stay held.
  const app = await createApp({ ...(await testConfig()), databaseUrl: url });
  try {
    await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${app.server.address().port}`;
    let cookie = '', csrf = '';
    const call = async (method, p, body) => {
      const r = await fetch(base + p, { method, headers: { 'Content-Type': 'application/json', Origin: base, Cookie: cookie, 'X-CSRF-Token': csrf }, body: body && JSON.stringify(body) });
      for (const x of r.headers.getSetCookie()) cookie = x.split(';')[0];
      return { status: r.status, data: await r.json().catch(() => ({})) };
    };
    assert.equal((await call('POST', '/api/auth/login', { email: 'cust@m.local', password: PW })).status, 200);
    csrf = (await call('GET', '/api/auth/me')).data.csrf;
    const summary = (await call('GET', '/api/my/summary')).data;
    assert.equal(summary.points.balance, 40);
    assert.equal(summary.bookings.length, 3);
    assert.equal((await call('POST', '/api/bookings', { barberId: 1, serviceId: 1, date: soon, start: 690 })).status, 409, 'a migrated booking still holds its time');
    assert.equal((await call('POST', '/api/bookings', { barberId: 2, serviceId: 1, date: soon, start: 630 })).status, 409, 'a migrated block still holds its time');
    const made = await call('POST', '/api/bookings', { barberId: 1, serviceId: 1, date: soon, start: 720 });
    assert.equal(made.status, 200);
    assert.ok(made.data.booking.id > 3, 'new ids continue after the copied ones');
  } finally { await stop(app); }

  await assert.rejects(copy(file, url, quiet), /already has data/, 'never copies over a database that has data');
});

test('a many-shop database keeps every shop apart, and a changed copy is caught', async () => {
  const file = path.join(dir, 'shops.db');
  const lite = openSqlite(file);
  lite.prepare("INSERT INTO shops (id, slug, name, open_min, close_min) VALUES (2, 'lakeside', 'Lakeside', 540, 1140)").run();
  lite.prepare("INSERT INTO barbers (id, name, shop_id) VALUES (10, 'Lake Barber', 2)").run();
  lite.prepare("INSERT INTO services (id, name, mins, price, points, shop_id) VALUES (10, 'Lake Cut', 30, 900, 10, 2)").run();
  const cust = Number(lite.prepare("INSERT INTO users (role, name, email, password_hash, shop_id) VALUES ('customer', 'C', 'c@m.local', 'x', 2)").run().lastInsertRowid);
  const bid = Number(lite.prepare(`INSERT INTO bookings (ref, customer_id, barber_id, service_id, service, date, start_min, mins, price, points, status, shop_id, paid_amount, payment_status, source)
    VALUES ('LAKE01', ?, 10, 10, 'Lake Cut', '2026-06-01', 600, 30, 900, 10, 'completed', 2, 900, 'paid', 'walk_in')`).run(cust).lastInsertRowid);
  lite.prepare("INSERT INTO payments (shop_id, booking_id, kind, amount, method) VALUES (2, ?, 'payment', 900, 'esewa')").run(bid);
  const card = Number(lite.prepare("INSERT INTO gift_cards (code, amount, balance, shop_id) VALUES ('AAAA-BBBB', 1000, 600, 2)").run().lastInsertRowid);
  lite.prepare("INSERT INTO gift_moves (card_id, kind, delta) VALUES (?, 'issue', 1000)").run(card);
  lite.prepare("INSERT INTO gift_moves (card_id, kind, delta) VALUES (?, 'use', -400)").run(card);
  lite.close();

  const url = await freshDb();
  await copy(file, url, quiet);
  assert.deepEqual(await check(file, url), []);
  const c = new pg.Client(url); await c.connect();
  await c.query("SELECT set_config('app.tenant', 'all', false)");
  const rows = async (sql) => (await c.query(sql)).rows;
  assert.deepEqual(await rows("SELECT shop_id, amount FROM payments"), [{ shop_id: 2, amount: 90000 }]);
  assert.deepEqual(await rows('SELECT DISTINCT shop_id FROM gift_moves'), [{ shop_id: 2 }], 'gift card moves belong to the card\'s shop');
  assert.deepEqual(await rows("SELECT shop_id FROM users WHERE email = 'c@m.local'"), [{ shop_id: 2 }]);

  // If the copy and the original ever disagree, the check says where.
  await c.query("UPDATE payments SET amount = 800 WHERE shop_id = 2");
  await c.end();
  const problems = await check(file, url);
  assert.equal(problems.length, 1);
  assert.match(problems[0], /payments totals differ/);
});
