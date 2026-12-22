// Revenue dashboard: pick a period, see it against the one before, break it down, download it.
// Used inside Growth by the owner's app and the admin panel. Every number is worked out on the server.
import { $, $$, esc, api, money, plural, currentShop, toast, openDialog, closeDialog, busy, when } from './ui.js';
import { METHOD_NAME } from './pay.js';
import { qrMatrix, qrSvg } from './qr.js';

const CHANNEL_NAME = { direct: 'Direct or typed in', qr: 'QR codes', campaign: 'Campaign links', social: 'Social media', search: 'Search engines', referral: 'Other websites', unknown: 'Not recorded (older bookings)' };

const RANGES = [['today', 'Today'], ['7d', '7 days'], ['30d', '30 days'], ['month', 'This month'], ['custom', 'Pick dates']];
const SOURCE_NAME = { online: 'Online booking', walk_in: 'Walk-in', phone: 'Phone', staff: 'Added by staff', unknown: 'Not recorded (older bookings)' };
const WEEK = [1, 2, 3, 4, 5, 6, 0], DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
let range = '30d', from = '', to = '', ctx = null, cur = 'Rs', last = null;

const day = (d, year = false) => new Date(d + 'T00:00:00Z').toLocaleDateString('en-GB', { timeZone: 'UTC', day: 'numeric', month: 'short', ...(year ? { year: 'numeric' } : {}) });
const span = (a, b) => (a === b ? day(a, true) : `${day(a)} – ${day(b, true)}`);
const $m = (n) => esc(money(n, cur));
const query = () => `range=${range}${range === 'custom' ? `&from=${from}&to=${to}` : ''}`;

