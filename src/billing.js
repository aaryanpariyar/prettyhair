// What clients pay BookFlow: plan prices, subscription invoices and MRR. Money is integer paisa (NPR x 100) throughout.
import { addDays, shopNow } from './time.js';

export const PLATFORM_TZ = 'Asia/Kathmandu';
export const FEATURES = ['loyalty', 'deposits', 'commission_reports', 'multi_branch', 'custom_domain'];
export const platformToday = (at) => shopNow(PLATFORM_TZ, at).date;

// The same day n months later, or the month's last day when it is shorter (Jan 31 + 1 month = Feb 28).
export function addMonths(date, n) {
  const [y, m, d] = date.split('-').map(Number);
  const last = new Date(Date.UTC(y, m - 1 + n + 1, 0)).getUTCDate();
  return new Date(Date.UTC(y, m - 1 + n, Math.min(d, last))).toISOString().slice(0, 10);
}

export const vatOf = (net, bp) => Math.round((net * bp) / 10000);

// One cycle's price on a given day: the custom price while it lasts, otherwise the plan's.
export function cyclePrice(sub, plan, on) {
  if (sub.custom_paisa != null && (!sub.custom_until || on <= sub.custom_until)) return sub.custom_paisa;
  return sub.cycle === 'year' ? plan.annual_paisa : plan.monthly_paisa;
}

// What a client is signed up to pay per month today, before free months. Zero when not paying.
export function monthlyPrice(sub, plan, branch, on) {
  if (!sub || !plan || sub.status !== 'active') return 0;
  const cycle = cyclePrice(sub, plan, on);
  return (sub.cycle === 'year' ? Math.round(cycle / 12) : cycle) + sub.extra_branches * (branch?.price_paisa ?? 0);
}

// The invoice for the subscription period that starts on `start`.
// Free months cover the plan only: a monthly client gets that month's plan line at no charge, so the invoice still
// shows it; a yearly client gets a longer year. Extra branches are charged for every month of the period.
export function subscriptionInvoice(sub, plan, branch, start, vatBp) {
  const year = sub.cycle === 'year';
  const months = year ? 12 + sub.free_months : 1;
  const end = addDays(addMonths(start, months), -1);
  const price = cyclePrice(sub, plan, start);
  const lines = [{ description: `${plan.name} plan, ${year ? `yearly${sub.free_months ? ` + ${sub.free_months} free months` : ''}` : 'monthly'} (${start} to ${end})`, qty: 1, unit: price }];
  if (sub.extra_branches && branch) lines.push({ description: `${branch.name}, ${months} month${months === 1 ? '' : 's'} each`, qty: sub.extra_branches * months, unit: branch.price_paisa, addonId: branch.id });
  for (const l of lines) l.amount = l.qty * l.unit;
  const subtotal = lines.reduce((n, l) => n + l.amount, 0);
  const discount = !year && sub.free_months > 0 ? price : 0;
  const vat = vatOf(subtotal - discount, vatBp);
  return {
    start, end, lines, subtotal, discount, discountNote: discount ? 'Free month' : '', vatBp, vat,
    total: subtotal - discount + vat, freeUsed: sub.free_months > 0 ? (year ? sub.free_months : 1) : 0,
  };
}

// MRR movements month by month, from per-client MRR rows ({ month, shop, mrr }). `months` starts one month early,
// so the first month shown has a month to compare with. Net growth always equals new + expansion - contraction - churned.
export function mrrMovements(rows, months) {
  const at = new Map(rows.map((r) => [`${r.month}:${r.shop}`, r.mrr]));
  const shops = [...new Set(rows.map((r) => r.shop))];
  const out = [];
  for (let i = 1; i < months.length; i++) {
    const x = { month: months[i], mrr: 0, new: 0, expansion: 0, contraction: 0, churned: 0, net: 0, paying: 0, churnedClients: 0, churnRate: 0 };
    let before = 0, payingBefore = 0;
    for (const s of shops) {
      const a = at.get(`${months[i - 1]}:${s}`) || 0, b = at.get(`${months[i]}:${s}`) || 0;
      x.mrr += b; before += a;
      if (b) x.paying++;
      if (a) payingBefore++;
      if (!a && b) x.new += b;
      else if (a && !b) { x.churned += a; x.churnedClients++; }
      else if (b > a) x.expansion += b - a;
      else x.contraction += a - b;
    }
    x.net = x.mrr - before;
    x.churnRate = payingBefore ? x.churnedClients / payingBefore : 0;
    out.push(x);
  }
  return out;
}

