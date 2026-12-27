// Growth: money report, deals and promo codes, gift cards. Shared by the owner's app and the admin panel.
import { $, $$, esc, api, toast, openDialog, closeDialog, confirmBox, formData, busy, money, niceDate, when, plural, hm, rupees, toPaisa } from './ui.js';
import { METHOD_NAME } from './pay.js';
import { dashboard } from './dash.js';

const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const SUBS = [['dash', 'Dashboard'], ['report', 'Month report'], ['deals', 'Deals and codes'], ['gifts', 'Gift cards']];
let sub = 'dash', month = null, giftQ = '';
let ctx = null; // { base, paint, onError, root }
let promos = [], services = [], cards = [], cur = 'Rs';

const monthName = (m) => new Date(m + '-01T00:00:00Z').toLocaleDateString('en-GB', { timeZone: 'UTC', month: 'long', year: 'numeric' });
const shortMonth = (m) => new Date(m + '-01T00:00:00Z').toLocaleDateString('en-GB', { timeZone: 'UTC', month: 'short' });
const shiftMonth = (m, n) => { const d = new Date(m + '-01T00:00:00Z'); d.setUTCMonth(d.getUTCMonth() + n); return d.toISOString().slice(0, 7); };
const pct = (a, b) => (b ? Math.round((a / b) * 100) : 0);
const $m = (n) => esc(money(n, cur));

export function dealText(p, svcName = '') {
  const off = p.kind === 'percent' ? `${p.value}% off` : `${money(p.value, cur)} off`;
  const bits = [];
  if (svcName) bits.push(svcName);
  if (p.days?.length) bits.push(p.days.map((d) => DOW[d]).join(', '));
  if (p.from != null || p.to != null) bits.push(`${p.from != null ? hm(p.from) : 'opening'}–${p.to != null ? hm(p.to) : 'closing'}`);
  if (p.firstVisit) bits.push('first visit');
  if (p.ends) bits.push(`until ${niceDate(p.ends)}`);
  return { off, when: bits.join(' · ') };
}

export async function growthView({ base, paint, onError, root, currency, noDash = false }) {
  ctx = { base, paint, onError, root, noDash };
  // The owner's app has the dashboard under Money.
  if (noDash && sub === 'dash') sub = 'report';
  cur = currency || cur;
  if (!root.dataset.growth) { root.dataset.growth = '1'; root.addEventListener('click', onClick); }
  await render();
}

async function render() {
  const head = `<div class="h-row"><div><p class="eyebrow">Grow the shop</p><h1>Growth</h1></div></div>
    <div class="seg-row" role="tablist">${SUBS.filter(([k]) => !(ctx.noDash && k === 'dash')).map(([k, l]) => `<button class="chip" role="tab" data-g="sub" data-k="${k}" aria-selected="${sub === k}">${l}</button>`).join('')}</div>`;
  if (sub === 'dash') return dashboard({ ...ctx, rerender: render, admin: ctx.base === '/api/admin' }, head);
  if (sub === 'report') return report(head);
  if (sub === 'deals') return deals(head);
  return gifts(head);
}