// "▲ 12%" against the period before. For rates the change is in points; for cancellations and no-shows, up is bad.
function change(now, before, { points = false, upIsBad = false } = {}) {
  if (now == null || before == null) return '';
  if (!points && before === 0) return now ? '<span class="delta">new</span>' : '';
  const d = points ? Math.round((now - before) * 10) / 10 : Math.round(((now - before) / Math.abs(before)) * 100);
  if (!d) return '<span class="delta">no change</span>';
  const good = d > 0 !== upIsBad;
  return `<span class="delta ${good ? 'up' : 'down'}">${d > 0 ? '▲' : '▼'} ${Math.abs(d)}${points ? ' pts' : '%'}</span>`;
}
const fig = (value, label, delta = '', hot = false) => `<div class="fig ${hot ? 'hot' : ''}"><b class="num">${value}</b><span>${label}</span>${delta}</div>`;
const pc = (v) => (v == null ? '–' : `${v}%`);
const table = (rows, cols, emptyText) => rows.length ? `<div class="tbl-wrap"><table class="tbl"><thead><tr>${cols.map((c) => `<th class="${c[2] || ''}">${c[0]}</th>`).join('')}</tr></thead><tbody>
  ${rows.map((x) => `<tr>${cols.map((c) => `<td class="${c[2] || ''}">${c[1](x)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>` : `<p class="mute">${emptyText}</p>`;
const bars = (items, label, thin = false) => {
  const max = Math.max(1, ...items.map((x) => x.v));
  return `<div class="bars ${thin ? 'thin' : ''}" role="img" aria-label="${esc(label)}: ${esc(items.map((x) => `${x.title}`).join(', '))}">${items.map((x) =>
    `<div class="b ${x.cls || ''}" title="${esc(x.title)}"><em>${esc(x.em ?? '')}</em><i data-h="${(x.v / max) * 100}"></i><span>${esc(x.label)}</span></div>`).join('')}</div>`;
};

export async function dashboard(c, head) {
  ctx = c;
  if (!ctx.root.dataset.dash) { ctx.root.dataset.dash = '1'; ctx.root.addEventListener('click', onClick); ctx.root.addEventListener('submit', onSubmit); }
  const filters = `<div class="seg-row dash-filters" role="tablist" aria-label="Period">${RANGES.map(([k, l]) => `<button class="chip" role="tab" data-d="range" data-k="${k}" aria-selected="${range === k}">${l}</button>`).join('')}</div>
    <form class="row dash-custom" id="fRange" ${range === 'custom' ? '' : 'hidden'}><label class="field">From<input type="date" name="from" value="${esc(from)}" required></label>
      <label class="field">To<input type="date" name="to" value="${esc(to)}" required></label><button class="btn go sm">Show</button></form>`;
  if (range === 'custom' && !(from && to)) return ctx.paint(`${head}${filters}<p class="mute">Pick a start and end day (up to a year).</p>`);
  ctx.paint(`${head}${filters}<div class="dash-loading" aria-busy="true"><div class="figs">${'<div class="fig skel"><b>&nbsp;</b><span>&nbsp;</span></div>'.repeat(6)}</div></div>`);
  let r, shops = null, f, ins;
  try {
    [r, f, shops, ins] = await Promise.all([api('GET', `${ctx.base}/analytics?${query()}`), api('GET', `${ctx.base}/funnel?${query()}`), ctx.admin ? api('GET', `/api/admin/analytics/shops?${query()}`) : null,
      api('GET', `${ctx.base}/insights?${query()}`)]);
  } catch (e) {
    return ctx.paint(`${head}${filters}<div class="empty" role="alert"><p>Could not load the numbers: ${esc(e.message)}</p><button class="btn ghost sm" data-d="retry">Try again</button></div>`);
  }
  last = r; cur = r.currency;
  const { now: n, before: b, period: p } = r;
  const vs = `vs ${span(p.prevFrom, p.prevTo)}`;
  const nothing = !n.bookings && !n.gross && !r.expected;
  const hours = r.hours.length ? Array.from({ length: r.hours.at(-1).hour - r.hours[0].hour + 1 }, (_, i) => r.hours[0].hour + i) : [];
  const hourN = new Map(r.hours.map((h) => [h.hour, h.n])), dowN = new Map(r.weekdays.map((d) => [d.dow, d.n]));
  const topHour = r.hours.reduce((a, h) => (h.n > (a?.n || 0) ? h : a), null), topDay = r.weekdays.reduce((a, d) => (d.n > (a?.n || 0) ? d : a), null);
  ctx.paint(`${head}${filters}
    <div class="h-row section"><div><h2>${esc(span(p.from, p.to))}</h2><p class="small mute">${esc(r.shop.name)} · compared with ${esc(span(p.prevFrom, p.prevTo))} · times in ${esc(r.tz)}</p></div>
      <div class="row"><button class="btn ghost sm" data-d="csv" data-k="payments">Download payments (CSV)</button><button class="btn ghost sm" data-d="csv" data-k="bookings">Download bookings (CSV)</button></div></div>
    ${nothing ? '<div class="empty"><p>No bookings or payments in this period yet.</p><p class="small">Try a longer period, or take payments on the desk to see revenue here.</p></div>' : `
    <div class="figs dash-figs">
      ${fig($m(n.revenue), `revenue, paid minus ${$m(n.refunds)} refunds`, change(n.revenue, b.revenue))}
      ${fig(n.completed, `completed ${n.completed === 1 ? 'booking' : 'bookings'}`, change(n.completed, b.completed))}
      ${fig($m(n.avg), `average per paid booking (${n.paidBookings})`, change(n.avg, b.avg))}
      ${fig(pc(n.repeatRate), `repeat customers (${n.returning} of ${n.customers})`, change(n.repeatRate, b.repeatRate, { points: true }))}
      ${fig(pc(n.cancelRate), `cancelled (${n.cancelled} of ${n.bookings} bookings)`, change(n.cancelRate, b.cancelRate, { points: true, upIsBad: true }), n.cancelRate > 15)}
      ${fig(pc(n.noshowRate), `no-shows (${n.noshows} of ${n.completed + n.noshows} due)`, change(n.noshowRate, b.noshowRate, { points: true, upIsBad: true }), n.noshowRate > 10)}
    </div>
    <p class="small mute dash-vs">Arrows compare with ${esc(span(p.prevFrom, p.prevTo))}.</p>
    ${insights(ins, n)}
    <div class="grid2">
      <div class="card stack"><h2>Not counted as revenue</h2>
        <div class="item"><span class="grow">Expected from upcoming bookings in this period</span><b class="num">${$m(r.expected)}</b></div>
        <div class="item"><span class="grow">Expected from all upcoming bookings</span><b class="num">${$m(r.expectedAll)}</b></div>
        <div class="item ${r.unrecorded.visits ? 'hot' : ''}"><span class="grow">${plural(r.unrecorded.visits, 'completed visit')} with no payment recorded <span class="small mute">(take payment on the desk to count it)</span></span><b class="num">${$m(r.unrecorded.due)}</b></div>
      </div>
      <div class="card chart"><h2>Revenue by day</h2><p class="small mute">On the day the money was taken. Hover a bar for the amount.</p>
        ${bars(r.days.map((d, i) => ({ v: Math.max(0, d.revenue), title: `${day(d.date)}: ${money(d.revenue, cur)}`, label: r.days.length <= 8 ? day(d.date) : i % Math.ceil(r.days.length / 10) === 0 ? String(Number(d.date.slice(8))) : '' })), 'Revenue by day', r.days.length > 14)}</div>
    </div>
    <div class="grid2 section">
      <div class="card chart"><h2>Busiest days</h2><p class="small mute">${topDay ? `Most bookings on ${DOW[topDay.dow]}s.` : 'No bookings yet.'} Cancelled bookings left out.</p>
        ${bars(WEEK.map((d) => ({ v: dowN.get(d) || 0, title: `${DOW[d]}: ${plural(dowN.get(d) || 0, 'booking')}`, em: dowN.get(d) || '', label: DOW[d], cls: d === topDay?.dow ? 'today' : '' })), 'Bookings by weekday')}</div>
      <div class="card chart"><h2>Busiest hours</h2><p class="small mute">${topHour ? `Most bookings start at ${String(topHour.hour).padStart(2, '0')}:00.` : 'No bookings yet.'}</p>
        ${bars(hours.map((h) => ({ v: hourN.get(h) || 0, title: `${String(h).padStart(2, '0')}:00: ${plural(hourN.get(h) || 0, 'booking')}`, em: hourN.get(h) || '', label: String(h), cls: h === topHour?.hour ? 'today' : '' })), 'Bookings by hour')}</div>
    </div>
    <div class="grid2 section">
      <div class="stack"><h2>By service</h2>${table(r.services, [['Service', (x) => `<strong>${esc(x.name)}</strong>`], ['Completed', (x) => x.completed, 'num'], ['Revenue', (x) => $m(x.revenue), 'num']], 'Nothing in this period.')}</div>
      <div class="stack"><h2>By barber</h2>${table(r.barbers, [['Barber', (x) => `<strong>${esc(x.name)}</strong>`], ['Completed', (x) => x.completed, 'num'], ['Revenue', (x) => $m(x.revenue), 'num']], 'Nothing in this period.')}</div>
      <div class="stack"><h2>By payment method</h2>${table(r.methods, [['Method', (x) => esc(METHOD_NAME[x.key] || x.key)], ['Revenue', (x) => $m(x.revenue), 'num']], 'No payments recorded in this period.')}</div>
      <div class="stack"><h2>By where the booking came from</h2>${table(r.sources, [['Source', (x) => esc(SOURCE_NAME[x.key] || x.key)], ['Completed', (x) => x.completed, 'num'], ['Revenue', (x) => $m(x.revenue), 'num']], 'Nothing in this period.')}</div>
    </div>`}
    ${funnelView(f)}
    ${shops ? `<div class="stack section"><h2>All shops, same period</h2><p class="small mute">Each shop on its own calendar. Money the shops pay you for the app is under Billing, not here.</p>
      ${table(shops.shops, [
        ['Shop', (x) => `<strong>${esc(x.name)}</strong>${x.active ? '' : ' <span class="tag">Closed</span>'}`],
        ['Revenue', (x) => `${esc(money(x.revenue, x.currency))}<br>${change(x.revenue, x.before)}`, 'num'],
        ['Completed', (x) => x.completed, 'num'], ['Average', (x) => esc(money(x.avg, x.currency)), 'num'],
        ['Repeat', (x) => pc(x.repeatRate), 'num'], ['Cancelled', (x) => pc(x.cancelRate), 'num'], ['No-show', (x) => pc(x.noshowRate), 'num'],
        ['Expected', (x) => esc(money(x.expected, x.currency)), 'num'],
      ], 'No shops yet.')}</div>` : ''}`);
  requestAnimationFrame(() => {
    $$('.bars i', ctx.root).forEach((i) => { i.style.height = Math.max(2, Number(i.dataset.h) * 1.3) + 'px'; });
    $$('.funnel i[data-w]', ctx.root).forEach((i) => { i.style.width = i.dataset.w + '%'; });
  });
}

// Last year, staff time, customer value, no-shows, profit, categories, new vs returning, top customers and the week's heatmap.
function insights(i, n) {
  const ly = i.lastYear, max = Math.max(1, ...i.heat.map((h) => h.n));
  const hours = i.heat.length ? Array.from({ length: Math.max(...i.heat.map((h) => h.hour)) - Math.min(...i.heat.map((h) => h.hour)) + 1 }, (_, k) => Math.min(...i.heat.map((h) => h.hour)) + k) : [];
  const cell = new Map(i.heat.map((h) => [`${h.dow}:${h.hour}`, h.n]));
  return `<div class="figs dash-figs section">
      ${fig($m(ly.revenue), `same dates last year (${esc(span(ly.from, ly.to))})`, change(n.revenue, ly.revenue))}
      ${fig(pc(i.utilisation), `of staff time booked (${i.bookedHours} of ${i.staffHours} hours)`)}
      ${fig(i.perStaffHour == null ? '–' : $m(i.perStaffHour), 'revenue per staff hour')}
      ${fig($m(i.lifetimeValue), 'average customer lifetime value')}
      ${fig($m(i.noshows.lost), `lost to ${plural(i.noshows.count, 'no-show')}`, '', i.noshows.count > 0)}
      ${fig($m(i.profit), `profit after ${$m(i.expenses)} expenses`, '', i.profit < 0)}
    </div>
    <div class="grid2 section">
      <div class="stack"><h2>By category</h2>${table(i.categories, [['Category', (x) => esc(x.name)], ['Revenue', (x) => $m(x.revenue), 'num']], 'Nothing in this period.')}
        <h2>New and returning</h2>${table([{ k: 'First visit in this period', v: i.newVsReturning.new }, { k: 'Been before', v: i.newVsReturning.returning }], [['Customers', (x) => x.k], ['Revenue', (x) => $m(x.v), 'num']], '')}</div>
      <div class="stack"><h2>Top customers</h2>${table(i.topCustomers, [['Customer', (x) => esc(x.name)], ['Revenue', (x) => $m(x.revenue), 'num']], 'Nothing in this period.')}</div>
    </div>
    ${hours.length ? `<div class="card stack section"><h2>When people come</h2><p class="small mute">Bookings by weekday and starting hour; darker is busier.</p>
      <div class="tbl-wrap"><table class="heat"><thead><tr><th></th>${hours.map((h) => `<th>${String(h).padStart(2, '0')}</th>`).join('')}</tr></thead><tbody>
      ${WEEK.map((d) => `<tr><th>${DOW[d]}</th>${hours.map((h) => { const v = cell.get(`${d}:${h}`) || 0; return `<td class="h${v ? Math.ceil((v / max) * 4) : 0}" title="${DOW[d]} ${h}:00: ${plural(v, 'booking')}">${v || ''}</td>`; }).join('')}</tr>`).join('')}</tbody></table></div></div>` : ''}`;
}

const again = () => ctx.rerender().catch(ctx.onError);

async function onClick(e) {
  const t = e.target.closest('[data-d]');
  if (!t) return;
  switch (t.dataset.d) {
    case 'range':
      range = t.dataset.k;
      if (range === 'custom') {
        if (!from) { from = last?.period.from || ''; to = last?.period.to || ''; }
        $$('[data-d=range]', ctx.root).forEach((b) => b.setAttribute('aria-selected', b === t));
        const f = $('#fRange');
        if (!f.elements.from.value) { f.elements.from.value = from; f.elements.to.value = to; }
        f.hidden = false; f.elements.from.focus();
        return;
      }
      return again();
    case 'retry': return again();
    case 'qr': return qrDialog().catch(ctx.onError);
    case 'csv': {
      t.disabled = true;
      try {
        const res = await fetch(`${ctx.base}/analytics/export?${query()}&type=${t.dataset.k}`, { headers: currentShop() ? { 'X-Shop': currentShop() } : {}, credentials: 'same-origin' });
        if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || 'Download failed.');
        const name = /filename="([^"]+)"/.exec(res.headers.get('content-disposition') || '')?.[1] || 'export.csv';
        const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(await res.blob()), download: name });
        document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
        toast('Downloaded.');
      } catch (x) { ctx.onError(x); } finally { t.disabled = false; }
    }
  }
}

