// Many shops in one app: the upgrade from a single-shop database, and that no shop can reach another shop's data.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../src/app.js';
import { openDb, SHOP_TABLES } from '../src/db.js';
import { openDb as openOldDb } from './fixtures/db-eb7328d.js';
import { hashPassword } from '../src/security.js';
import { shopNow, addDays } from '../src/time.js';

const PW = 'correct-horse-1';
let app, base, B; // B: the second shop's id
const ids = {};

before(async () => {
  app = createApp({ port: 0, host: '127.0.0.1', dbFile: ':memory:', publicDir: path.resolve('public'), secure: false, trustProxy: false, origin: '', production: false, rateFactor: 100 });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${app.server.address().port}`;
  const add = async (role, email) => Number(app.db.prepare('INSERT INTO users (role, name, email, phone, password_hash) VALUES (?, ?, ?, ?, ?)')
    .run(role, role + ' user', email, '9800000000', await hashPassword(PW)).lastInsertRowid);
  ids.admin = await add('admin', 'admin@s.local');
  ids.ownerA = await add('owner', 'owner-a@s.local'); // no shop given: lands in shop 1, like accounts made before shops existed
  ids.barberA = await add('barber', 'barber-a@s.local');
  app.db.prepare('UPDATE barbers SET user_id = ? WHERE id = 1').run(ids.barberA);
});
after(() => { app.server.close(); app.server.closeAllConnections?.(); });

function client() {
  let cookie = '', csrf = '';
  const call = async (method, url, body, headers = {}) => {
    const h = { 'Content-Type': 'application/json', Origin: base, ...headers };
    if (cookie) h.Cookie = cookie;
    if (csrf && method !== 'GET') h['X-CSRF-Token'] = csrf;
    const r = await fetch(base + url, { method, headers: h, body: body ? JSON.stringify(body) : undefined });
    for (const c of r.headers.getSetCookie?.() || []) { const kv = c.split(';')[0]; cookie = kv.endsWith('=') ? '' : kv; }
    let data = {}; try { data = await r.json(); } catch { /* none */ }
    return { status: r.status, data };
  };
  return {
    call,
    async login(email, scope = 'auth') { const r = await call('POST', `/api/${scope}/login`, { email, password: PW }); csrf = (await call('GET', `/api/${scope}/me`)).data.csrf; return r; },
    async register(email, headers = {}) { const r = await call('POST', '/api/auth/register', { name: 'Shop Tester', email, phone: '9811111111', password: 'secret-pass-99' }, headers); csrf = (await call('GET', '/api/auth/me')).data.csrf; return r; },
  };
}
const today = () => shopNow('Asia/Kathmandu').date;
const row = (sql, ...a) => app.db.prepare(sql).get(...a);
const pastBooking = (shopId, customerId, barberId, serviceId, ref) => Number(app.db.prepare(`INSERT INTO bookings (ref, customer_id, barber_id, service_id, service, date, start_min, mins, price, points, shop_id)
  VALUES (?, ?, ?, ?, 'Cut', ?, 600, 30, 800, 50, ?)`).run(ref, customerId, barberId, serviceId, addDays(today(), -1), shopId).lastInsertRowid);

// ---------------------------------------------------------------------------------------------------------------
test('an old single-shop database upgrades in place: everything lands in shop 1 and nothing is lost', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shops-')), file = path.join(dir, 'old.db');
  try {
    const old = openOldDb(file);
    old.prepare("UPDATE shop SET name = 'Old Cuts', tz = 'Asia/Kathmandu', notice = 'hi' WHERE id = 1").run();
    const custId = Number(old.prepare("INSERT INTO users (role, name, email, password_hash) VALUES ('customer', 'Old Timer', 'old@x.local', 'x')").run().lastInsertRowid);
    old.prepare(`INSERT INTO bookings (ref, customer_id, barber_id, service_id, service, date, start_min, mins, price, points, status)
      VALUES ('OLD001', ?, 1, 1, 'Haircut', '2026-01-05', 600, 30, 500, 40, 'completed')`).run(custId);
    old.prepare("INSERT INTO points (customer_id, delta, kind, label, booking_id) VALUES (?, 40, 'visit', 'Haircut', 1)").run(custId);
    const before = Object.fromEntries(['users', 'barbers', 'services', 'rewards', 'bookings', 'points'].map((t) => [t, old.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get().n]));
    old.close();

    const db = openDb(file);
    const s = db.prepare('SELECT * FROM shops').all();
    assert.equal(s.length, 1);
    assert.equal(s[0].id, 1);
    assert.equal(s[0].name, 'Old Cuts');
    assert.equal(s[0].slug, 'old-cuts');
    assert.equal(s[0].notice, 'hi');
    assert.ok(db.prepare('SELECT 1 FROM shop WHERE id = 1').get(), 'the old shop row is kept');
    for (const [t, n] of Object.entries(before)) assert.equal(db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get().n, n, `${t} rows kept`);
    for (const t of [...SHOP_TABLES, 'users']) assert.equal(db.prepare(`SELECT COUNT(*) AS n FROM ${t} WHERE shop_id IS NOT 1`).get().n, 0, `${t} all in shop 1`);
    const b = db.prepare("SELECT * FROM bookings WHERE ref = 'OLD001'").get();
    assert.equal(b.price, 500); assert.equal(b.status, 'completed');
    db.close();

    // Opening again changes nothing.
    const again = openDb(file);
    assert.equal(again.prepare('SELECT COUNT(*) AS n FROM shops').get().n, 1);
    assert.ok(again.prepare("SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = 'bookings_shop_day'").get());
    again.close();
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// ---------------------------------------------------------------------------------------------------------------
test('admin adds a second shop with its own owner, barber, menu and rewards', async () => {
  const admin = client(); await admin.login('admin@s.local', 'admin');
  let r = await admin.call('POST', '/api/admin/shops', { name: 'Second Chair' });
  assert.equal(r.status, 200); B = r.data.id; assert.equal(r.data.slug, 'second-chair');
  assert.equal((await admin.call('POST', '/api/admin/shops', { name: 'Dup', slug: 'second-chair' })).status, 409);
  assert.equal((await admin.call('POST', '/api/admin/shops', { name: 'Bad', slug: '12' })).status, 400);
  const X = { 'X-Shop': String(B) };
  r = await admin.call('POST', '/api/admin/users', { role: 'owner', name: 'Owner Bee', email: 'owner-b@s.local', password: PW, shopId: B });
  assert.equal(r.status, 200); ids.ownerB = r.data.id;
  r = await admin.call('POST', '/api/admin/users', { role: 'barber', name: 'Barber Bee', email: 'barber-b@s.local', password: PW, shopId: B });
  assert.equal(r.status, 200);
  ids.barberB = row('SELECT id FROM barbers WHERE user_id = ?', r.data.id).id;
  assert.equal(row('SELECT shop_id FROM barbers WHERE id = ?', ids.barberB).shop_id, B);
  r = await admin.call('POST', '/api/admin/services', { name: 'Bee cut', mins: 30, price: 800, points: 50 }, X);
  ids.svcB = r.data.id; assert.equal(row('SELECT shop_id FROM services WHERE id = ?', ids.svcB).shop_id, B);
  r = await admin.call('POST', '/api/admin/rewards', { name: 'Bee reward', cost: 40 }, X);
  ids.rewardB = r.data.id; assert.equal(row('SELECT shop_id FROM rewards WHERE id = ?', ids.rewardB).shop_id, B);
  // The admin's lists follow the shop picked.
  const bb = await admin.call('GET', '/api/admin/barbers', null, X);
  assert.deepEqual(bb.data.barbers.map((b) => b.id), [ids.barberB]);
  assert.ok((await admin.call('GET', '/api/admin/barbers')).data.barbers.every((b) => b.id !== ids.barberB));
  assert.equal((await admin.call('GET', '/api/admin/barbers', null, { 'X-Shop': 'no-such-shop' })).status, 404);
  assert.equal((await admin.call('GET', '/api/admin/shop', null, X)).data.shop.name, 'Second Chair');
});

test('visitors see the shop they ask for; closed or unknown shops fall back to the first', async () => {
  const anon = client();
  const a = await anon.call('GET', '/api/public/shop');
  assert.equal(a.data.shop.id, 1); assert.equal(a.data.shopCount, 2);
  assert.ok(a.data.barbers.every((b) => b.id !== ids.barberB));
  const b = await anon.call('GET', '/api/public/shop?shop=second-chair');
  assert.equal(b.data.shop.id, B);
  assert.deepEqual(b.data.barbers.map((x) => x.id), [ids.barberB]);
  assert.deepEqual(b.data.services.map((x) => x.id), [ids.svcB]);
  assert.equal((await anon.call('GET', '/api/public/shop', null, { 'X-Shop': 'second-chair' })).data.shop.id, B);
  assert.equal((await anon.call('GET', '/api/public/shop?shop=nope')).data.shop.id, 1);
  assert.equal((await anon.call('GET', '/api/public/shops')).data.shops.length, 2);
});

test('a booking belongs to its barber\'s shop, and mixing shops is refused', async () => {
  const c = client(); await c.register('cust-b@s.local', { 'X-Shop': 'second-chair' });
  ids.custB = row("SELECT id, shop_id FROM users WHERE email = 'cust-b@s.local'").id;
  assert.equal(row('SELECT shop_id FROM users WHERE id = ?', ids.custB).shop_id, B, 'home shop is where they signed up');
  const day = addDays(today(), 1);
  let r = await c.call('POST', '/api/bookings', { barberId: ids.barberB, serviceId: ids.svcB, date: day, start: 600 });
  assert.equal(r.status, 200); ids.bookingB = r.data.booking.id;
  assert.equal(row('SELECT shop_id FROM bookings WHERE id = ?', ids.bookingB).shop_id, B);
  // Shop A's barber with shop B's service, and the other way round.
  assert.equal((await c.call('POST', '/api/bookings', { barberId: 1, serviceId: ids.svcB, date: day, start: 660 })).status, 404);
  assert.equal((await c.call('POST', '/api/bookings', { barberId: ids.barberB, serviceId: 1, date: day, start: 660 })).status, 404);
  // A closed shop takes no bookings.
  const admin = client(); await admin.login('admin@s.local', 'admin');
  assert.equal((await admin.call('PATCH', `/api/admin/shops/${B}`, { active: false })).status, 200);
  assert.equal((await c.call('POST', '/api/bookings', { barberId: ids.barberB, serviceId: ids.svcB, date: day, start: 690 })).status, 404);
  assert.equal((await client().call('GET', '/api/public/shop?shop=second-chair')).data.shop.id, 1);
  assert.equal((await admin.call('PATCH', `/api/admin/shops/${B}`, { active: true })).status, 200);
  assert.equal((await admin.call('PATCH', '/api/admin/shops/1', { active: false })).status, 200);
  assert.equal((await admin.call('PATCH', `/api/admin/shops/${B}`, { active: false })).status, 409, 'keep one shop open');
  assert.equal((await admin.call('PATCH', '/api/admin/shops/1', { active: true })).status, 200);
});

test('shop A\'s owner cannot see or change anything of shop B, even by naming it', async () => {
  const a = client(); await a.login('owner-a@s.local');
  const XB = { 'X-Shop': String(B) };
  // Lists only hold shop A.
  const day = addDays(today(), 1);
  const desk = await a.call('GET', `/api/staff/day?date=${day}`, null, XB);
  assert.equal(desk.status, 200);
  assert.ok(desk.data.bookings.every((b) => b.id !== ids.bookingB));
  assert.ok(desk.data.barbers.every((b) => b.id !== ids.barberB));
  const cat = await a.call('GET', '/api/owner/catalog?shop=' + B);
  assert.equal(cat.data.shop.id, 1);
  assert.ok(cat.data.services.every((s) => s.id !== ids.svcB));
  assert.ok((await a.call('GET', '/api/owner/customers', null, XB)).data.customers.every((c) => c.id !== ids.custB));
  // Every way in by id is "not found".
  const no = async (method, url, body) => assert.equal((await a.call(method, url, body, XB)).status, 404, `${method} ${url}`);
  await no('GET', `/api/owner/customers/${ids.custB}`);
  await no('POST', `/api/owner/customers/${ids.custB}/points`, { delta: 10 });
  await no('POST', `/api/bookings/${ids.bookingB}/cancel`);
  await no('POST', `/api/bookings/${ids.bookingB}/status`, { status: 'noshow' });
  await no('PATCH', `/api/owner/services/${ids.svcB}`, { price: 1 });
  await no('PATCH', `/api/owner/rewards/${ids.rewardB}`, { cost: 1 });
  await no('PATCH', `/api/owner/barbers/${ids.barberB}`, { name: 'Hacked' });
  assert.equal((await a.call('POST', '/api/blocks', { barberId: ids.barberB, date: day, start: 720, mins: 30 }, XB)).status, 404);
  // Shop B's own promo, gift card, block and reward request.
  const ob = client(); await ob.login('owner-b@s.local');
  const promo = (await ob.call('POST', '/api/owner/promos', { name: 'Bee deal', kind: 'percent', value: 10, code: 'BEEONLY' })).data.id;
  const card = (await ob.call('POST', '/api/owner/giftcards', { amount: 1000 })).data.card;
  const block = (await ob.call('POST', '/api/blocks', { barberId: ids.barberB, date: day, start: 780, mins: 30 })).data.id;
  assert.ok(promo && card && block);
  await no('PATCH', `/api/owner/promos/${promo}`, { active: false });
  await no('GET', `/api/owner/giftcards/${card.id}`);
  await no('POST', `/api/owner/giftcards/${card.id}/use`, { amount: 100 });
  await no('POST', `/api/owner/giftcards/${card.id}/void`, {});
  await no('DELETE', `/api/blocks/${block}`);
  assert.ok((await a.call('GET', '/api/owner/promos')).data.promos.every((p) => p.id !== promo));
  assert.ok((await a.call('GET', '/api/owner/giftcards')).data.cards.every((g) => g.id !== card.id));
  // Shop A's owner cannot change shop B's settings: their PUT only ever touches shop A.
  assert.equal((await a.call('PUT', '/api/owner/shop', { notice: 'from A' }, XB)).status, 200);
  assert.equal(row('SELECT notice FROM shops WHERE id = ?', B).notice, '');
  assert.equal(row('SELECT notice FROM shops WHERE id = 1').notice, 'from A');
  assert.equal(row('SELECT notice FROM shop WHERE id = 1').notice, 'from A', 'old row mirrors shop 1');
  // Nothing was changed by any of the refused calls.
  assert.equal(row('SELECT status FROM bookings WHERE id = ?', ids.bookingB).status, 'booked');
  assert.equal(row('SELECT name FROM barbers WHERE id = ?', ids.barberB).name, 'Barber Bee');
  assert.equal(row('SELECT price FROM services WHERE id = ?', ids.svcB).price, 800);
  // A code from shop B does nothing at shop A.
  const c = client(); await c.register('cust-a@s.local');
  const q = await c.call('GET', `/api/promos/quote?service=1&code=BEEONLY`);
  assert.equal(q.data.discount, 0); assert.equal(q.data.codeError, 'That code is not valid.');
});

test('a barber only reaches their own chair in their own shop', async () => {
  const bb = client(); await bb.login('barber-b@s.local');
  const ba = client(); await ba.login('barber-a@s.local');
  const day = addDays(today(), 1);
  assert.ok((await bb.call('GET', `/api/staff/day?date=${day}`)).data.bookings.some((b) => b.id === ids.bookingB));
  assert.equal((await ba.call('GET', `/api/staff/day?date=${day}`, null, { 'X-Shop': String(B) })).data.bookings.some((b) => b.id === ids.bookingB), false);
  assert.equal((await ba.call('POST', `/api/bookings/${ids.bookingB}/cancel`)).status, 404);
});

test('points, rewards, money and alerts stay inside their shop', async () => {
  const ob = client(); await ob.login('owner-b@s.local');
  const oa = client(); await oa.login('owner-a@s.local');
  const before = (await oa.call('GET', '/api/owner/report')).data.totals.revenue;
  const notesA = row('SELECT COUNT(*) AS n FROM notifications WHERE user_id = ?', ids.ownerA).n;
  // A finished visit at shop B gives shop B points.
  const bid = pastBooking(B, ids.custB, ids.barberB, ids.svcB, 'SHOPB1');
  assert.equal((await ob.call('POST', `/api/bookings/${bid}/status`, { status: 'completed' })).status, 200);
  assert.equal(row('SELECT shop_id FROM points WHERE booking_id = ?', bid).shop_id, B);
  assert.equal((await oa.call('POST', `/api/bookings/${bid}/payments`, { amount: 800, method: 'cash' })).status, 404, 'shop A cannot take shop B\'s money');
  assert.equal((await ob.call('POST', `/api/bookings/${bid}/payments`, { amount: 800, method: 'cash' })).status, 200);
  assert.equal(row('SELECT shop_id FROM payments WHERE booking_id = ?', bid).shop_id, B);
  const c = client(); await c.call('POST', '/api/auth/login', { email: 'cust-b@s.local', password: 'secret-pass-99' });
  const me = await c.call('GET', '/api/auth/me');
  const call = (m, u, b, h = {}) => c.call(m, u, b, { 'X-CSRF-Token': me.data.csrf, ...h });
  assert.equal((await call('GET', '/api/my/summary', null, { 'X-Shop': 'second-chair' })).data.points.balance, 50);
  const atA = (await call('GET', '/api/my/summary')).data;
  assert.equal(atA.points.balance, 0);
  assert.deepEqual(atA.pointsByShop.map((p) => [p.shopId, p.balance]), [[B, 50]]);
  assert.ok(atA.bookings.some((b) => b.shop === 'Second Chair'), 'visits from every shop are listed');
  // Shop A's reward cannot be paid with shop B's points; shop B's can.
  assert.equal((await call('POST', '/api/redemptions', { rewardId: 1 })).status, 409);
  assert.equal((await call('POST', '/api/redemptions', { rewardId: ids.rewardB })).status, 200);
  const red = row('SELECT * FROM redemptions WHERE customer_id = ?', ids.custB);
  assert.equal(red.shop_id, B);
  assert.equal((await oa.call('POST', `/api/owner/redemptions/${red.id}/grant`)).status, 404);
  assert.ok((await oa.call('GET', '/api/owner/redemptions')).data.redemptions.every((x) => x.id !== red.id));
  assert.equal((await ob.call('POST', `/api/owner/redemptions/${red.id}/grant`)).status, 200);
  // Shop A's money report did not move; shop B's did.
  assert.equal((await oa.call('GET', '/api/owner/report')).data.totals.revenue, before);
  const month = today().slice(0, 7);
  assert.equal((await ob.call('GET', `/api/owner/report?month=${month}`)).data.totals.revenue, 800);
  // Shop B's owner got the booking alert; shop A's owner did not.
  assert.ok(row('SELECT COUNT(*) AS n FROM notifications WHERE user_id = ?', ids.ownerB).n >= 1);
  assert.equal(row('SELECT COUNT(*) AS n FROM notifications WHERE user_id = ?', ids.ownerA).n, notesA);
  // The admin sees each shop's report on request.
  const admin = client(); await admin.login('admin@s.local', 'admin');
  assert.equal((await admin.call('GET', `/api/admin/report?month=${month}`, null, { 'X-Shop': String(B) })).data.totals.revenue, 800);
});

test('every row made for shop B is stamped with shop B', () => {
  const shopOfBarber = (t) => app.db.prepare(`SELECT COUNT(*) AS n FROM ${t} x JOIN barbers b ON b.id = x.barber_id WHERE b.id = ? AND x.shop_id != ?`).get(ids.barberB, B).n;
  for (const t of ['bookings', 'blocks']) assert.equal(shopOfBarber(t), 0, t);
  assert.equal(row("SELECT COUNT(*) AS n FROM promos WHERE code = 'BEEONLY' AND shop_id != ?", B).n, 0);
  assert.equal(row('SELECT COUNT(*) AS n FROM gift_cards WHERE shop_id = ?', B).n, 1);
  assert.equal(row('SELECT shop_id FROM users WHERE id = ?', ids.ownerB).shop_id, B);
});

test('moving an owner to another shop signs them out and changes what they see', async () => {
  const admin = client(); await admin.login('admin@s.local', 'admin');
  const oa = client(); await oa.login('owner-a@s.local');
  assert.equal((await admin.call('PATCH', `/api/admin/users/${ids.ownerA}`, { shopId: B })).status, 200);
  assert.equal((await oa.call('GET', '/api/owner/catalog')).status, 401, 'old session ended');
  await oa.login('owner-a@s.local');
  assert.equal((await oa.call('GET', '/api/owner/catalog')).data.shop.id, B);
  assert.equal((await admin.call('PATCH', `/api/admin/users/${ids.ownerA}`, { shopId: 1 })).status, 200);
});
