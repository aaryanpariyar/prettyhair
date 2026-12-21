// Revenue dashboard: periods and comparison, rates, breakdowns, time zones, CSV export, who may see what, platform billing.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createApp } from '../src/app.js';
import { testConfig, stop, dropDbs } from './helpers.js';
import { hashPassword } from '../src/security.js';

const PW = 'correct-horse-1';
let app, base, B;

before(async () => {
  app = await createApp(await testConfig());
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${app.server.address().port}`;
  for (const [role, email] of [['admin', 'admin@a.local'], ['owner', 'owner@a.local'], ['barber', 'barber@a.local'], ['customer', 'cust@a.local']]) await user(role, email);
  await app.db.prepare('UPDATE barbers SET user_id = (SELECT id FROM users WHERE email = ?) WHERE id = 1').run('barber@a.local');
  await seed();
});
after(async () => { await stop(app); await dropDbs(); });

async function user(role, email, name = role + ' user') {
  return Number((await app.db.prepare('INSERT INTO users (role, name, email, phone, password_hash) VALUES (?, ?, ?, ?, ?)').run(role, name, email, '9800000000', await hashPassword(PW))).lastInsertRowid);
}
function client() {
  let cookie = '', csrf = '';
  const call = async (method, url, body, headers = {}) => {
    const h = { 'Content-Type': 'application/json', Origin: base, ...headers };
    if (cookie) h.Cookie = cookie;
    if (csrf && method !== 'GET') h['X-CSRF-Token'] = csrf;
    const r = await fetch(base + url, { method, headers: h, body: body ? JSON.stringify(body) : undefined });
    for (const c of r.headers.getSetCookie?.() || []) { const kv = c.split(';')[0]; cookie = kv.endsWith('=') ? '' : kv; }
    const text = await r.text();
    let data = {}; try { data = JSON.parse(text); } catch { /* csv */ }
    return { status: r.status, data, text, type: r.headers.get('content-type'), disposition: r.headers.get('content-disposition') };
  };
  return { call, async login(email, scope = 'auth') { await call('POST', `/api/${scope}/login`, { email, password: PW }); csrf = (await call('GET', `/api/${scope}/me`)).data.csrf; } };
}

// A known week, 1–7 May 2026, and the week before it, at shop 1 (Asia/Kathmandu, UTC+5:45).
let n = 0;
async function seed() {
  const ins = async (cust, barber, service, date, price, status, source) => Number((await app.db.prepare(`INSERT INTO bookings
    (shop_id, ref, customer_id, barber_id, service_id, service, date, start_min, mins, price, points, list_price, status, source, payment_status)
    VALUES (1, ?, ?, ?, 1, ?, ?, ?, 30, ?, 0, ?, ?, ?, 'unpaid')`).run(`AN${++n}`, cust, barber, service, date, 600 + n * 30, price, price, status, source)).lastInsertRowid);
  const pay = async (bid, kind, amount, method, at, note = '') => await app.db.prepare(`INSERT INTO payments (shop_id, booking_id, kind, amount, method, note, created_at)
    VALUES ((SELECT shop_id FROM bookings WHERE id = ?), ?, ?, ?, ?, ?, ?)`).run(bid, bid, kind, amount, method, note, at)
    && await app.db.prepare(`UPDATE bookings SET ${kind === 'payment' ? 'paid_amount' : 'refunded_amount'} = ${kind === 'payment' ? 'paid_amount' : 'refunded_amount'} + ?,
      payment_status = 'paid' WHERE id = ?`).run(amount, bid);
  const id = async (email) => (await app.db.prepare('SELECT id FROM users WHERE email = ?').get(email)).id;
  const x = await id('cust@a.local');
  const y = Number((await app.db.prepare("INSERT INTO users (role, name, email, password_hash) VALUES ('customer', 'Yam', 'y@a.local', 'x')").run()).lastInsertRowid);
  const z = Number((await app.db.prepare("INSERT INTO users (role, name, email, password_hash) VALUES ('customer', 'Zed', 'z@a.local', 'x')").run()).lastInsertRowid);
  await ins(x, 1, 'Haircut', '2026-04-10', 500, 'completed', 'online'); // X has been before
  const w = await ins(x, 1, 'Haircut', '2026-04-30', 120, 'completed', 'online');
  await pay(w, 'payment', 50, 'cash', '2026-04-30T18:10:00.000Z'); // 23:55 on 30 April, shop time
  await pay(w, 'payment', 70, 'cash', '2026-04-30T18:20:00.000Z'); // 00:05 on 1 May, shop time
  const a = await ins(x, 1, 'Haircut', '2026-05-02', 500, 'completed', 'online');
  await pay(a, 'payment', 500, 'cash', '2026-05-02T06:00:00.000Z', '=HYPERLINK("http://evil.example")');
  const b = await ins(y, 2, 'Beard', '2026-05-03', 300, 'completed', 'walk_in');
  await pay(b, 'payment', 300, 'esewa', '2026-05-03T06:00:00.000Z');
  await pay(b, 'refund', 100, 'cash', '2026-05-03T07:00:00.000Z', 'Uneven, "sorry"');
  await ins(y, 2, 'Beard', '2026-05-04', 300, 'cancelled', 'online');
  await ins(z, 1, 'Haircut', '2026-05-05', 400, 'noshow', 'phone');
  await ins(z, 1, 'Haircut', '2026-05-06', 400, 'completed', 'phone'); // no payment recorded
}
const WEEK = '/analytics?range=custom&from=2026-05-01&to=2026-05-07';

test('a custom week: revenue, refunds, rates and the week before', async () => {
  const owner = client(); await owner.login('owner@a.local');
  const r = await owner.call('GET', '/api/owner' + WEEK);
  assert.equal(r.status, 200);
  const { now, before: prev, period } = r.data;
  assert.deepEqual([period.from, period.to, period.prevFrom, period.prevTo, period.days], ['2026-05-01', '2026-05-07', '2026-04-24', '2026-04-30', 7]);
  assert.equal(now.revenue, 770, '70 + 500 + 300 − 100');
  assert.equal(now.gross, 870); assert.equal(now.refunds, 100);
  assert.equal(now.paidBookings, 3); assert.equal(now.avg, 257);
  assert.equal(now.bookings, 5); assert.equal(now.completed, 3);
  assert.equal(now.cancelRate, 20); assert.equal(now.noshowRate, 25);
  assert.equal(now.customers, 3); assert.equal(now.returning, 1); assert.equal(now.repeatRate, 33.3);
  assert.equal(prev.revenue, 50, 'the 23:55 payment stays in April');
  assert.equal(r.data.days[0].revenue, 70, 'the 00:05 payment lands on 1 May');
  assert.deepEqual(r.data.unrecorded, { visits: 1, due: 400 });
  assert.equal(r.data.expected, 0, 'nothing upcoming in a past week');
  const by = (list) => Object.fromEntries(list.map((x) => [x.name ?? x.key, x.revenue]));
  assert.deepEqual(by(r.data.methods), { cash: 470, esewa: 300 });
  assert.deepEqual(by(r.data.sources), { online: 570, walk_in: 200, phone: 0 });
  assert.equal(r.data.sources.find((s) => s.key === 'phone').completed, 1);
  assert.deepEqual(by(r.data.services), { Haircut: 570, Beard: 200 });
  assert.equal(r.data.barbers.length, 2);
  assert.equal(r.data.weekdays.reduce((t, d) => t + d.n, 0), 4, 'cancelled bookings are not busy time');
  assert.ok(r.data.hours.every((h) => h.hour >= 0 && h.hour < 24));
});

test('preset periods and bad dates', async () => {
  const owner = client(); await owner.login('owner@a.local');
  for (const range of ['today', '7d', '30d', 'month']) {
    const p = (await owner.call('GET', `/api/owner/analytics?range=${range}`)).data.period;
    assert.equal(p.days, { today: 1, '7d': 7, '30d': 30 }[range] ?? p.days, range);
    assert.ok(p.prevTo < p.from && p.prevFrom <= p.prevTo, range);
    if (range === 'month') { assert.ok(p.from.endsWith('-01')); assert.ok(p.prevFrom.endsWith('-01')); assert.equal(p.prevFrom.slice(0, 7) < p.from.slice(0, 7), true); }
  }
  for (const bad of ['range=forever', 'range=custom&from=2026-05-07&to=2026-05-01', 'range=custom&from=2024-01-01&to=2026-01-01', 'range=custom&from=May&to=June'])
    assert.equal((await owner.call('GET', `/api/owner/analytics?${bad}`)).status, 400, bad);
});

test('CSV export: payments and bookings, safe to open in a spreadsheet', async () => {
  const owner = client(); await owner.login('owner@a.local');
  const r = await owner.call('GET', `/api/owner/analytics/export?range=custom&from=2026-05-01&to=2026-05-07&type=payments`);
  assert.equal(r.status, 200);
  assert.match(r.type, /^text\/csv/); assert.match(r.disposition, /attachment; filename=".+-payments-2026-05-01-to-2026-05-07\.csv"/);
  const lines = r.text.replace(/^\ufeff/, '').trim().split('\r\n');
  assert.equal(lines.length, 5, 'header + 3 payments + 1 refund');
  assert.match(lines[0], /^Date,Time,Type,Amount/);
  assert.ok(lines.some((l) => l.startsWith('2026-05-01,00:05,payment,70,cash')));
  assert.ok(lines.some((l) => l.includes('refund,-100,cash') && l.includes('"Uneven, ""sorry"""')));
  assert.ok(lines.some((l) => l.includes(`"'=HYPERLINK(""http://evil.example"")"`)), 'formulas are defused');
  assert.ok(!/@a\.local|9800000000/.test(r.text), 'no emails or phone numbers');
  const bk = await owner.call('GET', `/api/owner/analytics/export?range=custom&from=2026-05-01&to=2026-05-07&type=bookings`);
  assert.equal(bk.text.trim().split('\r\n').length, 6, 'header + 5 bookings');
  assert.ok(await app.db.prepare("SELECT 1 FROM audit WHERE action = 'analytics.export'").get(), 'exports are audited');
});

test('only owners and admin see money; each owner only their own shop', async () => {
  const admin = client(); await admin.login('admin@a.local', 'admin');
  B = (await admin.call('POST', '/api/admin/shops', { name: 'Other Shop' })).data.id;
  await admin.call('POST', '/api/admin/users', { role: 'owner', name: 'Owner B', email: 'owner-b@a.local', password: PW, shopId: B });
  const bb = (await admin.call('POST', '/api/admin/users', { role: 'barber', name: 'Barber B', email: 'barber-b@a.local', password: PW, shopId: B })).data.id;
  const barberB = (await app.db.prepare('SELECT id FROM barbers WHERE user_id = ?').get(bb)).id;
  const cust = (await app.db.prepare("SELECT id FROM users WHERE email = 'cust@a.local'").get()).id;
  const bid = Number((await app.db.prepare(`INSERT INTO bookings (shop_id, ref, customer_id, barber_id, service_id, service, date, start_min, mins, price, points, status)
    VALUES (?, 'ANB1', ?, ?, 1, 'Fade', '2026-05-03', 600, 30, 9000, 0, 'completed')`).run(B, cust, barberB)).lastInsertRowid);
  await app.db.prepare("INSERT INTO payments (shop_id, booking_id, kind, amount, method, created_at) VALUES (?, ?, 'payment', 9000, 'card', '2026-05-03T06:00:00.000Z')").run(B, bid);

  const ownerA = client(); await ownerA.login('owner@a.local');
  for (const h of [{}, { 'X-Shop': String(B) }]) {
    const r = await ownerA.call('GET', '/api/owner' + WEEK, null, h);
    assert.equal(r.data.shop.id, 1); assert.equal(r.data.now.revenue, 770);
  }
  assert.ok(!(await ownerA.call('GET', `/api/owner/analytics/export?range=custom&from=2026-05-01&to=2026-05-07&shop=${B}`, null, { 'X-Shop': String(B) })).text.includes('Fade'));
  const ownerB = client(); await ownerB.login('owner-b@a.local');
  assert.equal((await ownerB.call('GET', '/api/owner' + WEEK)).data.now.revenue, 9000);
  const barber = client(); await barber.login('barber@a.local');
  assert.equal((await barber.call('GET', '/api/owner' + WEEK)).status, 403);
  assert.equal((await barber.call('GET', '/api/owner/analytics/export?range=7d')).status, 403);
  const customer = client(); await customer.login('cust@a.local');
  assert.equal((await customer.call('GET', '/api/owner' + WEEK)).status, 403);
  for (const u of ['/api/admin/analytics/shops?range=7d', '/api/admin/billing', '/api/admin' + WEEK]) assert.equal((await ownerA.call('GET', u)).status, 401, u);

  // Admin: any one shop, or all side by side.
  assert.equal((await admin.call('GET', '/api/admin' + WEEK, null, { 'X-Shop': String(B) })).data.now.revenue, 9000);
  const all = (await admin.call('GET', '/api/admin/analytics/shops?range=custom&from=2026-05-01&to=2026-05-07')).data.shops;
  assert.deepEqual(all.map((s) => [s.id, s.revenue]), [[1, 770], [B, 9000]]);
  assert.equal(all[0].before, 50);
});

test('what shops pay for the app is kept apart from what shops earn', async () => {
  const admin = client(); await admin.login('admin@a.local', 'admin');
  const before = (await admin.call('GET', '/api/admin' + WEEK)).data.now.revenue;
  assert.equal((await admin.call('POST', '/api/admin/billing', { shopId: 1, kind: 'charge', amount: 1500, period: '2026-05', note: 'May plan' })).status, 200);
  assert.equal((await admin.call('POST', '/api/admin/billing', { shopId: 1, kind: 'payment', amount: 1000 })).status, 200);
  assert.equal((await admin.call('POST', '/api/admin/billing', { shopId: 1, kind: 'refund', amount: 1 })).status, 400);
  assert.equal((await admin.call('POST', '/api/admin/billing', { shopId: 999, kind: 'charge', amount: 1 })).status, 404);
  assert.equal((await admin.call('POST', '/api/admin/billing', { shopId: 1, kind: 'charge', amount: 2.5 })).status, 400);
  const bill = (await admin.call('GET', '/api/admin/billing')).data;
  const s1 = bill.shops.find((s) => s.id === 1);
  assert.deepEqual([s1.charged, s1.paid, s1.owed], [1500, 1000, 500]);
  assert.equal(bill.entries.length, 2);
  assert.equal((await admin.call('GET', '/api/admin' + WEEK)).data.now.revenue, before, 'billing never shows up as shop revenue');
  const owner = client(); await owner.login('owner@a.local');
  assert.equal((await owner.call('POST', '/api/admin/billing', { shopId: 1, kind: 'credit', amount: 5 })).status, 401);
});
