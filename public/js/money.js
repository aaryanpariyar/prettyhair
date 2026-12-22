// The owner's Money tab: today, the dashboard, goals, profit and costs, staff pay and the cash closing.
// Every number comes from the server; amounts are paisa and shown in rupees.
import { $, $$, esc, api, toast, openDialog, closeDialog, confirmBox, formData, busy, money, plural, niceDate, currentShop, rupees, toPaisa } from './ui.js';
import { dashboard } from './dash.js';
import { METHOD_NAME } from './pay.js';

const SUBS = [['today', 'Today'], ['dash', 'Dashboard'], ['goals', 'Goals'], ['profit', 'Profit and costs'], ['pay', 'Staff pay'], ['cash', 'Cash closing']];
const CATS = { rent: 'Rent', salaries: 'Salaries', products: 'Products and stock', electricity: 'Electricity', internet: 'Internet and phone', marketing: 'Marketing', other: 'Other' };
const METRIC = { revenue: 'Revenue', bookings: 'Bookings', new_customers: 'New customers', avg_ticket: 'Average ticket', retail: 'Retail sales', online_share: 'Online booking share', staff_revenue: 'Staff revenue' };
const MONEY_METRIC = new Set(['revenue', 'avg_ticket', 'retail', 'staff_revenue']);
const STATUS = { on_track: ['On track', 'ok'], at_risk: ['At risk', 'warn'], behind: ['Behind', 'bad'], hit: ['Hit', 'ok'], missed: ['Missed', 'bad'] };
let sub = 'today', ctx = null, cur = 'Rs', staff = [], payRange = 'month';

const $m = (n) => esc(money(n, cur));
const fig = (value, label, hot = false) => `<div class="fig ${hot ? 'hot' : ''}"><b class="num">${value}</b><span>${label}</span></div>`;
const table = (head, rows, empty) => rows.length ? `<div class="tbl-wrap"><table class="tbl"><thead><tr>${head.map((h) => `<th class="${h[1] || ''}">${h[0]}</th>`).join('')}</tr></thead><tbody>${rows.join('')}</tbody></table></div>` : `<p class="mute">${empty}</p>`;
const value = (metric, v) => (MONEY_METRIC.has(metric) ? $m(v) : metric === 'online_share' ? `${v / 100}%` : esc(v));
const errTo = (f) => (x) => { f.querySelector('.err').textContent = x.message; };

// Files come through fetch so the shop header and session go with them.
async function download(url) {
  const res = await fetch(url, { headers: currentShop() ? { 'X-Shop': currentShop() } : {}, credentials: 'same-origin' });
  if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || 'Download failed.');
  const name = /filename="([^"]+)"/.exec(res.headers.get('content-disposition') || '')?.[1] || 'download';
  const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(await res.blob()), download: name });
  document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
  toast('Downloaded.');
}

export async function moneyView(c) {
  ctx = c; cur = c.currency || cur;
  if (!c.root.dataset.money) { c.root.dataset.money = '1'; c.root.addEventListener('click', onClick); }
  await render();
}

async function render() {
  const head = `<div class="h-row"><div><p class="eyebrow">Your numbers</p><h1>Money</h1></div></div>
    <div class="seg-row" role="tablist">${SUBS.map(([k, l]) => `<button class="chip" role="tab" data-mo="sub" data-k="${k}" aria-selected="${sub === k}">${l}</button>`).join('')}</div>`;
  if (sub === 'dash') return dashboard({ base: '/api/owner', paint: ctx.paint, root: ctx.root, onError: ctx.onError, rerender: render }, head);
  const views = { today, goals, profit, pay, cash };
  ctx.paint(`${head}<div class="stack"><div class="skeleton"></div></div>`);
  ctx.paint(head + await views[sub]());
  $$('[data-w]', ctx.root).forEach((el) => { el.style.width = Math.min(100, Number(el.dataset.w)) + '%'; });
  if (sub === 'cash') bindClosing(ctx.day, render);
}

