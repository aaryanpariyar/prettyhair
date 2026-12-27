// Tests for the money-making features: deals and promo codes, referrals, waitlist, gift cards, money report.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createApp } from '../src/app.js';
import { testConfig, stop, dropDbs } from './helpers.js';
import { hashPassword } from '../src/security.js';
import { shopNow, addDays, dow } from '../src/time.js';

let app, base;
const cfg = await testConfig();

before(async () => {
  app = await createApp(cfg);
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${app.server.address().port}`;
  const add = async (role, email) => await app.db.prepare('INSERT INTO users (role, name, email, phone, password_hash) VALUES (?, ?, ?, ?, ?)').run(role, role + ' user', email, '9800000000', await hashPassword('correct-horse-1'));
  await add('admin', 'admin@g.local');
  await add('owner', 'owner@g.local');
});
after(async () => { await stop(app); await dropDbs(); });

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
  return {
    call,
    async login(email, scope = 'auth') { const r = await call('POST', `/api/${scope}/login`, { email, password: 'correct-horse-1' }); csrf = (await call('GET', `/api/${scope}/me`)).data.csrf; return r; },
    async register(email, extra = {}) { const r = await call('POST', '/api/auth/register', { name: 'Test Person', email, phone: '9811111111', password: 'secret-pass-99', ...extra }); csrf = (await call('GET', '/api/auth/me')).data.csrf; return r; },
  };
}
const today = () => shopNow('Asia/Kathmandu').date;
const tomorrow = () => addDays(today(), 1);
const uidOf = async (email) => (await app.db.prepare('SELECT id FROM users WHERE email = ?').get(email)).id;
const pastVisit = async (uid, ref, price = 500) => Number((await app.db.prepare(`INSERT INTO bookings (shop_id, ref, customer_id, barber_id, service_id, service, date, start_min, mins, price, points)
  VALUES (1, ?, ?, 1, 1, 'Haircut', ?, 540, 30, ?, 40)`).run(ref, uid, addDays(today(), -1), price)).lastInsertRowid);

// The seeded menu is in paisa: a haircut is Rs 500 = 50000.
test('an automatic deal lowers the price only inside its window, and shows publicly', async () => {
  const owner = client(); await owner.login('owner@g.local');
  const d = dow(tomorrow());
  const made = await owner.call('POST', '/api/owner/promos', { name: 'Quiet mornings', kind: 'percent', value: 20, days: [d], from: '09:00', to: '11:00' });
  assert.equal(made.status, 200);
  const pub = await client().call('GET', '/api/public/shop');
  assert.ok(pub.data.deals.some((x) => x.name === 'Quiet mornings'));

  const c = client(); await c.register('deal@g.local');
  const inside = await c.call('POST', '/api/bookings', { barberId: 2, serviceId: 1, date: tomorrow(), start: 540 });
  assert.equal(inside.status, 200);
  assert.equal(inside.data.booking.price, 40000);
  assert.equal(inside.data.booking.discount, 10000);
  assert.equal(inside.data.booking.listPrice, 50000);
  const outside = await c.call('POST', '/api/bookings', { barberId: 2, serviceId: 1, date: tomorrow(), start: 720 });
  assert.equal(outside.data.booking.price, 50000, 'no discount at noon');
  await owner.call('PATCH', `/api/owner/promos/${made.data.id}`, { active: false });
  assert.ok(!(await client().call('GET', '/api/public/shop')).data.deals.some((x) => x.name === 'Quiet mornings'));
});

test('promo codes: validated, once per customer, capped, and only for first visits when set', async () => {
  const owner = client(); await owner.login('owner@g.local');
  assert.equal((await owner.call('POST', '/api/owner/promos', { name: 'Bad', code: 'no spaces', kind: 'amount', value: 50 })).status, 400);
  assert.equal((await owner.call('POST', '/api/owner/promos', { name: 'Flyer', code: 'flyer50', kind: 'amount', value: 5000, maxUses: 2 })).status, 200);
  assert.equal((await owner.call('POST', '/api/owner/promos', { name: 'Dup', code: 'FLYER50', kind: 'amount', value: 10 })).status, 409);
  assert.equal((await owner.call('POST', '/api/owner/promos', { name: 'Welcome', code: 'HELLO', kind: 'percent', value: 50, firstVisit: true })).status, 200);

  const a = client(); await a.register('codeA@g.local');
  const q = await a.call('GET', `/api/promos/quote?service=1&date=${tomorrow()}&start=600&code=nope`);
  assert.equal(q.data.codeError, 'That code is not valid.');
  assert.equal((await a.call('POST', '/api/bookings', { barberId: 2, serviceId: 1, date: tomorrow(), start: 600, promoCode: 'nope' })).status, 400);
  const ok = await a.call('POST', '/api/bookings', { barberId: 2, serviceId: 1, date: tomorrow(), start: 600, promoCode: 'Flyer50' });
  assert.equal(ok.status, 200);
  assert.equal(ok.data.booking.price, 45000);
  assert.match(ok.data.booking.promo, /FLYER50/);
  assert.equal((await a.call('POST', '/api/bookings', { barberId: 2, serviceId: 1, date: tomorrow(), start: 660, promoCode: 'FLYER50' })).status, 400, 'once per customer');
  assert.equal((await a.call('POST', '/api/bookings', { barberId: 2, serviceId: 1, date: tomorrow(), start: 660, promoCode: 'HELLO' })).status, 400, 'not a first visit any more');

  const b = client(); await b.register('codeB@g.local');
  assert.equal((await b.call('POST', '/api/bookings', { barberId: 2, serviceId: 1, date: tomorrow(), start: 780, promoCode: 'FLYER50' })).status, 200);
  const c = client(); await c.register('codeC@g.local');
  const full = await c.call('GET', `/api/promos/quote?service=1&date=${tomorrow()}&start=750&code=FLYER50`);
  assert.equal(full.data.codeError, 'That code has been fully used.');
  const hello = await c.call('POST', '/api/bookings', { barberId: 2, serviceId: 1, date: tomorrow(), start: 750, promoCode: 'HELLO' });
  assert.equal(hello.data.booking.price, 25000, 'first-visit code works for a new customer');
});

test('referrals: both get points once, after the friend\'s first finished visit', async () => {
  const a = client(); await a.register('ref-a@g.local');
  const { referral } = (await a.call('GET', '/api/my/summary')).data;
  assert.match(referral.code, /^[A-Z0-9]{7}$/);
  const b = client(); await b.register('ref-b@g.local', { ref: referral.code.toLowerCase() });
  assert.equal((await client().register('ref-c@g.local', { ref: 'ZZZZZZZ' })).status, 200, 'a bad code does not block sign-up');
  assert.equal((await a.call('GET', '/api/my/summary')).data.referral.joined, 1);

  const owner = client(); await owner.login('owner@g.local');
  const v1 = await pastVisit(await uidOf('ref-b@g.local'), 'REF001');
  const done = await owner.call('POST', `/api/bookings/${v1}/status`, { status: 'completed' });
  assert.equal(done.data.referral, 100);
  assert.equal((await a.call('GET', '/api/my/summary')).data.points.balance, 100);
  assert.equal((await b.call('GET', '/api/my/summary')).data.points.balance, 140, 'visit points plus welcome bonus');
  const v2 = await pastVisit(await uidOf('ref-b@g.local'), 'REF002');
  await owner.call('POST', `/api/bookings/${v2}/status`, { status: 'completed' });
  assert.equal((await a.call('GET', '/api/my/summary')).data.points.balance, 100, 'paid only once');
  const note = await app.db.prepare('SELECT title FROM notifications WHERE user_id = ? ORDER BY id DESC').get(await uidOf('ref-a@g.local'));
  assert.match(note.title, /thanks for the invite/);
});

test('waitlist: a cancellation pings the people waiting for that day', async () => {
  const waiter = client(); await waiter.register('wait@g.local');
  const day = addDays(today(), 2);
  assert.equal((await waiter.call('POST', '/api/waitlist', { barberId: null, serviceId: 1, date: day })).status, 200);
  assert.equal((await waiter.call('POST', '/api/waitlist', { barberId: null, serviceId: 1, date: day })).status, 200, 'joining twice is fine');
  assert.equal((await waiter.call('GET', '/api/my/summary')).data.waitlist.length, 1);
  assert.equal((await waiter.call('POST', '/api/waitlist', { serviceId: 1, date: addDays(today(), -1) })).status, 400);

  const other = client(); await other.register('canceller@g.local');
  const bk = await other.call('POST', '/api/bookings', { barberId: 1, serviceId: 1, date: day, start: 600 });
  assert.equal(bk.status, 200);
  assert.equal((await app.db.prepare('SELECT COUNT(*) AS n FROM notifications WHERE user_id = ?').get(await uidOf('wait@g.local'))).n, 0, 'a new booking does not ping');
  assert.equal((await other.call('POST', `/api/bookings/${bk.data.booking.id}/cancel`)).status, 200);
  const n = await app.db.prepare('SELECT title, url FROM notifications WHERE user_id = ?').get(await uidOf('wait@g.local'));
  assert.match(n.title, /chair just opened/);
  assert.equal(n.url, `/app#book?b=1&s=1&d=${day}`);
  const w = (await waiter.call('GET', '/api/my/summary')).data.waitlist[0];
  assert.ok(w.notifiedAt);
  assert.equal((await waiter.call('DELETE', `/api/waitlist/${w.id}`)).status, 200);
  assert.equal((await other.call('DELETE', `/api/waitlist/${w.id}`)).status, 404);
});

