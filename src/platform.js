// Platform Admin: client businesses, plans, subscriptions, invoices, payments to the platform and its finance dashboard.
// Every route here is for the platform admin only. Money is integer paisa (NPR x 100).
import { addDays, isDate } from './time.js';
import { HttpError, bad, str, int, bool, email, phone, website, newToken, sha256 } from './security.js';
import {
  FEATURES, platformToday, addMonths, cyclePrice, monthlyPrice, mrrMovements, insertInvoice, runBilling, settle, vatOf,
} from './billing.js';
import { invoicePdf } from './pdf.js';
import { applyPreset, checkPreset, PRESET_KIND } from './presets.js';

const ADMIN = { auth: 'admin' };
const conflict = (m) => new HttpError(409, m);
const notFound = (m = 'Not found.') => new HttpError(404, m);
const KINDS = ['barbershop', 'salon', 'spa', 'clinic', 'gym', 'tutor', 'other'];
const METHODS = ['cash', 'bank', 'esewa', 'khalti', 'fonepay', 'other'];
const COSTS = ['hosting', 'sms', 'ads', 'salaries', 'other'];
const MAX_PAISA = 100_000_000_00; // NPR 10 crore
const paisa = (v, name, min = 0) => int(v, name, { min, max: MAX_PAISA });
const day = (v, name) => { if (!isDate(v)) throw bad(`${name} must be a date.`); return v; };
const optDay = (v, name) => (v === null || v === '' || v === undefined ? null : day(v, name));
const pick = (v, list, name) => { if (!list.includes(v)) throw bad(`Pick a valid ${name}.`); return v; };
// For the audit log: the fields that changed, as { field: [old, new] }.
const diff = (a, b) => JSON.stringify(Object.fromEntries(Object.keys(b).filter((k) => JSON.stringify(a[k]) !== JSON.stringify(b[k])).map((k) => [k, [a[k], b[k]]])));

// archived > suspended > the subscription's own state.
const STATUS = `CASE WHEN s.archived_at IS NOT NULL THEN 'archived' WHEN s.active = 0 THEN 'suspended'
  WHEN x.status = 'cancelled' THEN 'cancelled' WHEN x.status = 'trial' THEN 'trial' ELSE 'active' END`;
// Open invoices with what is still owed on each.
const BALANCES = `SELECT i.id, i.shop_id, i.due_on, i.total_paisa - COALESCE((SELECT SUM(p.amount_paisa) FROM platform_payments p
  WHERE p.invoice_id = i.id AND p.status = 'paid'), 0) AS balance FROM invoices i WHERE i.status = 'open'`;
const INVOICE = `SELECT i.*, sh.name AS shop, COALESCE((SELECT SUM(p.amount_paisa) FROM platform_payments p WHERE p.invoice_id = i.id AND p.status = 'paid'), 0) AS paid
  FROM invoices i JOIN shops sh ON sh.id = i.shop_id`;