function onSubmit(e) {
  if (e.target.id !== 'fRange') return;
  e.preventDefault();
  const f = e.target.elements;
  if (f.from.value > f.to.value) return toast('The start day must be on or before the end day.', true);
  from = f.from.value; to = f.to.value; range = 'custom';
  again();
}

// ---------- booking funnel ----------
function funnelView(f) {
  const n = f.now, b = f.before;
  const steps = [['Saw the shop', n.viewed, 'visits'], ['Picked a service', n.service, 'visits'], ['Picked a time', n.time, 'visits'], ['Booked online', n.booked, 'bookings'], ['Completed', n.completed, 'so far']];
  const top = Math.max(1, ...steps.map((s) => s[1]));
  const conv = (x) => (x.viewed ? Math.round((x.booked / x.viewed) * 1000) / 10 : null);
  const conversion = (x) => (x.visits ? `${Math.round((x.booked / x.visits) * 1000) / 10}%` : '–');
  const lost = (i) => {
    if (!i) return '';
    const prev = steps[i - 1][1], cur = steps[i][1];
    return prev > cur ? `<span class="small mute">${Math.round(((prev - cur) / prev) * 100)}% stopped here</span>` : '';
  };
  const noData = !n.viewed && !n.booked;
  return `<div class="h-row section"><div><h2>Booking funnel</h2><p class="small mute">How online visitors get from the shop page to a finished visit. A visit is one browser tab; nothing personal is recorded, and browsers that ask not to be tracked are not counted.</p></div>
      <button class="btn ghost sm" data-d="qr">QR codes for posters</button></div>
    ${noData ? '<div class="empty"><p>No online visits counted in this period yet.</p><p class="small">Counting starts with this update. Share your booking link or put up a QR code.</p></div>' : `
    <div class="grid2">
      <div class="card stack funnel">
        ${steps.map(([label, v, unit], i) => `<div class="step"><span>${label}</span><div class="track"><i data-w="${Math.max(1, (v / top) * 100)}"></i></div><b class="num">${v}</b><span class="small mute">${unit}</span>${lost(i)}</div>`).join('')}
        <p class="small mute">${conv(n) == null ? '' : `<b>${conv(n)}%</b> of visits ended in a booking`}${conv(n) != null && conv(b) != null ? ` ${change(conv(n), conv(b), { points: true })}` : ''}. Bookings are online bookings made in this period; completed counts those finished so far.</p>
      </div>
      <div class="stack"><h3>Where visits come from</h3>${table(f.channels, [
        ['Channel', (x) => esc(CHANNEL_NAME[x.channel] || x.channel)], ['Visits', (x) => x.visits, 'num'], ['Booked', (x) => x.booked, 'num'],
        ['Converts', (x) => conversion(x), 'num'], ['Completed', (x) => x.completed, 'num'], ['Revenue', (x) => $m(x.revenue), 'num'],
      ], 'Nothing yet.')}</div>
    </div>`}
    ${f.campaigns.length ? `<div class="stack section"><h3>Campaigns and QR codes</h3>${table(f.campaigns, [
      ['Name', (x) => `<strong>${esc(x.label)}</strong>`], ['Channel', (x) => esc(CHANNEL_NAME[x.channel] || x.channel)], ['Visits', (x) => x.visits, 'num'],
      ['Booked', (x) => x.booked, 'num'], ['Completed', (x) => x.completed, 'num'], ['Revenue', (x) => $m(x.revenue), 'num'],
    ], '')}</div>` : ''}`;
}

