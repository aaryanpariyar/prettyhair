// Platform Admin: clients, plans, invoices, payments to the platform and the finance dashboard.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';
import { hashPassword } from '../src/security.js';
import { addMonths, subscriptionInvoice, mrrMovements, runBilling, canUse, platformToday } from '../src/billing.js';
import { pdf } from '../src/pdf.js';
import { addDays } from '../src/time.js';
import { testConfig, stop, dropDbs } from './helpers.js';

const PW = 'correct-horse-1';
let app, base;
const row = async (sql, ...a) => await app.db.prepare(sql).get(...a);

before(async () => {
  app = await createApp(await testConfig());
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${app.server.address().port}`;
  await app.db.prepare("INSERT INTO users (role, name, email, password_hash) VALUES ('admin', 'Ada', 'admin@p.local', ?)").run(await hashPassword(PW));
});
after(async () => { await stop(app); await dropDbs(); });

function client() {
  let cookie = '', csrf = '';
  const call = async (method, url, body, headers = {}) => {
    const h = { 'Content-Type': 'application/json', Origin: base, ...headers };
    if (cookie) h.Cookie = cookie;
    if (csrf && method !== 'GET') h['X-CSRF-Token'] = csrf;
    const r = await fetch(base + url, { method, headers: h, body: body ? JSON.stringify(body) : undefined, redirect: 'manual' });
    for (const c of r.headers.getSetCookie?.() || []) { const kv = c.split(';')[0]; cookie = kv.endsWith('=') ? '' : kv; }
    const raw = Buffer.from(await r.arrayBuffer());
    let data = {}; try { data = JSON.parse(raw.toString()); } catch { /* not json */ }
    return { status: r.status, data, raw, headers: r.headers };
  };
  return {
    call,
    async login(email, scope = 'auth', pw = PW) { const r = await call('POST', `/api/${scope}/login`, { email, password: pw }); csrf = (await call('GET', `/api/${scope}/me`)).data.csrf; return r; },
    async refresh(scope = 'auth') { csrf = (await call('GET', `/api/${scope}/me`)).data.csrf; },
  };
}
const admin = async () => { const a = client(); await a.login('admin@p.local', 'admin'); return a; };

// ---------- pure billing rules ----------
const STARTER = { id: 1, name: 'Starter', monthly_paisa: 99900, annual_paisa: 999000 };
const GROWTH = { id: 2, name: 'Growth', monthly_paisa: 169900, annual_paisa: 1699000 };
const BRANCH = { id: 9, name: 'Extra branch', price_paisa: 79900 };
const sub = (x) => ({ cycle: 'month', status: 'active', custom_paisa: null, custom_until: null, free_months: 0, extra_branches: 0, ...x });

test('months add up like a calendar, never spilling into the next month', () => {
  assert.equal(addMonths('2026-01-31', 1), '2026-02-28');
  assert.equal(addMonths('2028-01-31', 1), '2028-02-29');
  assert.equal(addMonths('2026-11-15', 2), '2027-01-15');
  assert.equal(addMonths('2026-03-31', -1), '2026-02-28');
  assert.equal(addMonths('2026-05-10', 12), '2027-05-10');
});

test('subscription invoices: plan price, VAT, free months, price locks and extra branches', () => {
  let i = subscriptionInvoice(sub(), STARTER, BRANCH, '2026-05-10', 0);
  assert.deepEqual([i.end, i.subtotal, i.discount, i.vat, i.total, i.freeUsed], ['2026-06-09', 99900, 0, 0, 99900, 0]);

  i = subscriptionInvoice(sub(), STARTER, BRANCH, '2026-05-10', 1300);
  assert.deepEqual([i.vat, i.total], [12987, 112887], '13% of NPR 999 is NPR 129.87');

  // A free month: the plan line is shown and discounted in full; the extra branch is still charged, with VAT on it.
  i = subscriptionInvoice(sub({ free_months: 2, extra_branches: 1 }), STARTER, BRANCH, '2026-05-10', 1300);
  assert.deepEqual([i.subtotal, i.discount, i.vat, i.total, i.freeUsed], [179800, 99900, 10387, 90287, 1]);

  // A founding-customer price lock holds until its end date, then the plan price comes back.
  const locked = sub({ custom_paisa: 50000, custom_until: '2026-06-30' });
  assert.equal(subscriptionInvoice(locked, STARTER, BRANCH, '2026-06-30', 0).total, 50000);
  assert.equal(subscriptionInvoice(locked, STARTER, BRANCH, '2026-07-01', 0).total, 99900);
  assert.equal(subscriptionInvoice(sub({ custom_paisa: 0 }), STARTER, BRANCH, '2030-01-01', 0).total, 0, 'a custom price with no end lasts');

  // Yearly: 10 x monthly, free months make the year longer, branches are charged for every month of it.
  i = subscriptionInvoice(sub({ cycle: 'year', free_months: 2, extra_branches: 1 }), GROWTH, BRANCH, '2026-01-15', 0);
  assert.deepEqual([i.end, i.lines[0].amount, i.lines[1].qty, i.lines[1].amount, i.discount, i.freeUsed], ['2027-03-14', 1699000, 14, 14 * 79900, 0, 2]);
});

test('MRR movements: new, expansion, contraction and churn always add up to the change in MRR', () => {
  const months = ['2026-01', '2026-02', '2026-03', '2026-04'];
  const rows = [
    { month: '2026-01', shop: 1, mrr: 100 }, { month: '2026-02', shop: 1, mrr: 100 }, { month: '2026-03', shop: 1, mrr: 150 },
    { month: '2026-02', shop: 2, mrr: 50 }, { month: '2026-03', shop: 2, mrr: 30 }, { month: '2026-04', shop: 2, mrr: 30 },
    { month: '2026-01', shop: 3, mrr: 20 },
  ];
  const m = mrrMovements(rows, months);
  assert.deepEqual(m.map((x) => [x.month, x.mrr, x.new, x.expansion, x.contraction, x.churned, x.net, x.paying]), [
    ['2026-02', 150, 50, 0, 0, 20, 30, 2],
    ['2026-03', 180, 0, 50, 20, 0, 30, 2],
    ['2026-04', 30, 0, 0, 0, 150, -150, 1],
  ]);
  for (const x of m) assert.equal(x.net, x.new + x.expansion - x.contraction - x.churned);
  assert.equal(m[0].churnRate, 0.5, 'one of two paying clients left in February');
});

test('the PDF writer produces a well-formed file', () => {
  const b = pdf([{ text: 'Invoice (BF-1) \\ done', x: 50, y: 800 }, { text: 'Rs 1,699.00', x: 545, y: 780, font: 'm', right: true }, { line: [50, 770, 545, 770] }]).toString('latin1');
  assert.ok(b.startsWith('%PDF-1.4') && b.trimEnd().endsWith('%%EOF'));
  const xref = Number(/startxref\n(\d+)/.exec(b)[1]);
  assert.equal(b.slice(xref, xref + 4), 'xref');
  const offsets = [...b.slice(xref).matchAll(/^(\d{10}) 00000 n $/gm)].map((x) => Number(x[1]));
  offsets.forEach((o, i) => assert.equal(b.slice(o, o + `${i + 1} 0 obj`.length), `${i + 1} 0 obj`));
  assert.ok(b.includes('(Invoice \\(BF-1\\) \\\\ done) Tj'), 'brackets and backslashes are escaped');
});

// ---------- the admin panel ----------
test('a new client: trial, profile, owner login and onboarding checklist', async () => {
  const a = await admin();
  const starter = (await row("SELECT id FROM plans WHERE code = 'starter'")).id;
  const r = await a.call('POST', '/api/admin/clients', { name: 'Lake Salon', preset: 'salon', city: 'Pokhara', ownerName: 'Sita', tags: 'pilot, founding customer',
    planId: starter, ownerEmail: 'sita@lake.local', ownerPassword: 'lake-salon-2026' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const id = r.data.id;
  const c = (await a.call('GET', '/api/admin/clients')).data.clients.find((x) => x.id === id);
  assert.deepEqual([c.status, c.plan, c.kind, c.city, c.tags, c.trialEnds, c.perMonth], ['trial', 'Starter', 'salon', 'Pokhara', ['pilot', 'founding customer'], addDays(platformToday(), 14), 0]);
  // The salon preset brings a menu with guessed prices (not counted until confirmed); the owner is the first staff member.
  assert.deepEqual(c.checklist, { menu: false, staff: true, hours: false, shared: false, booked: false });
  assert.ok((await row('SELECT COUNT(*) AS n FROM services WHERE shop_id = ? AND NOT price_set', id)).n > 3);
  assert.deepEqual(await row('SELECT preset, word, team_mode, step_min FROM shops WHERE id = ?', id), { preset: 'salon', word: 'client', team_mode: 'team', step_min: 15 });
  assert.equal((await a.call('GET', `/api/admin/clients/${id}`)).data.invoices.length, 0, 'nothing is invoiced during the trial');
  assert.equal((await a.call('POST', '/api/admin/clients', { name: 'Dup', slug: 'lake-salon' })).status, 409);
  assert.equal((await a.call('POST', '/api/admin/clients', { name: 'Bad', kind: 'casino' })).status, 400);

  // The owner signs in, sets hours, adds a service and a barber: the checklist follows.
  const o = client(); await o.login('sita@lake.local', 'auth', 'lake-salon-2026');
  const pw = await o.call('POST', '/api/auth/password', { current: 'lake-salon-2026', next: PW });
  assert.equal(pw.status, 200, JSON.stringify(pw.data));
  await o.refresh();
  const hrs = await o.call('PUT', '/api/owner/shop', { open: '10:00', close: '18:00' });
  assert.equal(hrs.status, 200, JSON.stringify(hrs.data));
  const svc = await o.call('POST', '/api/owner/services', { name: 'Cut', mins: 30, price: 600, points: 0 });
  assert.equal(svc.status, 200, JSON.stringify(svc.data));
  assert.equal((await o.call('POST', '/api/owner/barbers', { name: 'Gita' })).status, 200);
  const after = (await a.call('GET', '/api/admin/clients')).data.clients.find((x) => x.id === id);
  assert.deepEqual([after.checklist.menu, after.checklist.staff, after.checklist.hours], [true, true, true]);
  assert.ok(after.lastActive, 'last owner sign-in is shown');

  // Profile edits are audited with old and new values.
  assert.equal((await a.call('PATCH', `/api/admin/clients/${id}`, { city: 'Kathmandu', panVat: '123456789' })).status, 200);
  const log = await row("SELECT detail FROM audit WHERE action = 'client.changed' ORDER BY id DESC LIMIT 1");
  assert.match(log.detail, /"city":\["Pokhara","Kathmandu"\]/);

  // Owners never reach the platform admin.
  assert.equal((await o.call('GET', '/api/admin/clients')).status, 401);
  assert.equal((await o.call('GET', '/api/admin/finance')).status, 401);
});

test('plan limits and feature unlocks come from data, through one check', async () => {
  const a = await admin();
  const starter = await row("SELECT * FROM plans WHERE code = 'starter'");
  const id = (await a.call('POST', '/api/admin/clients', { name: 'Tiny Cuts', planId: starter.id })).data.id;
  assert.equal(await canUse(app.db, id, 'loyalty'), false);
  assert.equal((await a.call('PUT', `/api/admin/clients/${id}/subscription`, { unlocks: ['loyalty'] })).status, 200);
  assert.equal(await canUse(app.db, id, 'loyalty'), true, 'a manual unlock');
  assert.equal(await canUse(app.db, id, 'custom_domain'), false);
  assert.equal(await canUse(app.db, 1, 'custom_domain'), true, 'the existing shop keeps every feature');

  assert.equal((await a.call('PUT', `/api/admin/plans/${starter.id}`, { maxStaff: 1 })).status, 200);
  const shop = { 'X-Shop': String(id) };
  assert.equal((await a.call('POST', '/api/admin/barbers', { name: 'One' }, shop)).status, 200);
  const r = await a.call('POST', '/api/admin/barbers', { name: 'Two' }, shop);
  assert.equal(r.status, 409);
  assert.match(r.data.error, /Starter plan allows 1 staff/);
  assert.equal((await a.call('PUT', `/api/admin/plans/${starter.id}`, { maxStaff: 2 })).status, 200);
  assert.match((await row("SELECT detail FROM audit WHERE action = 'plan.changed' ORDER BY id DESC LIMIT 1")).detail, /"max_staff":\[1,2\]/);
  assert.equal((await a.call('PUT', `/api/admin/plans/${starter.id}`, { features: ['teleport'] })).status, 400);
});

test('invoices: one per period even when billing runs race, and payments settle them', async () => {
  const a = await admin();
  const growth = (await row("SELECT id FROM plans WHERE code = 'growth'")).id;
  const id = (await a.call('POST', '/api/admin/clients', { name: 'Hill Spa', kind: 'spa', planId: growth, trialDays: 0 })).data.id;
  let inv = (await a.call('GET', `/api/admin/clients/${id}`)).data.invoices;
  assert.equal(inv.length, 1, 'no trial: the first month is invoiced at once');
  assert.deepEqual([inv[0].total, inv[0].periodStart, inv[0].status], [169900, platformToday(), 'open']);
  assert.match(inv[0].number, /^BF-\d{4}-\d{4}$/);

  // Billing restarted three months back: four runs at once still make each missed period exactly once.
  const start = addMonths(platformToday(), -3);
  await app.db.prepare("UPDATE invoices SET status = 'void' WHERE shop_id = ?").run(id);
  await app.db.prepare('UPDATE subscriptions SET next_invoice_on = ? WHERE shop_id = ?').run(start, id);
  const made = await Promise.all([1, 2, 3, 4].map(() => runBilling(app.db)));
  assert.equal(made.reduce((s, n) => s + n, 0), 4);
  inv = (await a.call('GET', `/api/admin/clients/${id}`)).data.invoices.filter((i) => i.status !== 'void').reverse();
  assert.deepEqual(inv.map((i) => i.periodStart), [0, 1, 2, 3].map((k) => addMonths(start, k)), 'contiguous periods, none twice');
  assert.equal(new Set(inv.map((i) => i.number)).size, 4);
  assert.equal(await runBilling(app.db), 0, 'nothing left to invoice');
  assert.equal((await row("SELECT COUNT(*) AS n FROM invoices WHERE shop_id = 1")).n, 0, 'the existing shop is not invoiced until its billing start is set');

  // Catch-up invoices are dated today; one left unpaid past its due date is overdue.
  await app.db.prepare('UPDATE invoices SET due_on = ? WHERE id = ?').run(addDays(platformToday(), -10), inv[0].id);
  const first = (await a.call('GET', `/api/admin/clients/${id}`)).data.invoices.find((i) => i.id === inv[0].id);
  assert.deepEqual([first.overdue, first.daysLate], [true, 10]);
  const pay = (body) => a.call('POST', '/api/admin/payments', { invoiceId: first.id, ...body });
  assert.equal((await pay({ amountPaisa: 100000, method: 'khalti' })).status, 400, 'wallet payments need a reference');
  assert.equal((await pay({ amountPaisa: 100000, method: 'cash' })).status, 200);
  assert.equal((await pay({ amountPaisa: 70000, method: 'cash' })).status, 409, 'cannot pay more than is owed');
  const pending = (await pay({ amountPaisa: 69900, method: 'esewa', reference: 'ES-77', status: 'pending' })).data.id;
  let one = (await a.call('GET', `/api/admin/clients/${id}`)).data.invoices.find((i) => i.id === first.id);
  assert.deepEqual([one.status, one.paid, one.balance], ['open', 100000, 69900], 'pending money does not count');
  assert.equal((await a.call('PATCH', `/api/admin/payments/${pending}`, { status: 'paid' })).status, 200);
  one = (await a.call('GET', `/api/admin/clients/${id}`)).data.invoices.find((i) => i.id === first.id);
  assert.deepEqual([one.status, one.balance], ['paid', 0]);
  assert.equal((await a.call('PATCH', `/api/admin/payments/${pending}`, { status: 'pending' })).status, 400);
  assert.equal((await a.call('PATCH', `/api/admin/payments/${pending}`, { status: 'refunded' })).status, 200);
  one = (await a.call('GET', `/api/admin/clients/${id}`)).data.invoices.find((i) => i.id === first.id);
  assert.deepEqual([one.status, one.balance], ['open', 69900], 'a refund opens the invoice again');
  assert.equal((await a.call('POST', `/api/admin/invoices/${first.id}/void`)).status, 409, 'paid money must be refunded before voiding');

  // A one-off SMS pack with VAT switched on, and its PDF.
  assert.equal((await a.call('PUT', '/api/admin/platform', { vatOn: true, sellerName: 'BookFlow Pvt Ltd', sellerPan: '609999999' })).status, 200);
  const sms = await row("SELECT id FROM addons WHERE code = 'sms_500'");
  const oneoff = (await a.call('POST', '/api/admin/invoices', { shopId: id, lines: [{ addonId: sms.id, qty: 2 }] })).data.id;
  const o = await row('SELECT * FROM invoices WHERE id = ?', oneoff);
  assert.deepEqual([o.subtotal_paisa, o.vat_bp, o.vat_paisa, o.total_paisa], [120000, 1300, 15600, 135600]);
  const file = await a.call('GET', `/api/admin/invoices/${oneoff}/pdf`);
  assert.equal(file.headers.get('content-type'), 'application/pdf');
  const text = file.raw.toString('latin1');
  assert.ok(text.startsWith('%PDF') && text.includes(o.number) && text.includes('TAX INVOICE') && text.includes('Rs 1,356.00'));
  assert.equal((await a.call('PUT', '/api/admin/platform', { vatOn: false })).status, 200);
  assert.equal((await a.call('POST', '/api/admin/invoices', { shopId: id, lines: [] })).status, 400);
});

test('every finance dashboard figure matches a raw SQL check', async () => {
  const a = await admin();
  await a.call('POST', '/api/admin/expenses', { category: 'hosting', amountPaisa: 250000, note: 'Railway' });
  const gone = (await a.call('POST', '/api/admin/expenses', { category: 'ads', amountPaisa: 100 })).data.id;
  assert.equal((await a.call('DELETE', `/api/admin/expenses/${gone}`)).status, 200);
  const f = (await a.call('GET', '/api/admin/finance')).data;
  const month = platformToday().slice(0, 7), cur = f.months.at(-1);
  assert.equal(cur.month, month);
  const n = async (sql, ...p) => Number((await row(sql, ...p)).n);
  const monthEnd = addDays(addMonths(month + '-01', 1), -1);
  // Every subscription invoice in these tests is monthly, so this month's MRR is the plain sum of the ones covering its last day.
  assert.equal(f.now.mrr, await n(`SELECT COALESCE(SUM(subtotal_paisa - discount_paisa), 0) AS n FROM invoices
    WHERE kind = 'subscription' AND status <> 'void' AND period_start <= ? AND period_end >= ?`, monthEnd, monthEnd));
  assert.ok(f.now.mrr > 0);
  assert.equal(f.now.arr, f.now.mrr * 12);
  assert.equal(cur.invoiced, await n("SELECT COALESCE(SUM(total_paisa), 0) AS n FROM invoices WHERE status <> 'void' AND to_char(issued_on, 'YYYY-MM') = ?", month));
  assert.equal(cur.collected, await n("SELECT COALESCE(SUM(amount_paisa), 0) AS n FROM platform_payments WHERE status = 'paid' AND to_char(paid_on, 'YYYY-MM') = ?", month));
  assert.equal(cur.costs, 250000);
  assert.equal(cur.costs, await n("SELECT COALESCE(SUM(amount_paisa), 0) AS n FROM platform_expenses WHERE to_char(spent_on, 'YYYY-MM') = ?", month));
  assert.equal(cur.profit, cur.collected - cur.vat - cur.costs);
  const owed = `SELECT i.due_on, i.total_paisa - COALESCE((SELECT SUM(amount_paisa) FROM platform_payments p WHERE p.invoice_id = i.id AND p.status = 'paid'), 0) AS b
    FROM invoices i WHERE i.status = 'open'`;
  assert.equal(f.now.outstanding, await n(`SELECT COALESCE(SUM(b), 0) AS n FROM (${owed}) x WHERE b > 0`));
  assert.equal(f.now.overdue, await n(`SELECT COALESCE(SUM(b), 0) AS n FROM (${owed}) x WHERE b > 0 AND due_on < ?`, platformToday()));
  assert.equal(f.ageing.reduce((s, x) => s + x.amount, 0), f.now.outstanding);
  assert.equal(f.now.clients.trial, await n("SELECT COUNT(*) AS n FROM subscriptions x JOIN shops s ON s.id = x.shop_id WHERE x.status = 'trial' AND s.active = 1 AND s.archived_at IS NULL"));
  assert.equal(f.planMix.reduce((s, x) => s + x.clients, 0), f.now.clients.active + f.now.clients.trial + f.now.clients.suspended);
  for (const m of f.months) assert.equal(m.net, m.new + m.expansion - m.contraction - m.churned, m.month);
  assert.equal(f.cohorts.at(-1).month, month);
});

test('suspend, archive and restore within 30 days; data is never deleted', async () => {
  const a = await admin();
  const id = (await a.call('POST', '/api/admin/clients', { name: 'Old Barber', trialDays: 0 })).data.id;
  assert.equal((await a.call('POST', `/api/admin/clients/${id}/status`, { action: 'archive' })).status, 200);
  let c = (await a.call('GET', `/api/admin/clients/${id}`)).data;
  assert.deepEqual([c.client.status, c.subscription.status, c.subscription.nextInvoiceOn, c.client.canRestore], ['archived', 'cancelled', null, true]);
  assert.notEqual((await client().call('GET', '/api/public/shop?shop=old-barber')).data.shop.id, id, 'the booking page is gone');
  assert.equal((await a.call('POST', `/api/admin/clients/${id}/status`, { action: 'reactivate' })).status, 409, 'restore first');
  assert.equal((await a.call('POST', `/api/admin/clients/${id}/status`, { action: 'restore' })).status, 200);
  c = (await a.call('GET', `/api/admin/clients/${id}`)).data;
  assert.equal(c.client.status, 'suspended', 'restored clients come back suspended');
  assert.equal(c.invoices.length, 1, 'its invoices are still there');
  assert.equal((await a.call('POST', `/api/admin/clients/${id}/status`, { action: 'archive' })).status, 200);
  await app.db.prepare("UPDATE shops SET archived_at = now() - interval '31 days' WHERE id = ?").run(id);
  assert.equal((await a.call('POST', `/api/admin/clients/${id}/status`, { action: 'restore' })).status, 409);
  assert.ok(await row('SELECT 1 FROM shops WHERE id = ?', id), 'still in the database');
});

test('log in as a business: single-use link, banner, logged actions, password left alone', async () => {
  const a = await admin();
  const bare = (await a.call('POST', '/api/admin/clients', { name: 'No Owner Yet' })).data.id;
  assert.equal((await a.call('POST', `/api/admin/clients/${bare}/impersonate`)).status, 409);
  const id = (await a.call('POST', '/api/admin/clients', { name: 'Ring Road Cuts', ownerEmail: 'ram@ring.local', ownerPassword: 'ring-road-2026' })).data.id;
  const { url } = (await a.call('POST', `/api/admin/clients/${id}/impersonate`)).data;
  const s = client();
  const enter = await s.call('GET', url);
  assert.equal(enter.status, 302);
  assert.equal(enter.headers.get('location'), '/app');
  await s.refresh();
  const me = (await s.call('GET', '/api/auth/me')).data.user;
  assert.deepEqual([me.email, me.support], ['ram@ring.local', true]);
  assert.equal((await s.call('PUT', '/api/owner/shop', { notice: 'Closed Saturday' })).status, 200);
  const adminId = (await row("SELECT id FROM users WHERE email = 'admin@p.local'")).id;
  const log = await row("SELECT * FROM audit WHERE action = 'support.action' ORDER BY id DESC LIMIT 1");
  assert.equal(log.user_id, adminId, 'logged under the admin');
  assert.match(log.detail, new RegExp(`PUT /api/owner/shop as user #\\d+ shop #${id}`));
  assert.equal((await s.call('POST', '/api/auth/password', { current: 'ring-road-2026', next: 'hijacked-pass-1' })).status, 403);
  assert.equal((await client().call('GET', url)).status, 400, 'the link works once');
  const sess = await row('SELECT expires_at - created_at AS ttl FROM sessions WHERE impersonator = ?', adminId);
  assert.equal(Number(sess.ttl), 60 * 60_000, 'support sessions end after an hour');
});