test('gift cards: sold, checked publicly, spent, never below zero, cancelled', async () => {
  const owner = client(); await owner.login('owner@g.local');
  const cust = client(); await cust.register('gift@g.local');
  assert.equal((await cust.call('POST', '/api/owner/giftcards', { amount: 1000 })).status, 403);
  const made = await owner.call('POST', '/api/owner/giftcards', { amount: 1000, buyer: 'Mum', recipient: 'Sam' });
  assert.equal(made.status, 200);
  const { code, id } = made.data.card;
  assert.match(code, /^[A-Z0-9]{4}-[A-Z0-9]{4}$/);
  const pub = await client().call('GET', '/api/public/giftcard?code=' + code.toLowerCase().replace('-', ' '));
  assert.deepEqual([pub.data.balance, pub.data.valid], [1000, true]);
  assert.equal((await client().call('GET', '/api/public/giftcard?code=AAAA-AAAA')).status, 404);
  assert.equal((await owner.call('POST', `/api/owner/giftcards/${id}/use`, { amount: 600, note: 'Cut and beard' })).data.balance, 400);
  assert.equal((await owner.call('POST', `/api/owner/giftcards/${id}/use`, { amount: 500 })).status, 409);
  assert.equal((await owner.call('POST', `/api/owner/giftcards/${id}/use`, { amount: 100, ref: 'NOPE00' })).status, 404);
  const list = await owner.call('GET', '/api/owner/giftcards?q=Sam');
  assert.equal(list.data.cards[0].balance, 400);
  assert.equal(list.data.totals.outstanding, 400);
  assert.equal((await owner.call('POST', `/api/owner/giftcards/${id}/void`, {})).status, 200);
  assert.equal((await client().call('GET', '/api/public/giftcard?code=' + code)).data.valid, false);
  assert.equal((await owner.call('POST', `/api/owner/giftcards/${id}/use`, { amount: 1 })).status, 409);
  const hist = await owner.call('GET', `/api/owner/giftcards/${id}`);
  assert.deepEqual(hist.data.moves.map((m) => m.kind), ['void', 'use', 'issue']);
});

