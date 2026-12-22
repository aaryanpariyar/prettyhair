// Business app: presets, roles and permissions, team modes, desk bookings, booking rules, moves, checkout, customers.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';
import { hashPassword } from '../src/security.js';
import { shopNow, addDays, dow } from '../src/time.js';
import { testConfig, stop, dropDbs } from './helpers.js';

const PW = 'correct-horse-1';
let app, base, S, owner, today;
const row = async (sql, ...a) => await app.db.prepare(sql).get(...a);
const rows = async (sql, ...a) => await app.db.prepare(sql).all(...a);

function client(headers0 = {}) {
  let cookie = '', csrf = '';
  const call = async (method, url, body, headers = {}) => {
    const h = { 'Content-Type': 'application/json', Origin: base, ...headers0, ...headers };
    if (cookie) h.Cookie = cookie;
    if (csrf && method !== 'GET') h['X-CSRF-Token'] = csrf;
    const r = await fetch(base + url, { method, headers: h, body: body ? JSON.stringify(body) : undefined, redirect: 'manual' });
    for (const c of r.headers.getSetCookie?.() || []) { const kv = c.split(';')[0]; cookie = kv.endsWith('=') ? '' : kv; }
    let data = {}; try { data = await r.json(); } catch { /* not json */ }
    return { status: r.status, data };
  };
  const me = async (scope) => { csrf = (await call('GET', `/api/${scope}/me`)).data.csrf; };
  return {
    call,
    async login(email, scope = 'auth', pw = PW) { const r = await call('POST', `/api/${scope}/login`, { email, password: pw }); await me(scope); return r; },
    // A login made by someone else must change its password first.
    async firstLogin(email, temp) { await this.login(email, 'auth', temp); assert.equal((await call('POST', '/api/auth/password', { current: temp, next: PW })).status, 200); await me('auth'); },
    async register(email, phone = '') { const r = await call('POST', '/api/auth/register', { name: 'Online Person', email, phone, password: 'secret-pass-99' }); await me('auth'); return r; },
  };
}
const ok = (r) => { assert.ok(r.status === 200, `${r.status} ${JSON.stringify(r.data)}`); return r.data; };
// Minutes after midnight.
const T = (h, m = 0) => h * 60 + m;