// ---------- money report ----------
async function report(head) {
  const r = await api('GET', `${ctx.base}/report${month ? `?month=${month}` : ''}`);
  month = r.month; cur = r.currency;
  const t = r.totals, maxM = Math.max(1, ...r.months.map((m) => m.revenue)), maxD = Math.max(1, ...r.days.map((d) => d.revenue));
  const thisMonth = new Date().toISOString().slice(0, 7);
  const table = (rows, cols, emptyText) => rows.length ? `<div class="tbl-wrap"><table class="tbl"><thead><tr>${cols.map((c) => `<th>${c[0]}</th>`).join('')}</tr></thead><tbody>
    ${rows.map((x) => `<tr>${cols.map((c) => `<td class="${c[2] || ''}">${c[1](x)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>` : `<p class="mute">${emptyText}</p>`;
  ctx.paint(`${head}
    <div class="h-row section"><h2>${esc(monthName(month))}</h2>
      <div class="deskbar"><button class="iconbtn" data-g="mprev" aria-label="Previous month">‹</button><button class="btn ghost sm" data-g="mnow">This month</button><button class="iconbtn" data-g="mnext" aria-label="Next month" ${month >= thisMonth ? 'disabled' : ''}>›</button></div></div>
    <div class="figs">
      <div class="fig"><b class="num">${$m(t.revenue)}</b><span>taken, after ${$m(t.refunds)} refunds</span></div>
      <div class="fig"><b class="num">${$m(t.avg)}</b><span>average per paid booking</span></div>
      <div class="fig"><b>${t.visits}</b><span>${t.visits === 1 ? 'visit' : 'visits'} finished</span></div>
      <div class="fig ${t.unrecordedVisits ? 'hot' : ''}"><b class="num">${$m(t.unrecorded)}</b><span>${plural(t.unrecordedVisits, 'finished visit')} with no payment recorded, not counted</span></div>
      <div class="fig"><b class="num">${$m(t.booked)}</b><span>expected from upcoming bookings</span></div>
      <div class="fig ${t.noshows ? 'hot' : ''}"><b class="num">${$m(t.noshowLost)}</b><span>lost to ${plural(t.noshows, 'no-show')}</span></div>
      <div class="fig"><b>${t.customers ? pct(t.returning, t.customers) : 0}%</b><span>of ${plural(t.customers, 'customer')} came back</span></div>
      <div class="fig"><b>${t.newCustomers}</b><span>new sign-ups${t.referred ? `, ${t.referred} by invite` : ''}</span></div>
    </div>
    <div class="grid2">
      <div class="card chart"><h2>Last six months</h2><p class="small mute">Money taken, after refunds. Hover a bar for the amount.</p>
        <div class="bars" role="img" aria-label="${esc(r.months.map((m) => `${shortMonth(m.month)}: ${money(m.revenue, cur)}`).join(', '))}">${r.months.map((m) => `<div class="b ${m.month === month ? 'today' : ''}" title="${esc(monthName(m.month))}: ${esc(money(m.revenue, cur))}, ${plural(m.visits, 'visit')}"><em>${esc(money(m.revenue, ''))}</em><i data-h="${(m.revenue / maxM) * 100}"></i><span>${shortMonth(m.month)}</span></div>`).join('')}</div></div>
      <div class="card chart"><h2>Day by day</h2><p class="small mute">${esc(monthName(month))}. Money counts on the day it was taken, in ${esc(r.tz || 'shop')} time. Spot the quiet days, then put a deal on them.</p>
        <div class="bars thin" role="img" aria-label="Revenue per day">${r.days.map((d) => `<div class="b" title="${esc(niceDate(d.date))}: ${esc(money(d.revenue, cur))}"><em></em><i data-h="${(d.revenue / maxD) * 100}"></i><span>${Number(d.date.slice(8)) % 5 === 1 ? Number(d.date.slice(8)) : ''}</span></div>`).join('')}</div></div>
    </div>
    <div class="grid2 section">
      <div class="stack"><h2>By barber</h2>${table(r.barbers, [['Barber', (x) => `<strong>${esc(x.name)}</strong>`], ['Visits', (x) => x.visits, 'num'], ['Money', (x) => $m(x.revenue), 'num']], 'No finished visits this month.')}</div>
      <div class="stack"><h2>By service</h2>${table(r.services, [['Service', (x) => `<strong>${esc(x.name)}</strong>`], ['Visits', (x) => x.visits, 'num'], ['Money', (x) => $m(x.revenue), 'num']], 'No finished visits this month.')}</div>
      <div class="stack"><h2>How people paid</h2>${table(r.methods, [['Method', (x) => esc(METHOD_NAME[x.method] || x.method)], ['Money', (x) => $m(x.revenue), 'num']], 'No payments recorded this month.')}</div>
      <div class="stack"><h2>Deals used</h2>${table(r.promos, [['Deal', (x) => esc(x.name)], ['Bookings', (x) => x.uses, 'num'], ['Given', (x) => $m(x.given), 'num'], ['Brought in', (x) => $m(x.revenue), 'num']], 'No deals used this month. Add one under Deals and codes.')}</div>
      <div class="stack"><h2>Best customers</h2>${table(r.top, [['Customer', (x) => `<strong>${esc(x.name)}</strong>`], ['Visits', (x) => x.visits, 'num'], ['Spent', (x) => $m(x.spent), 'num']], 'Nobody yet this month.')}</div>
    </div>
    <div class="card stack section"><h2>Gift cards and deals</h2>
      <div class="item"><span class="grow">Gift cards sold in ${esc(monthName(month))}</span><b class="num">${$m(t.giftSold)}</b></div>
      <div class="item"><span class="grow">Gift card money spent in the shop this month</span><b class="num">${$m(t.giftUsed)}</b></div>
      <div class="item"><span class="grow">Still owed on unspent gift cards <span class="small mute">(cuts you have been paid for but not yet given)</span></span><b class="num">${$m(t.giftOutstanding)}</b></div>
      <div class="item"><span class="grow">Discounts given on finished visits</span><b class="num">${$m(t.discounts)}</b></div>
      <div class="item"><span class="grow">Waitlist sign-ups for days in this month</span><b class="num">${t.waitlist}</b></div>
      <div class="item"><span class="grow">Cancellations</span><b class="num">${t.cancelled}</b></div>
    </div>`);
  requestAnimationFrame(() => $$('.bars i', ctx.root).forEach((i) => { i.style.height = Math.max(2, Number(i.dataset.h) * 1.3) + 'px'; }));
}

// ---------- deals and promo codes ----------
async function deals(head) {
  const [p, c] = await Promise.all([api('GET', `${ctx.base}/promos`), api('GET', `${ctx.base}/catalog`)]);
  promos = p.promos; services = c.services; cur = c.shop.currency;
  const svcName = (id) => services.find((s) => s.id === id)?.name || '';
  const row = (x) => {
    const d = dealText(x, svcName(x.serviceId));
    return `<tr><td><strong>${esc(x.name)}</strong><br><span class="small mute">${esc(d.when || 'Any time')}</span></td>
      <td>${x.code ? `<span class="code sm">${esc(x.code)}</span>` : '<span class="tag teal">Automatic</span>'}</td>
      <td class="num"><b>${esc(d.off)}</b></td>
      <td class="num">${x.uses}${x.maxUses ? ` / ${x.maxUses}` : ''}<br><span class="small mute">${$m(x.given)} given</span></td>
      <td>${!x.active ? '<span class="tag">Off</span>' : x.ends && x.ends < new Date().toISOString().slice(0, 10) ? '<span class="tag warn">Ended</span>' : '<span class="tag ok">Live</span>'}</td>
      <td><div class="acts"><button class="btn ghost sm" data-g="editPromo" data-id="${x.id}">Edit</button><button class="btn ghost sm" data-g="togglePromo" data-id="${x.id}">${x.active ? 'Turn off' : 'Turn on'}</button></div></td></tr>`;
  };
  ctx.paint(`${head}
    <div class="grid2 section">
      <div class="card stack tip"><h2>Fill the quiet hours</h2><p class="mute">An <b>automatic deal</b> has no code. It shows on the website and on matching times in the booking screen, and applies by itself. Try 15–20% off on your slowest mornings.</p>
        <button class="btn go" data-g="quick" data-k="quiet">Add a quiet-hours deal</button></div>
      <div class="card stack tip"><h2>Codes for campaigns</h2><p class="mute">A <b>promo code</b> is typed in at booking. Post one on Instagram or Facebook, print it on flyers, or give new customers a welcome discount. Each customer can use a code once.</p>
        <button class="btn go" data-g="quick" data-k="welcome">Add a welcome code</button></div>
    </div>
    <div class="h-row section"><h2>All deals and codes</h2><button class="btn ghost sm" data-g="editPromo">Start from scratch</button></div>
    <div class="tbl-wrap"><table class="tbl"><thead><tr><th>Deal</th><th>Code</th><th>Discount</th><th>Used</th><th>Status</th><th></th></tr></thead><tbody>
    ${promos.map(row).join('') || '<tr><td colspan="6" class="mute center">No deals yet.</td></tr>'}</tbody></table></div>`);
}

function promoDialog(x, preset = {}) {
  const isNew = !x;
  x ??= { kind: 'percent', value: 20, days: [], active: true, ...preset };
  const F = (n, l, v, a = '') => `<label class="field">${l}<input name="${n}" value="${esc(v ?? '')}" ${a}></label>`;
  openDialog(`<form class="stack" id="fPromo"><h2>${isNew ? 'New deal' : 'Edit deal'}</h2>
    ${F('name', 'Name customers see', x.name, 'required maxlength="60" placeholder="Quiet hours 20% off"')}
    ${F('code', 'Promo code <span class="hint">leave empty for an automatic deal</span>', x.code, 'maxlength="20" placeholder="e.g. FRESH20" autocapitalize="characters" autocomplete="off"')}
    <div class="two"><label class="field">Discount type<select name="kind"><option value="percent" ${x.kind === 'percent' ? 'selected' : ''}>Percent off</option><option value="amount" ${x.kind === 'amount' ? 'selected' : ''}>Amount off (${esc(cur)})</option></select></label>
      ${F('value', 'How much', x.kind === 'amount' ? rupees(x.value) : x.value, 'inputmode="decimal" required')}</div>
    <label class="field">Service<select name="serviceId"><option value="">Every service</option>${services.map((s) => `<option value="${s.id}" ${s.id === x.serviceId ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}</select></label>
    <div class="field">Days <span class="hint">none ticked means every day</span><div class="days-pick">${[1, 2, 3, 4, 5, 6, 0].map((d) => `<label><input type="checkbox" name="days" data-multi="1" value="${d}" ${x.days?.includes(d) ? 'checked' : ''}>${DOW[d]}</label>`).join('')}</div></div>
    <div class="two">${F('from', 'From (start time)', x.from != null ? hm(x.from) : '', 'type="time" step="1800"')}${F('to', 'Until', x.to != null ? hm(x.to) : '', 'type="time" step="1800"')}</div>
    <div class="two">${F('starts', 'First day', x.starts, 'type="date"')}${F('ends', 'Last day', x.ends, 'type="date"')}</div>
    ${F('maxUses', 'Stop after this many bookings <span class="hint">empty for no limit</span>', x.maxUses || '', 'type="number" min="0"')}
    <label class="check"><input type="checkbox" name="firstVisit" ${x.firstVisit ? 'checked' : ''}> Only for a customer's first visit</label>
    <label class="check"><input type="checkbox" name="active" ${x.active ? 'checked' : ''}> Live</label>
    <p class="err" role="alert"></p><div class="row"><button class="btn go">Save</button><button type="button" class="btn ghost" data-close>Cancel</button></div></form>`);
  const f = $('#fPromo');
  f.addEventListener('submit', (e) => {
    e.preventDefault();
    const d = formData(f);
    d.days ??= [];
    d.value = d.kind === 'amount' ? toPaisa(d.value) : Number(d.value);
    d.serviceId = d.serviceId ? Number(d.serviceId) : null;
    busy(f.querySelector('button.go'), async () => {
      await api(isNew ? 'POST' : 'PATCH', `${ctx.base}/promos${isNew ? '' : '/' + x.id}`, d);
      closeDialog(); toast(d.code ? `Code ${d.code.toUpperCase()} saved.` : 'Deal saved. Customers see it right away.'); await render();
    }).catch((x2) => { f.querySelector('.err').textContent = x2.message; });
  });
}

// ---------- gift cards ----------
async function gifts(head) {
  const r = await api('GET', `${ctx.base}/giftcards?q=${encodeURIComponent(giftQ)}`);
  cards = r.cards;
  const status = (g) => !g.active ? '<span class="tag">Cancelled</span>' : g.expired ? '<span class="tag warn">Expired</span>' : g.balance ? '<span class="tag ok">Valid</span>' : '<span class="tag">Spent</span>';
  ctx.paint(`${head}
    <div class="figs section">
      <div class="fig"><b class="num">${$m(r.totals.sold)}</b><span>sold, ${plural(r.totals.count, 'card')}</span></div>
      <div class="fig"><b class="num">${$m(r.totals.outstanding)}</b><span>still to be spent</span></div>
    </div>
    <div class="grid2">
      <form class="card stack" id="fGift"><h2>Sell a gift card</h2>
        <p class="mute small">Take the money at the counter, then make the card here. Write the code on a card or send it by message. Anyone can check the balance on the website.</p>
        <div class="chips">${[500, 1000, 1500, 2000, 3000].map((a) => `<button type="button" class="chip" data-g="amt" data-k="${a}">${$m(a * 100)}</button>`).join('')}</div>
        <label class="field">Amount<input name="amount" inputmode="decimal" required></label>
        <div class="two"><label class="field">Bought by<input name="buyer" maxlength="60"></label><label class="field">For<input name="recipient" maxlength="60"></label></div>
        <label class="field">Message or note<input name="note" maxlength="160" placeholder="Happy birthday!"></label>
        <label class="field">Expires <span class="hint">optional</span><input name="expires" type="date"></label>
        <p class="err" role="alert"></p><button class="btn go">Make gift card</button></form>
      <div class="stack"><h2>Find a card</h2>
        <input class="input" id="gq" type="search" placeholder="Code, buyer or name" value="${esc(giftQ)}" autocomplete="off">
        <div class="list">${cards.map((g) => `<div class="item"><span class="code sm">${esc(g.code)}</span><span class="grow"><strong>${$m(g.balance)}</strong> <span class="mute small">of ${$m(g.amount)}</span><br><span class="small mute">${esc([g.recipient && 'for ' + g.recipient, g.buyer && 'from ' + g.buyer].filter(Boolean).join(' · ') || niceDate(g.createdAt.slice(0, 10)))}</span></span>${status(g)}<button class="btn ghost sm" data-g="gift" data-id="${g.id}">Open</button></div>`).join('') || `<p class="mute">${giftQ ? 'No card matches.' : 'No gift cards yet. Great for birthdays and festivals.'}</p>`}</div></div>
    </div>`);
  const f = $('#fGift');
  f.addEventListener('submit', (e) => {
    e.preventDefault();
    busy(f.querySelector('button.go'), async () => {
      const d = formData(f);
      const { card } = await api('POST', `${ctx.base}/giftcards`, { ...d, amount: toPaisa(d.amount) });
      giftQ = '';
      await render();
      showCard(card, true);
    }).catch((x) => { f.querySelector('.err').textContent = x.message; });
  });
  let t;
  $('#gq').addEventListener('input', (e) => { giftQ = e.target.value; clearTimeout(t); t = setTimeout(() => render().then(() => { const i = $('#gq'); i.focus(); i.setSelectionRange(i.value.length, i.value.length); }).catch(ctx.onError), 300); });
}

async function showCard(card, fresh = false) {
  const { card: g, moves } = await api('GET', `${ctx.base}/giftcards/${card.id}`);
  const usable = g.active && !g.expired && g.balance > 0;
  openDialog(`<div class="in"><p class="eyebrow">${fresh ? 'Gift card ready' : 'Gift card'}</p>
    <div class="gift-card"><span class="small">Gift card</span><b class="num">${$m(g.amount)}</b><span class="code">${esc(g.code)}</span>${g.recipient ? `<span>For ${esc(g.recipient)}</span>` : ''}${g.note ? `<span class="small">“${esc(g.note)}”</span>` : ''}${g.expires ? `<span class="small">Valid until ${esc(niceDate(g.expires))}</span>` : ''}</div>
    <p><b class="num">${$m(g.balance)}</b> left${!g.active ? ' · cancelled' : g.expired ? ' · expired' : ''}</p>
    ${usable ? `<form class="stack" id="fUse"><h3>Take payment from this card</h3><div class="two"><label class="field">Amount<input name="amount" inputmode="decimal" required></label><label class="field">Booking ref <span class="hint">optional</span><input name="ref" maxlength="12" autocapitalize="characters"></label></div>
      <label class="field">Note<input name="note" maxlength="160"></label><p class="err" role="alert"></p><button class="btn go">Take from card</button></form>` : ''}
    <h3>History</h3><div class="list">${moves.map((m) => `<div class="item"><span class="grow">${m.kind === 'issue' ? 'Sold' : m.kind === 'use' ? 'Spent' : 'Cancelled'}${m.ref ? ` · booking ${esc(m.ref)}` : ''}${m.note ? ` · ${esc(m.note)}` : ''}<br><span class="small mute">${esc(when(m.at))}${m.by ? ` by ${esc(m.by)}` : ''}</span></span><strong class="num">${m.delta > 0 ? '+' : ''}${esc(money(m.delta, cur))}</strong></div>`).join('')}</div>
    <div class="row">${g.active ? '<button class="btn danger sm" id="gVoid">Cancel card</button>' : ''}<span class="grow"></span><button class="btn ghost" data-close>Close</button></div></div>`);
  $('#fUse')?.addEventListener('submit', (e) => {
    e.preventDefault(); const f = e.target;
    busy(f.querySelector('button.go'), async () => { const d = formData(f); const r = await api('POST', `${ctx.base}/giftcards/${g.id}/use`, { ...d, amount: toPaisa(d.amount) }); toast(`Done. ${money(r.balance, cur)} left on the card.`); await showCard(g); render().catch(ctx.onError); })
      .catch((x) => { f.querySelector('.err').textContent = x.message; });
  });
  $('#gVoid')?.addEventListener('click', async () => {
    if (!(await confirmBox('Cancel this gift card?', `The ${money(g.balance, cur)} left on it can no longer be spent. Only do this for refunds or mistakes.`, 'Cancel card', true))) return;
    try { await api('POST', `${ctx.base}/giftcards/${g.id}/void`, {}); toast('Gift card cancelled.'); await render(); } catch (x) { ctx.onError(x); }
  });
}

// ---------- clicks ----------
async function onClick(e) {
  const t = e.target.closest('[data-g]');
  if (!t) return;
  const id = Number(t.dataset.id);
  try {
    switch (t.dataset.g) {
      case 'sub': sub = t.dataset.k; await render(); break;
      case 'mprev': month = shiftMonth(month, -1); await render(); break;
      case 'mnext': month = shiftMonth(month, 1); await render(); break;
      case 'mnow': month = null; await render(); break;
      case 'editPromo': promoDialog(promos.find((p) => p.id === id)); break;
      case 'quick':
        promoDialog(null, t.dataset.k === 'quiet'
          ? { name: 'Quiet hours 20% off', value: 20, days: [2, 3, 4], from: 600, to: 780 }
          : { name: 'Welcome offer', code: 'WELCOME15', value: 15, firstVisit: true });
        break;
      case 'togglePromo': { const p = promos.find((x) => x.id === id); t.disabled = true; await api('PATCH', `${ctx.base}/promos/${id}`, { active: !p.active }); toast(p.active ? 'Turned off.' : 'Live again.'); await render(); break; }
      case 'amt': { const i = $('#fGift [name=amount]'); i.value = t.dataset.k; i.focus(); break; }
      case 'gift': await showCard(cards.find((g) => g.id === id)); break;
    }
  } catch (x) { t.disabled = false; ctx.onError(x); }
}