test('money report counts what was actually paid, and admin sees it too', async () => {
  const owner = client(); await owner.login('owner@g.local');
  const uid = await uidOf('gift@g.local');
  const bid = await pastVisit(uid, 'REP001', 500);
  await app.db.prepare('UPDATE bookings SET price = 400, list_price = 500, discount = 100 WHERE id = ?').run(bid);
  await owner.call('POST', `/api/bookings/${bid}/status`, { status: 'completed' });
  const month = addDays(today(), -1).slice(0, 7), paidMonth = today().slice(0, 7);
  const before = (await owner.call('GET', `/api/owner/report?month=${paidMonth}`)).data.totals.revenue;
  // Finishing the visit is not money in; recording the payment is.
  assert.equal((await owner.call('POST', `/api/bookings/${bid}/payments`, { amount: 400, method: 'cash' })).status, 200);
  const paid = await owner.call('GET', `/api/owner/report?month=${paidMonth}`);
  assert.equal(paid.data.totals.revenue, before + 400);
  const r = await owner.call('GET', `/api/owner/report?month=${month}`);
  assert.equal(r.status, 200);
  assert.ok(r.data.totals.discounts >= 100);
  assert.equal(r.data.months.length, 6);
  assert.equal(r.data.months.at(-1).month, month);
  assert.ok(r.data.barbers.length >= 1);
  assert.equal((await owner.call('GET', '/api/owner/report?month=2026-13')).status, 400);
  const barberLike = client(); await barberLike.register('nosy@g.local');
  assert.equal((await barberLike.call('GET', '/api/owner/report')).status, 403);
  const admin = client(); await admin.login('admin@g.local', 'admin');
  assert.equal((await admin.call('GET', `/api/admin/report?month=${month}`)).data.totals.revenue, r.data.totals.revenue);
  assert.equal((await admin.call('GET', '/api/admin/promos')).status, 200);
  assert.equal((await admin.call('GET', '/api/admin/giftcards')).status, 200);
});