// ---------- today ----------
async function today() {
  const t = await api('GET', '/api/owner/today');
  const f = t.forecast;
  return `<div class="figs section">
      ${fig(t.bookings, `bookings today (${t.open} still to come)`)}${fig(t.completed, 'completed')}${fig(t.noshows, 'no-shows', t.noshows > 0)}
      ${fig($m(t.revenue), 'taken today')}${fig($m(t.cash), 'in cash')}${fig($m(t.digital), 'digital (eSewa, Khalti, card…)')}</div>
    <div class="card stack section"><h2>This month</h2>
      <div class="item"><span class="grow">Taken so far</span><b class="num">${$m(f.soFar)}</b></div>
      <div class="item"><span class="grow">Month end at this pace <span class="small mute">from the daily average of the days already finished</span></span><b class="num">${f.projected == null ? '–' : $m(f.projected)}</b></div>
      <div class="item"><span class="grow">Still to come from bookings already made this month</span><b class="num">${$m(f.booked)}</b></div></div>`;
}

// ---------- goals ----------
async function goals() {
  const g = await api('GET', '/api/owner/goals');
  staff = (await api('GET', '/api/owner/catalog')).barbers.filter((b) => b.active);
  const name = (x) => (x.metric === 'staff_revenue' ? `${METRIC[x.metric]}: ${esc(staff.find((b) => b.id === x.barberId)?.name || 'staff')}` : METRIC[x.metric]);
  const card = (x) => `<div class="card stack goal"><div class="row"><strong class="grow">${name(x)} <span class="small mute">· this ${x.period}</span></strong><span class="tag ${STATUS[x.status][1]}">${STATUS[x.status][0]}</span></div>
    <div class="meter big" role="progressbar" aria-valuenow="${Math.round(x.done)}" aria-valuemin="0" aria-valuemax="100"><i data-w="${x.done}"></i></div>
    <div class="row small"><span class="grow">${value(x.metric, x.actual)} of ${value(x.metric, x.target)} · ${Math.floor(x.done)}%</span>${x.pace ? `<span>${value(x.metric, x.pace)} a day needed for ${plural(x.daysLeft, 'day')}</span>` : ''}</div>
    <div class="row"><button class="btn ghost sm" data-mo="goalEdit" data-id="${x.id}">Change</button><button class="btn ghost sm" data-mo="goalDel" data-id="${x.id}">Remove</button>${x.repeat ? '<span class="small mute">Repeats</span>' : ''}</div></div>`;
  ctx.goals = g;
  return `<div class="h-row section"><h2>Now</h2><button class="btn go sm" data-mo="goalNew">Set a goal</button></div>
    <div class="grid2">${g.current.map(card).join('') || '<p class="mute">No goals yet. Set one for revenue, bookings, new customers and more.</p>'}</div>
    <div class="grid2 section">
      <div class="stack"><div class="row"><h2 class="grow">Staff this month</h2><label class="check small"><input type="checkbox" data-mo="lb" ${g.leaderboardOn ? 'checked' : ''}> Staff can see this</label></div>
        ${table([['#'], ['Staff'], ['Services', 'num'], ['Revenue', 'num']], g.leaderboard.map((x) => `<tr><td>${x.rank}</td><td>${esc(x.name)}</td><td class="num">${x.services}</td><td class="num">${$m(x.revenue)}</td></tr>`), 'Nobody has done a service this month yet.')}</div>
      <div class="stack"><h2>History</h2>
        ${table([['Goal'], ['Period'], ['Result', 'num'], ['']], g.history.map((x) => `<tr><td>${name(x)}</td><td>${esc(niceDate(x.starts))}${x.period === 'day' ? '' : ` – ${esc(niceDate(x.ends))}`}</td><td class="num">${value(x.metric, x.actual)} / ${value(x.metric, x.target)}</td><td><span class="tag ${STATUS[x.status][1]}">${STATUS[x.status][0]}</span></td></tr>`), 'Finished goals show here, hit or missed.')}</div></div>`;
}

