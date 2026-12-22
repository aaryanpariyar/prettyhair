// The owner's money: today at a glance, deeper dashboard numbers, expenses and profit, staff commission and payouts,
// daily cash closing, the VAT sales report, and goals. Shop money is integer paisa; dates are the shop's own calendar.
import { shopNow, isDate, addDays, dow, utcRange } from './time.js';
import { HttpError, bad, str, int, bool } from './security.js';
import { pdf } from './pdf.js';

export const EXPENSE_CATEGORIES = ['rent', 'salaries', 'products', 'electricity', 'internet', 'marketing', 'other'];
export const GOAL_METRICS = ['revenue', 'bookings', 'new_customers', 'avg_ticket', 'retail', 'online_share', 'staff_revenue'];
// Goals that add up over the period (so a daily pace makes sense), as against averages and shares.
const ADDITIVE = new Set(['revenue', 'bookings', 'new_customers', 'retail', 'staff_revenue']);

const monthEnd = (m) => `${m}-${String(new Date(Date.UTC(Number(m.slice(0, 4)), Number(m.slice(5)), 0)).getUTCDate()).padStart(2, '0')}`;
const daysBetween = (a, b) => Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 86_400_000);
const yearBack = (d) => { const y = `${Number(d.slice(0, 4)) - 1}${d.slice(4)}`; return y.endsWith('02-29') ? y.slice(0, 8) + '28' : y; };
const pct = (a, b) => (b ? Math.round((a / b) * 1000) / 10 : null);
const sum = (xs, f) => xs.reduce((n, x) => n + f(x), 0);

// The period a goal covers. Weeks start on Sunday, as the working week does in Nepal.
export function periodRange(period, date) {
  if (period === 'day') return { starts: date, ends: date };
  if (period === 'week') { const s = addDays(date, -dow(date)); return { starts: s, ends: addDays(s, 6) }; }
  if (period === 'month') return { starts: date.slice(0, 8) + '01', ends: monthEnd(date.slice(0, 7)) };
  if (period === 'year') return { starts: date.slice(0, 5) + '01-01', ends: date.slice(0, 5) + '12-31' };
  throw bad('Pick a day, week, month or year.');
}

// Where a goal stands on a day: percent done, the pace still needed, and on track / at risk / behind (or hit / missed once over).
export function goalStatus(g, actual, today) {
  const total = daysBetween(g.starts, g.ends) + 1;
  const elapsed = Math.min(total, Math.max(0, daysBetween(g.starts, today) + 1));
  const done = pct(actual, g.target);
  const over = today > g.ends;
  let status;
  if (over) status = actual >= g.target ? 'hit' : 'missed';
  else if (actual >= g.target) status = 'on_track';
  else if (ADDITIVE.has(g.metric)) {
    const due = (g.target * elapsed) / total;
    status = actual >= due ? 'on_track' : actual >= due * 0.8 ? 'at_risk' : 'behind';
  } else status = actual >= g.target * 0.9 ? 'at_risk' : 'behind';
  const left = total - elapsed + 1; // today still counts
  const pace = !over && ADDITIVE.has(g.metric) && actual < g.target ? Math.ceil((g.target - actual) / left) : 0;
  return { actual, done, status, pace, daysLeft: over ? 0 : left, elapsedShare: elapsed / total };
}

// Commission for one service line: the most specific rule wins.
export function commissionOf(rules, barberId, serviceId, amount) {
  const r = rules.find((x) => x.barber_id === barberId && x.service_id === serviceId)
    || rules.find((x) => x.barber_id == null && x.service_id === serviceId)
    || rules.find((x) => x.barber_id === barberId && x.service_id == null)
    || rules.find((x) => x.barber_id == null && x.service_id == null);
  if (!r) return 0;
  return r.kind === 'percent' ? Math.round((amount * r.value) / 10_000) : r.value;
}