export async function registerPlatform(app, { q, audit, makeLogin, shopSlug, shopOf, activeShopIds, events, rate }) {
  const { router: r, db, sessions } = app;
  const tx = (fn) => db.tx(fn);

  const branchAddon = () => q("SELECT * FROM addons WHERE code = 'extra_branch'").get();
  const invoiceOut = (i, today) => ({
    id: i.id, shopId: i.shop_id, shop: i.shop, number: i.number, kind: i.kind, periodStart: i.period_start, periodEnd: i.period_end,
    issuedOn: i.issued_on, dueOn: i.due_on, subtotal: i.subtotal_paisa, discount: i.discount_paisa, discountNote: i.discount_note,
    vatBp: i.vat_bp, vat: i.vat_paisa, total: i.total_paisa, paid: i.paid, note: i.note, status: i.status,
    balance: i.status === 'void' ? 0 : Math.max(0, i.total_paisa - i.paid),
    overdue: i.status === 'open' && i.due_on < today,
    daysLate: i.status === 'open' && i.due_on < today ? Math.round((Date.parse(today) - Date.parse(i.due_on)) / 864e5) : 0,
  });
  const paymentOut = (p) => ({ id: p.id, shopId: p.shop_id, shop: p.shop, invoiceId: p.invoice_id, number: p.number, amount: p.amount_paisa,
    method: p.method, reference: p.reference, status: p.status, paidOn: p.paid_on, note: p.note, by: p.by, at: p.created_at });
  const PAYMENTS = `SELECT p.*, sh.name AS shop, i.number, u.name AS by FROM platform_payments p JOIN shops sh ON sh.id = p.shop_id
    LEFT JOIN invoices i ON i.id = p.invoice_id LEFT JOIN users u ON u.id = p.created_by`;

  async function clientRow(id) {
    const s = await q(`SELECT s.*, ${STATUS} AS status FROM shops s LEFT JOIN subscriptions x ON x.shop_id = s.id WHERE s.id = ?`).get(id);
    if (!s) throw notFound('No such client.');
    return s;
  }

  // ---------- clients ----------
  // shortcut: the whole list goes to the browser, which searches and filters it; page it on the server past a few thousand clients.
  r.add('GET', '/api/admin/clients', ADMIN, async () => {
    const today = platformToday(), branch = await branchAddon();
    const rows = await q(`SELECT s.id, s.slug, s.name, s.kind, s.city, s.owner_name, s.phone, s.email, s.tags, s.salesperson, s.created_at,
        s.archived_at, s.hours_set, ${STATUS} AS status, x.cycle, x.status AS sub_status, x.next_invoice_on, x.trial_ends, x.custom_paisa,
        x.custom_until, x.extra_branches, x.free_months, p.id AS plan_id, p.name AS plan, p.monthly_paisa, p.annual_paisa,
        (SELECT MAX(u.last_login_at) FROM users u WHERE u.shop_id = s.id AND u.role = 'owner') AS last_active,
        EXISTS (SELECT 1 FROM services v WHERE v.shop_id = s.id AND v.active = 1 AND v.price_set) AS menu,
        EXISTS (SELECT 1 FROM barbers b WHERE b.shop_id = s.id AND b.removed = 0) AS staff,
        EXISTS (SELECT 1 FROM events e WHERE e.shop_id = s.id AND e.name = 'shop_viewed') AS shared,
        EXISTS (SELECT 1 FROM bookings k WHERE k.shop_id = s.id) AS booked,
        COALESCE((SELECT SUM(b.balance) FROM (${BALANCES}) b WHERE b.shop_id = s.id AND b.due_on < ?), 0) AS overdue
      FROM shops s LEFT JOIN subscriptions x ON x.shop_id = s.id LEFT JOIN plans p ON p.id = x.plan_id ORDER BY s.id`).all(today);
    return {
      today,
      clients: rows.map((c) => ({
        id: c.id, slug: c.slug, name: c.name, kind: c.kind, city: c.city, ownerName: c.owner_name, phone: c.phone, email: c.email,
        tags: c.tags, salesperson: c.salesperson, createdAt: c.created_at, archivedAt: c.archived_at, status: c.status,
        plan: c.plan, planId: c.plan_id, cycle: c.cycle, nextInvoiceOn: c.next_invoice_on, trialEnds: c.trial_ends,
        perMonth: c.plan_id ? monthlyPrice({ ...c, status: c.sub_status }, c, branch, today) : 0,
        lastActive: c.last_active, overdue: c.overdue,
        checklist: { menu: c.menu, staff: c.staff, hours: c.hours_set, shared: c.shared, booked: c.booked },
      })),
    };
  });

  // Profile fields from the request, over the current row's (snake_case) values.
  const profile = (b, cur = {}) => {
    const v = (k, col, fn, empty = '') => (b[k] !== undefined ? fn(b[k]) : cur[col] ?? empty);
    return {
      kind: v('kind', 'kind', (x) => pick(x, KINDS, 'business type'), 'barbershop'),
      owner_name: v('ownerName', 'owner_name', (x) => str(x, 'Owner name', { max: 60, required: false })),
      phone: v('phone', 'phone', (x) => phone(x, false)),
      email: v('email', 'email', (x) => (x ? email(x) : '')),
      address: v('address', 'address', (x) => str(x, 'Address', { max: 160, required: false })),
      city: v('city', 'city', (x) => str(x, 'City', { max: 60, required: false })),
      pan_vat: v('panVat', 'pan_vat', (x) => str(x, 'PAN/VAT number', { max: 20, required: false })),
      notes: v('notes', 'notes', (x) => str(x, 'Notes', { max: 2000, required: false })),
      tags: v('tags', 'tags', (x) => [...new Set((Array.isArray(x) ? x : String(x).split(',')).map((t) => str(t, 'Tag', { max: 30, required: false }).trim()).filter(Boolean))].slice(0, 10), []),
      website: v('website', 'website', website),
      salesperson: v('salesperson', 'salesperson', (x) => str(x, 'Salesperson', { max: 60, required: false })),
    };
  };

  r.add('POST', '/api/admin/clients', ADMIN, async (ctx) => {
    const b = ctx.body, name = str(b.name, 'Business name', { max: 60 });
    // A preset fills in the rules and a starting menu. Without one the business starts empty.
    const preset = b.preset ? str(b.preset, 'Preset', { max: 30 }) : null;
    if (preset && !await q('SELECT 1 FROM presets WHERE code = ?').get(preset)) throw bad('Pick a business type.');
    const slug = await shopSlug(b.slug, name), p = profile(preset ? { kind: PRESET_KIND[preset] ?? 'other', ...b } : b);
    const planId = b.planId !== undefined ? int(b.planId, 'Plan', { min: 1 }) : (await q("SELECT id FROM plans WHERE active ORDER BY sort, id LIMIT 1").get())?.id;
    if (!planId || !await q('SELECT 1 FROM plans WHERE id = ? AND active').get(planId)) throw bad('Pick a plan.');
    const cycle = b.cycle !== undefined ? pick(b.cycle, ['month', 'year'], 'billing cycle') : 'month';
    const trialDays = b.trialDays !== undefined ? int(b.trialDays, 'Trial days', { min: 0, max: 90 }) : 14;
    const today = platformToday(), trialEnds = trialDays ? addDays(today, trialDays) : null;
    const id = await tx(async () => {
      // A new business starts with the first shop's hours and rules and an empty menu.
      const base = await shopOf((await activeShopIds())[0] ?? 1);
      const sid = (await q(`INSERT INTO shops (slug, name, open_min, close_min, closed_days, tz, currency, step_min, booking_days, cancel_hours, max_upcoming,
          remind_days, ref_points, kind, owner_name, phone, email, address, city, pan_vat, notes, tags, salesperson, website)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(slug, name, base.open, base.close, JSON.stringify(base.closedDays),
        base.tz, base.currency, base.step, base.bookingDays, base.cancelHours, base.maxUpcoming, base.remindDays, base.refPoints,
        p.kind, p.owner_name, p.phone, p.email, p.address, p.city, p.pan_vat, p.notes, p.tags, p.salesperson, p.website)).lastInsertRowid;
      await q('INSERT INTO subscriptions (shop_id, plan_id, cycle, status, trial_ends, next_invoice_on, started_on) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(sid, planId, cycle, trialDays ? 'trial' : 'active', trialEnds, trialEnds ?? today, today);
      if (preset) await applyPreset(q, sid, preset);
      if (b.ownerEmail) {
        const owner = await makeLogin(ctx, 'owner', p.owner_name || name, b.ownerEmail, b.ownerPassword, p.phone, sid);
        // The owner is the first staff member, so the calendar has a column and online booking works on day one.
        await q('INSERT INTO barbers (shop_id, name, user_id, active) VALUES (?, ?, ?, 1)').run(sid, p.owner_name || name, owner);
      }
      return sid;
    });
    await audit(ctx, 'client.created', `#${id} ${slug} ${preset} plan ${planId} ${cycle} trial ${trialDays}d`);
    // A client with no trial owes its first period now.
    if (!trialDays) await runBilling(db);
    return { id, slug };
  });

  r.add('GET', '/api/admin/clients/:id', ADMIN, async (ctx) => {
    const s = await clientRow(int(ctx.params.id, 'Client', { min: 1 })), today = platformToday();
    const sub = await q('SELECT * FROM subscriptions WHERE shop_id = ?').get(s.id);
    const plan = sub && await q('SELECT * FROM plans WHERE id = ?').get(sub.plan_id);
    return {
      today,
      client: {
        id: s.id, slug: s.slug, name: s.name, kind: s.kind, ownerName: s.owner_name, phone: s.phone, email: s.email, address: s.address,
        city: s.city, panVat: s.pan_vat, notes: s.notes, tags: s.tags, salesperson: s.salesperson, website: s.website, status: s.status,
        archivedAt: s.archived_at, createdAt: s.created_at,
        canRestore: !!s.archived_at && Date.parse(s.archived_at) > Date.now() - 30 * 864e5,
      },
      subscription: sub && {
        planId: sub.plan_id, plan: plan.name, cycle: sub.cycle, status: sub.status, trialEnds: sub.trial_ends, nextInvoiceOn: sub.next_invoice_on,
        customPaisa: sub.custom_paisa, customUntil: sub.custom_until, freeMonths: sub.free_months, extraBranches: sub.extra_branches,
        unlocks: sub.unlocks, startedOn: sub.started_on, cancelledOn: sub.cancelled_on,
        cyclePrice: cyclePrice(sub, plan, today), perMonth: monthlyPrice(sub, plan, await branchAddon(), today),
        features: [...new Set([...plan.features, ...sub.unlocks])], limits: { staff: plan.max_staff, branches: plan.max_branches + sub.extra_branches, sms: plan.sms_included },
      },
      owners: await q("SELECT id, name, COALESCE(username, email) AS email, active, last_login_at AS \"lastLogin\" FROM users WHERE shop_id = ? AND role = 'owner' ORDER BY id").all(s.id),
      invoices: (await q(`${INVOICE} WHERE i.shop_id = ? ORDER BY i.id DESC`).all(s.id)).map((i) => invoiceOut(i, today)),
      payments: (await q(`${PAYMENTS} WHERE p.shop_id = ? ORDER BY p.id DESC`).all(s.id)).map(paymentOut),
    };
  });

  r.add('PATCH', '/api/admin/clients/:id', ADMIN, async (ctx) => {
    const s = await clientRow(int(ctx.params.id, 'Client', { min: 1 }));
    const name = ctx.body.name !== undefined ? str(ctx.body.name, 'Business name', { max: 60 }) : s.name;
    const slug = ctx.body.slug !== undefined ? await shopSlug(ctx.body.slug, name, s.id) : s.slug;
    const p = profile(ctx.body, s);
    await q(`UPDATE shops SET name = ?, slug = ?, kind = ?, owner_name = ?, phone = ?, email = ?, address = ?, city = ?, pan_vat = ?, notes = ?, tags = ?, salesperson = ?, website = ?
      WHERE id = ?`).run(name, slug, p.kind, p.owner_name, p.phone, p.email, p.address, p.city, p.pan_vat, p.notes, p.tags, p.salesperson, p.website, s.id);
    await audit(ctx, 'client.changed', `#${s.id} ${diff(s, { name, slug, ...p })}`);
    events.emit('shop', { shopId: s.id });
    return { ok: true };
  });

  // Suspend and archive hide the public booking page; the data stays. Archived clients can be restored for 30 days.
  r.add('POST', '/api/admin/clients/:id/status', ADMIN, async (ctx) => {
    const s = await clientRow(int(ctx.params.id, 'Client', { min: 1 }));
    const action = pick(ctx.body.action, ['suspend', 'reactivate', 'archive', 'restore'], 'action');
    const closing = action === 'suspend' || action === 'archive';
    if (closing && s.active && (await activeShopIds()).length <= 1) throw conflict('Keep at least one business open.');
    await tx(async () => {
      if (action === 'suspend') await q('UPDATE shops SET active = 0 WHERE id = ?').run(s.id);
      else if (action === 'reactivate') {
        if (s.archived_at) throw conflict('Restore this client first.');
        await q('UPDATE shops SET active = 1 WHERE id = ?').run(s.id);
      } else if (action === 'archive') {
        if (s.archived_at) throw conflict('Already archived.');
        await q('UPDATE shops SET active = 0, archived_at = now() WHERE id = ?').run(s.id);
        await q("UPDATE subscriptions SET status = 'cancelled', next_invoice_on = NULL, cancelled_on = ? WHERE shop_id = ?").run(platformToday(), s.id);
      } else {
        if (!s.archived_at) throw conflict('This client is not archived.');
        // Comes back suspended, so reactivating it (and restarting billing) is a choice made on purpose.
        const n = (await q("UPDATE shops SET archived_at = NULL WHERE id = ? AND archived_at > now() - interval '30 days'").run(s.id)).changes;
        if (!n) throw conflict('The 30-day restore window has passed. The data is kept: ask a developer to restore it.');
      }
    });
    await audit(ctx, `client.${action}`, `#${s.id} ${s.slug}`);
    events.emit('shop', { shopId: s.id });
    return { ok: true };
  });

  r.add('PUT', '/api/admin/clients/:id/subscription', ADMIN, async (ctx) => {
    const s = await clientRow(int(ctx.params.id, 'Client', { min: 1 })), b = ctx.body, today = platformToday();
    const cur = await q('SELECT * FROM subscriptions WHERE shop_id = ?').get(s.id);
    const v = (k, fn, fallback) => (b[k] !== undefined ? fn(b[k]) : fallback);
    const next = {
      plan_id: v('planId', (x) => int(x, 'Plan', { min: 1 }), cur?.plan_id),
      cycle: v('cycle', (x) => pick(x, ['month', 'year'], 'billing cycle'), cur?.cycle ?? 'month'),
      status: v('status', (x) => pick(x, ['trial', 'active', 'cancelled'], 'status'), cur?.status ?? 'active'),
      trial_ends: v('trialEnds', (x) => optDay(x, 'Trial end'), cur?.trial_ends ?? null),
      next_invoice_on: v('nextInvoiceOn', (x) => optDay(x, 'Next invoice date'), cur?.next_invoice_on ?? null),
      custom_paisa: v('customPaisa', (x) => (x === null || x === '' ? null : paisa(x, 'Custom price')), cur?.custom_paisa ?? null),
      custom_until: v('customUntil', (x) => optDay(x, 'Custom price until'), cur?.custom_until ?? null),
      free_months: v('freeMonths', (x) => int(x, 'Free months', { min: 0, max: 36 }), cur?.free_months ?? 0),
      extra_branches: v('extraBranches', (x) => int(x, 'Extra branches', { min: 0, max: 50 }), cur?.extra_branches ?? 0),
      unlocks: v('unlocks', (x) => { if (!Array.isArray(x)) throw bad('Unlocks must be a list.'); return [...new Set(x.map((f) => pick(f, FEATURES, 'feature')))]; }, cur?.unlocks ?? []),
    };
    if (!next.plan_id || !await q('SELECT 1 FROM plans WHERE id = ?').get(next.plan_id)) throw bad('Pick a plan.');
    if (next.status === 'trial' && !next.trial_ends) throw bad('A trial needs an end date.');
    if (next.status === 'cancelled') next.next_invoice_on = null;
    if (next.next_invoice_on && next.next_invoice_on < addDays(today, -366)) throw bad('The next invoice date is too far in the past.');
    const cancelledOn = next.status === 'cancelled' ? (cur?.status === 'cancelled' ? cur.cancelled_on : today) : null;
    const cols = Object.keys(next);
    await q(`INSERT INTO subscriptions (shop_id, ${cols.join(', ')}, cancelled_on) VALUES (?, ${cols.map(() => '?').join(', ')}, ?)
      ON CONFLICT (shop_id) DO UPDATE SET ${cols.map((c) => `${c} = EXCLUDED.${c}`).join(', ')}, cancelled_on = EXCLUDED.cancelled_on`)
      .run(s.id, ...cols.map((c) => next[c]), cancelledOn);
    await audit(ctx, 'subscription.changed', `#${s.id} ${diff(cur ?? {}, next)}`);
    // A period that has already started is invoiced straight away.
    const created = await runBilling(db);
    return { ok: true, invoiced: created };
  });

  // "Log in as this business": a one-minute, single-use link to a support session as the owner. Every change made
  // in it is written to the audit log under the admin's name (see app.js).
  // shortcut: tokens live in this process's memory; move them to the database when running more than one app instance.
  const supportLinks = new Map();
  r.add('POST', '/api/admin/clients/:id/impersonate', ADMIN, async (ctx) => {
    const s = await clientRow(int(ctx.params.id, 'Client', { min: 1 }));
    const owner = await q("SELECT id, email FROM users WHERE shop_id = ? AND role = 'owner' AND active = 1 ORDER BY id LIMIT 1").get(s.id);
    if (!owner) throw conflict('This client has no active owner login yet. Add one under Users.');
    const token = newToken();
    for (const [k, x] of supportLinks) if (x.exp < Date.now()) supportLinks.delete(k);
    supportLinks.set(sha256(token), { admin: ctx.user.id, owner: owner.id, exp: Date.now() + 60_000 });
    await audit(ctx, 'support.started', `#${s.id} ${s.slug} as ${owner.email}`);
    const origin = app.config.adminHost && app.config.origin ? `https://${app.config.origin}` : '';
    return { url: `${origin}/api/support/enter?t=${encodeURIComponent(token)}` };
  });
  r.add('GET', '/api/support/enter', {}, async (ctx) => {
    rate(ctx, 'support', 20, 60 * 60_000);
    const key = sha256(String(ctx.query.get('t') || '')), x = supportLinks.get(key);
    supportLinks.delete(key);
    if (!x || x.exp < Date.now()) throw bad('This support link has expired. Start again from the admin panel.');
    await sessions.create(ctx.res, { id: x.owner }, 'app', ctx.req, ctx.ip, { impersonator: x.admin, ttl: 60 * 60_000 });
    ctx.res.writeHead(302, { Location: '/app' });
    ctx.res.end();
  });

  // ---------- invoices ----------
  r.add('GET', '/api/admin/invoices', ADMIN, async () => {
    const today = platformToday();
    return { today, invoices: (await q(`${INVOICE} ORDER BY i.id DESC LIMIT 2000`).all()).map((i) => invoiceOut(i, today)) };
  });

  r.add('POST', '/api/admin/invoices/run', ADMIN, async (ctx) => {
    const created = await runBilling(db);
    await audit(ctx, 'billing.run', `${created} invoices`);
    return { created };
  });

  // A one-off invoice: an SMS pack, setup, anything not in the plan.
  r.add('POST', '/api/admin/invoices', ADMIN, async (ctx) => {
    const b = ctx.body, s = await clientRow(int(b.shopId, 'Client', { min: 1 })), today = platformToday();
    if (!Array.isArray(b.lines) || !b.lines.length || b.lines.length > 20) throw bad('Add 1 to 20 lines.');
    const lines = [];
    for (const l of b.lines) {
      const qty = int(l.qty ?? 1, 'Quantity', { min: 1, max: 1000 });
      if (l.addonId) {
        const a = await q('SELECT * FROM addons WHERE id = ?').get(int(l.addonId, 'Add-on', { min: 1 }));
        if (!a) throw bad('No such add-on.');
        lines.push({ description: a.name, qty, unit: a.price_paisa, addonId: a.id });
      } else lines.push({ description: str(l.description, 'Line description', { max: 120 }), qty, unit: paisa(l.unitPaisa, 'Price') });
    }
    for (const l of lines) l.amount = l.qty * l.unit;
    const subtotal = lines.reduce((n, l) => n + l.amount, 0);
    const discount = b.discountPaisa ? paisa(b.discountPaisa, 'Discount') : 0;
    if (discount > subtotal) throw bad('The discount is more than the invoice.');
    const p = await q('SELECT * FROM platform').get(), vatBp = p.vat_on ? p.vat_bp : 0, vat = vatOf(subtotal - discount, vatBp);
    const inv = { lines, subtotal, discount, discountNote: str(b.discountNote, 'Discount note', { max: 60, required: false }) || '', vatBp, vat, total: subtotal - discount + vat };
    const due = b.dueOn ? day(b.dueOn, 'Due date') : addDays(today, p.due_days);
    const id = await tx(() => insertInvoice(db, s.id, inv, { kind: 'oneoff', issued: today, due, note: str(b.note, 'Note', { max: 200, required: false }) || '' }));
    await audit(ctx, 'invoice.created', `#${id} client #${s.id} total ${inv.total}`);
    return { id };
  });

  r.add('POST', '/api/admin/invoices/:id/void', ADMIN, async (ctx) => {
    const id = int(ctx.params.id, 'Invoice', { min: 1 });
    await tx(async () => {
      const i = await q(`${INVOICE} WHERE i.id = ?`).get(id);
      if (!i) throw notFound('No such invoice.');
      if (i.status === 'void') return;
      if (await q("SELECT 1 FROM platform_payments WHERE invoice_id = ? AND status IN ('paid', 'pending')").get(id)) throw conflict('Refund or fail its payments first.');
      await q("UPDATE invoices SET status = 'void' WHERE id = ?").run(id);
    });
    await audit(ctx, 'invoice.voided', `#${id}`);
    return { ok: true };
  });

  r.add('GET', '/api/admin/invoices/:id/pdf', ADMIN, async (ctx) => {
    const i = await q(`${INVOICE} WHERE i.id = ?`).get(int(ctx.params.id, 'Invoice', { min: 1 }));
    if (!i) throw notFound('No such invoice.');
    const body = invoicePdf(i, await q('SELECT * FROM invoice_lines WHERE invoice_id = ? ORDER BY id').all(i.id),
      await q('SELECT * FROM shops WHERE id = ?').get(i.shop_id), await q('SELECT * FROM platform').get(), i.paid);
    ctx.res.writeHead(200, { 'Content-Type': 'application/pdf', 'Cache-Control': 'no-store', 'Content-Disposition': `attachment; filename="${i.number}.pdf"` });
    ctx.res.end(body);
  });

  // ---------- payments clients make to the platform ----------
  r.add('GET', '/api/admin/payments', ADMIN, async () => ({ payments: (await q(`${PAYMENTS} ORDER BY p.id DESC LIMIT 2000`).all()).map(paymentOut) }));

  r.add('POST', '/api/admin/payments', ADMIN, async (ctx) => {
    const b = ctx.body, invoiceId = int(b.invoiceId, 'Invoice', { min: 1 });
    const amount = paisa(b.amountPaisa, 'Amount', 1), method = pick(b.method, METHODS, 'payment method');
    const reference = str(b.reference, 'Reference', { max: 80, required: false }) || '';
    if (['bank', 'esewa', 'khalti', 'fonepay'].includes(method) && !reference) throw bad('Add the transaction reference number.');
    const status = b.status !== undefined ? pick(b.status, ['paid', 'pending'], 'status') : 'paid';
    const paidOn = b.paidOn ? day(b.paidOn, 'Payment date') : platformToday();
    const note = str(b.note, 'Note', { max: 160, required: false }) || '';
    const id = await tx(async () => {
      const i = await q(`${INVOICE} WHERE i.id = ?`).get(invoiceId);
      if (!i) throw notFound('No such invoice.');
      if (i.status === 'void') throw conflict('That invoice is void.');
      if (status === 'paid' && amount > i.total_paisa - i.paid) throw conflict(`That is more than the Rs ${(i.total_paisa - i.paid) / 100} still owed on ${i.number}.`);
      const pid = (await q(`INSERT INTO platform_payments (shop_id, invoice_id, amount_paisa, method, reference, status, paid_on, note, created_by)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(i.shop_id, i.id, amount, method, reference, status, paidOn, note, ctx.user.id)).lastInsertRowid;
      await settle(db, i.id);
      return pid;
    });
    await audit(ctx, 'platform.payment', `#${id} invoice #${invoiceId} ${amount} ${method} ${status} ref ${reference}`);
    return { id };
  });

  // Pending becomes paid or failed; paid can be refunded. Nothing else changes once recorded.
  const MOVES = { pending: ['paid', 'failed'], paid: ['refunded'] };
  r.add('PATCH', '/api/admin/payments/:id', ADMIN, async (ctx) => {
    const id = int(ctx.params.id, 'Payment', { min: 1 }), to = pick(ctx.body.status, ['paid', 'failed', 'refunded'], 'status');
    const from = await tx(async () => {
      const p = await q('SELECT * FROM platform_payments WHERE id = ? FOR UPDATE').get(id);
      if (!p) throw notFound('No such payment.');
      if (!MOVES[p.status]?.includes(to)) throw conflict(`A ${p.status} payment cannot become ${to}.`);
      if (to === 'paid') {
        const i = await q(`${INVOICE} WHERE i.id = ?`).get(p.invoice_id);
        if (p.amount_paisa > i.total_paisa - i.paid) throw conflict('That is more than is still owed on the invoice.');
      }
      await q('UPDATE platform_payments SET status = ? WHERE id = ?').run(to, id);
      await settle(db, p.invoice_id);
      return p.status;
    });
    await audit(ctx, 'platform.payment.status', `#${id} ${from} -> ${to}`);
    return { ok: true };
  });

  // ---------- plans, add-ons and platform settings ----------
  const planIn = (b, cur = {}) => {
    const v = (k, fn, c) => (b[k] !== undefined ? fn(b[k]) : c);
    return {
      name: v('name', (x) => str(x, 'Plan name', { max: 40 }), cur.name),
      monthly_paisa: v('monthlyPaisa', (x) => paisa(x, 'Monthly price'), cur.monthly_paisa),
      annual_paisa: v('annualPaisa', (x) => paisa(x, 'Annual price'), cur.annual_paisa),
      max_staff: v('maxStaff', (x) => int(x, 'Max staff', { min: 1, max: 1000 }), cur.max_staff),
      max_branches: v('maxBranches', (x) => int(x, 'Max branches', { min: 1, max: 100 }), cur.max_branches),
      sms_included: v('smsIncluded', (x) => int(x, 'SMS included', { min: 0, max: 100_000 }), cur.sms_included),
      features: v('features', (x) => { if (!Array.isArray(x)) throw bad('Features must be a list.'); return [...new Set(x.map((f) => pick(f, FEATURES, 'feature')))]; }, cur.features ?? []),
      active: v('active', bool, cur.active ?? true),
    };
  };
  // ---------- presets: what each kind of business starts with ----------
  r.add('GET', '/api/admin/presets', ADMIN, async () => ({ presets: await q('SELECT code, name, sort, data FROM presets ORDER BY sort, code').all() }));
  r.add('PUT', '/api/admin/presets/:code', ADMIN, async (ctx) => {
    const cur = await q('SELECT code FROM presets WHERE code = ?').get(ctx.params.code);
    if (!cur) throw new HttpError(404, 'Preset not found.');
    let data;
    try { data = checkPreset(typeof ctx.body.data === 'string' ? JSON.parse(ctx.body.data) : ctx.body.data); } catch (e) { throw bad(e.message); }
    const name = str(ctx.body.name, 'Name', { max: 60 });
    await q('UPDATE presets SET name = ?, data = ? WHERE code = ?').run(name, JSON.stringify(data), cur.code);
    await audit(ctx, 'preset.updated', cur.code);
    return { ok: true };
  });

  r.add('GET', '/api/admin/plans', ADMIN, async () => ({
    features: FEATURES,
    plans: await q(`SELECT p.*, (SELECT COUNT(*) FROM subscriptions x JOIN shops s ON s.id = x.shop_id WHERE x.plan_id = p.id AND s.archived_at IS NULL) AS clients
      FROM plans p ORDER BY sort, id`).all(),
    addons: await q('SELECT * FROM addons ORDER BY id').all(),
    platform: await q('SELECT * FROM platform').get(),
  }));
  r.add('POST', '/api/admin/plans', ADMIN, async (ctx) => {
    const code = str(ctx.body.code, 'Plan code', { max: 30 }).toLowerCase();
    if (!/^[a-z][a-z0-9_-]{1,29}$/.test(code)) throw bad('The plan code needs 2 to 30 letters, numbers, dashes or underscores.');
    if (await q('SELECT 1 FROM plans WHERE code = ?').get(code)) throw conflict('A plan already has that code.');
    const p = planIn(ctx.body);
    for (const k of ['name', 'monthly_paisa', 'annual_paisa', 'max_staff', 'max_branches', 'sms_included']) if (p[k] === undefined) throw bad('Fill in every field of the plan.');
    const sort = (await q('SELECT COALESCE(MAX(sort), 0) + 1 AS n FROM plans').get()).n;
    const id = (await q(`INSERT INTO plans (code, name, monthly_paisa, annual_paisa, max_staff, max_branches, sms_included, features, active, sort)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(code, p.name, p.monthly_paisa, p.annual_paisa, p.max_staff, p.max_branches, p.sms_included, p.features, p.active, sort)).lastInsertRowid;
    await audit(ctx, 'plan.created', `${code} ${JSON.stringify(p)}`);
    return { id };
  });
  r.add('PUT', '/api/admin/plans/:id', ADMIN, async (ctx) => {
    const cur = await q('SELECT * FROM plans WHERE id = ?').get(int(ctx.params.id, 'Plan', { min: 1 }));
    if (!cur) throw notFound('No such plan.');
    const p = planIn(ctx.body, cur);
    await q('UPDATE plans SET name = ?, monthly_paisa = ?, annual_paisa = ?, max_staff = ?, max_branches = ?, sms_included = ?, features = ?, active = ? WHERE id = ?')
      .run(p.name, p.monthly_paisa, p.annual_paisa, p.max_staff, p.max_branches, p.sms_included, p.features, p.active, cur.id);
    await audit(ctx, 'plan.changed', `${cur.code} ${diff(cur, p)}`);
    return { ok: true };
  });
  r.add('PUT', '/api/admin/addons/:id', ADMIN, async (ctx) => {
    const cur = await q('SELECT * FROM addons WHERE id = ?').get(int(ctx.params.id, 'Add-on', { min: 1 }));
    if (!cur) throw notFound('No such add-on.');
    const next = {
      name: ctx.body.name !== undefined ? str(ctx.body.name, 'Name', { max: 60 }) : cur.name,
      price_paisa: ctx.body.pricePaisa !== undefined ? paisa(ctx.body.pricePaisa, 'Price') : cur.price_paisa,
    };
    await q('UPDATE addons SET name = ?, price_paisa = ? WHERE id = ?').run(next.name, next.price_paisa, cur.id);
    await audit(ctx, 'addon.changed', `${cur.code} ${diff(cur, next)}`);
    return { ok: true };
  });
  r.add('PUT', '/api/admin/platform', ADMIN, async (ctx) => {
    const cur = await q('SELECT * FROM platform').get(), b = ctx.body, v = (k, fn, c) => (b[k] !== undefined ? fn(b[k]) : c);
    const next = {
      vat_on: v('vatOn', bool, cur.vat_on),
      vat_bp: v('vatBp', (x) => int(x, 'VAT rate', { min: 0, max: 5000 }), cur.vat_bp),
      due_days: v('dueDays', (x) => int(x, 'Days to pay', { min: 0, max: 60 }), cur.due_days),
      seller_name: v('sellerName', (x) => str(x, 'Business name on invoices', { max: 80 }), cur.seller_name),
      seller_pan: v('sellerPan', (x) => str(x, 'PAN/VAT number', { max: 20, required: false }), cur.seller_pan),
      seller_address: v('sellerAddress', (x) => str(x, 'Address', { max: 160, required: false }), cur.seller_address),
    };
    await q('UPDATE platform SET vat_on = ?, vat_bp = ?, due_days = ?, seller_name = ?, seller_pan = ?, seller_address = ?')
      .run(next.vat_on, next.vat_bp, next.due_days, next.seller_name, next.seller_pan, next.seller_address);
    await audit(ctx, 'platform.changed', diff(cur, next));
    return { ok: true };
  });

  // ---------- the platform's own costs ----------
  r.add('GET', '/api/admin/expenses', ADMIN, async () => ({
    expenses: await q(`SELECT e.id, e.spent_on AS "spentOn", e.category, e.amount_paisa AS amount, e.note, u.name AS by
      FROM platform_expenses e LEFT JOIN users u ON u.id = e.created_by ORDER BY e.spent_on DESC, e.id DESC LIMIT 1000`).all(),
  }));
  r.add('POST', '/api/admin/expenses', ADMIN, async (ctx) => {
    const b = ctx.body, spentOn = b.spentOn ? day(b.spentOn, 'Date') : platformToday();
    const category = pick(b.category, COSTS, 'category'), amount = paisa(b.amountPaisa, 'Amount', 1);
    const note = str(b.note, 'Note', { max: 160, required: false }) || '';
    const id = (await q('INSERT INTO platform_expenses (spent_on, category, amount_paisa, note, created_by) VALUES (?, ?, ?, ?, ?)')
      .run(spentOn, category, amount, note, ctx.user.id)).lastInsertRowid;
    await audit(ctx, 'expense.added', `#${id} ${spentOn} ${category} ${amount}`);
    return { id };
  });
  r.add('DELETE', '/api/admin/expenses/:id', ADMIN, async (ctx) => {
    const e = await q('SELECT * FROM platform_expenses WHERE id = ?').get(int(ctx.params.id, 'Expense', { min: 1 }));
    if (!e) throw notFound('No such expense.');
    await q('DELETE FROM platform_expenses WHERE id = ?').run(e.id);
    await audit(ctx, 'expense.deleted', `#${e.id} ${e.spent_on} ${e.category} ${e.amount_paisa} ${e.note}`);
    return { ok: true };
  });

  // ---------- finance dashboard ----------
  // MRR comes from subscription invoices: each one counts, spread per month and without VAT, towards every month whose
  // last day falls inside its period. So it is what clients were actually billed, free months and custom prices included.
  r.add('GET', '/api/admin/finance', ADMIN, async (ctx) => {
    const n = ctx.query.get('months') ? int(ctx.query.get('months'), 'Months', { min: 3, max: 36 }) : 12;
    const today = platformToday(), thisMonth = today.slice(0, 7) + '-01', first = addMonths(thisMonth, -n);
    const months = Array.from({ length: n + 1 }, (_, i) => addMonths(first, i).slice(0, 7));
    const mrrRows = await q(`WITH m AS (SELECT to_char(d, 'YYYY-MM') AS month, (d + interval '1 month' - interval '1 day')::date AS last
        FROM generate_series(?::date, ?::date, interval '1 month') d),
      inv AS (SELECT shop_id, period_start, period_end, subtotal_paisa - discount_paisa AS net,
        GREATEST(1, (12 * (EXTRACT(YEAR FROM period_end + 1) - EXTRACT(YEAR FROM period_start)) + EXTRACT(MONTH FROM period_end + 1) - EXTRACT(MONTH FROM period_start))::int) AS months
        FROM invoices WHERE kind = 'subscription' AND status <> 'void')
      SELECT m.month, inv.shop_id AS shop, SUM(ROUND(inv.net::numeric / inv.months)) AS mrr
      FROM m JOIN inv ON inv.period_start <= m.last AND inv.period_end >= m.last GROUP BY 1, 2`).all(first, thisMonth);
    const moves = mrrMovements(mrrRows, months);
    const byMonth = async (sql) => new Map((await q(sql).all(first)).map((x) => [x.month, x]));
    const invoiced = await byMonth("SELECT to_char(issued_on, 'YYYY-MM') AS month, SUM(total_paisa) AS n FROM invoices WHERE status <> 'void' AND issued_on >= ? GROUP BY 1");
    // The VAT inside each payment, in proportion to its invoice: it is owed to the government, so it is not profit.
    const collected = await byMonth(`SELECT to_char(p.paid_on, 'YYYY-MM') AS month, SUM(p.amount_paisa) AS n,
        SUM(CASE WHEN i.total_paisa > 0 THEN ROUND(p.amount_paisa::numeric * i.vat_paisa / i.total_paisa) ELSE 0 END) AS vat
      FROM platform_payments p JOIN invoices i ON i.id = p.invoice_id WHERE p.status = 'paid' AND p.paid_on >= ? GROUP BY 1`);
    const costs = await byMonth("SELECT to_char(spent_on, 'YYYY-MM') AS month, SUM(amount_paisa) AS n FROM platform_expenses WHERE spent_on >= ? GROUP BY 1");
    const monthly = moves.map((m) => {
      const c = collected.get(m.month);
      const x = { ...m, invoiced: invoiced.get(m.month)?.n ?? 0, collected: c?.n ?? 0, vat: c?.vat ?? 0, costs: costs.get(m.month)?.n ?? 0 };
      return { ...x, profit: x.collected - x.vat - x.costs };
    });
    const now = monthly.at(-1);

    const counts = Object.fromEntries((await q(`SELECT ${STATUS} AS status, COUNT(*) AS n FROM shops s LEFT JOIN subscriptions x ON x.shop_id = s.id GROUP BY 1`).all()).map((x) => [x.status, x.n]));
    const planMix = await q(`SELECT p.name AS plan, COUNT(*) AS clients FROM shops s JOIN subscriptions x ON x.shop_id = s.id JOIN plans p ON p.id = x.plan_id
      WHERE ${STATUS} IN ('active', 'trial', 'suspended') GROUP BY p.name, p.sort ORDER BY p.sort`).all();

    const open = (await q(`${INVOICE} WHERE i.status = 'open' ORDER BY i.due_on`).all()).map((i) => invoiceOut(i, today)).filter((i) => i.balance > 0);
    const BUCKETS = [['Not due yet', -Infinity, 0], ['1-30 days', 1, 30], ['31-60 days', 31, 60], ['61-90 days', 61, 90], ['90+ days', 91, Infinity]];
    const late = (i) => Math.round((Date.parse(today) - Date.parse(i.dueOn)) / 864e5);
    const ageing = BUCKETS.map(([label, lo, hi]) => {
      const xs = open.filter((i) => late(i) >= lo && late(i) <= hi);
      return { label, invoices: xs.length, amount: xs.reduce((s, i) => s + i.balance, 0) };
    });

    // Cohorts: clients by the month they joined, and how many were paying in each month after.
    const joined = await q("SELECT id, to_char(created_at AT TIME ZONE 'Asia/Kathmandu', 'YYYY-MM') AS month FROM shops WHERE created_at >= ?::date").all(addMonths(first, 1));
    const paying = new Set(mrrRows.filter((x) => x.mrr > 0).map((x) => `${x.month}:${x.shop}`));
    const cohorts = months.slice(1).map((m, i) => {
      const ids = joined.filter((s) => s.month === m).map((s) => s.id);
      return { month: m, clients: ids.length, paying: months.slice(i + 1).map((mm) => ids.filter((id) => paying.has(`${mm}:${id}`)).length) };
    }).filter((c) => c.clients);

    return {
      today, months: monthly,
      now: {
        mrr: now.mrr, arr: now.mrr * 12, paying: now.paying, arpc: now.paying ? Math.round(now.mrr / now.paying) : 0, churnRate: now.churnRate,
        clients: { active: counts.active ?? 0, trial: counts.trial ?? 0, suspended: counts.suspended ?? 0, churned: (counts.cancelled ?? 0) + (counts.archived ?? 0) },
        outstanding: open.reduce((s, i) => s + i.balance, 0), overdue: open.filter((i) => i.overdue).reduce((s, i) => s + i.balance, 0),
      },
      planMix, ageing, open, cohorts,
    };
  });
}
