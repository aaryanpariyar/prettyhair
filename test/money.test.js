// The owner's money: today, insights, expenses and profit, commission and payouts, cash closing, VAT report, goals.
// Every figure is checked against the database directly.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';
import { hashPassword } from '../src/security.js';
import { shopNow, addDays } from '../src/time.js';
import { commissionOf, goalStatus, periodRange } from '../src/money.js';
import { testConfig, stop, dropDbs } from './helpers.js';

const PW = 'correct-horse-1';
let app, base, S, owner, today, me, gita, svcA, svcB;
const row = async (sql, ...a) => await app.db.prepare(sql).get(...a);
const run = async (sql, ...a) => await app.db.prepare(sql).run(...a);

function client() {
  let cookie = '', csrf = '';
  const call = async (method, url, body) => {
    const h = { 'Content-Type': 'application/json', Origin: base };
    if (cookie) h.Cookie = cookie;
    if (csrf && method !== 'GET') h['X-CSRF-Token'] = csrf;
    const r = await fetch(base + url, { method, headers: h, body: body ? JSON.stringify(body) : undefined, redirect: 'manual' });
    for (const c of r.headers.getSetCookie?.() || []) { const kv = c.split(';')[0]; cookie = kv.endsWith('=') ? '' : kv; }
    const raw = Buffer.from(await r.arrayBuffer());
    let data = {}; try { data = JSON.parse(raw.toString()); } catch { /* not json */ }
    return { status: r.status, data, raw, type: r.headers.get('content-type') };
  };
  const me2 = async (scope) => { csrf = (await call('GET', `/api/${scope}/me`)).data.csrf; };
  return {
    call,
    async login(email, scope = 'auth', pw = PW) { await call('POST', `/api/${scope}/login`, { email, password: pw }); await me2(scope); },
    async firstLogin(email, temp) { await this.login(email, 'auth', temp); assert.equal((await call('POST', '/api/auth/password', { current: temp, next: PW })).status, 200); await me2('auth'); },
  };
}
const ok = (r) => { assert.ok(r.status === 200, `${r.status} ${JSON.stringify(r.data)}`); return r.data; };
const day = (n) => addDays(today, n);
// A booking for today: made for tomorrow at the desk, then brought to today so the test does not depend on the clock.
async function todays(barberId, serviceId, phone, start = 600) {
  const b = ok(await owner.call('POST', '/api/desk/bookings', { barberId, serviceId, date: day(1), start, name: 'Guest ' + phone.slice(-3), phone })).bookings[0];
  await run('UPDATE bookings SET date = ? WHERE id = ?', today, b.id);
  return b;
}
const pay = (bookingId, total, extra = {}) => owner.call('POST', '/api/checkout', { bookingId, items: [], payments: [{ method: 'cash', amount: total }], ...extra });