// Next invoice number for the year, BF-2026-0001. Counted inside the caller's serializable transaction, and the
// number is UNIQUE, so two invoices made at once cannot share one.
async function nextNumber(db, issued) {
  const y = issued.slice(0, 4);
  const { n } = await db.prepare('SELECT COUNT(*) AS n FROM invoices WHERE number LIKE ?').get(`BF-${y}-%`);
  return `BF-${y}-${String(n + 1).padStart(4, '0')}`;
}

export async function insertInvoice(db, shopId, inv, { kind, issued, due, note = '' }) {
  const id = (await db.prepare(`INSERT INTO invoices (shop_id, number, kind, period_start, period_end, issued_on, due_on, subtotal_paisa, discount_paisa,
      discount_note, vat_bp, vat_paisa, total_paisa, status, note) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(shopId, await nextNumber(db, issued), kind, inv.start ?? null, inv.end ?? null, issued, due, inv.subtotal, inv.discount, inv.discountNote || '',
      inv.vatBp, inv.vat, inv.total, inv.total === 0 ? 'paid' : 'open', note)).lastInsertRowid;
  for (const l of inv.lines) {
    await db.prepare('INSERT INTO invoice_lines (invoice_id, shop_id, description, qty, unit_paisa, amount_paisa, addon_id) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(id, shopId, l.description, l.qty, l.unit, l.amount, l.addonId ?? null);
  }
  return id;
}

// Invoices every subscription period that has started and is not invoiced yet. Safe to run at any time and from
// several places at once: each client is billed in its own transaction, under a row lock on its subscription.
export async function runBilling(db, at = new Date()) {
  const due = await db.prepare(`SELECT x.shop_id AS id, s.tz FROM subscriptions x JOIN shops s ON s.id = x.shop_id
    WHERE s.archived_at IS NULL AND x.status IN ('trial', 'active')`).all();
  let created = 0;
  for (const s of due) created += await billShop(db, s.id, shopNow(s.tz, at).date);
  return created;
}

async function billShop(db, shopId, today) {
  return db.tx(async () => {
    const q = (sql) => db.prepare(sql);
    const sub = await q('SELECT * FROM subscriptions WHERE shop_id = ? FOR UPDATE').get(shopId);
    if (!sub || sub.status === 'cancelled') return 0;
    if (sub.status === 'trial') {
      if (!sub.trial_ends || sub.trial_ends > today) return 0;
      sub.status = 'active';
      sub.next_invoice_on ??= sub.trial_ends;
    }
    const plan = await q('SELECT * FROM plans WHERE id = ?').get(sub.plan_id);
    const branch = await q("SELECT * FROM addons WHERE code = 'extra_branch'").get();
    const p = await q('SELECT * FROM platform').get();
    let n = 0;
    // A server that was off for a while catches up, one period at a time.
    while (sub.next_invoice_on && sub.next_invoice_on <= today && n < 36) {
      const inv = subscriptionInvoice(sub, plan, branch, sub.next_invoice_on, p.vat_on ? p.vat_bp : 0);
      await insertInvoice(db, shopId, inv, { kind: 'subscription', issued: today, due: addDays(today, p.due_days) });
      sub.free_months -= inv.freeUsed;
      sub.next_invoice_on = addDays(inv.end, 1);
      n++;
    }
    await q('UPDATE subscriptions SET status = ?, next_invoice_on = ?, free_months = ? WHERE shop_id = ?').run(sub.status, sub.next_invoice_on, sub.free_months, shopId);
    return n;
  });
}

// An invoice is paid once its paid payments cover it, and open again if one is refunded.
export async function settle(db, invoiceId) {
  await db.prepare(`UPDATE invoices i SET status = CASE WHEN COALESCE((SELECT SUM(amount_paisa) FROM platform_payments p
      WHERE p.invoice_id = i.id AND p.status = 'paid'), 0) >= i.total_paisa THEN 'paid' ELSE 'open' END
    WHERE i.id = ? AND i.status <> 'void'`).run(invoiceId);
}

// The plan a shop is on, with its manual unlocks. Shops with no subscription (made directly in the database) have no limits.
export const planOf = (db, shopId) => db.prepare(`SELECT p.*, x.unlocks, x.status AS sub_status
  FROM subscriptions x JOIN plans p ON p.id = x.plan_id WHERE x.shop_id = ?`).get(shopId);
export const allows = (plan, feature) => !plan || plan.features.includes(feature) || plan.unlocks.includes(feature);
export async function canUse(db, shopId, feature) { return allows(await planOf(db, shopId), feature); }
