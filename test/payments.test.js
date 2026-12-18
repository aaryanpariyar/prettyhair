// Revenue data: prices frozen at booking time, payments and refunds, duplicate submissions, time zones, old data.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';
import { openDb as openOldDb } from './fixtures/db-eb7328d.js';
import { hashPassword } from '../src/security.js';
import { shopNow, addDays } from '../src/time.js';

const PW = 'correct-horse-1';
let app, base, custId;

before(async () => {
  app = createApp({ port: 0, host: '127.0.0.1', dbFile: ':memory:', publicDir: path.resolve('public'), secure: false, trustProxy: false, origin: '', production: false, rateFactor: 100 });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${app.server.address().port}`;
  const add = async (role, email) => Number(app.db.prepare('INSERT INTO users (role, name, email, phone, password_hash) VALUES (?, ?, ?, ?, ?)')
    .run(role, role + ' user', email, '9800000000', await hashPassword(PW)).lastInsertRowid);
  await add('admin', 'admin@p.local');
  await add('owner', 'owner@p.local');
  app.db.prepare('UPDATE barbers SET user_id = ? WHERE id = 1').run(await add('barber', 'barber1@p.local'));
  custId = await add('customer', 'cust@p.local');
});
after(() => { app.server.close(); app.server.closeAllConnections?.(); });

function client() {
  let cookie = '', csrf = '';
  const call = async (method, url, body) => {
    const h = { 'Content-Type': 'application/json', Origin: base };
    if (cookie) h.Cookie = cookie;
    if (csrf && method !== 'GET') h['X-CSRF-Token'] = csrf;
    const r = await fetch(base + url, { method, headers: h, body: body ? JSON.stringify(body) : undefined });
    for (const c of r.headers.getSetCookie?.() || []) { const kv = c.split(';')[0]; cookie = kv.endsWith('=') ? '' : kv; }
    let data = {}; try { data = await r.json(); } catch { /* none */ }
    return { status: r.status, data };
  };
  return { call, async login(email, scope = 'auth') { await call('POST', `/api/${scope}/login`, { email, password: PW }); csrf = (await call('GET', `/api/${scope}/me`)).data.csrf; } };
}
const today = () => shopNow('Asia/Kathmandu').date;
const row = (sql, ...a) => app.db.prepare(sql).get(...a);
let n = 0;
// A visit yesterday on barber 1's chair, as the app would have stored it.
const visit = (price = 500, extra = {}) => Number(app.db.prepare(`INSERT INTO bookings (ref, customer_id, barber_id, service_id, service, date, start_min, mins, price, points, list_price, source, payment_status)
  VALUES (?, ?, ?, 1, 'Haircut', ?, 600, 30, ?, 40, ?, ?, ?)`).run(`PAY${String(++n).padStart(3, '0')}`, custId, extra.barber ?? 1, extra.date ?? addDays(today(), -1), price, price,
  extra.source ?? 'online', extra.status ?? 'unpaid').lastInsertRowid);
const report = async (c, month = today().slice(0, 7)) => (await c.call('GET', `/api/owner/report?month=${month}`)).data;

test('the price is frozen when booking: changing the menu later does not touch old bookings', async () => {
  const owner = client(); await owner.login('owner@p.local');
  const cust = client(); await cust.login('cust@p.local');
  const svc = row('SELECT * FROM services WHERE id = 2');
  const r = await cust.call('POST', '/api/bookings', { barberId: 2, serviceId: 2, date: addDays(today(), 2), start: 600 });
  assert.equal(r.status, 200);
  const b = row('SELECT * FROM bookings WHERE id = ?', r.data.booking.id);
  assert.equal(b.price, svc.price); assert.equal(b.list_price, svc.price);
  assert.equal(b.source, 'online'); assert.equal(b.payment_status, 'unpaid');
  assert.match(b.created_at, /Z$/, 'stored in UTC');
  assert.equal((await owner.call('PATCH', '/api/owner/services/2', { price: svc.price + 250 })).status, 200);
  assert.equal(row('SELECT price FROM bookings WHERE id = ?', b.id).price, svc.price);
  assert.equal(row('SELECT list_price FROM bookings WHERE id = ?', b.id).list_price, svc.price);
  // It is expected money, not revenue.
  const t = (await report(owner)).totals;
  assert.ok(t.booked >= svc.price);
  assert.equal((await owner.call('GET', '/api/owner/overview')).data.expected, t.booked);
});

test('only money paid minus refunds is revenue; status follows the money', async () => {
  const owner = client(); await owner.login('owner@p.local');
  const start = (await report(owner)).totals;
  const id = visit(500);
  const pay = (body) => owner.call('POST', `/api/bookings/${id}/payments`, body);
  assert.equal((await owner.call('POST', `/api/bookings/${id}/status`, { status: 'completed' })).status, 200);
  assert.ok(row('SELECT completed_at FROM bookings WHERE id = ?', id).completed_at);
  let t = (await report(owner)).totals;
  assert.equal(t.revenue, start.revenue, 'finishing a visit is not money in');
  // Partly paid in cash, then the rest by eSewa.
  let r = await pay({ amount: 200, method: 'cash' });
  assert.equal(r.data.booking.payment.status, 'partially_paid'); assert.equal(r.data.booking.payment.due, 300);
  assert.equal((await pay({ amount: 301, method: 'esewa' })).status, 409, 'cannot take more than is owed');
  r = await pay({ amount: 300, method: 'esewa' });
  assert.equal(r.data.booking.payment.status, 'paid'); assert.equal(r.data.booking.payment.method, 'mixed'); assert.equal(r.data.booking.payment.due, 0);
  assert.ok(row('SELECT paid_at FROM bookings WHERE id = ?', id).paid_at.endsWith('Z'));
  assert.equal((await pay({ amount: 1, method: 'cash' })).status, 409, 'already paid in full');
  // A partial refund, then the rest.
  r = await pay({ kind: 'refund', amount: 100, method: 'cash', note: 'Uneven fade' });
  assert.equal(r.data.booking.payment.status, 'partially_refunded');
  t = (await report(owner)).totals;
  assert.equal(t.revenue - start.revenue, 400);
  assert.equal(t.gross - start.gross, 500); assert.equal(t.refunds - start.refunds, 100);
  assert.equal((await pay({ kind: 'refund', amount: 401, method: 'cash' })).status, 409, 'cannot refund more than was paid');
  r = await pay({ kind: 'refund', amount: 400, method: 'esewa' });
  assert.equal(r.data.booking.payment.status, 'refunded');
  assert.equal((await report(owner)).totals.revenue, start.revenue);
  assert.equal(r.data.payments.length, 4);
  // Bad input.
  for (const bad of [{ amount: 10.5, method: 'cash' }, { amount: 0, method: 'cash' }, { amount: 'lots', method: 'cash' }, { amount: 10, method: 'bitcoin' }])
    assert.equal((await pay(bad)).status, 400, JSON.stringify(bad));
  // Breakdown by method nets refunds against the way they were paid.
  const methods = Object.fromEntries((await report(owner)).methods.map((m) => [m.method, m.revenue]));
  assert.equal(methods.cash, 100); assert.equal(methods.esewa, -100);
});

test('a double tap or a retry records a payment once', async () => {
  const owner = client(); await owner.login('owner@p.local');
  const id = visit(600), other = visit(600);
  const body = { amount: 600, method: 'cash', requestId: 'tap-123' };
  const [a, b] = await Promise.all([owner.call('POST', `/api/bookings/${id}/payments`, body), owner.call('POST', `/api/bookings/${id}/payments`, body)]);
  assert.deepEqual([a.status, b.status], [200, 200]);
  assert.equal([a, b].filter((x) => x.data.duplicate).length, 1);
  assert.equal(row('SELECT COUNT(*) AS n FROM payments WHERE booking_id = ?', id).n, 1);
  assert.equal(row('SELECT paid_amount FROM bookings WHERE id = ?', id).paid_amount, 600);
  assert.equal((await owner.call('POST', `/api/bookings/${other}/payments`, body)).status, 409, 'an id cannot be reused for another booking');
});

test('barbers take payment for their own chair only, and cannot refund', async () => {
  const barber = client(); await barber.login('barber1@p.local');
  const mine = visit(300), theirs = visit(300, { barber: 2 });
  assert.equal((await barber.call('POST', `/api/bookings/${mine}/payments`, { amount: 300, method: 'khalti' })).status, 200);
  assert.equal((await barber.call('POST', `/api/bookings/${mine}/payments`, { kind: 'refund', amount: 300, method: 'cash' })).status, 403);
  assert.equal((await barber.call('POST', `/api/bookings/${theirs}/payments`, { amount: 300, method: 'cash' })).status, 403);
  const customer = client(); await customer.login('cust@p.local');
  assert.equal((await customer.call('POST', `/api/bookings/${mine}/payments`, { kind: 'refund', amount: 300, method: 'cash' })).status, 403);
  const admin = client(); await admin.login('admin@p.local', 'admin');
  assert.equal((await admin.call('POST', `/api/admin/bookings/${mine}/payments`, { kind: 'refund', amount: 50, method: 'cash' })).status, 200);
  assert.equal((await admin.call('GET', `/api/admin/bookings/${mine}/payments`)).data.payments.length, 2);
});

test('cancelled bookings owe nothing; cancelling is timed', async () => {
  const owner = client(); await owner.login('owner@p.local');
  const id = visit(500, { date: addDays(today(), 1) });
  app.db.prepare('INSERT INTO slots (barber_id, date, minute, booking_id) VALUES (1, ?, 600, ?)').run(addDays(today(), 1), id);
  assert.equal((await owner.call('POST', `/api/bookings/${id}/cancel`)).status, 200);
  assert.match(row('SELECT cancelled_at FROM bookings WHERE id = ?', id).cancelled_at, /Z$/);
  assert.equal((await owner.call('POST', `/api/bookings/${id}/payments`, { amount: 100, method: 'cash' })).status, 409);
});

test('paying by gift card takes it off the card, all or nothing', async () => {
  const owner = client(); await owner.login('owner@p.local');
  const card = (await owner.call('POST', '/api/owner/giftcards', { amount: 300 })).data.card;
  const id = visit(500);
  const pay = (body) => owner.call('POST', `/api/bookings/${id}/payments`, body);
  assert.equal((await pay({ amount: 400, method: 'gift_card', giftCode: card.code })).status, 409, 'card has only 300');
  assert.equal(row('SELECT COUNT(*) AS n FROM payments WHERE booking_id = ?', id).n, 0, 'nothing recorded when the card fails');
  assert.equal((await pay({ amount: 300, method: 'gift_card', giftCode: card.code })).status, 200);
  assert.equal(row('SELECT balance FROM gift_cards WHERE id = ?', card.id).balance, 0);
  assert.equal(row("SELECT booking_id FROM gift_moves WHERE card_id = ? AND kind = 'use'", card.id).booking_id, id);
  assert.equal((await pay({ amount: 200, method: 'cash' })).data.booking.payment.status, 'paid');
  assert.equal((await pay({ kind: 'refund', amount: 100, method: 'gift_card' })).status, 400);
});

test('money is counted on the shop\'s calendar: 23:55 and 00:05 Kathmandu time fall in different months', async () => {
  const owner = client(); await owner.login('owner@p.local');
  const id = visit(1000, { date: '2026-01-31' });
  const ins = app.db.prepare("INSERT INTO payments (shop_id, booking_id, kind, amount, method, created_at) VALUES (1, ?, 'payment', ?, 'cash', ?)");
  ins.run(id, 300, '2026-01-31T18:10:00.000Z'); // 23:55 on 31 Jan in Kathmandu (UTC+5:45)
  ins.run(id, 700, '2026-01-31T18:20:00.000Z'); // 00:05 on 1 Feb in Kathmandu
  const jan = await report(owner, '2026-01'), feb = await report(owner, '2026-02');
  assert.equal(jan.totals.revenue, 300); assert.equal(feb.totals.revenue, 700);
  assert.equal(jan.days.at(-1).revenue, 300); assert.equal(feb.days[0].revenue, 700);
  assert.equal(jan.tz, 'Asia/Kathmandu');
});

test('finished visits with no payment recorded are shown apart, never as revenue', async () => {
  const owner = client(); await owner.login('owner@p.local');
  const start = (await report(owner, '2026-03')).totals;
  // Two visits from before payments were tracked: their payment is unknown.
  const a = visit(450, { date: '2026-03-10', source: 'unknown', status: 'unknown' });
  const b = visit(550, { date: '2026-03-11', source: 'unknown', status: 'unknown' });
  app.db.prepare("UPDATE bookings SET status = 'completed' WHERE id IN (?, ?)").run(a, b);
  let t = (await report(owner, '2026-03')).totals;
  assert.equal(t.revenue, start.revenue);
  assert.equal(t.unrecorded - start.unrecorded, 1000); assert.equal(t.unrecordedVisits - start.unrecordedVisits, 2);
  assert.equal(row('SELECT payment_status FROM bookings WHERE id = ?', a).payment_status, 'unknown');
  // Recording what really happened afterwards is allowed and clears it.
  assert.equal((await owner.call('POST', `/api/bookings/${a}/payments`, { amount: 450, method: 'cash' })).data.booking.payment.status, 'paid');
  t = (await report(owner, '2026-03')).totals;
  assert.equal(t.unrecordedVisits - start.unrecordedVisits, 1);
});

test('upgrading keeps old bookings and marks their payment and source unknown', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pay-')), file = path.join(dir, 'old.db');
  try {
    const old = openOldDb(file);
    const uid = Number(old.prepare("INSERT INTO users (role, name, email, password_hash) VALUES ('customer', 'Old', 'old@p.local', 'x')").run().lastInsertRowid);
    old.prepare(`INSERT INTO bookings (ref, customer_id, barber_id, service_id, service, date, start_min, mins, price, points, status)
      VALUES ('OLD1', ?, 1, 1, 'Haircut', '2026-01-05', 600, 30, 500, 40, 'completed')`).run(uid);
    old.close();
    const db = openDb(file);
    const b = db.prepare("SELECT * FROM bookings WHERE ref = 'OLD1'").get();
    assert.equal(b.payment_status, 'unknown'); assert.equal(b.source, 'unknown');
    assert.equal(b.paid_amount, 0); assert.equal(b.completed_at, null); assert.equal(b.paid_at, null);
    assert.equal(b.price, 500);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM payments').get().n, 0, 'no payments invented');
    assert.ok(db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'payments_shop_time'").get());
    db.close();
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