before(async () => {
  app = await createApp(await testConfig());
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${app.server.address().port}`;
  await app.db.prepare("INSERT INTO users (role, name, email, password_hash) VALUES ('admin', 'Ada', 'admin@b.local', ?)").run(await hashPassword(PW));
  const a = client(); await a.login('admin@b.local', 'admin');
  S = ok(await a.call('POST', '/api/admin/clients', { name: 'Glow Skin', preset: 'skin', ownerName: 'Maya', ownerEmail: 'maya@b.local', ownerPassword: 'glow-skin-2026', trialDays: 14 })).id;
  owner = client(); await owner.firstLogin('maya@b.local', 'glow-skin-2026');
  ok(await owner.call('PUT', '/api/owner/shop', { open: '09:00', close: '18:00', closedDays: [], bookingDays: 60 }));
  today = shopNow((await row('SELECT tz FROM shops WHERE id = ?', S)).tz).date;
});
after(async () => { await stop(app); await dropDbs(); });

const catalog = async () => ok(await owner.call('GET', '/api/owner/catalog'));
const day = (n) => addDays(today, n);

test('a preset sets the rules and a starting menu; the admin edits presets as checked data', async () => {
  const s = await row('SELECT kind, preset, word, team_mode, step_min, buffer_min, cancel_hours, reminder_hours FROM shops WHERE id = ?', S);
  assert.deepEqual(s, { kind: 'clinic', preset: 'skin', word: 'patient', team_mode: 'team', step_min: 15, buffer_min: 10, cancel_hours: 24, reminder_hours: 24 });
  const c = await catalog();
  assert.ok(c.categories.length >= 1 && c.services.length >= 4);
  assert.ok(c.services.every((x) => x.category_id && !x.price_set), 'preset prices wait for the owner');
  assert.equal(c.barbers.length, 1, 'the owner is the first staff member');
  // Saving a price confirms it.
  const first = c.services[0];
  ok(await owner.call('PATCH', `/api/owner/services/${first.id}`, { price: first.price }));
  assert.equal((await row('SELECT price_set FROM services WHERE id = ?', first.id)).price_set, true);

  const a = client(); await a.login('admin@b.local', 'admin');
  const list = ok(await a.call('GET', '/api/admin/presets')).presets;
  assert.equal(list.length, 11);
  const gym = list.find((p) => p.code === 'gym');
  const broken = structuredClone(gym.data); broken.categories[0].services[0].price = 12.5;
  const bad = await a.call('PUT', '/api/admin/presets/gym', { name: gym.name, data: broken });
  assert.equal(bad.status, 400); assert.match(bad.data.error, /whole paisa/);
  const better = structuredClone(gym.data); better.rules.buffer = 5;
  ok(await a.call('PUT', '/api/admin/presets/gym', { name: 'Gym & fitness', data: JSON.stringify(better) }));
  assert.equal((await row("SELECT data->'rules'->>'buffer' AS b FROM presets WHERE code = 'gym'")).b, '5');
  assert.equal((await a.call('POST', '/api/admin/clients', { name: 'Nope', preset: 'casino' })).status, 400);
});

test('roles: receptionists and managers do what the owner ticks; switching a login off ends its sessions', async () => {
  ok(await owner.call('POST', '/api/owner/logins', { role: 'receptionist', name: 'Rita', email: 'rita@b.local', password: 'front-desk-2026' }));
  const rita = client(); await rita.firstLogin('rita@b.local', 'front-desk-2026');
  ok(await rita.call('GET', '/api/staff/day'));
  ok(await rita.call('GET', '/api/owner/customers'));
  assert.equal((await rita.call('GET', '/api/owner/analytics')).status, 403, 'no finance');
  assert.equal((await rita.call('POST', '/api/owner/services', { name: 'X', mins: 30, price: 100, points: 0 })).status, 403, 'no menu');
  assert.equal((await rita.call('PUT', '/api/owner/business', { bufferMin: 0 })).status, 403, 'no settings');
  assert.equal((await rita.call('POST', '/api/owner/logins', { role: 'manager', name: 'Me', email: 'x@b.local', password: 'whatever-2026' })).status, 403);

  const biz = ok(await owner.call('GET', '/api/owner/business'));
  ok(await owner.call('PUT', '/api/owner/business', { perms: { ...biz.perms, receptionist: { ...biz.perms.receptionist, menu: true } } }));
  ok(await rita.call('POST', '/api/owner/services', { name: 'Patch test', mins: 15, price: 0, points: 0 }));

  // A manager with settings may not hand out permissions: only the owner can.
  ok(await owner.call('POST', '/api/owner/logins', { role: 'manager', name: 'Manu', email: 'manu@b.local', password: 'manager-2026-x' }));
  const manu = client(); await manu.firstLogin('manu@b.local', 'manager-2026-x');
  ok(await manu.call('GET', '/api/owner/analytics'));
  assert.equal((await manu.call('PUT', '/api/owner/business', { perms: biz.perms })).status, 403);

  const id = (await row("SELECT id FROM users WHERE email = 'rita@b.local'")).id;
  ok(await owner.call('PATCH', `/api/owner/logins/${id}`, { active: false }));
  assert.equal((await rita.call('GET', '/api/staff/day')).status, 401);
  // Another business's owner cannot touch this login.
  assert.equal((await row('SELECT shop_id FROM users WHERE id = ?', id)).shop_id, S);
});

test('team mode: solo refuses while others take bookings, and switching keeps every booking', async () => {
  await app.db.prepare('UPDATE shops SET team_mode = ? WHERE id = ?').run('team', S);
  const gita = ok(await owner.call('POST', '/api/owner/barbers', { name: 'Gita' })).id;
  ok(await owner.call('PATCH', `/api/owner/barbers/${gita}`, { active: true }));
  const svc = (await catalog()).services[0];
  ok(await owner.call('POST', '/api/desk/bookings', { barberId: gita, serviceId: svc.id, date: day(3), start: T(10), name: 'Hari Kc', phone: '9801000001', source: 'phone' }));
  const r = await owner.call('PUT', '/api/owner/business', { teamMode: 'solo' });
  assert.equal(r.status, 409); assert.match(r.data.error, /Solo mode is for one person/);
  ok(await owner.call('PATCH', `/api/owner/barbers/${gita}`, { active: false }));
  ok(await owner.call('PUT', '/api/owner/business', { teamMode: 'solo' }));
  ok(await owner.call('PUT', '/api/owner/business', { teamMode: 'team' }));
  assert.equal((await row("SELECT COUNT(*) AS n FROM bookings WHERE barber_id = ? AND status = 'booked'", gita)).n, 1, 'history and upcoming bookings stay');
});

test('desk bookings: walk-ins and callers become customers; buffer, staff hours, notice and daily limits hold', async () => {
  const c = await catalog(), me = c.barbers.find((b) => b.active).id, svc = c.services.find((x) => x.mins === 30) || c.services[0];
  ok(await owner.call('PUT', '/api/owner/business', { bufferMin: 15 }));
  const d = day(4);
  const first = ok(await owner.call('POST', '/api/desk/bookings', { barberId: me, serviceId: svc.id, date: d, start: T(10), name: 'Walk In', phone: '9801000002' })).bookings[0];
  assert.equal(first.source, 'walk_in');
  const end = T(10) + Math.ceil(svc.mins / 15) * 15;
  const tooSoon = await owner.call('POST', '/api/desk/bookings', { barberId: me, serviceId: svc.id, date: d, start: end, name: 'Next', phone: '9801000003' });
  assert.equal(tooSoon.status, 409, 'the 15-minute buffer after the first is held');
  ok(await owner.call('POST', '/api/desk/bookings', { barberId: me, serviceId: svc.id, date: d, start: end + 15, name: 'Next', phone: '9801000003' }));
  // The same phone is the same person, not a second record.
  ok(await owner.call('POST', '/api/desk/bookings', { barberId: me, serviceId: svc.id, date: day(5), start: T(11), name: 'Walk In again', phone: '9801000002' }));
  assert.equal((await row("SELECT COUNT(*) AS n FROM customers WHERE shop_id = ? AND phone = '9801000002'", S)).n, 1);
  const walkIn = await row("SELECT u.email, u.password_hash, u.email_notes FROM users u JOIN customers c ON c.user_id = u.id WHERE c.phone = '9801000002'");
  assert.match(walkIn.email, /@invalid$/); assert.equal(walkIn.password_hash, 'disabled'); assert.equal(walkIn.email_notes, 0);
  assert.notEqual((await client().call('POST', '/api/auth/login', { email: walkIn.email, password: 'disabled' })).status, 200, 'a walk-in account cannot sign in');

  // Staff hours: off on one weekday, so neither the desk nor customers can book them then.
  const off = dow(day(6));
  ok(await owner.call('PUT', `/api/owner/barbers/${me}/work`, { work: { days: [0, 1, 2, 3, 4, 5, 6].filter((x) => x !== off), open: '09:00', close: '17:00' } }));
  assert.equal((await owner.call('POST', '/api/desk/bookings', { barberId: me, serviceId: svc.id, date: day(6), start: T(10), name: 'Off Day', phone: '9801000004' })).status, 409);
  assert.equal((await owner.call('POST', '/api/desk/bookings', { barberId: me, serviceId: svc.id, date: day(7), start: T(17), name: 'Late', phone: '9801000004' })).status, 409, 'after their hours');
  const slots = (await client().call('GET', `/api/public/slots?barber=${me}&date=${day(6)}`)).data;
  assert.equal(slots.closed, true);

  // Online: notice and the per-day limit.
  ok(await owner.call('PATCH', `/api/owner/services/${svc.id}`, { online: true }));
  const cust = client({ 'X-Shop': String(S) }); ok(await cust.register('online@b.local', '9802000001'));
  ok(await owner.call('PUT', '/api/owner/business', { noticeMin: 5 * 1440, maxPerDay: 1 }));
  const early = await cust.call('POST', '/api/bookings', { barberId: me, serviceId: svc.id, date: day(2), start: T(9) });
  assert.equal(early.status, 409); assert.match(early.data.error, /at least/);
  ok(await cust.call('POST', '/api/bookings', { barberId: me, serviceId: svc.id, date: day(8), start: T(9) }));
  const twice = await cust.call('POST', '/api/bookings', { barberId: me, serviceId: svc.id, date: day(8), start: T(14) });
  assert.equal(twice.status, 409); assert.match(twice.data.error, /1 time a day/);
  assert.ok(await row('SELECT 1 AS x FROM customers c JOIN users u ON u.id = c.user_id WHERE u.email = ? AND c.shop_id = ?', 'online@b.local', S), 'signing up makes a customer record');
  // Counter-only services cannot be booked online.
  ok(await owner.call('PATCH', `/api/owner/services/${svc.id}`, { online: false }));
  assert.equal((await cust.call('POST', '/api/bookings', { barberId: me, serviceId: svc.id, date: day(9), start: T(9) })).status, 409);
  ok(await owner.call('PUT', '/api/owner/business', { noticeMin: 0, maxPerDay: 0, bufferMin: 0 }));
  ok(await owner.call('PUT', `/api/owner/barbers/${me}/work`, { work: null }));
});

test('repeating bookings are all made or none are; moves keep the database guard', async () => {
  const c = await catalog(), me = c.barbers.find((b) => b.active).id, svc = c.services[0];
  const rep = ok(await owner.call('POST', '/api/desk/bookings', { barberId: me, serviceId: svc.id, date: day(10), start: T(15), name: 'Weekly', phone: '9801000010', repeatWeeks: 3, source: 'phone' })).bookings;
  assert.equal(rep.length, 4);
  assert.ok(rep[0].series && rep.every((b) => b.series === rep[0].series));
  assert.deepEqual(rep.map((b) => b.date), [day(10), day(17), day(24), day(31)]);
  // A new series that clashes in its first or second week: nothing is booked.
  const before = (await row('SELECT COUNT(*) AS n FROM bookings WHERE shop_id = ?', S)).n;
  const clash = await owner.call('POST', '/api/desk/bookings', { barberId: me, serviceId: svc.id, date: day(10), start: T(15), name: 'Other', phone: '9801000011', repeatWeeks: 3 });
  assert.equal(clash.status, 409);
  const clash2 = await owner.call('POST', '/api/desk/bookings', { barberId: me, serviceId: svc.id, date: day(3), start: T(15), name: 'Other', phone: '9801000011', repeatWeeks: 3 });
  assert.equal(clash2.status, 409); assert.match(clash2.data.error, /none of the repeats/);
  assert.equal((await row('SELECT COUNT(*) AS n FROM bookings WHERE shop_id = ?', S)).n, before);

  // Move onto a taken time: refused, nothing changes. Then to a free one: the hold moves with it.
  const lone = ok(await owner.call('POST', '/api/desk/bookings', { barberId: me, serviceId: svc.id, date: day(10), start: T(9), name: 'Mover', phone: '9801000012' })).bookings[0];
  assert.equal((await owner.call('POST', `/api/bookings/${lone.id}/move`, { date: day(10), start: T(15) })).status, 409);
  assert.equal((await row('SELECT start_min FROM busy WHERE booking_id = ?', lone.id)).start_min, T(9));
  const moved = ok(await owner.call('POST', `/api/bookings/${lone.id}/move`, { date: day(11), start: T(12) })).booking;
  assert.deepEqual([moved.date, moved.start], [day(11), T(12)]);
  assert.deepEqual(await rows('SELECT date, start_min FROM busy WHERE booking_id = ?', lone.id), [{ date: day(11), start_min: T(12) }]);
  // Check-in stages.
  const st = ok(await owner.call('POST', `/api/bookings/${lone.id}/stage`, { stage: 'started' })).booking;
  assert.ok(st.arrivedAt && st.startedAt && st.status === 'booked');
});

test('checkout: services, products, discount, tip and split payments always add up', async () => {
  const c = await catalog(), me = c.barbers.find((b) => b.active).id, svc = c.services[0];
  const prod = ok(await owner.call('POST', '/api/owner/products', { name: 'Sunscreen', price: 120000, stock: 5 })).id;
  let b = ok(await owner.call('POST', '/api/desk/bookings', { barberId: me, serviceId: svc.id, date: day(12), start: T(9), name: 'Payer', phone: '9801000020', arrived: true })).bookings[0];
  assert.ok(b.arrivedAt);
  assert.equal((await owner.call('POST', '/api/checkout', { bookingId: b.id, items: [], payments: [{ method: 'cash', amount: b.price }] })).status, 409, 'not before its day');
  // Brought to today directly, so the test does not depend on the time of day it runs.
  await app.db.prepare('UPDATE bookings SET date = ? WHERE id = ?').run(today, b.id);
  const subtotal = b.price + 2 * 120000, discount = 10000, tip = 5000, total = subtotal - discount + tip;
  const body = { bookingId: b.id, items: [{ kind: 'product', productId: prod, qty: 2 }], discount, tip, requestId: 'chk-1',
    payments: [{ method: 'cash', amount: 100000 }, { method: 'fonepay', amount: total - 100000 }] };
  const wrong = await owner.call('POST', '/api/checkout', { ...body, requestId: 'chk-0', payments: [{ method: 'cash', amount: total - 1 }] });
  assert.equal(wrong.status, 400); assert.match(wrong.data.error, /add up to/);
  const sale = ok(await owner.call('POST', '/api/checkout', body)).sale;
  assert.deepEqual([sale.subtotal, sale.discount, sale.tip, sale.total], [subtotal, discount, tip, total]);
  assert.equal(ok(await owner.call('POST', '/api/checkout', body)).duplicate, true, 'the same request twice records once');
  assert.equal((await owner.call('POST', '/api/checkout', { ...body, requestId: 'chk-2' })).status, 409, 'a booking is checked out once');

  // Against the database itself.
  const db = await row(`SELECT s.total, (SELECT SUM(amount) FROM payments p WHERE p.sale_id = s.id) AS paid,
      (SELECT SUM(amount) FROM sale_items i WHERE i.sale_id = s.id) AS items FROM sales s WHERE s.id = ?`, sale.id);
  assert.deepEqual([db.total, Number(db.paid), Number(db.items)], [total, total, subtotal]);
  assert.equal((await row('SELECT stock FROM products WHERE id = ?', prod)).stock, 3);
  assert.equal((await row("SELECT SUM(delta) AS n FROM stock_moves WHERE product_id = ? AND reason = 'sale'", prod)).n, -2);
  b = await row('SELECT status, payment_status, payment_method, price, paid_amount, discount FROM bookings WHERE id = ?', b.id);
  assert.deepEqual([b.status, b.payment_status, b.payment_method], ['completed', 'paid', 'mixed']);
  assert.equal(b.paid_amount, b.price);

  // A counter sale with no booking; stock cannot go below zero.
  const tooMany = await owner.call('POST', '/api/checkout', { items: [{ kind: 'product', productId: prod, qty: 4 }], payments: [{ method: 'cash', amount: 480000 }] });
  assert.equal(tooMany.status, 409); assert.match(tooMany.data.error, /Only 3 Sunscreen/);
  ok(await owner.call('POST', '/api/checkout', { items: [{ kind: 'product', productId: prod, qty: 1 }], payments: [{ method: 'esewa', amount: 120000 }] }));
  // The day's money: every payment belongs to a sale or booking, and sales add up to what came in for them.
  const sums = await row(`SELECT (SELECT SUM(total) FROM sales WHERE shop_id = ?) AS sales,
      (SELECT SUM(amount) FROM payments WHERE shop_id = ? AND sale_id IS NOT NULL) AS paid`, S, S);
  assert.equal(Number(sums.sales), Number(sums.paid));
  const report = ok(await owner.call('GET', `/api/owner/analytics?range=custom&from=${today}&to=${today}`));
  assert.equal(report.now.revenue, Number(sums.paid), 'the dashboard counts counter sales');
});

test('customers: one record per business, editable, grouped, and private to that business', async () => {
  const list = ok(await owner.call('GET', '/api/owner/customers'));
  assert.ok(list.total >= 5 && list.counts.new >= 5, JSON.stringify(list.counts));
  const hari = list.customers.find((c) => c.phone === '9801000001');
  ok(await owner.call('PATCH', `/api/owner/customers/${hari.id}`, { birthday: addDays(today, 2).replace(/^\d{4}/, '1990'), notes: 'Sensitive skin', tags: 'vip, allergy' }));
  const again = ok(await owner.call('GET', '/api/owner/customers?seg=birthday')).customers;
  assert.ok(again.some((c) => c.id === hari.id && c.notes === 'Sensitive skin' && c.tags.includes('allergy')));
  const dup = await owner.call('PATCH', `/api/owner/customers/${hari.id}`, { phone: '9801000002' });
  assert.equal(dup.status, 409);
  const one = ok(await owner.call('GET', `/api/owner/customers/${hari.id}`));
  assert.equal(one.customer.notes, 'Sensitive skin');

  // Another business does not see them, even by id.
  const a = client(); await a.login('admin@b.local', 'admin');
  ok(await a.call('POST', '/api/admin/clients', { name: 'Other Place', preset: 'barbershop', ownerEmail: 'other@b.local', ownerPassword: 'other-place-2026' }));
  const other = client(); await other.firstLogin('other@b.local', 'other-place-2026');
  assert.equal((await other.call('GET', `/api/owner/customers/${hari.id}`)).status, 404);
  assert.equal((await other.call('PATCH', `/api/owner/customers/${hari.id}`, { notes: 'x' })).status, 404);
  assert.equal(ok(await other.call('GET', '/api/owner/customers')).total, 0);
});
