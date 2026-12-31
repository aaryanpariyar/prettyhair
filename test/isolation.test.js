// Guarantees the database itself enforces, whatever the app code does:
// - a query pinned to one shop never sees, adds or changes another shop's rows (row-level security);
// - two overlapping bookings for the same barber can never both exist, even when requests race.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { createApp } from '../src/app.js';
import { SHOP_TABLES, APP_ROLE } from '../src/db.js';
import { hashPassword } from '../src/security.js';
import { shopNow, addDays } from '../src/time.js';
import { testConfig, stop, dropDbs } from './helpers.js';

let app, base, B;
const PW = 'correct-horse-1';
const q = (sql) => app.db.prepare(sql);

before(async () => {
  app = await createApp(await testConfig());
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${app.server.address().port}`;
  // Shop B with one row in every shop-owned table, so each table has something to leak.
  B = (await q("INSERT INTO shops (slug, name, open_min, close_min) VALUES ('b', 'B', 540, 1140)").run()).lastInsertRowid;
  const id = async (sql, ...a) => (await q(sql).run(...a)).lastInsertRowid;
  const cust = await id("INSERT INTO users (role, name, email, password_hash) VALUES ('customer', 'C', 'c@i.local', 'x')");
  const barber = await id('INSERT INTO barbers (name, shop_id) VALUES (?, ?)', 'Bee', B);
  const svc = await id('INSERT INTO services (name, mins, price, shop_id) VALUES (?, 30, 800, ?)', 'Cut', B);
  const reward = await id('INSERT INTO rewards (name, cost, shop_id) VALUES (?, 10, ?)', 'Free', B);
  const bk = await id(`INSERT INTO bookings (shop_id, ref, customer_id, barber_id, service_id, service, date, start_min, mins, price, points)
    VALUES (?, 'BEE001', ?, ?, ?, 'Cut', '2030-01-01', 600, 30, 800, 5)`, B, cust, barber, svc);
  const blk = await id("INSERT INTO blocks (shop_id, barber_id, date, start_min, mins) VALUES (?, ?, '2030-01-02', 600, 30)", B, barber);
  await q("INSERT INTO busy (shop_id, barber_id, date, start_min, end_min, during, block_id) VALUES (?, ?, '2030-01-02', 600, 630, '[2030-01-02 04:15Z, 2030-01-02 04:45Z)', ?)").run(B, barber, blk);
  const red = await id("INSERT INTO redemptions (shop_id, code, customer_id, reward_id, reward, cost) VALUES (?, 'RRRRR', ?, ?, 'Free', 10)", B, cust, reward);
  await q("INSERT INTO points (shop_id, customer_id, delta, kind, label, redemption_id) VALUES (?, ?, -10, 'redeem', 'Free', ?)").run(B, cust, red);
  await q("INSERT INTO promos (shop_id, name, kind, value) VALUES (?, 'Deal', 'percent', 10)").run(B);
  const card = await id("INSERT INTO gift_cards (shop_id, code, amount, balance) VALUES (?, 'GGGG-HHHH', 100, 100)", B);
  await q("INSERT INTO gift_moves (shop_id, card_id, kind, delta) VALUES (?, ?, 'issue', 100)").run(B, card);
  await q("INSERT INTO waitlist (shop_id, customer_id, service_id, date) VALUES (?, ?, ?, '2030-01-01')").run(B, cust, svc);
  await q("INSERT INTO events (shop_id, name) VALUES (?, 'shop_viewed')").run(B);
  await q("INSERT INTO qr_links (shop_id, label, code) VALUES (?, 'Door', 'door')").run(B);
  await q("INSERT INTO payments (shop_id, booking_id, kind, amount, method) VALUES (?, ?, 'payment', 800, 'cash')").run(B, bk);
  await q("INSERT INTO subscriptions (shop_id, plan_id) SELECT ?, id FROM plans WHERE code = 'starter'").run(B);
  const inv = await id(`INSERT INTO invoices (shop_id, number, kind, issued_on, due_on, subtotal_paisa, total_paisa)
    VALUES (?, 'BF-TEST-B', 'oneoff', '2030-01-01', '2030-01-08', 60000, 60000)`, B);
  await q("INSERT INTO invoice_lines (invoice_id, shop_id, description, qty, unit_paisa, amount_paisa) VALUES (?, ?, 'SMS', 1, 60000, 60000)").run(inv, B);
  await q("INSERT INTO platform_payments (shop_id, invoice_id, amount_paisa, method, paid_on) VALUES (?, ?, 60000, 'cash', '2030-01-02')").run(B, inv);
  const cat = await id("INSERT INTO service_categories (shop_id, name) VALUES (?, 'Hair')", B);
  await q('UPDATE services SET category_id = ? WHERE id = ?').run(cat, svc);
  await q('INSERT INTO service_staff (service_id, barber_id, shop_id) VALUES (?, ?, ?)').run(svc, barber, B);
  const prod = await id("INSERT INTO products (shop_id, name, price, stock) VALUES (?, 'Wax', 50000, 4)", B);
  await q("INSERT INTO product_photos (product_id, shop_id, jpeg) VALUES (?, ?, '\\xffd8ff')").run(prod, B);
  await q("INSERT INTO site_photos (shop_id, slot, jpeg) VALUES (?, 'hero', '\\xffd8ff')").run(B);
  await q("INSERT INTO customers (shop_id, user_id, name) VALUES (?, ?, 'C')").run(B, cust);
  const sale = await id('INSERT INTO sales (shop_id, booking_id, customer_id, subtotal, total) VALUES (?, ?, ?, 50000, 50000)', B, bk, cust);
  await q("INSERT INTO sale_items (sale_id, shop_id, kind, product_id, name, qty, unit, amount) VALUES (?, ?, 'product', ?, 'Wax', 1, 50000, 50000)").run(sale, B, prod);
  await q("INSERT INTO stock_moves (shop_id, product_id, delta, reason, sale_id) VALUES (?, ?, -1, 'sale', ?)").run(B, prod, sale);
  const rec = await id("INSERT INTO recurring_expenses (shop_id, category, amount, day, starts) VALUES (?, 'rent', 2000000, 1, '2030-01-01')", B);
  await q("INSERT INTO expenses (shop_id, day, category, amount, recurring_id) VALUES (?, '2030-01-01', 'rent', 2000000, ?)").run(B, rec);
  await q("INSERT INTO commission_rules (shop_id, kind, value) VALUES (?, 'percent', 4000)").run(B);
  await q("INSERT INTO cash_closings (shop_id, day, expected, counted, difference) VALUES (?, '2030-01-01', 1000, 900, -100)").run(B);
  await q("INSERT INTO goals (shop_id, metric, period, starts, ends, target) VALUES (?, 'revenue', 'month', '2030-01-01', '2030-01-31', 100000)").run(B);
  await q("INSERT INTO sms_templates (shop_id, kind, lang, body) VALUES (?, 'confirm', 'en', 'Booked {date}')").run(B);
  await q("INSERT INTO sms_log (shop_id, phone, kind, body, status) VALUES (?, '9800000000', 'confirm', 'Booked', 'test')").run(B);
});
after(async () => { await stop(app); await dropDbs(); });

test('pinned to shop 1, no shop-owned table shows, adds or changes a row of shop B', async () => {
  for (const t of SHOP_TABLES) {
    assert.ok((await q(`SELECT COUNT(*) AS n FROM ${t} WHERE shop_id = ?`).get(B)).n > 0, `${t} has a shop B row to protect`);
    await app.db.scope(1, async () => {
      // No WHERE clause at all: the database still hides shop B.
      assert.equal((await q(`SELECT COUNT(*) AS n FROM ${t} WHERE shop_id <> 1`).get()).n, 0, `${t}: shop B rows are invisible`);
      assert.equal((await q(`UPDATE ${t} SET shop_id = shop_id WHERE shop_id = ?`).run(B)).changes, 0, `${t}: shop B rows cannot be changed`);
      assert.equal((await q(`DELETE FROM ${t} WHERE shop_id = ?`).run(B)).changes, 0, `${t}: shop B rows cannot be deleted`);
    });
  }
  await app.db.scope(1, async () => {
    await assert.rejects(q("INSERT INTO promos (shop_id, name, kind, value) VALUES (?, 'Sneaky', 'percent', 5)").run(B), /row-level security/, 'cannot add rows to shop B');
    await assert.rejects(q("UPDATE services SET shop_id = ? WHERE shop_id = 1").run(B), /row-level security/, 'cannot move rows into shop B');
  });
  // Shop B's rows survived all of that.
  for (const t of SHOP_TABLES) assert.ok((await q(`SELECT COUNT(*) AS n FROM ${t} WHERE shop_id = ?`).get(B)).n > 0, t);
});

test('a connection that does not say which shop it acts for sees nothing', async () => {
  const c = new pg.Client(app.config.databaseUrl);
  await c.connect();
  try {
    if ((await c.query('SELECT rolsuper FROM pg_roles WHERE rolname = current_user')).rows[0].rolsuper) await c.query(`SET ROLE ${APP_ROLE}`);
    for (const t of SHOP_TABLES) assert.equal(Number((await c.query(`SELECT COUNT(*) AS n FROM ${t}`)).rows[0].n), 0, t);
  } finally { await c.end(); }
});

test('the app runs as a role that row-level security applies to', async () => {
  const me = await q('SELECT current_user AS u, (SELECT rolsuper OR rolbypassrls FROM pg_roles WHERE rolname = current_user) AS bypass').get();
  assert.equal(me.bypass, false, `${me.u} must not bypass row-level security`);
});

test('two customers racing for one time: exactly one gets it, the rest are told it is gone', async () => {
  const day = addDays(shopNow('Asia/Kathmandu').date, 2);
  const customers = [];
  for (let i = 0; i < 8; i++) {
    let cookie = '';
    const call = async (method, p, body, csrf) => {
      const r = await fetch(base + p, { method, headers: { 'Content-Type': 'application/json', Origin: base, Cookie: cookie, ...(csrf ? { 'X-CSRF-Token': csrf } : {}) }, body: body && JSON.stringify(body) });
      for (const x of r.headers.getSetCookie()) cookie = x.split(';')[0];
      return { status: r.status, data: await r.json().catch(() => ({})) };
    };
    await call('POST', '/api/auth/register', { name: `Racer ${i}`, email: `race${i}@i.local`, phone: '9811111111', password: 'secret-pass-99' });
    const csrf = (await call('GET', '/api/auth/me')).data.csrf;
    customers.push((p, body) => call('POST', p, body, csrf));
  }
  // Same start, and also overlapping starts: a 60-minute service at 10:00 against 30-minute ones at 10:00 and 10:30.
  const tries = customers.map((book, i) => book('/api/bookings', { barberId: 1, serviceId: i % 2 ? 1 : 3, date: day, start: i % 3 === 2 ? 630 : 600 }));
  const results = await Promise.all(tries);
  const won = results.filter((r) => r.status === 200), lost = results.filter((r) => r.status === 409);
  assert.equal(won.length + lost.length, results.length, `only 200 or 409: ${results.map((r) => r.status)}`);
  assert.ok(won.length >= 1 && won.length <= 2, 'at most the two non-overlapping 30-minute slots can be won');
  for (const r of lost) assert.match(r.data.error, /just booked|no longer|already/i);
  const held = await q(`SELECT start_min, end_min FROM busy WHERE barber_id = 1 AND date = ? ORDER BY start_min`).all(day);
  for (let i = 1; i < held.length; i++) assert.ok(held[i].start_min >= held[i - 1].end_min, 'held times never overlap');
  const booked = await q("SELECT COUNT(*) AS n FROM bookings WHERE barber_id = 1 AND date = ? AND status = 'booked'").get(day);
  assert.equal(booked.n, won.length, 'every winner, and only winners, has a booking');
});

test('the database refuses overlapping times even when app checks are skipped', async () => {
  const block = async () => (await q("INSERT INTO blocks (shop_id, barber_id, date, start_min, mins) VALUES (1, 2, '2031-01-01', 0, 30)").run()).lastInsertRowid;
  const hold = async (start, end) => q(`INSERT INTO busy (shop_id, barber_id, date, start_min, end_min, during, block_id)
    VALUES (1, 2, '2031-01-01', ?, ?, tstzrange(('2031-01-01'::date + make_interval(mins => ?)) AT TIME ZONE 'Asia/Kathmandu', ('2031-01-01'::date + make_interval(mins => ?)) AT TIME ZONE 'Asia/Kathmandu'), ?)`)
    .run(start, end, start, end, await block());
  await hold(600, 660);
  await assert.rejects(hold(630, 690), (e) => e.code === '23P01', 'an overlap is refused');
  await hold(660, 690); // touching end to start is fine
});