// ---------- QR codes: make one per poster or card, see which ones bring bookings ----------
let qrBase = location.origin;
const qrUrl = (x) => qrBase + x.path;
async function qrDialog() {
  const { links, base } = await api('GET', `${ctx.base}/qr`);
  qrBase = base || location.origin;
  openDialog(`<div class="in qr-dlg"><h2>QR codes</h2>
    <p class="mute small">Make one code per place you put it (window poster, business card, Instagram bio) to see which brings bookings. Scans open your booking page and show up under Campaigns and QR codes.</p>
    <form class="row qr-new" id="fQr"><label class="field grow">Where it goes<input name="label" maxlength="60" required placeholder="Window poster"></label><button class="btn go">Make code</button></form>
    <p class="err" role="alert"></p>
    <div class="stack">${links.length ? links.map((x) => `<div class="item qr-item ${x.active ? '' : 'off'}">
      <div class="qr-img" aria-hidden="true">${qrSvg(qrUrl(x), { px: 3 })}</div>
      <div class="grow"><strong>${esc(x.label)}</strong>${x.active ? '' : ' <span class="tag">Off</span>'}<br><span class="small mute qr-url">${esc(qrUrl(x))}</span><br><span class="small mute">Made ${esc(when(x.createdAt))}</span></div>
      <div class="acts"><button class="btn ghost sm" data-d="qrpng" data-id="${x.id}">Download PNG</button><button class="btn ghost sm" data-d="qrsvg" data-id="${x.id}">SVG</button>
        <button class="btn ghost sm" data-d="qrtoggle" data-id="${x.id}">${x.active ? 'Turn off' : 'Turn on'}</button></div></div>`).join('') : '<p class="mute">No QR codes yet.</p>'}</div>
    <div class="row"><button type="button" class="btn ghost" data-close>Close</button></div></div>`);
  const dlg = $('.qr-dlg'), form = $('#fQr');
  dlg.addEventListener('click', async (e) => {
    const t = e.target.closest('[data-d]'); if (!t) return;
    const x = links.find((l) => l.id === Number(t.dataset.id));
    try {
      if (t.dataset.d === 'qrsvg') save(new Blob([qrSvg(qrUrl(x), { px: 16 })], { type: 'image/svg+xml' }), `qr-${x.code}.svg`);
      if (t.dataset.d === 'qrpng') save(await qrPng(qrUrl(x), x.label), `qr-${x.code}.png`);
      if (t.dataset.d === 'qrtoggle') { await api('PATCH', `${ctx.base}/qr/${x.id}`, { active: !x.active }); await qrDialog(); }
    } catch (err) { dlg.querySelector('.err').textContent = err.message; }
  });
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    busy(form.querySelector('button'), async () => { await api('POST', `${ctx.base}/qr`, { label: form.elements.label.value }); await qrDialog(); })
      .catch((err) => { dlg.querySelector('.err').textContent = err.message; });
  });
}
function save(blob, name) {
  const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(blob), download: name });
  document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
}
// A print-ready picture: the code, big, with its name underneath.
function qrPng(text, label) {
  const m = qrMatrix(text), cell = Math.floor(960 / (m.length + 8)), side = cell * (m.length + 8);
  const c = Object.assign(document.createElement('canvas'), { width: side, height: side + 90 }), g = c.getContext('2d');
  g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.fillStyle = '#000';
  m.forEach((row, y) => row.forEach((on, x) => { if (on) g.fillRect((x + 4) * cell, (y + 4) * cell, cell, cell); }));
  g.font = '600 36px system-ui, sans-serif'; g.textAlign = 'center'; g.fillText('Scan to book', side / 2, side + 20);
  g.font = '24px system-ui, sans-serif'; g.fillStyle = '#555'; g.fillText(label.slice(0, 50), side / 2, side + 60);
  return new Promise((res) => c.toBlob(res, 'image/png'));
}