export function registerMoney(app, d) {
  const { router: r } = app;
  const { q, db, tx, shared, can, STAFF_AUTH, ctxShop, shopOf, activeShopIds, ledger, metrics, periodOf, audit, toCsv, mine, notifier, fire, MAX_MONEY } = d;
  const sumNet = (rows) => sum(rows, (p) => p.net);
  const optDay = (v, s, name = 'Day') => { if (v === undefined || v === '' || v === null) return shopNow(s.tz).date; if (!isDate(v)) throw bad(`${name} must be a date.`); return v; };
  const sendFile = (ctx, type, name, body) => {
    ctx.res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-store', 'Content-Disposition': `attachment; filename="${name}"` });
    ctx.res.end(body);
    return undefined;
  };

  // ---------- one number for a goal or a report ----------
  async function measure(s, metric, from, to, barberId = null) {
    const [a, z] = utcRange(from, to, s.tz);
    switch (metric) {
      case 'revenue': return sumNet(await ledger(s, from, to));
      case 'bookings': return (await q("SELECT COUNT(*) AS n FROM bookings WHERE shop_id = ? AND date BETWEEN ? AND ? AND status IN ('booked','completed')").get(s.id, from, to)).n;
      case 'new_customers': return (await q(`SELECT COUNT(*) AS n FROM (SELECT customer_id FROM bookings WHERE shop_id = ? AND status = 'completed'
        GROUP BY customer_id HAVING MIN(date) BETWEEN ? AND ?) x`).get(s.id, from, to)).n;
      case 'avg_ticket': return (await metrics(s, from, to)).avg;
      case 'retail': return Number((await q(`SELECT COALESCE(SUM(i.amount), 0) AS n FROM sale_items i JOIN sales x ON x.id = i.sale_id
        WHERE x.shop_id = ? AND i.kind = 'product' AND x.created_at >= ? AND x.created_at < ?`).get(s.id, a, z)).n);
      case 'online_share': {
        const x = await q(`SELECT COUNT(*) FILTER (WHERE source = 'online') AS online, COUNT(*) AS n FROM bookings
          WHERE shop_id = ? AND date BETWEEN ? AND ? AND status <> 'cancelled'`).get(s.id, from, to);
        return x.n ? Math.round((x.online / x.n) * 10_000) : 0;
      }
      case 'staff_revenue': return (await earnings(s, from, to)).find((x) => x.barberId === barberId)?.serviceRevenue ?? 0;
      default: throw bad('Unknown goal.');
    }
  }

  // ---------- staff earnings: the services each person did, their commission, tips and retail ----------
  // A completed booking counts at its final price on its day; services added at checkout count on the day of the sale.
  async function earnings(s, from, to) {
    const [a, z] = utcRange(from, to, s.tz);
    const rules = await q('SELECT barber_id, service_id, kind, value FROM commission_rules WHERE shop_id = ?').all(s.id);
    const lines = [
      ...await q("SELECT barber_id, service_id, price AS amount FROM bookings WHERE shop_id = ? AND status = 'completed' AND date BETWEEN ? AND ?").all(s.id, from, to),
      ...await q(`SELECT i.barber_id, i.service_id, i.amount FROM sale_items i JOIN sales x ON x.id = i.sale_id
        WHERE x.shop_id = ? AND i.kind = 'service' AND NOT i.for_booking AND x.created_at >= ? AND x.created_at < ?`).all(s.id, a, z),
    ];
    const tips = await q(`SELECT COALESCE(b.barber_id, (SELECT i.barber_id FROM sale_items i WHERE i.sale_id = x.id ORDER BY i.id LIMIT 1)) AS barber_id, x.tip
      FROM sales x LEFT JOIN bookings b ON b.id = x.booking_id WHERE x.shop_id = ? AND x.tip > 0 AND x.created_at >= ? AND x.created_at < ?`).all(s.id, a, z);
    const retail = await q(`SELECT i.barber_id, SUM(i.amount) AS n FROM sale_items i JOIN sales x ON x.id = i.sale_id
      WHERE x.shop_id = ? AND i.kind = 'product' AND x.created_at >= ? AND x.created_at < ? GROUP BY 1`).all(s.id, a, z);
    const paid = await q("SELECT barber_id, SUM(amount) AS n FROM expenses WHERE shop_id = ? AND barber_id IS NOT NULL AND day BETWEEN ? AND ? GROUP BY 1").all(s.id, from, to);
    const out = new Map();
    const row = (id) => {
      if (!out.has(id)) out.set(id, { barberId: id, services: 0, serviceRevenue: 0, commission: 0, tips: 0, retail: 0, paid: 0 });
      return out.get(id);
    };
    for (const b of await q('SELECT id FROM barbers WHERE shop_id = ? AND removed = 0').all(s.id)) row(b.id);
    for (const l of lines) { if (l.barber_id == null) continue; const x = row(l.barber_id); x.services++; x.serviceRevenue += l.amount; x.commission += commissionOf(rules, l.barber_id, l.service_id, l.amount); }
    for (const t of tips) if (t.barber_id != null) row(t.barber_id).tips += t.tip;
    for (const t of retail) if (t.barber_id != null) row(t.barber_id).retail += Number(t.n);
    for (const t of paid) row(t.barber_id).paid += Number(t.n);
    const names = new Map((await q('SELECT id, name FROM barbers WHERE shop_id = ?').all(s.id)).map((b) => [b.id, b.name]));
    return [...out.values()].map((x) => ({ ...x, name: names.get(x.barberId) || 'Removed staff', payout: x.commission + x.tips, owed: x.commission + x.tips - x.paid }))
      .sort((a, b) => b.serviceRevenue - a.serviceRevenue);
  }

  // ---------- today at a glance, with a month-end forecast ----------
  r.add('GET', '/api/owner/today', can('finance'), async (ctx) => {
    const s = await ctxShop(ctx), now = shopNow(s.tz), today = now.date;
    const b = await q(`SELECT COUNT(*) FILTER (WHERE status <> 'cancelled') AS bookings, COUNT(*) FILTER (WHERE status = 'completed') AS completed,
        COUNT(*) FILTER (WHERE status = 'noshow') AS noshows, COUNT(*) FILTER (WHERE status = 'booked') AS open FROM bookings WHERE shop_id = ? AND date = ?`).get(s.id, today);
    const money = await ledger(s, today, today);
    const cash = sumNet(money.filter((p) => p.method === 'cash'));
    const month = today.slice(0, 7), first = month + '-01', last = monthEnd(month);
    const soFar = sumNet(await ledger(s, first, today));
    const day = Number(today.slice(8)), days = Number(last.slice(8));
    const booked = Number((await q(`SELECT COALESCE(SUM(GREATEST(price - (paid_amount - refunded_amount), 0)), 0) AS n FROM bookings
      WHERE shop_id = ? AND status = 'booked' AND date BETWEEN ? AND ?`).get(s.id, today, last)).n);
    return {
      date: today, ...b, revenue: sumNet(money), cash, digital: sumNet(money) - cash,
      // What is in so far plus the daily average of the month's finished days for each day still to come, and what is already booked.
      forecast: { soFar, projected: day > 1 ? Math.round(soFar + ((soFar - sumNet(money)) / (day - 1)) * (days - day)) : null, booked, month },
    };
  });

  // ---------- more of the dashboard: last year, categories, new vs returning, staff time, top customers, profit ----------
  shared('GET', '/api/owner/insights', can('finance'), '/api/admin/insights', async (ctx) => {
    const s = await ctxShop(ctx), p = periodOf(ctx, s);
    const money = await ledger(s, p.from, p.to);
    const revenue = sumNet(money);
    const cats = new Map((await q(`SELECT sv.id, COALESCE(c.name, 'No category') AS name FROM services sv LEFT JOIN service_categories c ON c.id = sv.category_id WHERE sv.shop_id = ?`).all(s.id)).map((x) => [x.id, x.name]));
    const byCat = new Map();
    for (const m of money) { const k = m.service_id ? cats.get(m.service_id) || 'No category' : 'Counter sales'; byCat.set(k, (byCat.get(k) || 0) + m.net); }
    const first = new Map((await q("SELECT customer_id, MIN(date) AS d FROM bookings WHERE shop_id = ? AND status = 'completed' GROUP BY 1").all(s.id)).map((x) => [x.customer_id, x.d]));
    const nr = { new: 0, returning: 0 };
    for (const m of money) nr[!m.customer_id || !first.get(m.customer_id) || first.get(m.customer_id) >= p.from ? 'new' : 'returning'] += m.net;
    // Staff time: each active person's working hours on each day in the period, against the minutes booked.
    const staff = await q('SELECT id, work FROM barbers WHERE shop_id = ? AND active = 1 AND removed = 0').all(s.id);
    let available = 0;
    for (let d = p.from; d <= p.to; d = addDays(d, 1)) {
      for (const b of staff) {
        const w = b.work, off = s.closedDays.includes(dow(d)) || (w && !w.days.includes(dow(d)));
        if (!off) available += (w?.close ?? s.close) - (w?.open ?? s.open);
      }
    }
    const used = Number((await q(`SELECT COALESCE(SUM(mins), 0) AS n FROM bookings WHERE shop_id = ? AND date BETWEEN ? AND ? AND status IN ('booked','completed')
      AND barber_id IN (SELECT id FROM barbers WHERE shop_id = ? AND active = 1 AND removed = 0)`).get(s.id, p.from, p.to, s.id)).n);
    const noshow = await q("SELECT COUNT(*) AS n, COALESCE(SUM(price), 0) AS lost FROM bookings WHERE shop_id = ? AND date BETWEEN ? AND ? AND status = 'noshow'").get(s.id, p.from, p.to);
    const life = await q(`SELECT COUNT(*) AS n, COALESCE(SUM(v), 0) AS total FROM (SELECT COALESCE(pb.customer_id, ps.customer_id) AS c, SUM(CASE p.kind WHEN 'payment' THEN p.amount ELSE -p.amount END) AS v
      FROM payments p LEFT JOIN bookings pb ON pb.id = p.booking_id LEFT JOIN sales ps ON ps.id = p.sale_id WHERE p.shop_id = ? GROUP BY 1) x WHERE c IS NOT NULL`).get(s.id);
    const byCustomer = new Map();
    for (const m of money) if (m.customer_id) byCustomer.set(m.customer_id, (byCustomer.get(m.customer_id) || 0) + m.net);
    const names = new Map((await q('SELECT user_id, name FROM customers WHERE shop_id = ?').all(s.id)).map((x) => [x.user_id, x.name]));
    const spent = Number((await q('SELECT COALESCE(SUM(amount), 0) AS n FROM expenses WHERE shop_id = ? AND day BETWEEN ? AND ?').get(s.id, p.from, p.to)).n);
    return {
      period: p,
      lastYear: { from: yearBack(p.from), to: yearBack(p.to), ...(await metrics(s, yearBack(p.from), yearBack(p.to))) },
      categories: [...byCat].map(([name, v]) => ({ name, revenue: v })).sort((a, b) => b.revenue - a.revenue),
      newVsReturning: nr,
      staffHours: Math.round(available / 60), bookedHours: Math.round(used / 60), utilisation: pct(used, available),
      perStaffHour: available ? Math.round(revenue / (available / 60)) : null,
      noshows: { count: noshow.n, lost: Number(noshow.lost) },
      lifetimeValue: life.n ? Math.round(Number(life.total) / life.n) : 0,
      heat: await q(`SELECT EXTRACT(DOW FROM date)::int AS dow, start_min / 60 AS hour, COUNT(*) AS n FROM bookings
        WHERE shop_id = ? AND date BETWEEN ? AND ? AND status <> 'cancelled' GROUP BY 1, 2`).all(s.id, p.from, p.to),
      topCustomers: [...byCustomer].sort((a, b) => b[1] - a[1]).slice(0, 10).map(([id, v]) => ({ id, name: names.get(id) || 'Customer', revenue: v })),
      expenses: spent, profit: revenue - spent,
    };
  });

  // ---------- expenses ----------
  const expenseFields = (b, s) => ({
    day: optDay(b.day, s),
    category: EXPENSE_CATEGORIES.includes(b.category) ? b.category : (() => { throw bad('Pick a category.'); })(),
    amount: int(b.amount, 'Amount', { min: 1, max: MAX_MONEY }),
    note: str(b.note, 'Note', { max: 160, required: false }),
  });
  r.add('GET', '/api/owner/expenses', can('finance'), async (ctx) => {
    const s = await ctxShop(ctx), p = periodOf(ctx, s);
    const list = await q(`SELECT e.*, br.name AS staff FROM expenses e LEFT JOIN barbers br ON br.id = e.barber_id
      WHERE e.shop_id = ? AND e.day BETWEEN ? AND ? ORDER BY e.day DESC, e.id DESC`).all(s.id, p.from, p.to);
    if (ctx.query.get('format') === 'csv') {
      await audit(ctx, 'expenses.export', `${p.from}..${p.to}`);
      return sendFile(ctx, 'text/csv; charset=utf-8', `${s.slug}-expenses-${p.from}-to-${p.to}.csv`,
        toCsv(['Date', 'Category', `Amount (${s.currency})`, 'Note', 'Staff', 'Monthly'], list.map((e) => [e.day, e.category, e.amount / 100, e.note, e.staff || '', e.recurring_id ? 'yes' : ''])));
    }
    const byCat = {};
    for (const e of list) byCat[e.category] = (byCat[e.category] || 0) + e.amount;
    return {
      period: p, expenses: list, total: sum(list, (e) => e.amount), byCategory: byCat,
      recurring: await q('SELECT * FROM recurring_expenses WHERE shop_id = ? ORDER BY active DESC, day, id').all(s.id),
    };
  });
  r.add('POST', '/api/owner/expenses', can('finance'), async (ctx) => {
    const s = await ctxShop(ctx), f = expenseFields(ctx.body, s);
    const id = (await q('INSERT INTO expenses (shop_id, day, category, amount, note, created_by) VALUES (?, ?, ?, ?, ?, ?)').run(s.id, f.day, f.category, f.amount, f.note, ctx.user.id)).lastInsertRowid;
    await audit(ctx, 'expense.created', `#${id} ${f.category} ${f.amount} ${f.day}`);
    return { id };
  });
  r.add('DELETE', '/api/owner/expenses/:id', can('finance'), async (ctx) => {
    const e = mine(ctx, await q('SELECT * FROM expenses WHERE id = ?').get(int(ctx.params.id, 'Expense', { min: 1 })), 'Expense not found.');
    await q('DELETE FROM expenses WHERE id = ?').run(e.id);
    await audit(ctx, 'expense.deleted', `#${e.id} ${e.category} ${e.amount} ${e.day}`);
    return { ok: true };
  });
  r.add('POST', '/api/owner/recurring', can('finance'), async (ctx) => {
    const s = await ctxShop(ctx), b = ctx.body, f = expenseFields({ ...b, day: b.starts }, s);
    const day = int(b.dayOfMonth ?? Number(f.day.slice(8)), 'Day of the month', { min: 1, max: 28 });
    const id = (await q('INSERT INTO recurring_expenses (shop_id, category, amount, note, day, starts, created_by) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(s.id, f.category, f.amount, f.note, day, f.day, ctx.user.id)).lastInsertRowid;
    await audit(ctx, 'recurring.created', `#${id} ${f.category} ${f.amount} day ${day}`);
    await monthlyExpenses(s);
    return { id };
  });
  r.add('PATCH', '/api/owner/recurring/:id', can('finance'), async (ctx) => {
    const x = mine(ctx, await q('SELECT * FROM recurring_expenses WHERE id = ?').get(int(ctx.params.id, 'Expense', { min: 1 })), 'Expense not found.');
    const amount = ctx.body.amount !== undefined ? int(ctx.body.amount, 'Amount', { min: 1, max: MAX_MONEY }) : x.amount;
    const active = ctx.body.active !== undefined ? bool(ctx.body.active) : x.active;
    // Stopping keeps the months already entered; starting again begins today, so the stopped months are not filled in.
    const today = shopNow((await shopOf(x.shop_id)).tz).date;
    await q('UPDATE recurring_expenses SET amount = ?, active = ?, ends = ?, starts = ? WHERE id = ?')
      .run(amount, active, active ? null : x.ends ?? today, active && !x.active ? today : x.starts, x.id);
    await audit(ctx, 'recurring.updated', `#${x.id} ${amount} ${active ? 'on' : 'off'}`);
    return { ok: true };
  });
  // Enters each monthly expense for every month it has come due, once (the unique index makes reruns harmless).
  async function monthlyExpenses(s) {
    const today = shopNow(s.tz).date;
    let made = 0;
    for (const x of await q('SELECT * FROM recurring_expenses WHERE shop_id = ? AND starts <= ?').all(s.id, today)) {
      const stop = [today, x.ends || today].sort()[0];
      for (let m = x.starts.slice(0, 7); ; m = addDays(monthEnd(m), 1).slice(0, 7)) {
        const day = `${m}-${String(x.day).padStart(2, '0')}`;
        if (day > stop) break;
        if (day < x.starts) continue;
        made += (await q(`INSERT INTO expenses (shop_id, day, category, amount, note, recurring_id, created_by) VALUES (?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT DO NOTHING`).run(s.id, day, x.category, x.amount, x.note, x.id, x.created_by)).changes;
      }
    }
    return made;
  }

  // ---------- profit by month, as a list, a spreadsheet or a PDF ----------
  r.add('GET', '/api/owner/profit', can('finance'), async (ctx) => {
    const s = await ctxShop(ctx), today = shopNow(s.tz).date;
    const n = int(ctx.query.get('months') || 12, 'Months', { min: 1, max: 36 });
    const months = [];
    for (let i = n - 1, m = today.slice(0, 7); i >= 0; i--) {
      const d = new Date(Date.UTC(Number(m.slice(0, 4)), Number(m.slice(5)) - 1 - i, 1)).toISOString().slice(0, 7);
      const to = [monthEnd(d), today].sort()[0];
      const revenue = sumNet(await ledger(s, d + '-01', to));
      const costs = await q('SELECT category, SUM(amount) AS n FROM expenses WHERE shop_id = ? AND day BETWEEN ? AND ? GROUP BY 1').all(s.id, d + '-01', monthEnd(d));
      const expenses = sum(costs, (c) => Number(c.n));
      months.push({ month: d, revenue, expenses, profit: revenue - expenses, byCategory: Object.fromEntries(costs.map((c) => [c.category, Number(c.n)])) });
    }
    const fmt = ctx.query.get('format');
    if (fmt === 'csv') {
      return sendFile(ctx, 'text/csv; charset=utf-8', `${s.slug}-profit.csv`,
        toCsv(['Month', `Revenue (${s.currency})`, `Expenses (${s.currency})`, `Profit (${s.currency})`, ...EXPENSE_CATEGORIES], months.map((m) => [m.month, m.revenue / 100, m.expenses / 100, m.profit / 100, ...EXPENSE_CATEGORIES.map((c) => (m.byCategory[c] || 0) / 100)])));
    }
    if (fmt === 'pdf') return sendFile(ctx, 'application/pdf', `${s.slug}-profit.pdf`, profitPdf(s, months));
    return { months };
  });
  function profitPdf(s, months) {
    const money = (p) => `${p < 0 ? '-' : ''}${(Math.abs(p) / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
    const it = [{ text: s.name, x: 50, y: 790, size: 16, font: 'b' }, { text: `Profit and loss, ${months[0].month} to ${months.at(-1).month} (${s.currency})`, x: 50, y: 770, size: 11 },
      { text: 'Month', x: 50, y: 735, font: 'b' }, { text: 'Revenue', x: 300, y: 735, font: 'b', right: true }, { text: 'Expenses', x: 420, y: 735, font: 'b', right: true }, { text: 'Profit', x: 545, y: 735, font: 'b', right: true },
      { line: [50, 728, 545, 728] }];
    months.forEach((m, i) => {
      const y = 712 - i * 18;
      it.push({ text: m.month, x: 50, y }, { text: money(m.revenue), x: 300, y, font: 'm', right: true }, { text: money(m.expenses), x: 420, y, font: 'm', right: true }, { text: money(m.profit), x: 545, y, font: 'm', right: true });
    });
    const y = 712 - months.length * 18 - 6, tot = (k) => sum(months, (m) => m[k]);
    it.push({ line: [50, y + 12, 545, y + 12] }, { text: 'Total', x: 50, y: y - 4, font: 'b' }, { text: money(tot('revenue')), x: 300, y: y - 4, font: 'm', right: true },
      { text: money(tot('expenses')), x: 420, y: y - 4, font: 'm', right: true }, { text: money(tot('profit')), x: 545, y: y - 4, font: 'm', right: true },
      { text: 'Revenue is money taken (payments less refunds) on the shop calendar. Expenses as entered in BookFlow.', x: 50, y: 60, size: 8 });
    return pdf(it);
  }

  // ---------- staff commission and payouts ----------
  r.add('GET', '/api/owner/commissions', can('finance'), async (ctx) => {
    const s = await ctxShop(ctx);
    return { rules: await q('SELECT id, barber_id AS "barberId", service_id AS "serviceId", kind, value FROM commission_rules WHERE shop_id = ? ORDER BY barber_id NULLS FIRST, service_id NULLS FIRST').all(s.id) };
  });
  r.add('PUT', '/api/owner/commissions', can('finance'), async (ctx) => {
    const s = await ctxShop(ctx);
    if (!Array.isArray(ctx.body.rules) || ctx.body.rules.length > 500) throw bad('Rules must be a list.');
    const seen = new Set();
    const rules = [];
    for (const x of ctx.body.rules) {
      const barberId = x.barberId ? int(x.barberId, 'Staff', { min: 1 }) : null, serviceId = x.serviceId ? int(x.serviceId, 'Service', { min: 1 }) : null;
      if (barberId && !await q('SELECT 1 FROM barbers WHERE id = ? AND shop_id = ?').get(barberId, s.id)) throw new HttpError(404, 'Staff member not found.');
      if (serviceId && !await q('SELECT 1 FROM services WHERE id = ? AND shop_id = ?').get(serviceId, s.id)) throw new HttpError(404, 'Service not found.');
      const kind = x.kind === 'fixed' ? 'fixed' : x.kind === 'percent' ? 'percent' : (() => { throw bad('Pick percent or a fixed amount.'); })();
      const value = int(x.value, kind === 'percent' ? 'Percent' : 'Amount', { min: 0, max: kind === 'percent' ? 10_000 : MAX_MONEY });
      const key = `${barberId}:${serviceId}`;
      if (seen.has(key)) throw bad('Each person and service can have one rule.');
      seen.add(key); rules.push([barberId, serviceId, kind, value]);
    }
    await tx(db, async () => {
      await q('DELETE FROM commission_rules WHERE shop_id = ?').run(s.id);
      for (const [b, sv, k, v] of rules) await q('INSERT INTO commission_rules (shop_id, barber_id, service_id, kind, value) VALUES (?, ?, ?, ?, ?)').run(s.id, b, sv, k, v);
    });
    await audit(ctx, 'commissions.updated', `shop ${s.id} ${rules.length} rule(s)`);
    return { ok: true };
  });
  r.add('GET', '/api/owner/payouts', can('finance'), async (ctx) => {
    const s = await ctxShop(ctx), p = periodOf(ctx, s), rows = await earnings(s, p.from, p.to);
    if (ctx.query.get('format') === 'csv') {
      await audit(ctx, 'payouts.export', `${p.from}..${p.to}`);
      return sendFile(ctx, 'text/csv; charset=utf-8', `${s.slug}-staff-pay-${p.from}-to-${p.to}.csv`,
        toCsv(['Staff', 'Services', `Service revenue (${s.currency})`, `Commission (${s.currency})`, `Tips (${s.currency})`, `Retail sold (${s.currency})`, `Payout (${s.currency})`, `Paid (${s.currency})`, `Still owed (${s.currency})`],
          rows.map((x) => [x.name, x.services, x.serviceRevenue / 100, x.commission / 100, x.tips / 100, x.retail / 100, x.payout / 100, x.paid / 100, x.owed / 100])));
    }
    return { period: p, staff: rows };
  });
  // Paying someone is entered as a salaries expense against them, so profit and "still owed" both follow.
  r.add('POST', '/api/owner/payouts', can('finance'), async (ctx) => {
    const s = await ctxShop(ctx);
    const b = await q('SELECT id, name FROM barbers WHERE id = ? AND shop_id = ?').get(int(ctx.body.barberId, 'Staff', { min: 1 }), s.id);
    if (!b) throw new HttpError(404, 'Staff member not found.');
    const amount = int(ctx.body.amount, 'Amount', { min: 1, max: MAX_MONEY }), day = optDay(ctx.body.day, s);
    const note = str(ctx.body.note, 'Note', { max: 160, required: false }) || `Pay for ${b.name}`;
    const id = (await q("INSERT INTO expenses (shop_id, day, category, amount, note, barber_id, created_by) VALUES (?, ?, 'salaries', ?, ?, ?, ?)").run(s.id, day, amount, note, b.id, ctx.user.id)).lastInsertRowid;
    await audit(ctx, 'payout.recorded', `#${id} ${b.name} ${amount}`);
    return { id };
  });

  // ---------- daily cash closing ----------
  async function cashDay(s, day) {
    const money = await ledger(s, day, day), cash = money.filter((p) => p.method === 'cash');
    const byMethod = {};
    for (const m of money) byMethod[m.method] = (byMethod[m.method] || 0) + m.net;
    return { cashIn: sum(cash.filter((p) => p.kind === 'payment'), (p) => p.amount), cashOut: sum(cash.filter((p) => p.kind === 'refund'), (p) => p.amount), byMethod };
  }
  r.add('GET', '/api/owner/daybook', can('checkout'), async (ctx) => {
    const s = await ctxShop(ctx), day = optDay(ctx.query.get('date'), s);
    const closing = await q('SELECT c.*, u.name AS by FROM cash_closings c LEFT JOIN users u ON u.id = c.closed_by WHERE c.shop_id = ? AND c.day = ?').get(s.id, day);
    const last = await q('SELECT counted FROM cash_closings WHERE shop_id = ? AND day < ? ORDER BY day DESC LIMIT 1').get(s.id, day);
    return {
      day, ...(await cashDay(s, day)), closing, suggestedFloat: last?.counted ?? 0,
      recent: await q('SELECT day, expected, counted, difference FROM cash_closings WHERE shop_id = ? ORDER BY day DESC LIMIT 14').all(s.id),
    };
  });
  r.add('POST', '/api/owner/daybook', can('checkout'), async (ctx) => {
    const s = await ctxShop(ctx), day = optDay(ctx.body.date, s);
    if (day > shopNow(s.tz).date) throw bad('You can close today or an earlier day.');
    const floatIn = int(ctx.body.float ?? 0, 'Opening cash', { min: 0, max: MAX_MONEY }), counted = int(ctx.body.counted, 'Counted cash', { min: 0, max: MAX_MONEY });
    const c = await cashDay(s, day), expected = floatIn + c.cashIn - c.cashOut;
    try {
      await q('INSERT INTO cash_closings (shop_id, day, float_in, expected, counted, difference, note, closed_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
        .run(s.id, day, floatIn, expected, counted, counted - expected, str(ctx.body.note, 'Note', { max: 200, required: false }), ctx.user.id);
    } catch (e) {
      if (e.code === '23505') throw new HttpError(409, 'This day is already closed.');
      throw e;
    }
    await audit(ctx, 'cash.closed', `${day} expected ${expected} counted ${counted}`);
    return { expected, counted, difference: counted - expected };
  });

  // ---------- VAT-ready sales report: money taken per day, VAT drawn out of VAT-inclusive prices ----------
  r.add('GET', '/api/owner/vat-report', can('finance'), async (ctx) => {
    const s = await ctxShop(ctx), p = periodOf(ctx, s), money = await ledger(s, p.from, p.to);
    const byDay = new Map();
    for (const m of money) { const x = byDay.get(m.day) || { gross: 0, refunds: 0 }; if (m.kind === 'payment') x.gross += m.amount; else x.refunds += m.amount; byDay.set(m.day, x); }
    const rows = [...byDay].sort().map(([day, x]) => {
      const net = x.gross - x.refunds, vat = s.vatBp ? Math.round((net * s.vatBp) / (10_000 + s.vatBp)) : 0;
      return { day, gross: x.gross, refunds: x.refunds, net, taxable: net - vat, vat };
    });
    await audit(ctx, 'vat.export', `${p.from}..${p.to}`);
    return sendFile(ctx, 'text/csv; charset=utf-8', `${s.slug}-sales-vat-${p.from}-to-${p.to}.csv`,
      toCsv(['Date', `Taken (${s.currency})`, `Refunded (${s.currency})`, `Net (${s.currency})`, `Taxable (${s.currency})`, `VAT ${s.vatBp / 100}% (${s.currency})`],
        [...rows.map((x) => [x.day, x.gross / 100, x.refunds / 100, x.net / 100, x.taxable / 100, x.vat / 100]),
          ['Total', sum(rows, (x) => x.gross) / 100, sum(rows, (x) => x.refunds) / 100, sum(rows, (x) => x.net) / 100, sum(rows, (x) => x.taxable) / 100, sum(rows, (x) => x.vat) / 100]]));
  });

  // ---------- goals ----------
  const goalOut = async (s, g, today) => ({
    id: g.id, metric: g.metric, barberId: g.barber_id, period: g.period, starts: g.starts, ends: g.ends, target: g.target, repeat: g.repeat,
    ...goalStatus(g, await measure(s, g.metric, g.starts, [g.ends, today].sort()[0], g.barber_id), today),
  });
  // Last 3 full months, +10% (or +5 points of online share), scaled to each period.
  async function suggestions(s, today) {
    const out = {};
    for (const metric of GOAL_METRICS.filter((m) => m !== 'staff_revenue')) {
      const vals = [];
      for (let i = 1; i <= 3; i++) {
        const m = new Date(Date.UTC(Number(today.slice(0, 4)), Number(today.slice(5, 7)) - 1 - i, 1)).toISOString().slice(0, 7);
        vals.push(await measure(s, metric, m + '-01', monthEnd(m)));
      }
      const base = vals.filter((v) => v > 0);
      if (!base.length) { out[metric] = null; continue; }
      const avg = sum(base, (v) => v) / base.length;
      const month = metric === 'online_share' ? Math.min(10_000, Math.round(avg + 500)) : Math.round(avg * 1.1);
      out[metric] = ADDITIVE.has(metric)
        ? { basis: Math.round(avg), day: Math.max(1, Math.round(month / 30)), week: Math.max(1, Math.round((month * 7) / 30)), month, year: month * 12 }
        : { basis: Math.round(avg), day: month, week: month, month, year: month };
    }
    return out;
  }
  async function leaderboard(s, today) {
    const m = today.slice(0, 7);
    return (await earnings(s, m + '-01', today)).filter((x) => x.services || x.serviceRevenue).map((x, i) => ({ rank: i + 1, barberId: x.barberId, name: x.name, revenue: x.serviceRevenue, services: x.services }));
  }
  r.add('GET', '/api/owner/goals', can('finance'), async (ctx) => {
    const s = await ctxShop(ctx), today = shopNow(s.tz).date;
    const all = await q('SELECT * FROM goals WHERE shop_id = ? ORDER BY starts DESC, id DESC LIMIT 200').all(s.id);
    const current = [], history = [];
    for (const g of all) (g.ends >= today ? current : history).push(await goalOut(s, g, today));
    return { today, current, history: history.slice(0, 60), suggestions: await suggestions(s, today), leaderboard: await leaderboard(s, today), leaderboardOn: s.leaderboard };
  });
  r.add('POST', '/api/owner/goals', can('finance'), async (ctx) => {
    const s = await ctxShop(ctx), b = ctx.body, today = shopNow(s.tz).date;
    if (!GOAL_METRICS.includes(b.metric)) throw bad('Pick what the goal is for.');
    const { starts, ends } = periodRange(b.period, optDay(b.date, s, 'Date'));
    if (ends < today) throw bad('That period is already over.');
    const barberId = b.metric === 'staff_revenue' ? int(b.barberId, 'Staff', { min: 1 }) : null;
    if (barberId && !await q('SELECT 1 FROM barbers WHERE id = ? AND shop_id = ?').get(barberId, s.id)) throw new HttpError(404, 'Staff member not found.');
    const target = int(b.target, 'Target', { min: 1, max: b.metric === 'online_share' ? 10_000 : 2_000_000_000 });
    try {
      const id = (await q('INSERT INTO goals (shop_id, metric, barber_id, period, starts, ends, target, repeat, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run(s.id, b.metric, barberId, b.period, starts, ends, target, !!b.repeat, ctx.user.id)).lastInsertRowid;
      await audit(ctx, 'goal.created', `#${id} ${b.metric} ${b.period} ${starts} ${target}`);
      return { id };
    } catch (e) {
      if (e.code === '23505') throw new HttpError(409, 'There is already a goal for that in this period. Change it instead.');
      throw e;
    }
  });
  r.add('PATCH', '/api/owner/goals/:id', can('finance'), async (ctx) => {
    const g = mine(ctx, await q('SELECT * FROM goals WHERE id = ?').get(int(ctx.params.id, 'Goal', { min: 1 })), 'Goal not found.');
    const target = ctx.body.target !== undefined ? int(ctx.body.target, 'Target', { min: 1, max: g.metric === 'online_share' ? 10_000 : 2_000_000_000 }) : g.target;
    const repeat = ctx.body.repeat !== undefined ? bool(ctx.body.repeat) : g.repeat;
    await q('UPDATE goals SET target = ?, repeat = ? WHERE id = ?').run(target, repeat, g.id);
    return { ok: true };
  });
  r.add('DELETE', '/api/owner/goals/:id', can('finance'), async (ctx) => {
    const g = mine(ctx, await q('SELECT * FROM goals WHERE id = ?').get(int(ctx.params.id, 'Goal', { min: 1 })), 'Goal not found.');
    await q('DELETE FROM goals WHERE id = ?').run(g.id);
    await audit(ctx, 'goal.deleted', `#${g.id} ${g.metric}`);
    return { ok: true };
  });
  // Staff see the month's ranking if the owner leaves it on.
  r.add('GET', '/api/staff/leaderboard', STAFF_AUTH, async (ctx) => {
    const s = await ctxShop(ctx);
    if (!s.leaderboard) return { on: false, rows: [] };
    return { on: true, rows: await leaderboard(s, shopNow(s.tz).date) };
  });

  // ---------- the hourly job: monthly expenses, goal alerts, repeating goals ----------
  const NAMES = { revenue: 'revenue', bookings: 'bookings', new_customers: 'new customers', avg_ticket: 'average ticket', retail: 'retail sales', online_share: 'online booking share', staff_revenue: 'staff revenue' };
  app.moneyJobs = async () => {
    let expenses = 0, alerts = 0;
    for (const id of await activeShopIds()) {
      try {
        const s = await shopOf(id), today = shopNow(s.tz).date;
        expenses += await monthlyExpenses(s);
        const owners = (await q("SELECT id FROM users WHERE shop_id = ? AND role = 'owner' AND active = 1").all(s.id)).map((u) => u.id);
        for (const g of await q('SELECT * FROM goals WHERE shop_id = ? AND starts <= ? AND ends >= ?').all(s.id, today, today)) {
          const st = goalStatus(g, await measure(s, g.metric, g.starts, today, g.barber_id), today);
          const send = [];
          if (st.done >= 100) send.push(['100', `Goal reached: ${NAMES[g.metric]} 🎉`, `You hit this ${g.period}'s ${NAMES[g.metric]} target.`]);
          else if (st.done >= 50) send.push(['50', `Halfway to your ${NAMES[g.metric]} goal`, `${Math.floor(st.done)}% done with ${st.daysLeft} day(s) to go.`]);
          if (st.status === 'behind' && st.elapsedShare >= 0.5) send.push(['behind', `Behind pace: ${NAMES[g.metric]}`, `${Math.floor(st.done)}% done and over half the ${g.period} gone.`]);
          for (const [key, title, body] of send) {
            // Marked first, so two servers running the job cannot both send it.
            if (!(await q('UPDATE goals SET notified = array_append(notified, ?) WHERE id = ? AND NOT (? = ANY(notified))').run(key, g.id, key)).changes) continue;
            if (key === '100' && !g.notified.includes('50')) await q("UPDATE goals SET notified = array_append(notified, '50') WHERE id = ?").run(g.id);
            alerts++;
            for (const uid of owners) await fire(() => notifier.notify(uid, { title, body, url: '/app#money', shopId: s.id }));
          }
        }
        // A repeating goal that has ended sets up the next period with the same target.
        for (const g of await q('SELECT * FROM goals WHERE shop_id = ? AND repeat AND ends < ?').all(s.id, today)) {
          const next = periodRange(g.period, addDays(g.ends, 1));
          await tx(db, async () => {
            await q(`INSERT INTO goals (shop_id, metric, barber_id, period, starts, ends, target, repeat, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, true, ?) ON CONFLICT DO NOTHING`)
              .run(s.id, g.metric, g.barber_id, g.period, next.starts, next.ends, g.target, g.created_by);
            await q('UPDATE goals SET repeat = false WHERE id = ?').run(g.id);
          });
        }
      } catch (e) { console.error('Money jobs, shop', id, e); }
    }
    return { expenses, alerts };
  };
}