before(async () => {
  app = await createApp(await testConfig());
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${app.server.address().port}`;
  await run("INSERT INTO users (role, name, email, password_hash) VALUES ('admin', 'Ada', 'admin@m.local', ?)", await hashPassword(PW));
  const a = client(); await a.login('admin@m.local', 'admin');
  S = ok(await a.call('POST', '/api/admin/clients', { name: 'Money Cuts', preset: 'barbershop', ownerName: 'Ram', ownerEmail: 'ram@m.local', ownerPassword: 'money-cuts-2026' })).id;
  owner = client(); await owner.firstLogin('ram@m.local', 'money-cuts-2026');
  ok(await owner.call('PUT', '/api/owner/shop', { open: '09:00', close: '18:00', closedDays: [] }));
  today = shopNow((await row('SELECT tz FROM shops WHERE id = ?', S)).tz).date;
  const cat = ok(await owner.call('GET', '/api/owner/catalog'));
  me = cat.barbers[0].id;
  gita = ok(await owner.call('POST', '/api/owner/barbers', { name: 'Gita' })).id;
  ok(await owner.call('PATCH', `/api/owner/barbers/${gita}`, { active: true }));
  [svcA, svcB] = cat.services;
});
after(async () => { await stop(app); await dropDbs(); });

test('the rules: commission precedence, goal status and periods', () => {
  const rules = [{ barber_id: null, service_id: null, kind: 'percent', value: 4000 }, { barber_id: 7, service_id: null, kind: 'percent', value: 5000 },
    { barber_id: null, service_id: 3, kind: 'fixed', value: 20000 }, { barber_id: 7, service_id: 3, kind: 'fixed', value: 30000 }];
  assert.equal(commissionOf(rules, 1, 1, 100000), 40000, 'business default');
  assert.equal(commissionOf(rules, 7, 1, 100000), 50000, 'the person');
  assert.equal(commissionOf(rules, 1, 3, 100000), 20000, 'the service beats the person');
  assert.equal(commissionOf(rules, 7, 3, 100000), 30000, 'person and service beats both');
  assert.equal(commissionOf([], 7, 3, 100000), 0);
  assert.deepEqual(periodRange('week', '2026-12-24'), { starts: '2026-12-20', ends: '2026-12-26' });
  assert.deepEqual(periodRange('month', '2026-02-10'), { starts: '2026-02-01', ends: '2026-02-28' });
  const g = { metric: 'revenue', target: 3000, starts: '2026-06-01', ends: '2026-06-30' };
  assert.equal(goalStatus(g, 1000, '2026-06-10').status, 'on_track', '1000 by day 10 of 30 is on pace');
  assert.equal(goalStatus(g, 850, '2026-06-10').status, 'at_risk');
  assert.equal(goalStatus(g, 500, '2026-06-10').status, 'behind');
  assert.equal(goalStatus(g, 1000, '2026-06-10').pace, 96, '2000 over the 21 days left (today included), rounded up');
  assert.equal(goalStatus(g, 3000, '2026-07-01').status, 'hit');
  assert.equal(goalStatus({ ...g, metric: 'avg_ticket' }, 2800, '2026-06-02').status, 'at_risk');
});

test('checkout money flows to staff pay: commission rules, tips, extra services, payouts', async () => {
  ok(await owner.call('PUT', '/api/owner/commissions', { rules: [{ kind: 'percent', value: 4000 }, { barberId: gita, serviceId: svcB.id, kind: 'fixed', value: 20000 }] }));
  assert.equal((await owner.call('PUT', '/api/owner/commissions', { rules: [{ kind: 'percent', value: 4000 }, { kind: 'fixed', value: 1 }] })).status, 400, 'one rule per person and service');
  const b1 = await todays(me, svcA.id, '9801100001', 600);
  ok(await pay(b1.id, b1.price + 10000, { tip: 10000 }));
  const b2 = await todays(gita, svcB.id, '9801100002', 660);
  // Gita also does an extra service at the counter, paid by card.
  ok(await owner.call('POST', '/api/checkout', { bookingId: b2.id, items: [{ kind: 'service', serviceId: svcA.id, barberId: gita }], payments: [{ method: 'esewa', amount: b2.price + svcA.price }] }));

  const pay1 = ok(await owner.call('GET', `/api/owner/payouts?range=custom&from=${today}&to=${today}`)).staff;
  const mine = pay1.find((x) => x.barberId === me), hers = pay1.find((x) => x.barberId === gita);
  assert.deepEqual([mine.services, mine.serviceRevenue, mine.commission, mine.tips], [1, b1.price, Math.round(b1.price * 0.4), 10000]);
  assert.deepEqual([hers.services, hers.serviceRevenue, hers.commission, hers.tips], [2, b2.price + svcA.price, 20000 + Math.round(svcA.price * 0.4), 0]);
  // Against the database: the service money counted equals completed booking prices plus extra service lines.
  const raw = await row(`SELECT (SELECT SUM(price) FROM bookings WHERE shop_id = ? AND status = 'completed' AND date = ?)
      + (SELECT COALESCE(SUM(amount), 0) FROM sale_items WHERE shop_id = ? AND kind = 'service' AND NOT for_booking) AS n`, S, today, S);
  assert.equal(mine.serviceRevenue + hers.serviceRevenue, Number(raw.n));

  ok(await owner.call('POST', '/api/owner/payouts', { barberId: gita, amount: 15000 }));
  const after1 = ok(await owner.call('GET', `/api/owner/payouts?range=custom&from=${today}&to=${today}`)).staff.find((x) => x.barberId === gita);
  assert.deepEqual([after1.paid, after1.owed], [15000, hers.payout - 15000]);
  const csv = await owner.call('GET', `/api/owner/payouts?range=custom&from=${today}&to=${today}&format=csv`);
  assert.match(csv.type, /text\/csv/); assert.match(csv.raw.toString(), /Gita,2,/);
});

test('today at a glance and the deeper dashboard numbers match the database', async () => {
  const b3 = await todays(me, svcA.id, '9801100003', 720);
  ok(await owner.call('POST', `/api/bookings/${b3.id}/status`, { status: 'noshow' }));
  const t = ok(await owner.call('GET', '/api/owner/today'));
  const raw = await row(`SELECT SUM(CASE kind WHEN 'payment' THEN amount ELSE -amount END) AS n, SUM(amount) FILTER (WHERE method = 'cash') AS cash FROM payments WHERE shop_id = ?`, S);
  assert.deepEqual([t.revenue, t.cash, t.digital], [Number(raw.n), Number(raw.cash), Number(raw.n) - Number(raw.cash)]);
  assert.deepEqual([t.bookings, t.completed, t.noshows], [3, 2, 1], 'no-shows count as bookings, cancellations do not');
  assert.equal(t.forecast.soFar >= t.revenue, true);

  const i = ok(await owner.call('GET', `/api/owner/insights?range=custom&from=${today}&to=${today}`));
  assert.deepEqual(i.noshows, { count: 1, lost: b3.price });
  assert.equal(i.newVsReturning.new + i.newVsReturning.returning, Number(raw.n));
  assert.equal(i.categories.reduce((n, c) => n + c.revenue, 0), Number(raw.n));
  assert.equal(i.staffHours, 18, 'two people, nine hours each');
  const used = await row("SELECT SUM(mins) AS n FROM bookings WHERE shop_id = ? AND date = ? AND status IN ('booked','completed')", S, today);
  assert.equal(i.utilisation, Math.round((Number(used.n) / (18 * 60)) * 1000) / 10);
  assert.ok(i.heat.length && i.lastYear.revenue === 0);
  assert.equal(i.topCustomers.length, 2);
});

test('expenses, monthly bills entered once, profit by month, CSV and PDF', async () => {
  ok(await owner.call('POST', '/api/owner/expenses', { day: today, category: 'electricity', amount: 250000, note: 'NEA bill' }));
  assert.equal((await owner.call('POST', '/api/owner/expenses', { day: today, category: 'casino', amount: 1 })).status, 400);
  const start = addDays(today.slice(0, 8) + '01', -40).slice(0, 8) + '01'; // the first of two months back
  const rent = ok(await owner.call('POST', '/api/owner/recurring', { category: 'rent', amount: 3000000, starts: start, dayOfMonth: 1 })).id;
  await app.moneyJobs(); await app.moneyJobs();
  assert.equal((await row('SELECT COUNT(*) AS n FROM expenses WHERE recurring_id = ?', rent)).n, 3, 'three months of rent, however often the job runs');
  ok(await owner.call('PATCH', `/api/owner/recurring/${rent}`, { active: false }));

  const months = ok(await owner.call('GET', '/api/owner/profit?months=3')).months;
  const m = months.at(-1);
  const raw = await row(`SELECT (SELECT SUM(CASE kind WHEN 'payment' THEN amount ELSE -amount END) FROM payments WHERE shop_id = ?) AS rev,
    (SELECT SUM(amount) FROM expenses WHERE shop_id = ? AND day >= ?) AS cost`, S, S, today.slice(0, 8) + '01');
  assert.deepEqual([m.revenue, m.expenses, m.profit], [Number(raw.rev), Number(raw.cost), Number(raw.rev) - Number(raw.cost)]);
  assert.equal(months[0].expenses, 3000000, 'two months back: only rent');
  const csv = await owner.call('GET', '/api/owner/profit?months=3&format=csv');
  assert.match(csv.raw.toString(), new RegExp(`${m.month},${m.revenue / 100},${m.expenses / 100}`));
  const p = await owner.call('GET', '/api/owner/profit?months=12&format=pdf');
  assert.equal(p.type, 'application/pdf'); assert.equal(p.raw.subarray(0, 5).toString(), '%PDF-');
  const list = ok(await owner.call('GET', `/api/owner/expenses?range=month`));
  assert.equal(list.total, Number(raw.cost));
});

test('cash closing: expected is opening cash plus cash taken less cash refunded', async () => {
  const d = ok(await owner.call('GET', '/api/owner/daybook'));
  const raw = await row("SELECT SUM(amount) FILTER (WHERE kind = 'payment') AS i, COALESCE(SUM(amount) FILTER (WHERE kind = 'refund'), 0) AS o FROM payments WHERE shop_id = ? AND method = 'cash'", S);
  assert.deepEqual([d.cashIn, d.cashOut], [Number(raw.i), Number(raw.o)]);
  const c = ok(await owner.call('POST', '/api/owner/daybook', { float: 500000, counted: 500000 + d.cashIn - 5000, note: 'short by 50' }));
  assert.deepEqual([c.expected, c.difference], [500000 + d.cashIn, -5000]);
  assert.equal((await owner.call('POST', '/api/owner/daybook', { counted: 1 })).status, 409, 'a day closes once');
  assert.equal(ok(await owner.call('GET', `/api/owner/daybook?date=${day(1)}`)).suggestedFloat, 500000 + d.cashIn - 5000);
  assert.equal((await owner.call('POST', '/api/owner/daybook', { date: day(1), counted: 0 })).status, 400, 'not a future day');
});

test('VAT sales report draws VAT out of VAT-inclusive takings', async () => {
  ok(await owner.call('PUT', '/api/owner/business', { vatBp: 1300 }));
  const r = await owner.call('GET', `/api/owner/vat-report?range=custom&from=${today}&to=${today}`);
  const net = Number((await row("SELECT SUM(CASE kind WHEN 'payment' THEN amount ELSE -amount END) AS n FROM payments WHERE shop_id = ?", S)).n);
  const vat = Math.round((net * 1300) / 11300);
  assert.match(r.raw.toString(), new RegExp(`Total,${net / 100},0,${net / 100},${(net - vat) / 100},${vat / 100}`));
});

test('goals: progress from real numbers, one per period, alerts once, repeats, suggestions, leaderboard', async () => {
  const revenue = Number((await row("SELECT SUM(CASE kind WHEN 'payment' THEN amount ELSE -amount END) AS n FROM payments WHERE shop_id = ?", S)).n);
  ok(await owner.call('POST', '/api/owner/goals', { metric: 'revenue', period: 'month', target: revenue * 2 }));
  assert.equal((await owner.call('POST', '/api/owner/goals', { metric: 'revenue', period: 'month', target: 5 })).status, 409);
  ok(await owner.call('POST', '/api/owner/goals', { metric: 'staff_revenue', barberId: gita, period: 'week', target: 100 }));
  assert.equal((await owner.call('POST', '/api/owner/goals', { metric: 'staff_revenue', period: 'week', target: 100 })).status, 400, 'staff goals name the person');
  let g = ok(await owner.call('GET', '/api/owner/goals'));
  const rev = g.current.find((x) => x.metric === 'revenue');
  assert.deepEqual([rev.actual, rev.done], [revenue, 50]);
  assert.equal(g.current.find((x) => x.metric === 'staff_revenue').status, 'on_track');

  await app.moneyJobs(); await app.moneyJobs();
  const notes = ok(await owner.call('GET', '/api/notes')).items.map((n) => n.title);
  assert.equal(notes.filter((t) => /Halfway to your revenue goal/.test(t)).length, 1, 'once, however often the job runs');
  assert.equal(notes.filter((t) => /Goal reached: staff revenue/.test(t)).length, 1);

  // A repeating goal that ended yesterday makes the next one.
  await run("INSERT INTO goals (shop_id, metric, period, starts, ends, target, repeat) VALUES (?, 'bookings', 'day', ?, ?, 4, true)", S, day(-1), day(-1));
  await app.moneyJobs();
  assert.ok(await row("SELECT 1 AS x FROM goals WHERE shop_id = ? AND metric = 'bookings' AND starts = ? AND target = 4 AND repeat", S, today));
  g = ok(await owner.call('GET', '/api/owner/goals'));
  assert.equal(g.history.find((x) => x.metric === 'bookings').status, 'missed');

  // Suggestions come from the last three full months.
  const last = addDays(today.slice(0, 8) + '01', -1);
  const sale = (await run('INSERT INTO sales (shop_id, subtotal, total, created_at) VALUES (?, 100000, 100000, ?)', S, `${last}T06:00:00Z`)).lastInsertRowid;
  await run("INSERT INTO payments (shop_id, sale_id, kind, amount, method, created_at) VALUES (?, ?, 'payment', 100000, 'cash', ?)", S, sale, `${last}T06:00:00Z`);
  g = ok(await owner.call('GET', '/api/owner/goals'));
  assert.deepEqual([g.suggestions.revenue.basis, g.suggestions.revenue.month], [100000, 110000]);

  // The leaderboard, and the owner hiding it.
  const lb = g.leaderboard;
  assert.equal(lb[0].name, 'Gita');
  ok(await owner.call('PUT', '/api/owner/business', { leaderboard: false }));
  assert.equal(ok(await owner.call('GET', '/api/staff/leaderboard')).on, false);
});