function goalDialog(x) {
  const g = ctx.goals, isNew = !x;
  x ??= { metric: 'revenue', period: 'month', target: g.suggestions.revenue?.month ?? '' };
  const toInput = (metric, v) => (v === '' || v == null ? '' : MONEY_METRIC.has(metric) ? rupees(v) : metric === 'online_share' ? v / 100 : v);
  openDialog(`<form class="stack" id="fGoal"><h2>${isNew ? 'Set a goal' : 'Change goal'}</h2>
    ${isNew ? `<div class="two"><label class="field">For<select name="metric">${Object.entries(METRIC).map(([k, l]) => `<option value="${k}" ${k === x.metric ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
      <label class="field">Each<select name="period">${['day', 'week', 'month', 'year'].map((p) => `<option ${p === x.period ? 'selected' : ''}>${p}</option>`).join('')}</select></label></div>
    <label class="field" id="gStaff" hidden>Who<select name="barberId">${staff.map((b) => `<option value="${b.id}">${esc(b.name)}</option>`).join('')}</select></label>` : `<p class="mute">${METRIC[x.metric]}, this ${x.period}</p>`}
    <label class="field"><span id="gUnit">Target</span><input name="target" inputmode="decimal" required value="${esc(toInput(x.metric, x.target))}"></label>
    <p class="small mute" id="gHint"></p>
    <label class="check"><input type="checkbox" name="repeat" ${x.repeat ? 'checked' : ''}> Set the same goal again when this one ends</label>
    <p class="err" role="alert"></p><div class="row"><button class="btn go">Save</button><button type="button" class="btn ghost" data-close>Cancel</button></div></form>`);
  const f = $('#fGoal');
  const sync = () => {
    const metric = f.elements.metric?.value || x.metric, period = f.elements.period?.value || x.period, sg = g.suggestions[metric];
    if ($('#gStaff')) $('#gStaff').hidden = metric !== 'staff_revenue';
    $('#gUnit').textContent = MONEY_METRIC.has(metric) ? `Target (${cur})` : metric === 'online_share' ? 'Target (% of bookings)' : 'Target';
    $('#gHint').innerHTML = sg ? `Suggested: <button type="button" class="linkish" data-sg="${toInput(metric, sg[period])}">${value(metric, sg[period])}</button> (last 3 months' average ${value(metric, sg.basis)} a month, plus a bit)` : metric === 'staff_revenue' ? '' : 'Suggestions appear after your first full month.';
  };
  f.addEventListener('change', sync); sync();
  f.addEventListener('click', (e) => { const b = e.target.closest('[data-sg]'); if (b) f.elements.target.value = b.dataset.sg; });
  f.addEventListener('submit', (e) => {
    e.preventDefault();
    const d = formData(f), metric = d.metric || x.metric;
    const target = MONEY_METRIC.has(metric) ? toPaisa(d.target) : metric === 'online_share' ? Math.round(Number(d.target) * 100) : Number(d.target);
    busy(f.querySelector('button.go'), async () => {
      if (isNew) await api('POST', '/api/owner/goals', { metric, period: d.period, target, repeat: d.repeat, barberId: metric === 'staff_revenue' ? Number(d.barberId) : undefined });
      else await api('PATCH', `/api/owner/goals/${x.id}`, { target, repeat: d.repeat });
      closeDialog(); toast('Saved.'); await render();
    }).catch(errTo(f));
  });
}

// ---------- profit and costs ----------
async function profit() {
  const [p, e] = await Promise.all([api('GET', '/api/owner/profit?months=12'), api('GET', '/api/owner/expenses?range=month')]);
  ctx.expenses = e;
  const max = Math.max(1, ...p.months.map((m) => Math.max(m.revenue, m.expenses)));
  return `<div class="h-row section"><h2>Last 12 months</h2><div class="row"><button class="btn ghost sm" data-mo="dl" data-k="/api/owner/profit?months=12&format=csv">Spreadsheet (CSV)</button><button class="btn ghost sm" data-mo="dl" data-k="/api/owner/profit?months=12&format=pdf">PDF</button><button class="btn ghost sm" data-mo="dl" data-k="/api/owner/vat-report?range=month">VAT sales report, this month</button></div></div>
    ${table([['Month'], ['Revenue', 'num'], ['Expenses', 'num'], ['Profit', 'num'], ['']], p.months.slice().reverse().map((m) => `<tr><td>${esc(new Date(m.month + '-01T00:00:00Z').toLocaleDateString('en-GB', { timeZone: 'UTC', month: 'short', year: 'numeric' }))}</td>
      <td class="num">${$m(m.revenue)}</td><td class="num">${$m(m.expenses)}</td><td class="num ${m.profit < 0 ? 'neg' : ''}"><strong>${$m(m.profit)}</strong></td>
      <td class="pl"><span class="meter"><i data-w="${(Math.max(0, m.revenue) / max) * 100}"></i></span><span class="meter cost"><i data-w="${(m.expenses / max) * 100}"></i></span></td></tr>`), '')}
    <div class="grid2 section">
      <div class="stack"><div class="h-row"><h2>This month's expenses · ${$m(e.total)}</h2><button class="btn go sm" data-mo="expNew">Add expense</button></div>
        <div class="list">${e.expenses.map((x) => `<div class="item"><span class="grow"><strong>${esc(CATS[x.category])}</strong>${x.note ? ` · ${esc(x.note)}` : ''}${x.recurring_id ? ' <span class="tag">Monthly</span>' : ''}<br><span class="small mute">${esc(niceDate(x.day))}${x.staff ? ` · ${esc(x.staff)}` : ''}</span></span><b class="num">${$m(x.amount)}</b><button class="iconbtn" data-mo="expDel" data-id="${x.id}" aria-label="Delete this expense">×</button></div>`).join('') || '<p class="mute">Nothing entered this month.</p>'}</div>
        <button class="btn ghost sm" data-mo="dl" data-k="/api/owner/expenses?range=month&format=csv">Download this month (CSV)</button></div>
      <div class="stack"><div class="h-row"><h2>Every month</h2><button class="btn go sm" data-mo="recNew">Add monthly bill</button></div>
        <p class="small mute">Rent, salaries and other bills that repeat are entered for you each month.</p>
        <div class="list">${e.recurring.map((x) => `<div class="item"><span class="grow"><strong>${esc(CATS[x.category])}</strong>${x.note ? ` · ${esc(x.note)}` : ''}<br><span class="small mute">Day ${x.day} of each month${x.active ? '' : ' · stopped'}</span></span><b class="num">${$m(x.amount)}</b><button class="btn ghost sm" data-mo="recToggle" data-id="${x.id}" data-on="${x.active ? 0 : 1}">${x.active ? 'Stop' : 'Start again'}</button></div>`).join('') || '<p class="mute">None yet.</p>'}</div></div></div>`;
}

function expenseDialog(monthly) {
  const today = new Date().toISOString().slice(0, 10);
  openDialog(`<form class="stack" id="fExp"><h2>${monthly ? 'Add a monthly bill' : 'Add an expense'}</h2>
    <div class="two"><label class="field">Category<select name="category">${Object.entries(CATS).map(([k, l]) => `<option value="${k}">${l}</option>`).join('')}</select></label>
      <label class="field">Amount (${esc(cur)})<input name="amount" inputmode="decimal" required></label></div>
    <div class="two"><label class="field">${monthly ? 'First month' : 'Day'}<input name="day" type="date" required value="${today}"></label>
      ${monthly ? '<label class="field">Due on day <span class="hint">1 to 28</span><input name="dayOfMonth" type="number" min="1" max="28" value="1" required></label>' : '<span></span>'}</div>
    <label class="field">Note <span class="hint">optional</span><input name="note" maxlength="160"></label>
    <p class="err" role="alert"></p><div class="row"><button class="btn go">Save</button><button type="button" class="btn ghost" data-close>Cancel</button></div></form>`);
  const f = $('#fExp');
  f.addEventListener('submit', (e) => {
    e.preventDefault();
    const d = formData(f), body = { category: d.category, amount: toPaisa(d.amount), note: d.note };
    busy(f.querySelector('button.go'), async () => {
      if (monthly) await api('POST', '/api/owner/recurring', { ...body, starts: d.day, dayOfMonth: d.dayOfMonth });
      else await api('POST', '/api/owner/expenses', { ...body, day: d.day });
      closeDialog(); toast('Saved.'); await render();
    }).catch(errTo(f));
  });
}

// ---------- staff pay ----------
async function pay() {
  const [p, c, cat] = await Promise.all([api('GET', `/api/owner/payouts?range=${payRange}`), api('GET', '/api/owner/commissions'), api('GET', '/api/owner/catalog')]);
  ctx.pay = p; ctx.rules = c.rules; ctx.cat = cat;
  const who = (id) => (id ? esc(cat.barbers.find((b) => b.id === id)?.name || 'Removed') : 'Everyone');
  const what = (id) => (id ? esc(cat.services.find((s) => s.id === id)?.name || 'Removed') : 'Every service');
  const rule = (r) => (r.kind === 'percent' ? `${r.value / 100}%` : `${$m(r.value)} each`);
  return `<div class="seg-row section">${[['month', 'This month'], ['30d', '30 days'], ['7d', '7 days'], ['today', 'Today']].map(([k, l]) => `<button class="chip" data-mo="payRange" data-k="${k}" aria-pressed="${payRange === k}">${l}</button>`).join('')}
      <button class="btn ghost sm" data-mo="dl" data-k="/api/owner/payouts?range=${payRange}&format=csv">Download (CSV)</button></div>
    ${table([['Staff'], ['Services', 'num'], ['Service revenue', 'num'], ['Commission', 'num'], ['Tips', 'num'], ['Retail sold', 'num'], ['Paid', 'num'], ['Still owed', 'num'], ['']],
      p.staff.map((x) => `<tr><td><strong>${esc(x.name)}</strong></td><td class="num">${x.services}</td><td class="num">${$m(x.serviceRevenue)}</td><td class="num">${$m(x.commission)}</td><td class="num">${$m(x.tips)}</td><td class="num">${$m(x.retail)}</td><td class="num">${$m(x.paid)}</td><td class="num"><strong>${$m(x.owed)}</strong></td>
        <td>${x.owed > 0 ? `<button class="btn ghost sm" data-mo="payout" data-id="${x.barberId}">Record payment</button>` : ''}</td></tr>`), 'No staff yet.')}
    <p class="small mute">Commission counts completed bookings at their final price, and services added at checkout. Payments to staff are entered as salaries, so they show in profit too.</p>
    <div class="h-row section"><h2>Commission rules</h2><button class="btn go sm" data-mo="ruleNew">Add rule</button></div>
    <p class="small mute">The most specific rule wins: a person and a service, then the service, then the person, then everyone.</p>
    ${table([['Who'], ['Service'], ['Commission', 'num'], ['']], c.rules.map((r, i) => `<tr><td>${who(r.barberId)}</td><td>${what(r.serviceId)}</td><td class="num">${rule(r)}</td><td><button class="btn ghost sm" data-mo="ruleDel" data-id="${i}">Remove</button></td></tr>`), 'No commission set: staff earn nothing extra on services.')}`;
}

function ruleDialog() {
  const { cat } = ctx;
  openDialog(`<form class="stack" id="fRule"><h2>Commission rule</h2>
    <div class="two"><label class="field">Who<select name="barberId"><option value="">Everyone</option>${cat.barbers.map((b) => `<option value="${b.id}">${esc(b.name)}</option>`).join('')}</select></label>
      <label class="field">Service<select name="serviceId"><option value="">Every service</option>${cat.services.map((s) => `<option value="${s.id}">${esc(s.name)}</option>`).join('')}</select></label></div>
    <div class="two"><label class="field">Kind<select name="kind"><option value="percent">Percent of the price</option><option value="fixed">Fixed amount per service</option></select></label>
      <label class="field">Value <span class="hint">% or ${esc(cur)}</span><input name="value" inputmode="decimal" required></label></div>
    <p class="err" role="alert"></p><div class="row"><button class="btn go">Save</button><button type="button" class="btn ghost" data-close>Cancel</button></div></form>`);
  const f = $('#fRule');
  f.addEventListener('submit', (e) => {
    e.preventDefault();
    const d = formData(f);
    const r = { barberId: d.barberId ? Number(d.barberId) : null, serviceId: d.serviceId ? Number(d.serviceId) : null, kind: d.kind, value: toPaisa(d.value) }; // percent x100 = basis points, the same sum as rupees -> paisa
    const rest = ctx.rules.filter((x) => !(x.barberId === r.barberId && x.serviceId === r.serviceId));
    busy(f.querySelector('button.go'), async () => { await api('PUT', '/api/owner/commissions', { rules: [...rest, r] }); closeDialog(); toast('Saved.'); await render(); }).catch(errTo(f));
  });
}

// ---------- cash closing ----------
async function cash() {
  const d = ctx.day = await api('GET', '/api/owner/daybook');
  return `<div class="grid2 section"><div>${closingCard(d)}</div>
    <div class="stack"><h2>Recent days</h2>${table([['Day'], ['Expected', 'num'], ['Counted', 'num'], ['Difference', 'num']], d.recent.map((x) => `<tr><td>${esc(niceDate(x.day))}</td><td class="num">${$m(x.expected)}</td><td class="num">${$m(x.counted)}</td><td class="num ${x.difference ? 'neg' : ''}">${x.difference > 0 ? '+' : ''}${$m(x.difference)}</td></tr>`), 'No days closed yet.')}</div></div>`;
}
function closingCard(d) {
  const methods = Object.entries(d.byMethod).map(([k, v]) => `<div class="item"><span class="grow">${esc(METHOD_NAME[k] || k)}</span><b class="num">${$m(v)}</b></div>`).join('');
  if (d.closing) {
    const c = d.closing;
    return `<div class="card stack"><h2>${esc(niceDate(d.day))} is closed</h2><p class="small mute">By ${esc(c.by || 'staff')}</p>
      <div class="item"><span class="grow">Expected in the drawer</span><b class="num">${$m(c.expected)}</b></div><div class="item"><span class="grow">Counted</span><b class="num">${$m(c.counted)}</b></div>
      <div class="item ${c.difference ? 'hot' : ''}"><span class="grow">Difference</span><b class="num">${c.difference > 0 ? '+' : ''}${$m(c.difference)}</b></div>${c.note ? `<p class="small">“${esc(c.note)}”</p>` : ''}</div>`;
  }
  return `<form class="card stack" id="fClose"><h2>Close ${esc(niceDate(d.day))}</h2>
    <div class="item"><span class="grow">Cash taken</span><b class="num">${$m(d.cashIn)}</b></div><div class="item"><span class="grow">Cash refunded</span><b class="num">−${$m(d.cashOut)}</b></div>
    ${methods ? `<details><summary class="small">Everything taken today, by method</summary>${methods}</details>` : ''}
    <div class="two"><label class="field">Cash at opening (${esc(cur)})<input name="float" inputmode="decimal" value="${rupees(d.suggestedFloat)}"></label>
      <label class="field">Cash counted now (${esc(cur)})<input name="counted" inputmode="decimal" required></label></div>
    <p class="small mute" id="closeDiff" role="status"></p>
    <label class="field">Note <span class="hint">optional, e.g. why it is short</span><input name="note" maxlength="200"></label>
    <p class="err" role="alert"></p><button class="btn go">Close the day</button></form>`;
}
function bindClosing(d, onDone) {
  const f = $('#fClose'); if (!f) return;
  const diff = () => {
    const exp = (toPaisa(f.elements.float.value || 0) || 0) + d.cashIn - d.cashOut, n = toPaisa(f.elements.counted.value || 0);
    $('#closeDiff').textContent = f.elements.counted.value === '' ? `Expected in the drawer: ${money(exp, cur)}` : n === exp ? 'Matches exactly.' : `${money(Math.abs(n - exp), cur)} ${n > exp ? 'over' : 'short'}.`;
  };
  f.addEventListener('input', diff); diff();
  f.addEventListener('submit', (e) => {
    e.preventDefault();
    const x = formData(f);
    busy(f.querySelector('button.go'), async () => {
      const r = await api('POST', '/api/owner/daybook', { date: d.day, float: toPaisa(x.float || 0), counted: toPaisa(x.counted), note: x.note });
      toast(r.difference ? `Closed. ${money(Math.abs(r.difference), cur)} ${r.difference > 0 ? 'over' : 'short'}.` : 'Closed. The cash matches.'); onDone();
    }).catch(errTo(f));
  });
}
// The desk's "Close the day" button, for anyone allowed to take payments.
export async function closingDialog(currency) {
  cur = currency || cur;
  const d = await api('GET', '/api/owner/daybook');
  openDialog(`<div class="in">${closingCard(d)}<div class="row"><button class="btn ghost" data-close>Close</button></div></div>`);
  bindClosing(d, closeDialog);
}

// ---------- clicks ----------
async function onClick(e) {
  const t = e.target.closest('[data-mo]');
  if (!t) return;
  const id = Number(t.dataset.id);
  try {
    switch (t.dataset.mo) {
      case 'sub': sub = t.dataset.k; await render(); break;
      case 'dl': t.disabled = true; await download(t.dataset.k); break;
      case 'goalNew': goalDialog(); break;
      case 'goalEdit': goalDialog(ctx.goals.current.find((x) => x.id === id)); break;
      case 'goalDel': if (await confirmBox('Remove this goal?', 'Its history goes too.', 'Remove', true)) { await api('DELETE', `/api/owner/goals/${id}`); await render(); } break;
      case 'lb': await api('PUT', '/api/owner/business', { leaderboard: t.checked }); toast(t.checked ? 'Staff can see the ranking.' : 'Hidden from staff.'); break;
      case 'expNew': expenseDialog(false); break;
      case 'recNew': expenseDialog(true); break;
      case 'expDel': if (await confirmBox('Delete this expense?', 'It comes off the month\'s costs.', 'Delete', true)) { await api('DELETE', `/api/owner/expenses/${id}`); await render(); } break;
      case 'recToggle': await api('PATCH', `/api/owner/recurring/${id}`, { active: t.dataset.on === '1' }); await render(); break;
      case 'payRange': payRange = t.dataset.k; await render(); break;
      case 'ruleNew': ruleDialog(); break;
      case 'ruleDel': await api('PUT', '/api/owner/commissions', { rules: ctx.rules.filter((_, i) => i !== id) }); await render(); break;
      case 'payout': {
        const x = ctx.pay.staff.find((s) => s.barberId === id);
        openDialog(`<form class="stack" id="fPayout"><h2>Pay ${esc(x.name)}</h2><p class="mute">${$m(x.owed)} owed for this period.</p>
          <label class="field">Amount (${esc(cur)})<input name="amount" inputmode="decimal" required value="${rupees(x.owed)}"></label>
          <p class="err" role="alert"></p><div class="row"><button class="btn go">Record payment</button><button type="button" class="btn ghost" data-close>Cancel</button></div></form>`);
        const f = $('#fPayout');
        f.addEventListener('submit', (ev) => { ev.preventDefault(); busy(f.querySelector('button.go'), async () => { await api('POST', '/api/owner/payouts', { barberId: id, amount: toPaisa(f.elements.amount.value) }); closeDialog(); toast('Recorded as salaries.'); await render(); }).catch(errTo(f)); });
        break;
      }
    }
  } catch (x) { ctx.onError(x); } finally { if (t.dataset.mo === 'dl') t.disabled = false; }
}
