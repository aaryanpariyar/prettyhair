import {
  $, $$, esc, api, setCsrf, setShop, toast, fail, openDialog, closeDialog, confirmBox, formData, busy, boot, tilt, magnetic,
  burst, comb, reduced, hm, money, niceDate, addDays, plural, when, initials, rupees, toPaisa, priceOr } from './ui.js';
import { shopForm, readShopForm } from './shopform.js';
import { setupInstall } from './install.js';
import { pushState, enablePush, disablePush, syncPush, forgetDevice } from './push.js';
import { growthView } from './growth.js';
import { payTag, payButtons, payDialog } from './pay.js';
import { track, via } from './track.js';
import { moneyView, closingDialog } from './money.js';
import { textsPanel } from './texts.js';
import { homeView, tour } from './me.js';
import { setupPalette } from './palette.js';
import { setupLang, isNepali, translate } from './lang.js';
import { slotDialog, moveDialog, checkoutDialog, customerForm, bindCustomerForm, newCustomerDialog, businessPanel, SEGMENT_NAME, seriesNote, stageTag, word } from './biz.js';

const SVG = {
  home: '<path d="M3 11 12 3l9 8v10h-6v-6H9v6H3z"/>',
  book: '<path d="M8 16 17 3M16 16 7 3"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="18" r="3"/>',
  visits: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  rewards: '<rect x="2" y="5" width="20" height="14" rx="3"/><path d="M6 14v-4M10 14v-4M14 14v-4M18 14v-4"/>',
  profile: '<circle cx="12" cy="8" r="4"/><path d="M4 21c1-4 4-6 8-6s7 2 8 6"/>',
  signin: '<path d="M15 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4M10 17l5-5-5-5M15 12H3"/>',
  desk: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 2v5M16 2v5"/>',
  customers: '<circle cx="9" cy="8" r="3.5"/><path d="M2 20c.8-3.5 3.5-5 7-5s6.2 1.5 7 5"/><path d="M16 4.5a3.5 3.5 0 0 1 0 7M18 15c2 .6 3.4 2.2 4 5"/>',
  requests: '<path d="M20 12v9H4v-9M2 7h20v5H2zM12 22V7M12 7H7.5a2.5 2.5 0 1 1 0-5C11 2 12 7 12 7zM12 7h4.5a2.5 2.5 0 1 0 0-5C13 2 12 7 12 7z"/>',
  shop: '<path d="M4 7h9M19 7h1M4 17h1M11 17h9"/><circle cx="16" cy="7" r="3"/><circle cx="8" cy="17" r="3"/>',
  growth: '<path d="M3 17l6-6 4 4 8-8"/><path d="M14 7h7v7"/>',
  money: '<rect x="2" y="6" width="20" height="12" rx="2"/><circle cx="12" cy="12" r="2.5"/><path d="M6 12h.01M18 12h.01"/>',
};
const TABS = {
  customer: [['home', 'Home'], ['book', 'Book'], ['visits', 'Visits'], ['rewards', 'Rewards'], ['profile', 'Profile']],
  guest: [['book', 'Book'], ['signin', 'Sign in']],
  barber: [['desk', 'My day'], ['profile', 'Profile']],
  owner: [['desk', 'Desk'], ['customers', 'Customers'], ['money', 'Money'], ['requests', 'Rewards'], ['growth', 'Growth'], ['shop', 'Shop'], ['profile', 'Profile']],
};
// Managers and receptionists see the owner's tabs that their role allows.
const NEEDS = { desk: ['bookings'], customers: ['customers'], money: ['finance'], requests: ['checkout'], growth: ['marketing'], shop: ['menu', 'team', 'settings'], profile: [] };
const tabList = () => (me.can && me.role !== 'owner' ? TABS.owner.filter(([id]) => !NEEDS[id].length || NEEDS[id].some((k) => me.can[k])) : TABS[me.role]);
const isDesk = () => ['owner', 'manager', 'receptionist'].includes(me.role);
const STATUS = { booked: 'Booked', completed: 'Completed', noshow: 'No-show', cancelled: 'Cancelled' };
const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

let me = null, pub = null, view = '', my = null;
const V = () => $('#view');
const cur = () => pub.shop.currency;

function shopNow() {
  const p = {};
  for (const x of new Intl.DateTimeFormat('en-GB', { timeZone: pub.shop.tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date())) p[x.type] = x.value;
  return { date: `${p.year}-${p.month}-${p.day}`, min: Number(p.hour) * 60 + Number(p.minute) };
}
const minsUntil = (date, start) => { const n = shopNow(); return Math.round((Date.parse(date) - Date.parse(n.date)) / 864e5) * 1440 + start - n.min; };
const isPast = (b) => minsUntil(b.date, b.start + b.mins) <= 0;
const dayLabel = (d) => { const t = shopNow().date; return d === t ? 'Today' : d === addDays(t, 1) ? 'Tomorrow' : d === addDays(t, -1) ? 'Yesterday' : niceDate(d); };
const empty = (text, cta = '') => `<div class="empty"><svg viewBox="0 0 24 24" width="34" height="34" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true">${SVG.book}</svg><p>${text}</p>${cta}</div>`;
const statusTag = (b) => b.status === 'booked' && isPast(b) ? '<span class="tag warn">Awaiting shop</span>'
  : `<span class="tag ${b.status === 'completed' ? 'ok' : b.status === 'booked' ? 'teal' : b.status === 'noshow' ? 'warn' : ''}">${STATUS[b.status]}</span>`;

// ======================= shell =======================
function header() {
  $('#shopName').textContent = pub.shop.name;
  document.title = pub.shop.name;
  $('#who').hidden = me.role === 'guest';
  $('#role').textContent = me.role; $('#role').className = 'role ' + me.role;
  $('#nm').textContent = me.name;
  const n = $('#notice');
  const text = pub.shop.paused ? 'Online booking is paused right now.' + (pub.shop.notice ? ' ' + pub.shop.notice : '') : pub.shop.notice;
  n.hidden = !text; n.firstElementChild.textContent = text || '';
  if (['customer', 'guest'].includes(me.role) && pub.shopCount > 1) shopPicker();
}

// Customers with more than one shop to choose from switch here. Staff only ever see their own shop.
async function shopPicker() {
  if ($('#shopPick')) { $('#shopPick').value = pub.shop.slug; return; }
  const { shops } = await api('GET', '/api/public/shops').catch(() => ({ shops: [] }));
  if (shops.length < 2 || $('#shopPick')) return;
  $('.top-in .brand').insertAdjacentHTML('afterend', `<label class="shop-pick"><span class="sr">Shop</span><select class="input sm" id="shopPick">${shops.map((s) => `<option value="${esc(s.slug)}" ${s.slug === pub.shop.slug ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}</select></label>`);
  $('#shopPick').addEventListener('change', (e) => location.replace(`/app?shop=${encodeURIComponent(e.target.value)}#book`));
}
const elsewhere = (b) => b.shopId && b.shopId !== pub.shop.id;
const atShop = (b) => pub.shopCount > 1 && b.shop ? ` · ${esc(b.shop)}` : '';

function tabs() {
  const nav = $('#tabs'), ind = nav.querySelector('.ind');
  nav.innerHTML = '';
  nav.append(ind);
  for (const [id, label] of tabList()) {
    nav.insertAdjacentHTML('beforeend', `<button data-tab="${id}"><svg viewBox="0 0 24 24" aria-hidden="true">${SVG[id]}</svg><span>${label}</span><span class="badge" data-badge="${id}" hidden></span></button>`);
  }
  nav.addEventListener('click', (e) => { const b = e.target.closest('[data-tab]'); if (b) location.hash = b.dataset.tab; });
  addEventListener('resize', moveInd);
  document.fonts?.ready.then(moveInd);
}
function moveInd() {
  const nav = $('#tabs'), b = nav.querySelector('[aria-current=page]'), ind = nav.querySelector('.ind');
  if (!b) return;
  ind.style.width = b.offsetWidth + 'px';
  ind.style.transform = `translateX(${b.offsetLeft}px)`;
}
const badge = (id, n) => { const b = $(`[data-badge="${id}"]`); if (b) { b.hidden = !n; b.textContent = n; } };

const VIEWS = {};
function route() {
  const allowed = tabList().map((t) => t[0]);
  let [v, qs] = location.hash.slice(1).split('?');
  if (v === 'book' && qs) {
    const p = new URLSearchParams(qs), n = (k) => Number(p.get(k)) || undefined;
    sessionStorage.setItem('pick', JSON.stringify({ barber: n('b'), svc: n('s'), date: p.get('d') || undefined }));
    history.replaceState(null, '', '#book');
  }
  if (v === 'manage') { manageToken = new URLSearchParams(qs || '').get('t') || manageToken; if (qs) history.replaceState(null, '', '#manage'); }
  else if (!allowed.includes(v)) v = allowed[0];
  view = v;
  for (const b of $$('#tabs [data-tab]')) b.dataset.tab === v ? b.setAttribute('aria-current', 'page') : b.removeAttribute('aria-current');
  moveInd();
  V().innerHTML = '<div class="stack"><div class="skeleton"></div><div class="skeleton"></div></div>';
  VIEWS[v]().catch(fail);
  scrollTo({ top: 0, behavior: reduced ? 'auto' : 'smooth' });
}
function paint(html) {
  V().innerHTML = `<div class="view">${html}</div>`;
  tilt(V()); magnetic(V());
}

// ======================= customer: book =======================
// Up to three services, back to back, with one person or whoever is free. Guests give a name and a mobile number.
const pick = { svcs: [], staff: 'any', date: null, time: null, note: '', code: '' };
const guest = { name: '', phone: '' };
let quote = null;
let days = [], slots = [], prevSlots = new Map(), bookBusy = false;
const MAX_SVCS = 3;

const svcOf = (id) => pub.services.find((s) => s.id === id);
const barberOf = (id) => pub.barbers.find((b) => b.id === id);
const chosen = () => pick.svcs.map(svcOf).filter(Boolean);
// Services only some staff do are left out for the others.
const doable = (s, barberId) => !s.staffIds?.length || s.staffIds.includes(barberId);
const canDoAll = (barberId) => chosen().every((s) => doable(s, barberId));
const stepUp = (m) => Math.ceil(m / pub.shop.step) * pub.shop.step;
const spanMins = () => { const c = chosen(); return c.reduce((n, s, i) => n + (i < c.length - 1 ? stepUp(s.mins) : s.mins), 0); };
const availQs = (extra = '') => `services=${pick.svcs.join(',')}&staff=${pick.staff}${extra}`;
const isGuest = () => me.role === 'guest';

VIEWS.book = async () => {
  try {
    const p = JSON.parse(sessionStorage.getItem('pick') || '{}'); sessionStorage.removeItem('pick');
    if (p.svc) pick.svcs = [p.svc]; if (p.svcs) pick.svcs = p.svcs; if (p.barber) pick.staff = p.barber; if (p.date) pick.date = p.date; if (p.time != null) pick.time = p.time;
  } catch { /* ignore */ }
  const { barbers, services } = pub;
  if (!barbers.length || !services.length) return paint(`<div class="h-row"><h1>Book</h1></div>${empty('Online booking is not open yet. Please call.', pub.shop.phone ? `<a class="btn go" href="tel:${esc(pub.shop.phone)}">Call ${esc(pub.shop.phone)}</a>` : '')}`);
  pick.svcs = pick.svcs.filter(svcOf);
  if (!pick.svcs.length) pick.svcs = [services[0].id];
  if (pick.staff !== 'any' && !barberOf(pick.staff)) pick.staff = 'any';
  const cats = [...pub.categories, { id: null, name: pub.categories.length ? 'More' : '' }].map((c) => ({ ...c, items: services.filter((s) => (s.categoryId ?? null) === c.id || (c.id === null && !pub.categories.some((k) => k.id === s.categoryId))) })).filter((c) => c.items.length);
  const s = pub.shop, fold = cats.length > 1 && services.length > 12; // a long menu opens one group at a time
  paint(`
    <div class="h-row"><div><p class="eyebrow">${isGuest() ? esc(s.name) : `Hi ${esc(me.name.split(' ')[0])}`}</p><h1>Book a visit</h1>
      <p class="small mute">${[s.address && `<a href="${mapUrl(s)}" target="_blank" rel="noopener">${esc(s.address)}</a>`, s.phone && `<a href="tel:${esc(s.phone)}">${esc(s.phone)}</a>`, `${hm(s.open)}–${hm(s.close)}${s.closedDays.length ? `, closed ${s.closedDays.map((d) => DOW[d]).join(', ')}` : ''}`].filter(Boolean).join(' · ')}</p></div></div>
    <div class="book">
      <div>
        <div class="step"><div class="step-h"><span class="step-n">1</span><h2>What</h2><span class="small mute">up to ${MAX_SVCS}</span></div>
          ${cats.map((c) => `${fold ? `<details class="cat" ${c.items.some((x) => pick.svcs.includes(x.id)) ? 'open' : ''}><summary>${esc(c.name)} <span class="small mute">${plural(c.items.length, 'service')}</span></summary>` : c.name ? `<p class="eyebrow cat-h">${esc(c.name)}</p>` : ''}<div class="svcs">${c.items.map((x) => `<button class="svc-opt" data-act="svc" data-id="${x.id}" aria-pressed="${pick.svcs.includes(x.id)}"><span class="radio check"></span><span class="nm">${esc(x.name)}<span>${x.mins} min${x.points ? ` · earns ${x.points} points` : ''}${x.blurb ? ` · ${esc(x.blurb)}` : ''}</span></span><span class="pr">${esc(money(x.price, cur()))}${x.priceMax ? `–${rupees(x.priceMax)}` : ''}</span></button>`).join('')}</div>${fold ? '</details>' : ''}`).join('')}
          ${pub.products?.length ? `<details class="small section"><summary>Also for sale at the counter</summary><div class="list">${pub.products.map((x) => `<div class="item"><span class="grow">${esc(x.name)}</span><span>${esc(priceOr(x.price, cur()))}</span></div>`).join('')}</div></details>` : ''}</div>
        <div class="step"><div class="step-h"><span class="step-n">2</span><h2>Who</h2></div>
          <div class="chairs" id="chairs"></div></div>
      </div>
      <div>
        <div class="step"><div class="step-h"><span class="step-n">3</span><h2>Day</h2></div><div class="days" id="days"><div class="skeleton"></div></div></div>
        <div class="step"><div class="step-h"><span class="step-n">4</span><h2>Time</h2><span class="tag teal" id="liveTag">● Live</span></div>
          <div class="times" id="times"></div>
          <div class="legend"><span><i></i>Open</span><span><i class="b"></i>Booked</span><span><i class="s"></i>Your pick</span>${pub.deals?.length ? '<span><b class="deal-tag static">−%</b> Deal</span>' : ''}</div>
          <div id="waitBox"></div>
          <label class="field note-in">Note <span class="hint">optional</span><input id="note" maxlength="200" placeholder="Anything we should know" value="${esc(pick.note)}"></label>
          <div class="promo-row"><label class="field">Promo code <span class="hint">optional</span><input id="promo" maxlength="20" autocapitalize="characters" autocomplete="off" value="${esc(pick.code)}"></label><button class="btn ghost" data-act="applyCode">Apply</button></div>
          <p class="small" id="promoMsg" aria-live="polite"></p>
          ${isGuest() ? `<div class="card stack guest-box"><h3>Your details</h3><p class="small mute">We text the booking and a link to change it to this number. <a href="/login?phone=1&next=${encodeURIComponent('/app#book')}">Sign in</a> to see all your visits and points.</p>
            <div class="two"><label class="field">Name<input id="gName" autocomplete="name" maxlength="60" value="${esc(guest.name)}"></label>
            <label class="field">Mobile<input id="gPhone" type="tel" inputmode="tel" autocomplete="tel" maxlength="16" placeholder="98XXXXXXXX" value="${esc(guest.phone)}"></label></div></div>` : ''}
        </div>
        <div class="summary" id="summary"></div>
      </div>
    </div>`);
  $('#note').addEventListener('input', (e) => { pick.note = e.target.value; });
  $('#gName')?.addEventListener('input', (e) => { guest.name = e.target.value; summary(); });
  $('#gPhone')?.addEventListener('input', (e) => { guest.phone = e.target.value; summary(); });
  $('#promo').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); $('[data-act=applyCode]').click(); } });
  track('shop_viewed');
  chairs();
  await loadDays();
};

function chairs() {
  if (pick.staff !== 'any' && !canDoAll(pick.staff)) pick.staff = 'any';
  const ok = pub.barbers.filter((b) => canDoAll(b.id));
  $('#chairs').innerHTML = (ok.length > 1 ? `<button class="chair" data-act="barber" data-id="any" aria-pressed="${pick.staff === 'any'}"><span class="av">★</span><b>Anyone available</b></button>` : '')
    + ok.map((b) => `<button class="chair" data-act="barber" data-id="${b.id}" aria-pressed="${pick.staff === b.id || (ok.length === 1 && pick.staff === 'any')}"><span class="av">${esc(initials(b.name))}</span><b>${esc(b.name)}</b>${b.ratings ? `<span class="small">★ ${b.rating} (${b.ratings})</span>` : ''}</button>`).join('')
    || '<p class="mute small">Nobody does all of these together. Book them separately.</p>';
  if (ok.length === 1) pick.staff = ok[0].id;
}

// The best automatic deal for a time on the first service, only to tag the slot; the server sets the real price.
function dealAt(svc, date, m) {
  let best = null;
  for (const p of pub.deals || []) {
    if (p.firstVisit || (p.serviceId && p.serviceId !== svc.id) || (p.starts && date < p.starts) || (p.ends && date > p.ends)) continue;
    if (p.days.length && !p.days.includes(new Date(date + 'T00:00:00Z').getUTCDay())) continue;
    if ((p.from != null && m < p.from) || (p.to != null && m >= p.to)) continue;
    const d = Math.min(svc.price, p.kind === 'percent' ? Math.round((svc.price * p.value) / 100) : p.value);
    if (d > 0 && (!best || d > best.d)) best = { p, d };
  }
  return best;
}
const dealTag = (b) => (b ? `<b class="deal-tag">−${b.p.kind === 'percent' ? b.p.value + '%' : esc(money(b.d, cur()))}</b>` : '');

async function refreshQuote() {
  const qs = new URLSearchParams({ services: pick.svcs.join(','), date: pick.date || '', ...(pick.time != null ? { start: pick.time } : {}), code: pick.code });
  try { quote = await api('GET', '/api/public/quote?' + qs); } catch { quote = null; }
  const msg = $('#promoMsg');
  if (msg) {
    if (pick.code && quote?.codeError) { msg.className = 'small err'; msg.textContent = quote.codeError; }
    else if (quote?.discount) { msg.className = 'small promo-ok'; msg.textContent = `✓ ${quote.label}: you save ${money(quote.discount, cur())}`; }
    else msg.textContent = '';
  }
  summary();
}

async function loadDays() {
  if (!pick.svcs.length || !$('#days')) return;
  ({ days } = await api('GET', `/api/public/availability?${availQs()}`));
  const okDay = days.find((d) => d.date === pick.date && !d.closed);
  if (!okDay) pick.time = null;
  if (!okDay) pick.date = (days.find((d) => d.free > 0) || days.find((d) => !d.closed) || days[0]).date;
  const box = $('#days');
  if (!box) return;
  box.innerHTML = days.map((d) => `<button class="day" data-act="day" data-id="${d.date}" aria-pressed="${d.date === pick.date}" ${d.closed ? 'disabled' : ''}>
      <span>${DOW[new Date(d.date + 'T00:00:00Z').getUTCDay()]}</span><b>${Number(d.date.slice(8))}</b>
      <span class="fr ${d.free ? '' : 'none'}">${d.closed ? 'Closed' : d.free ? `${d.free} free` : 'Full'}</span></button>`).join('');
  box.querySelector('[aria-pressed=true]')?.scrollIntoView({ block: 'nearest', inline: 'center', behavior: 'smooth' });
  await loadSlots();
}

async function loadSlots(live = false) {
  if (!pick.svcs.length || !pick.date) return;
  const res = await api('GET', `/api/public/availability?${availQs(`&date=${pick.date}`)}`);
  slots = res.slots.map((x) => ({ m: x.m, st: x.s }));
  const box = $('#times');
  if (!box) return;
  if (pick.time != null && slots.find((x) => x.m === pick.time)?.st !== 'free') {
    if (live) toast('Someone just booked your time. Please pick another.', true);
    pick.time = null;
  }
  const first = chosen()[0];
  const label = { booked: 'Booked', past: 'Passed', short: 'Too short' };
  box.innerHTML = res.closed ? '<p class="mute">Closed on this day.</p>'
    : slots.length ? slots.map((x) => `<button class="time ${x.st}${live && x.st === 'booked' && prevSlots.get(x.m) === 'free' ? ' just' : ''}" data-act="time" data-id="${x.m}" aria-pressed="${pick.time === x.m}" ${x.st === 'free' ? '' : 'disabled'}><span>${hm(x.m)}</span>${label[x.st] ? `<small>${label[x.st]}</small>` : ''}${x.st === 'free' && pick.svcs.length === 1 ? dealTag(dealAt(first, pick.date, x.m)) : ''}</button>`).join('')
      : '<p class="mute">No times on this day.</p>';
  // The waitlist is for signed-in customers, one service at a time.
  const wb = $('#waitBox'), br = barberOf(pick.staff);
  if (wb) wb.innerHTML = me.role === 'customer' && pick.svcs.length === 1 && !res.closed && !slots.some((x) => x.st === 'free') && pick.date >= shopNow().date ? `<div class="waitbox"><span><strong>${esc(dayLabel(pick.date))} is full for ${esc(first.name.toLowerCase())}.</strong><br><span class="small mute">Join the waitlist and we'll ping you the moment someone cancels.</span></span>
      <div class="row">${br ? `<button class="btn go sm" data-act="wait" data-id="${br.id}">Wait for ${esc(br.name)}</button>` : ''}<button class="btn ${br ? 'ghost' : 'go'} sm" data-act="wait" data-id="0">Anyone</button></div></div>` : '';
  if (!live) $$('.time', box).forEach((el, i) => el.style.setProperty('--d', Math.min(i * 0.02, 0.5) + 's'));
  else $$('.time', box).forEach((el) => { el.style.animation = el.classList.contains('just') ? '' : 'none'; });
  prevSlots = new Map(slots.map((x) => [x.m, x.st]));
  await refreshQuote();
}

function summary() {
  const c = chosen(), b = barberOf(pick.staff), el = $('#summary');
  if (!el) return;
  const guestOk = !isGuest() || (guest.name.trim().length >= 2 && /^(\+?977|0)?9[678]\d{8}$/.test(guest.phone.replace(/[\s-]/g, '')));
  const ready = pick.time != null && !pub.shop.paused && c.length && guestOk;
  el.classList.toggle('ready', !!ready);
  const list = c.reduce((n, s) => n + s.price, 0);
  const q = quote && pick.time != null ? quote : null;
  const price = q?.discount ? `<s>${esc(money(q.list, cur()))}</s>${esc(money(q.price, cur()))}<span class="save">−${esc(money(q.discount, cur()))}</span>` : esc(money(q?.price ?? list, cur()));
  el.innerHTML = `<p>${esc(c.map((s) => s.name).join(' + '))} with ${esc(b ? b.name : 'whoever is free')} · ${price}<strong>${pick.time == null ? 'Pick a time' : `${esc(dayLabel(pick.date))}, ${hm(pick.time)} – ${hm(pick.time + spanMins())}`}</strong>${pick.time != null && !guestOk ? '<span class="small">Add your name and mobile number above.</span>' : ''}</p>
    <button class="btn go" data-act="confirm" data-magnetic ${ready && !bookBusy ? '' : 'disabled'}>${bookBusy ? 'Booking…' : 'Book it'}</button>`;
  magnetic(el);
}

async function confirmBooking(btn) {
  if (bookBusy || pick.time == null) return;
  bookBusy = true; summary();
  try {
    const r = await api('POST', '/api/bookings', {
      serviceIds: pick.svcs, barberId: pick.staff, date: pick.date, start: pick.time, note: pick.note, via: via(),
      ...(pick.code ? { promoCode: pick.code } : {}), ...(isGuest() ? { guest: { name: guest.name.trim(), phone: guest.phone } } : {}),
    });
    const { booking, bookings } = r;
    const rect = btn.getBoundingClientRect();
    burst(rect.left + rect.width / 2, rect.top + rect.height / 2);
    pick.time = null; pick.note = ''; pick.code = ''; if ($('#note')) $('#note').value = ''; if ($('#promo')) $('#promo').value = '';
    const last = bookings.at(-1), total = bookings.reduce((n, x) => n + x.price, 0), saved = bookings.reduce((n, x) => n + x.discount, 0);
    const visit = { ...booking, mins: last.start + last.mins - booking.start, end: last.end, service: bookings.map((x) => x.service).join(' + ') };
    openDialog(`<div class="in"><p class="eyebrow">You're booked</p><h2>${esc(dayLabel(booking.date))}, ${esc(booking.time)}</h2>
      <p>${esc(visit.service)} with ${esc(booking.barber)}, until ${esc(visit.end)}.${me.role === 'customer' && bookings.some((x) => x.points) ? ` You earn <b>${bookings.reduce((n, x) => n + x.points, 0)} points</b> once the visit is done.` : ''}</p>
      ${saved ? `<p class="promo-ok">You pay ${esc(money(total, cur()))} and save ${esc(money(saved, cur()))}.</p>` : ''}
      <p class="row"><span class="mute small">Booking ref</span><span class="code">${esc(booking.ref)}</span></p>
      ${isGuest() ? `<p class="small">We texted the details to ${esc(guest.phone)}. To move or cancel, use the link in the text, or keep this one: <a href="/m/${esc(r.manage)}">${esc(location.origin)}/m/${esc(r.manage)}</a></p>` : ''}
      <div class="row"><button class="btn teal" data-ics>Add to calendar</button>${isGuest() ? `<a class="btn ghost" href="/m/${esc(r.manage)}">Manage booking</a>` : '<a class="btn ghost" href="#visits" data-close>My visits</a>'}<button class="btn ghost" data-close>Done</button></div></div>`);
    $('[data-ics]').addEventListener('click', () => ics(visit));
    my = null;
  } catch (e) {
    fail(e);
    if (e.status === 409) pick.time = null;
  } finally {
    bookBusy = false;
    await loadDays().catch(() => {});
  }
}

function ics(b) {
  const d = b.date.replace(/-/g, ''), t = b.time.replace(':', '') + '00';
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+/, '');
  const clean = (x) => String(x).replace(/[\\;,]/g, (c) => '\\' + c).replace(/\n/g, '\\n');
  const body = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//BookFlow//Booking//EN', 'BEGIN:VEVENT', `UID:${b.ref}@bookflow`, `DTSTAMP:${stamp}`,
    `DTSTART;TZID=${pub.shop.tz}:${d}T${t}`, `DURATION:PT${b.mins}M`, `SUMMARY:${clean(`${b.service} with ${b.barber}`)}`,
    `LOCATION:${clean([pub.shop.name, pub.shop.address].filter(Boolean).join(', '))}`, `DESCRIPTION:${clean('Booking ref ' + b.ref)}`, 'END:VEVENT', 'END:VCALENDAR'].join('\r\n');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([body], { type: 'text/calendar' }));
  a.download = `booking-${b.ref}.ics`;
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

// Five stars to tap once a visit is done. act: which handler sends it.
const rateRow = (v, act) => (v.parts.some((x) => x.status === 'completed') ? `<span class="rate" role="group" aria-label="Rate ${esc(v.barber)}"><span class="small mute">${v.rating ? 'Your rating' : `Rate ${esc(v.barber)}`}</span>${[1, 2, 3, 4, 5].map((n) =>
  `<button data-act="${act}" data-id="${v.id}" data-n="${n}" aria-label="${n} star${n > 1 ? 's' : ''}" aria-pressed="${v.rating === n}">${n <= (v.rating || 0) ? '★' : '☆'}</button>`).join('')}</span>` : '');

// Bookings made together show as one visit.
function visits(list) {
  const out = [], seen = new Map();
  for (const b of list) {
    if (b.visit && seen.has(b.visit)) { const v = seen.get(b.visit); v.parts.push(b); continue; }
    const v = { ...b, parts: [b] };
    out.push(v); if (b.visit) seen.set(b.visit, v);
  }
  for (const v of out) {
    v.parts.sort((a, z) => a.start - z.start);
    const f = v.parts[0], l = v.parts.at(-1);
    Object.assign(v, { id: f.id, start: f.start, time: f.time, end: l.end, mins: l.start + l.mins - f.start, ref: f.ref, service: v.parts.map((x) => x.service).join(' + '),
      price: v.parts.reduce((n, x) => n + x.price, 0), listPrice: v.parts.reduce((n, x) => n + x.listPrice, 0), discount: v.parts.reduce((n, x) => n + x.discount, 0),
      rating: v.parts.find((x) => x.rating)?.rating ?? null,
      points: v.parts.reduce((n, x) => n + (x.status === 'completed' ? x.points : 0), 0) });
  }
  return out;
}

// Pick a new day and time for a visit: the same services, with the same person or whoever is free.
function moveDialogFor(v, submit) {
  const ids = v.parts.map((x) => x.serviceId).filter(Boolean);
  let staff = v.barberId, date = v.date, time = null;
  const d = openDialog(`<div class="in stack"><h2>Move your visit</h2><p class="mute">${esc(v.service)}, now ${esc(dayLabel(v.date))} at ${esc(v.time)}.</p>
    <div class="seg-row"><button class="chip" data-mv="staff" data-k="${v.barberId}" aria-pressed="true">With ${esc(v.barber)}</button><button class="chip" data-mv="staff" data-k="any" aria-pressed="false">Anyone available</button></div>
    <div class="days" id="mvDays"></div><div class="times" id="mvTimes"></div>
    <p class="err" role="alert"></p><div class="row"><button class="btn go" id="mvGo" disabled>Move it</button><button class="btn ghost" data-close>Keep it</button></div></div>`);
  const qs = (extra = '') => `services=${ids.join(',')}&staff=${staff}${extra}`;
  const loadT = async () => {
    const r = await api('GET', `/api/public/availability?${qs(`&date=${date}`)}`);
    $('#mvTimes', d).innerHTML = r.slots.filter((x) => x.s === 'free').map((x) => `<button class="time free" data-mv="time" data-k="${x.m}" aria-pressed="${time === x.m}"><span>${hm(x.m)}</span></button>`).join('') || '<p class="mute">No times on this day.</p>';
  };
  const loadD = async () => {
    const r = await api('GET', `/api/public/availability?${qs()}`);
    if (!r.days.some((x) => x.date === date && x.free)) date = (r.days.find((x) => x.free) || r.days[0]).date;
    $('#mvDays', d).innerHTML = r.days.map((x) => `<button class="day" data-mv="day" data-k="${x.date}" aria-pressed="${x.date === date}" ${x.closed || !x.free ? 'disabled' : ''}><span>${DOW[new Date(x.date + 'T00:00:00Z').getUTCDay()]}</span><b>${Number(x.date.slice(8))}</b><span class="fr ${x.free ? '' : 'none'}">${x.closed ? 'Closed' : x.free ? `${x.free} free` : 'Full'}</span></button>`).join('');
    await loadT();
  };
  d.addEventListener('click', async (e) => {
    const t = e.target.closest('[data-mv]');
    if (!t) return;
    if (t.dataset.mv === 'staff') { staff = t.dataset.k; time = null; $$('[data-mv=staff]', d).forEach((b) => b.setAttribute('aria-pressed', b === t)); await loadD(); }
    if (t.dataset.mv === 'day') { date = t.dataset.k; time = null; $$('[data-mv=day]', d).forEach((b) => b.setAttribute('aria-pressed', b === t)); await loadT(); }
    if (t.dataset.mv === 'time') { time = Number(t.dataset.k); $$('[data-mv=time]', d).forEach((b) => b.setAttribute('aria-pressed', b === t)); }
    $('#mvGo', d).disabled = time == null;
  });
  $('#mvGo', d).addEventListener('click', (e) => busy(e.target, async () => { await submit({ date, start: time, staff: staff === 'any' ? 'any' : undefined }); closeDialog(); toast('Moved. We texted you the new time.'); })
    .catch((x) => { $('.err', d).textContent = x.message; if (x.status === 409) loadT(); }));
  loadD().catch(fail);
}

// ======================= customer: home =======================
VIEWS.home = async () => {
  await loadMy();
  homeView({ paint, root: V, pub: { ...pub, shop: { ...pub.shop, today: shopNow() } }, my, me, list: visits(my.bookings), dayLabel, isPast, find: () => palette.show() });
  if (!me.support) tour();
};

// ======================= search box and shortcuts =======================
let palette = null;
const KEYS = { home: 'h', book: 'b', visits: 'v', rewards: 'r', profile: 'p' };
// Opens booking with these choices made, also when booking is already the open screen.
function bookWith(p) {
  sessionStorage.setItem('pick', JSON.stringify(p));
  if (view === 'book') { if (p.barber === undefined) pick.staff = 'any'; pick.time = null; VIEWS.book().catch(fail); } else location.hash = 'book';
}
// The salon's own Google listing where it has one, so nobody is sent to a place with a similar name.
const mapUrl = (s) => `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${s.name}, ${s.address}`)}${s.placeId ? `&query_place_id=${encodeURIComponent(s.placeId)}` : ''}`;
// This salon's own Nepali names for its services and groups.
const menuNe = () => Object.fromEntries([...pub.services, ...pub.categories].filter((x) => x.nameNe).map((x) => [x.name.trim().replace(/\s+/g, ' '), x.nameNe]));
const inLang = (s) => (isNepali() ? translate(s, menuNe()) : s);
// Changing language reloads the page: the services, person and time already picked are picked again.
const keepPick = () => { if (view === 'book') sessionStorage.setItem('pick', JSON.stringify({ svcs: pick.svcs, barber: pick.staff === 'any' ? undefined : pick.staff, date: pick.date, time: pick.time ?? undefined })); };
function finder() {
  const customer = me.role === 'customer', shopper = customer || me.role === 'guest';
  palette = setupPalette({
    ask: shopper, load: async () => ({ ...pub, shop: { ...pub.shop, today: shopNow() } }), book: bookWith,
    mine: async () => {
      if (!customer) return null;
      const m = await loadMy(), b = visits(m.bookings).filter((x) => x.status === 'booked' && !isPast(x)).at(-1);
      return { points: m.points.balance - m.points.reserved, next: b && { when: inLang(`${dayLabel(b.date)}, ${b.time}`), what: inLang(`${b.service} with ${b.barber}`) } };
    },
    items: async (data) => (await found(data)).map((x) => ({ ...x, label: shopper ? inLang(x.label) : x.label, keys: `${x.keys || ''} ${x.label}` })),
  });
  async function found(data) {
    return [
      ...tabList().map(([id, label]) => ({ label, key: shopper ? KEYS[id] : undefined, page: true, run: () => { location.hash = id; } })),
      ...(customer ? [{ label: 'Show me around', page: true, run: () => { if (view === 'home') tour(true); else { addEventListener('hashchange', () => setTimeout(() => tour(true), 600), { once: true }); location.hash = 'home'; } } }] : []),
      { label: 'Keyboard shortcuts', page: true, run: () => palette.help() },
      ...(me.role !== 'guest' ? [{ label: 'Notifications', page: true, run: () => $('#bell').click() }, { label: 'Sign out', page: true, run: () => $('#logout').click() }] : []),
      ...(shopper && data ? [
        ...data.services.map((x) => ({ label: x.name, hint: `${x.mins} min`, keys: `${x.nameNe || ''} ${x.blurb || ''}`, run: () => bookWith({ svcs: [x.id] }) })),
        ...data.barbers.map((x) => ({ label: x.name, hint: 'Stylist', run: () => bookWith({ barber: x.id }) })),
        ...data.rewards.map((x) => ({ label: x.name, hint: `${x.cost} points`, keys: 'reward', run: () => { location.hash = 'rewards'; } })),
        ...(customer ? visits((my || await loadMy()).bookings).slice(0, 40).map((x) => ({ label: `${x.service} with ${x.barber}`, hint: `${niceDate(x.date)}, ${x.time}`, keys: `visit ${x.ref} ${STATUS[x.status]}`, run: () => { location.hash = 'visits'; } })) : []),
      ] : []),
      ...(shopper ? [{ label: isNepali() ? 'English' : 'नेपाली', keys: 'language nepali english bhasa भाषा', page: true, run: () => $('#lang').click() }] : []),
    ];
  }
}

// ======================= customer: visits =======================
async function loadMy() { my = await api('GET', '/api/my/summary'); return my; }

VIEWS.visits = async () => {
  await loadMy();
  const all = visits(my.bookings);
  const up = all.filter((b) => b.status === 'booked' && !isPast(b)).reverse();
  const old = all.filter((b) => !(b.status === 'booked' && !isPast(b)));
  const hrs = pub.shop.cancelHours;
  paint(`
    <div class="h-row"><h1>Your visits</h1><a class="btn go" href="#book" data-magnetic>Book another</a></div>
    <div class="section"><h2>Coming up</h2><div class="list">${up.length ? up.map((b) => `
      <div class="item"><span class="grow"><strong>${esc(dayLabel(b.date))}, ${esc(b.time)} – ${esc(b.end)}</strong><br><span class="mute">${esc(b.service)} with ${esc(b.barber)}${atShop(b)} · ${b.discount ? `<span class="was">${esc(money(b.listPrice, cur()))}</span>` : ''}${esc(money(b.price, cur()))} · ref ${esc(b.ref)}</span>${b.note ? `<br><span class="small dim">“${esc(b.note)}”</span>` : ''}</span>
        <button class="btn ghost sm" data-act="ics" data-id="${b.id}">Calendar</button>
        ${elsewhere(b) ? `<a class="btn ghost sm" href="/app?shop=${encodeURIComponent(b.shopSlug)}#visits">Open ${esc(b.shop)}</a>`
          : minsUntil(b.date, b.start) >= hrs * 60 ? `<button class="btn ghost sm" data-act="move" data-id="${b.id}">Move</button><button class="btn danger sm" data-act="cancel" data-id="${b.id}">Cancel</button>` : `<span class="tag">Call to change</span>`}</div>`).join('')
      : empty(old.length ? 'Nothing coming up. Time for the next one?' : 'Nothing booked yet. Your first visit starts here.', '<div class="row"><a class="btn go" href="#book">Book a visit</a><button class="btn ghost" data-act="find">Ask for a time</button></div>')}</div></div>
    ${my.waitlist.length ? `<div class="section"><h2>On the waitlist</h2><div class="list">${my.waitlist.map((w) => `
      <div class="item"><span class="grow"><strong>${esc(dayLabel(w.date))}</strong><br><span class="mute">${esc(w.service)} with ${esc(w.barber || 'anyone')}</span></span>
        ${w.notifiedAt ? `<a class="btn go sm" href="#book?${w.barberId ? `b=${w.barberId}&` : ''}s=${w.serviceId}&d=${w.date}">A time opened: book</a>` : '<span class="tag warn">Waiting</span>'}
        <button class="btn ghost sm" data-act="unwait" data-id="${w.id}">Remove</button></div>`).join('')}</div></div>` : ''}
    <div class="section"><h2>History</h2><div class="list">${old.length ? old.map((b) => `
      <div class="item"><span class="grow"><strong>${esc(b.service)}</strong><br><span class="mute">${esc(niceDate(b.date))}, ${esc(b.time)} with ${esc(b.barber)}${atShop(b)}</span>${rateRow(b, 'rate')}</span>
        ${statusTag(b)}${b.points ? `<strong class="num">+${b.points}</strong>` : ''}${b.status !== 'booked' ? `<button class="btn ghost sm" data-act="again" data-id="${b.id}">Book again</button>` : ''}</div>`).join('') : empty(`Past visits show here, ready to rate and repeat.${pub.rewards[0] ? ` ${pub.rewards[0].cost} points gets you ${esc(pub.rewards[0].name)}.` : ''}`)}</div></div>`);
};

// ======================= a visit by its private link (guests) =======================
let manageToken = '';
VIEWS.manage = async () => {
  if (!manageToken) return paint(empty('That link is not complete. Use the link in your text message.'));
  const v = await api('GET', `/api/manage/${encodeURIComponent(manageToken)}`);
  if (v.shop.slug !== pub.shop.slug) { setShop(v.shop.slug); pub = await api('GET', '/api/public/shop'); header(); }
  const [x] = visits(v.bookings), s = v.shop;
  const live = x.parts.some((b) => b.status === 'booked') && !isPast(x);
  paint(`<div class="h-row"><div><p class="eyebrow">${esc(s.name)}</p><h1>Your booking</h1></div></div>
    <div class="card stack manage">
      <h2>${esc(dayLabel(x.date))}, ${esc(x.time)} – ${esc(x.end)}</h2>
      <p>${esc(x.service)} with ${esc(x.barber)} · ${esc(money(x.price, s.currency))}</p>
      <p class="row"><span class="mute small">Booking ref</span><span class="code">${esc(x.ref)}</span>${statusTag(x)}</p>
      ${rateRow(x, 'mrate')}
      ${s.address ? `<p class="small"><a href="${mapUrl(s)}" target="_blank" rel="noopener">${esc(s.address)}</a></p>` : ''}
      <div class="row">${live ? '<button class="btn teal sm" data-act="mics">Add to calendar</button>' : ''}
        ${live && v.canChange ? '<button class="btn ghost sm" data-act="mmove">Move</button><button class="btn danger sm" data-act="mcancel">Cancel</button>' : ''}
        <a class="btn ghost sm" href="#book">Book ${live ? 'another' : 'again'}</a></div>
      ${live && !v.canChange ? `<p class="small mute">It is less than ${s.cancelHours} hour(s) away, so it can't be changed online. Please call${s.phone ? ` <a href="tel:${esc(s.phone)}">${esc(s.phone)}</a>` : ''}.</p>` : ''}
    </div>`);
  manageVisit = x;
};
let manageVisit = null;

VIEWS.signin = async () => { location.assign('/login?phone=1&next=' + encodeURIComponent('/app#visits')); };

// ======================= customer: rewards =======================
VIEWS.rewards = async () => {
  await loadMy();
  const free = my.points.balance - my.points.reserved, rs = pub.rewards;
  const next = rs.find((r) => r.cost > free);
  const pending = my.redemptions.filter((x) => x.status === 'asked');
  const visits = my.bookings.filter((b) => b.status === 'completed').length;
  paint(`
    <div class="h-row"><h1>Rewards</h1></div>
    ${pub.shopCount > 1 ? `<p class="mute">Points at ${esc(pub.shop.name)}. Each shop keeps its own points.${my.pointsByShop.filter((x) => x.shopId !== pub.shop.id && x.balance).map((x) => ` You also have ${x.balance} at ${esc(x.shop)}.`).join('')}</p>` : ''}
    <div class="rw-grid">
      <div class="stack">
        <div class="pass tilt"><div class="row"><span class="grow nm">${esc(me.name)}</span><span class="small">${plural(visits, 'visit')}</span></div>
          <div><b class="pts num" id="ptsN">0</b> points</div>
          <div>${comb(next ? free / next.cost : rs.length ? 1 : 0)}<p class="small">${next ? `${next.cost - free} points to ${esc(next.name)}` : rs.length ? 'You can redeem every reward' : ''}</p></div></div>
        ${my.referral.points ? `<div class="invite"><p class="eyebrow">Invite friends</p><h2>Give ${my.referral.points}, get ${my.referral.points}</h2>
          <p class="mute">Send a friend your link. When they have their first cut, you <b>both</b> get ${my.referral.points} points.</p>
          <div class="link" id="refLink">${esc(refLink())}</div>
          <div class="row"><button class="btn go" data-act="share">Share invite</button><button class="btn ghost" data-act="copy">Copy link</button></div>
          <p class="small mute">${plural(my.referral.joined, 'friend')} joined · ${my.referral.rewarded} with points earned</p></div>` : ''}
        ${pending.length ? `<div class="section"><h2>Show at the counter</h2><div class="list">${pending.map((x) => `
          <div class="item"><span class="grow"><strong>${esc(x.reward)}</strong><br><span class="mute small">The shop confirms it when you visit.</span></span><span class="code">${esc(x.code)}</span><button class="btn ghost sm" data-act="unredeem" data-id="${x.id}">Undo</button></div>`).join('')}</div></div>` : ''}
      </div>
      <div class="stack">
        <h2>Redeem</h2>
        ${rs.length ? rs.map((r) => `<div class="rw ${free >= r.cost ? 'ready' : ''}"><span class="cost">${r.cost}</span>
          <span class="grow"><strong>${esc(r.name)}</strong><br><span class="mute small">${free >= r.cost ? 'Ready to use' : `${r.cost - free} more points`}</span><span class="bar"><i data-w="${Math.min(100, (free / r.cost) * 100)}"></i></span></span>
          <button class="btn ${free >= r.cost ? 'go' : 'ghost'} sm" data-act="redeem" data-id="${r.id}" ${free >= r.cost ? '' : 'disabled'}>Redeem</button></div>`).join('') : empty('The shop has not set up rewards yet.')}
        <div class="section"><h2>Points history</h2><div class="list">${my.ledger.length ? my.ledger.map((x) => `<div class="item"><span class="grow">${esc(x.label)}<br><span class="mute small">${esc(when(x.at))}</span></span><strong class="num">${x.delta > 0 ? '+' : ''}${x.delta}</strong></div>`).join('') : empty('Points appear here after each visit.')}</div></div>
      </div>
    </div>`);
  requestAnimationFrame(() => $$('.bar i').forEach((i) => { i.style.width = i.dataset.w + '%'; }));
  let n = 0; const el = $('#ptsN');
  (function count() { n += (free - n) * (reduced ? 1 : 0.12); if (Math.abs(free - n) < 0.5) n = free; if (el.isConnected) { el.textContent = Math.round(n); if (n !== free) requestAnimationFrame(count); } })();
};

const refLink = () => `${location.origin}/register?ref=${my.referral.code}${pub.shopCount > 1 ? `&shop=${encodeURIComponent(pub.shop.slug)}` : ''}`;

// ======================= profile =======================
VIEWS.profile = async () => {
  const mine = me.role === 'customer' ? (await api('GET', '/api/my/profile')).user : null;
  const pw = !mine || mine.hasPassword;
  paint(`
    <div class="h-row"><h1>Profile</h1></div>
    <div class="grid2">
      <div class="card stack" id="notesCard"><h2>Notifications</h2>
        <p class="mute">${me.role === 'customer' ? 'Booking updates, and the odd reminder that your hair needs help.' : 'A ping for every new booking and cancellation, a morning summary of your cuts, and a heads-up 15 minutes before each one.'}</p>
        <div id="pushBox"></div>
        <label class="check" id="emailRow" hidden><input type="checkbox" id="prefEmail" ${me.emailNotes ? 'checked' : ''}> Email me as well (${esc(me.email)})</label>
        ${me.role === 'customer' ? `<label class="check"><input type="checkbox" id="prefRem" ${me.reminders ? 'checked' : ''}> Funny “time for a cut” reminders ${pub.shop.remindDays ? `${pub.shop.remindDays} days after a visit` : ''}</label>` : ''}
      </div>
      <form class="card stack" id="fProfile"><h2>Your details</h2>
        <label class="field">Name<input name="name" required maxlength="60" value="${esc(me.name)}" autocomplete="name"></label>
        <label class="field">Phone<input name="phone" type="tel" maxlength="20" value="${esc(me.phone)}" autocomplete="tel" ${me.role === 'customer' ? 'required' : ''} ${mine?.phoneVerified ? 'readonly' : ''}>${mine?.phoneVerified ? '<span class="hint">You sign in with this number.</span>' : ''}</label>
        ${me.email.endsWith('@invalid') ? '' : `<label class="field">Email<input value="${esc(me.email)}" disabled><span class="hint">Ask the shop if you need to change your email.</span></label>`}
        <button class="btn go">Save</button></form>
      ${mine ? `<form class="card stack" id="fTexts"><h2>Texts and language</h2>
        <label class="field">Language for texts<select name="lang"><option value="en" ${mine.lang === 'en' ? 'selected' : ''}>English</option><option value="ne" ${mine.lang === 'ne' ? 'selected' : ''}>नेपाली (Nepali)</option></select></label>
        <label class="field">Birthday <span class="hint">optional, for birthday wishes</span><input name="birthday" type="date" value="${esc(mine.birthday?.slice(0, 10) || '')}"></label>
        <label class="check"><input type="checkbox" name="texts" ${mine.smsOptOut ? '' : 'checked'}> Reminder, thank-you and birthday texts</label>
        <p class="small mute">Texts about a booking you make, move or cancel always come.</p>
        <div class="row"><button class="btn go">Save</button><button type="button" class="btn ghost" id="exportMe">Download my data</button></div></form>` : ''}
      ${pw ? `<form class="card stack" id="fPw"><h2>Password</h2>
        <label class="field">Current password<input name="current" type="password" required autocomplete="current-password"></label>
        <label class="field">New password <span class="hint">10+ characters, letters and numbers</span><input name="next" type="password" required minlength="10" autocomplete="new-password"></label>
        <p class="small mute">Changing it signs you out on your other devices.</p>
        <button class="btn go">Change password</button></form>` : ''}
      ${me.role === 'customer' ? `<form class="card stack" id="fDel"><h2>Delete account</h2><p class="mute">This removes your name, email and phone, cancels upcoming bookings and clears your points. It cannot be undone.</p>
        ${pw ? '<label class="field">Confirm with your password<input name="password" type="password" required autocomplete="current-password"></label>'
          : '<div class="row"><button type="button" class="btn ghost sm" id="delCode">Text me a code</button></div><label class="field">Code from the text<input name="code" inputmode="numeric" maxlength="6" required autocomplete="one-time-code"></label>'}
        <button class="btn danger">Delete my account</button></form>` : ''}
    </div>`);
  renderPushBox();
  api('GET', '/api/push/key').then((k) => { if (k.email && !me.email.endsWith('@invalid') && $('#emailRow')) $('#emailRow').hidden = false; }).catch(() => {});
  const savePref = (k) => async (e) => { try { ({ user: me } = await api('PATCH', '/api/auth/prefs', { [k]: e.target.checked })); toast('Saved.'); } catch (x) { e.target.checked = !e.target.checked; fail(x); } };
  $('#prefEmail').addEventListener('change', savePref('emailNotes'));
  $('#prefRem')?.addEventListener('change', savePref('reminders'));
  $('#fProfile').addEventListener('submit', (e) => { e.preventDefault(); const f = e.target; busy(f.querySelector('button'), async () => { const { user } = await api('PATCH', '/api/auth/profile', formData(f)); me = user; header(); toast('Saved.'); }).catch(fail); });
  $('#fTexts')?.addEventListener('submit', (e) => {
    e.preventDefault(); const f = e.target, d = formData(f);
    busy(f.querySelector('button.go'), async () => { await api('PATCH', '/api/my/profile', { lang: d.lang, birthday: d.birthday || null, smsOptOut: !d.texts }); toast('Saved.'); }).catch(fail);
  });
  $('#exportMe')?.addEventListener('click', async () => {
    const res = await fetch('/api/my/export', { credentials: 'same-origin' });
    if (!res.ok) return fail(new Error('Download failed.'));
    const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(await res.blob()), download: 'my-data.json' });
    document.body.append(a); a.click(); a.remove();
  });
  $('#delCode')?.addEventListener('click', (e) => busy(e.target, async () => { await api('POST', '/api/auth/otp', { phone: me.phone }); toast('Code sent.'); }).catch(fail));
  $('#fPw')?.addEventListener('submit', (e) => { e.preventDefault(); const f = e.target; busy(f.querySelector('button'), async () => { await api('POST', '/api/auth/password', formData(f)); f.reset(); toast('Password changed.'); }).catch(fail); });
  $('#fDel')?.addEventListener('submit', async (e) => {
    e.preventDefault(); const f = e.target, d = formData(f);
    if (!(await confirmBox('Delete your account?', 'This cannot be undone.', 'Delete', true))) return;
    busy(f.querySelector('button'), async () => { await api('POST', '/api/my/delete', d); location.replace('/'); }).catch(fail);
  });
};

function forcePassword() {
  openDialog(`<form class="stack" id="fForce"><h2>Set your own password</h2><p class="mute">Your account was set up with a temporary password. Choose a new one to continue.</p>
    <label class="field">Temporary password<input name="current" type="password" required autocomplete="current-password"></label>
    <label class="field">New password <span class="hint">10+ characters, letters and numbers</span><input name="next" type="password" required minlength="10" autocomplete="new-password"></label>
    <p class="err" role="alert"></p><button class="btn go">Save password</button></form>`, { locked: true });
  $('#fForce').addEventListener('submit', (e) => {
    e.preventDefault(); const f = e.target;
    busy(f.querySelector('button'), async () => { await api('POST', '/api/auth/password', formData(f)); me.mustChange = false; closeDialog(); toast('Password saved.'); })
      .catch((x) => { f.querySelector('.err').textContent = x.message; });
  });
}

// ======================= staff: desk =======================
let deskDate = null, desk = null;
VIEWS.desk = async () => {
  deskDate ??= shopNow().date;
  const [d, ov, cat] = await Promise.all([api('GET', `/api/staff/day?date=${deskDate}`), me.role === 'owner' ? api('GET', '/api/owner/overview') : null,
    isDesk() ? api('GET', '/api/owner/catalog') : null]);
  desk = d; deskCat = cat || { services: pub.services, products: [], barbers: d.barbers };
  if (ov) badge('requests', ov.requests);
  const s = pub.shop, step = s.step, rowOf = (m) => (m - s.open) / step + 1, rows = (s.close - s.open) / step;
  const live = d.bookings.filter((b) => b.status === 'booked' || b.status === 'completed');
  const off = d.bookings.filter((b) => b.status === 'cancelled' || b.status === 'noshow');
  const now = shopNow();
  const appt = (b) => {
    const awaiting = b.status === 'booked' && isPast(b), canClose = b.status === 'booked' && b.date <= now.date;
    return `<div class="appt ${b.status}${awaiting ? ' awaiting' : ''}" data-r="${rowOf(b.start)}" data-span="${Math.ceil(b.mins / step)}">
      <div class="row"><span class="t">${esc(b.time)}–${esc(b.end)}</span><span class="grow"></span>${stageTag(b)}${seriesNote(b)}${statusTag(b)}${payTag(b, cur())}</div>
      <div><strong>${esc(b.customer.name)}</strong> · <a href="tel:${esc(b.customer.phone.replace(/\s/g, ''))}">${esc(b.customer.phone)}</a></div>
      <div class="small mute">${esc(b.service)} · ${esc(money(b.price, cur()))}${b.discount ? ` <span class="tag">${esc(b.promo)} −${esc(money(b.discount, cur()))}</span>` : ''} · ref ${esc(b.ref)}</div>
      ${b.note ? `<div class="small">“${esc(b.note)}”</div>` : ''}
      <div class="acts">${b.status === 'booked' ? `${b.date === now.date && !b.startedAt ? `<button class="btn ghost sm" data-act="stage" data-k="${b.arrivedAt ? 'started' : 'arrived'}" data-id="${b.id}">${b.arrivedAt ? 'Start' : 'Arrived'}</button>` : ''}${canClose ? `<button class="btn go sm" data-act="checkout" data-id="${b.id}">Checkout</button><button class="btn teal sm" data-act="done" data-id="${b.id}">Done +${b.points}</button><button class="btn ghost sm" data-act="noshow" data-id="${b.id}">No-show</button>` : ''}<button class="btn ghost sm" data-act="move" data-id="${b.id}">Move</button><button class="btn danger sm" data-act="dcancel" data-id="${b.id}">Cancel</button>` : ''}${payButtons(b, me.role)}</div></div>`;
  };
  const lane = (br) => {
    let h = '';
    for (let i = 0; i < rows; i++) h += `<span class="tm" data-r="${i + 1}" data-span="1">${hm(s.open + i * step)}</span>`;
    const covered = new Set();
    for (const b of live.filter((x) => x.barberId === br.id)) for (let k = 0; k < Math.ceil(b.mins / step); k++) covered.add(b.start + k * step);
    for (const c of br.slots) {
      if (covered.has(c.m) || c.s === 'booked') continue;
      const r = rowOf(c.m);
      if (c.s === 'blocked') h += `<button class="cell blocked" data-r="${r}" data-span="1" data-act="unblock" data-id="${c.block}" title="Tap to free this time">Blocked · tap to free</button>`;
      else if (c.s === 'past') h += `<span class="cell past" data-r="${r}" data-span="1"></span>`;
      else h += `<button class="cell" data-r="${r}" data-span="1" data-act="slot" data-b="${br.id}" data-m="${c.m}" title="Book a walk-in or caller, or block for a break">+ Book</button>`;
    }
    for (const b of live.filter((x) => x.barberId === br.id)) {
      if (b.start < s.open || b.start + b.mins > s.close) continue;
      h += appt(b);
    }
    return h;
  };
  const outside = live.filter((b) => b.start < s.open || b.start + b.mins > s.close);
  const t = now.date;
  paint(`
    <div class="h-row"><div><p class="eyebrow">${isDesk() ? 'Front desk' : 'Your chair'}</p><h1>${esc(dayLabel(deskDate))}${deskDate === t || deskDate === addDays(t, 1) || deskDate === addDays(t, -1) ? `, ${esc(niceDate(deskDate))}` : ''}</h1></div>
      <div class="deskbar"><button class="iconbtn" data-act="dprev" aria-label="Previous day">‹</button><button class="btn ghost sm" data-act="dtoday">Today</button><button class="iconbtn" data-act="dnext" aria-label="Next day">›</button><input type="date" class="input date-in" id="dpick" value="${deskDate}" aria-label="Pick a day"></div></div>
    ${ov ? `<div class="figs">
      <div class="fig"><b>${ov.today}</b><span>still to come today</span></div><div class="fig"><b>${ov.upcoming}</b><span>upcoming in total</span></div>
      <div class="fig ${ov.awaiting ? 'hot' : ''}"><b>${ov.awaiting}</b><span>awaiting check-off</span></div><div class="fig"><b>${ov.customers}</b><span>customers</span></div>
      <div class="fig"><b class="num">${esc(money(ov.revenue, cur()))}</b><span>taken this month, after refunds</span></div><div class="fig"><b class="num">${esc(money(ov.expected, cur()))}</b><span>expected from upcoming bookings</span></div><div class="fig ${ov.requests ? 'hot' : ''}"><b>${ov.requests}</b><span>reward requests</span></div></div>` : ''}
    <div id="pushNudge"></div>
    <div class="row"><p class="mute small grow">${plural(live.filter((b) => b.status === 'booked').length, 'booking')} open. Tap a free time to book a walk-in or caller, or to block it. New online bookings show up here by themselves.</p>${isDesk() && me.can?.checkout ? '<button class="btn ghost sm" data-act="sale">Counter sale</button><button class="btn ghost sm" data-act="closeday">Close the day</button>' : ''}</div>
    <div id="lb"></div>
    ${d.waiting ? `<p class="tag warn">${plural(d.waiting, 'customer')} on the waitlist for this day. Freeing a time pings them straight away.</p>` : ''}
    ${d.closed ? '<p class="tag warn">The shop is closed on this day.</p>' : ''}
    ${outside.length ? `<div class="section"><h2>Outside current hours</h2><div class="lane">${outside.map((b) => appt(b).replace(/data-r="[^"]*"/, '')).join('')}</div></div>` : ''}
    <div class="board section">${d.barbers.map((br) => `<div class="col"><div class="col-h"><span class="av">${esc(initials(br.name))}</span><h3>${esc(br.name)}</h3>${br.off ? '<span class="tag">Off today</span>' : ''}</div><div class="lane">${lane(br)}</div></div>`).join('') || empty('No active barbers. Add one under Shop.')}</div>
    ${off.length ? `<div class="section"><h2>Cancelled and no-shows</h2><div class="list cancelled-list">${off.map((b) => `<div class="item"><span class="grow"><strong>${esc(b.time)}</strong> ${esc(b.customer.name)} · ${esc(b.service)} with ${esc(b.barber)}</span>${statusTag(b)}${payTag(b, cur())}${payButtons(b, me.role)}</div>`).join('')}</div></div>` : ''}`);
  for (const el of $$('[data-r]', V())) { const r = Number(el.dataset.r); if (r > 0) el.style.gridRow = `${r} / span ${el.dataset.span}`; }
  pushState().then((st) => {
    const box = $('#pushNudge');
    if (!box || (st !== 'off' && st !== 'ios-install') || sessionStorage.getItem('nudged')) return;
    box.innerHTML = `<div class="nudge"><span class="grow"><strong>Get booking alerts on your phone</strong><br><span class="small mute">${st === 'ios-install' ? 'On iPhone, add the app to your Home Screen first (Share → Add to Home Screen), then open it from there.' : 'New bookings, cancellations and a heads-up before each cut.'}</span></span>${st === 'off' ? '<button class="btn go sm" id="nudgeOn">Turn on</button>' : ''}<button class="iconbtn" id="nudgeX" aria-label="Dismiss">×</button></div>`;
    $('#nudgeX').onclick = () => { sessionStorage.setItem('nudged', 1); box.innerHTML = ''; };
    $('#nudgeOn')?.addEventListener('click', (e) => busy(e.target, async () => { await enablePush(); box.innerHTML = ''; toast('Done. You will get a ping for new bookings.'); }).catch(fail));
  }).catch(() => {});
  $('#dpick').addEventListener('change', (e) => { if (e.target.value) { deskDate = e.target.value; VIEWS.desk().catch(fail); } });
  if (me.role === 'barber') {
    api('GET', '/api/staff/leaderboard').then((lb) => {
      if (!lb.on || !lb.rows.length || !$('#lb')) return;
      $('#lb').innerHTML = `<div class="card stack"><h3>This month</h3>${lb.rows.map((x) => `<div class="item ${x.barberId === me.barberId ? 'hot' : ''}"><span class="grow">${x.rank}. ${esc(x.name)}</span><span class="small mute">${plural(x.services, 'service')}</span><b class="num">${esc(money(x.revenue, cur()))}</b></div>`).join('')}</div>`;
    }).catch(() => {});
  }
};

// ======================= owner: customers =======================
let custQ = '', custSeg = '';
VIEWS.customers = async () => {
  paint(`<div class="h-row"><h1>${esc(word(pub.shop, 2))}</h1><button class="btn go sm" data-act="newcust">Add</button></div>
    <div class="filters"><input class="input" id="cq" type="search" placeholder="Search by name, phone or email" value="${esc(custQ)}" autocomplete="off"></div>
    <div class="chips" id="segs"></div>
    <div class="list" id="clist"></div>`);
  let t;
  $('#cq').addEventListener('input', (e) => { custQ = e.target.value; clearTimeout(t); t = setTimeout(listCustomers, 220); });
  await listCustomers();
};
async function listCustomers() {
  const { customers, counts, total } = await api('GET', `/api/owner/customers?q=${encodeURIComponent(custQ)}&seg=${custSeg}`);
  const box = $('#clist');
  if (!box) return;
  $('#segs').innerHTML = [['', `All · ${total}`], ...Object.entries(SEGMENT_NAME).map(([k, l]) => [k, `${l} · ${counts[k]}`])]
    .map(([k, l]) => `<button class="chip" data-act="seg" data-k="${k}" aria-pressed="${custSeg === k}">${esc(l)}</button>`).join('');
  box.innerHTML = customers.length ? customers.map((c) => `<div class="item"><span class="grow"><strong>${esc(c.name)}</strong> ${c.segments.includes('vip') ? '<span class="tag ok">VIP</span>' : ''}${c.segments.includes('birthday') ? '<span class="tag teal">Birthday</span>' : ''}<br><span class="mute small">${esc(c.phone)}${c.walkIn ? ' · walk-in' : ` · ${esc(c.email)}`}${c.lastVisit ? ` · last ${esc(niceDate(c.lastVisit))}` : ''}</span></span>
    <span class="tag">${plural(c.visits, 'visit')}</span><span class="tag num">${esc(money(c.spent, cur()))}</span><span class="tag teal num">${c.balance} pts</span><button class="btn ghost sm" data-act="cust" data-id="${c.id}">Open</button></div>`).join('')
    : empty(custQ || custSeg ? 'Nobody matches that.' : 'Nobody yet. They appear when they book, sign up or walk in.');
}
async function openCustomer(id) {
  const { customer: c, bookings, ledger } = await api('GET', `/api/owner/customers/${id}`);
  openDialog(`<div class="in"><h2>${esc(c.name)}</h2><p class="mute"><a href="tel:${esc(c.phone.replace(/\s/g, ''))}">${esc(c.phone)}</a>${c.walkIn ? '' : ` · ${esc(c.email)}`} · since ${esc(niceDate(String(c.created_at).slice(0, 10)))}</p>
    <p><b class="num">${c.balance}</b> points · ${plural(c.visits, 'visit')} · ${esc(money(c.spent, cur()))} spent${c.segments?.length ? ' · ' + c.segments.map((k) => esc(SEGMENT_NAME[k])).join(', ') : ''}</p>
    <details class="card"><summary>Details and notes</summary>${customerForm(c)}</details>
    <form class="stack" id="fAdj"><div class="two"><label class="field">Add or remove points<input name="delta" type="number" required value="0" step="1"></label><label class="field">Reason<input name="reason" maxlength="80" value="Walk-in visit"></label></div><button class="btn go">Update points</button></form>
    <h3>Bookings</h3><div class="list">${bookings.slice(0, 12).map((b) => `<div class="item"><span class="grow">${esc(niceDate(b.date))}, ${esc(b.time)} · ${esc(b.service)} with ${esc(b.barber)}</span>${statusTag(b)}</div>`).join('') || '<p class="mute">None yet.</p>'}</div>
    <h3>Points</h3><div class="list">${ledger.slice(0, 12).map((x) => `<div class="item"><span class="grow">${esc(x.label)} <span class="dim small">${esc(when(x.at))}</span></span><strong>${x.delta > 0 ? '+' : ''}${x.delta}</strong></div>`).join('') || '<p class="mute">None yet.</p>'}</div>
    <button class="btn ghost" data-close>Close</button></div>`);
  bindCustomerForm(id, () => { openCustomer(id); listCustomers(); });
  $('#fAdj').addEventListener('submit', (e) => {
    e.preventDefault(); const f = e.target;
    busy(f.querySelector('button'), async () => { const r = await api('POST', `/api/owner/customers/${id}/points`, formData(f)); toast(`Balance is now ${r.balance}.`); await openCustomer(id); listCustomers(); }).catch(fail);
  });
}

// ======================= owner: reward requests =======================
VIEWS.requests = async () => {
  const { redemptions } = await api('GET', '/api/owner/redemptions');
  const open = redemptions.filter((x) => x.status === 'asked'), done = redemptions.filter((x) => x.status !== 'asked');
  badge('requests', open.length);
  paint(`<div class="h-row"><h1>Reward requests</h1></div>
    <p class="mute">Customers show you a code at the counter. Confirm it here to take the points.</p>
    <div class="section"><h2>Waiting</h2><div class="list">${open.length ? open.map((x) => `<div class="item"><span class="code">${esc(x.code)}</span><span class="grow"><strong>${esc(x.reward)}</strong> · ${x.cost} pts<br><span class="mute small">${esc(x.name)} · ${esc(x.phone)} · has ${x.balance} pts</span></span>
      <button class="btn go sm" data-act="grant" data-id="${x.id}" ${x.balance < x.cost ? 'disabled' : ''}>Confirm</button><button class="btn ghost sm" data-act="reject" data-id="${x.id}">Decline</button></div>`).join('') : empty('No requests right now.')}</div></div>
    <div class="section"><h2>Recent</h2><div class="list">${done.slice(0, 30).map((x) => `<div class="item"><span class="grow"><strong>${esc(x.reward)}</strong> · ${esc(x.name)}<br><span class="mute small">${esc(when(x.at))}</span></span><span class="tag ${x.status === 'granted' ? 'ok' : ''}">${esc(x.status)}</span></div>`).join('') || '<p class="mute">Nothing yet.</p>'}</div></div>`);
};

// ======================= owner: growth =======================
VIEWS.growth = () => growthView({ base: '/api/owner', paint, onError: fail, root: V(), currency: cur(), noDash: true });
VIEWS.money = () => moneyView({ paint, onError: fail, root: V(), currency: cur() });

// ======================= owner: shop =======================
let catalog = null, deskCat = null;
VIEWS.shop = async () => {
  catalog = await api('GET', '/api/owner/catalog');
  const s = catalog.shop, c = cur();
  const item = (k, x, text, extra = '') => `<div class="item"><span class="grow"><strong>${esc(x.name)}</strong> ${x.active ? '' : '<span class="tag">Hidden</span>'}${extra}<br><span class="mute small">${text}</span></span><button class="btn ghost sm" data-act="edit" data-k="${k}" data-id="${x.id}">Edit</button></div>`;
  paint(`<div class="h-row"><h1>Shop</h1></div>
    <div class="grid2">
      <div class="stack">
        <div class="h-row"><h2>Barbers</h2><button class="btn go sm" data-act="edit" data-k="barbers">Add barber</button></div>
        <div class="list">${catalog.barbers.map((b) => item('barbers', b, esc(b.bio || 'No bio'), b.login ? ` <span class="tag teal">Login: ${esc(b.login)}</span>` : ' <span class="tag">No login</span>')).join('') || empty('No barbers yet.')}</div>
        <div class="h-row section"><h2>Menu</h2><button class="btn go sm" data-act="edit" data-k="services">Add service</button></div>
        <div class="list">${catalog.services.map((x) => item('services', x, `${x.price_max ? 'from ' : ''}${esc(money(x.price, c))} · ${x.mins} min · ${x.points} points${x.online ? '' : ' · at the counter only'}${catalog.categories.find((k) => k.id === x.category_id) ? ` · ${esc(catalog.categories.find((k) => k.id === x.category_id).name)}` : ''}`, x.price_set ? '' : ' <span class="tag warn">Check price</span>')).join('') || empty('No services yet.')}</div>
        <div class="h-row section"><h2>Rewards</h2><button class="btn go sm" data-act="edit" data-k="rewards">Add reward</button></div>
        <div class="list">${catalog.rewards.map((x) => item('rewards', x, `${x.cost} points`)).join('') || empty('No rewards yet.')}</div>
      </div>
      <div class="stack"><form class="card stack" id="fShop">${shopForm(s)}<button class="btn go">Save shop settings</button></form><div class="stack" id="bizBox"></div><div class="stack" id="textsBox"></div></div>
    </div>`);
  businessPanel($('#bizBox'), { me, catalog, refresh: async () => { pub = await api('GET', '/api/public/shop'); header(); await VIEWS.shop(); } }).catch(fail);
  if (me.role === 'owner' || me.can?.settings) textsPanel($('#textsBox')).catch(fail);
  $('#fShop').addEventListener('submit', (e) => { e.preventDefault(); const f = e.target; busy(f.querySelector('button.go'), async () => { await saveShop('/api/owner/shop', f); }).catch(fail); });
};

async function saveShop(url, f) {
  await api('PUT', url, readShopForm(f));
  toast('Shop settings saved.');
  pub = await api('GET', '/api/public/shop'); if ($('#shopName')) header();
}

function editDialog(k, id) {
  const list = catalog[k], x = list?.find((y) => y.id === Number(id)) || { active: 1 };
  const isNew = !id;
  const F = (n, l, v, a = '') => `<label class="field">${l}<input name="${n}" value="${esc(v ?? '')}" ${a}></label>`;
  const forms = {
    barbers: () => `${F('name', 'Name', x.name, 'required maxlength="40"')}${F('bio', 'Short bio', x.bio, 'maxlength="160"')}
      ${x.user_id ? `<p class="small mute">Signs in as ${esc(x.login)}.</p>` : `<fieldset class="stack card"><legend class="small mute">Optional: give them a login to see their own day</legend>${F('email', 'Username or email', '', 'maxlength="254" autocapitalize="none" autocomplete="off"')}${F('password', 'Temporary password', '', 'type="text" minlength="10" maxlength="200" autocomplete="off"')}<p class="hint small">They will be asked to change it the first time they sign in.</p></fieldset>`}`,
    services: () => `${F('name', 'Service', x.name, 'required maxlength="60"')}${F('blurb', 'Description', x.blurb, 'maxlength="160"')}
      <div class="two">${F('mins', 'Minutes', x.mins || 30, 'type="number" min="5" max="480" step="5" required')}${F('points', 'Points earned', x.points ?? 0, 'type="number" min="0" required')}</div>
      <div class="two">${F('price', `Price (${esc(cur())})`, rupees(x.price ?? 0), 'inputmode="decimal" required')}${F('priceMax', 'Up to <span class="hint">for a price range</span>', rupees(x.price_max), 'inputmode="decimal"')}</div>
      <label class="field">Category<select name="categoryId"><option value="">None</option>${catalog.categories.map((k) => `<option value="${k.id}" ${k.id === x.category_id ? 'selected' : ''}>${esc(k.name)}</option>`).join('')}</select></label>
      <div class="field">Who does it <span class="hint">none ticked means everyone</span><div class="days-pick">${catalog.barbers.filter((b) => b.active).map((b) => `<label><input type="checkbox" name="staffIds" data-multi="1" value="${b.id}" ${(x.staff_ids || []).includes(b.id) ? 'checked' : ''}>${esc(b.name)}</label>`).join('')}</div></div>
      <label class="check"><input type="checkbox" name="online" ${x.online === false ? '' : 'checked'}> Bookable online</label>`,
    rewards: () => `${F('name', 'Reward', x.name, 'required maxlength="60"')}${F('cost', 'Points needed', x.cost ?? 100, 'type="number" min="1" required')}`,
  };
  const noun = { barbers: 'barber', services: 'service', rewards: 'reward' }[k];
  openDialog(`<form class="stack" id="fEdit"><h2>${isNew ? 'Add' : 'Edit'} ${noun}</h2>${forms[k]()}
    <label class="check"><input type="checkbox" name="active" ${x.active ? 'checked' : ''}> ${k === 'barbers' ? 'Taking bookings' : 'Show to customers'}</label>
    <p class="err" role="alert"></p><div class="row"><button class="btn go">Save</button><button type="button" class="btn ghost" data-close>Cancel</button></div></form>`);
  $('#fEdit').addEventListener('submit', (e) => {
    e.preventDefault(); const f = e.target, d = formData(f);
    if (k === 'services') { d.price = toPaisa(d.price); d.priceMax = d.priceMax === '' ? null : toPaisa(d.priceMax); d.categoryId = d.categoryId ? Number(d.categoryId) : null; }
    if (d.email === '') { delete d.email; delete d.password; }
    busy(f.querySelector('button.go'), async () => {
      const r = await api(isNew ? 'POST' : 'PATCH', `/api/owner/${k}${isNew ? '' : '/' + id}`, d);
      closeDialog();
      toast(r.upcoming && !d.active ? `Saved. ${plural(r.upcoming, 'upcoming booking')} with this barber still stand.` : 'Saved.');
      pub = await api('GET', '/api/public/shop');
      VIEWS.shop().catch(fail);
    }).catch((x2) => { f.querySelector('.err').textContent = x2.message; });
  });
}

// ======================= actions =======================
document.addEventListener('click', async (e) => {
  const t = e.target.closest('[data-act]');
  if (!t || !V().contains(t)) return;
  const { act, id } = t.dataset;
  try {
    switch (act) {
      case 'barber': pick.staff = id === 'any' ? 'any' : Number(id); pick.time = null; $$('.chair').forEach((b) => b.setAttribute('aria-pressed', b === t)); await loadDays(); break;
      case 'find': palette.show(); break;
      case 'svc': {
        track('service_selected');
        const n = Number(id), on = pick.svcs.includes(n);
        if (on && pick.svcs.length === 1) break;
        if (!on && pick.svcs.length >= MAX_SVCS) { toast(`Up to ${MAX_SVCS} services in one visit.`, true); break; }
        pick.svcs = on ? pick.svcs.filter((x) => x !== n) : [...pick.svcs, n];
        t.setAttribute('aria-pressed', !on); pick.time = null; chairs(); await loadDays(); break;
      }
      case 'day': pick.date = id; pick.time = null; $$('.day').forEach((b) => b.setAttribute('aria-pressed', b === t)); await loadSlots(); break;
      case 'time': track('service_selected'); track('time_selected'); pick.time = Number(id); $$('.time').forEach((b) => b.setAttribute('aria-pressed', b === t)); summary(); await refreshQuote(); break;
      case 'confirm': await confirmBooking(t); break;
      case 'applyCode': pick.code = $('#promo').value.trim().toUpperCase(); $('#promo').value = pick.code; await refreshQuote(); if (pick.code && quote?.codeError) pick.code = ''; break;
      case 'wait': {
        t.disabled = true;
        await api('POST', '/api/waitlist', { barberId: Number(id) || null, serviceId: pick.svcs[0], date: pick.date });
        const b = t.getBoundingClientRect(); burst(b.left + b.width / 2, b.top, 24);
        toast(`You're on the waitlist for ${dayLabel(pick.date)}. We'll ping you if a time opens.`);
        $('#waitBox').innerHTML = '<div class="waitbox"><strong>You\'re on the waitlist ✓</strong><span class="small mute">Turn on notifications under Profile so you hear first. See it under Visits.</span></div>';
        break;
      }
      case 'unwait': t.disabled = true; await api('DELETE', `/api/waitlist/${id}`); toast('Removed from the waitlist.'); await VIEWS.visits(); break;
      case 'again': {
        const b = visits(my.bookings).find((x) => x.id === Number(id));
        if (elsewhere(b)) { location.href = `/app?shop=${encodeURIComponent(b.shopSlug)}#book?b=${b.barberId}&s=${b.serviceId}`; break; }
        sessionStorage.setItem('pick', JSON.stringify({ barber: b.barberId, svcs: b.parts.map((x) => x.serviceId).filter(Boolean) })); location.hash = 'book'; break;
      }
      case 'share': {
        const text = `I get my hair cut at ${pub.shop.name}. Sign up with my link and we both get ${my.referral.points} points after your first cut ✂️`;
        if (navigator.share) { try { await navigator.share({ title: pub.shop.name, text, url: refLink() }); } catch { /* closed */ } break; }
        await navigator.clipboard.writeText(`${text} ${refLink()}`); toast('Invite copied. Paste it in a chat.'); break;
      }
      case 'copy': await navigator.clipboard.writeText(refLink()); toast('Link copied.'); break;
      case 'ics': ics(visits(my.bookings).find((b) => b.id === Number(id))); break;
      case 'rate': await api('POST', `/api/bookings/${id}/rate`, { stars: Number(t.dataset.n) }); toast('Thanks for rating.'); await VIEWS.visits(); break;
      case 'mrate': await api('POST', `/api/manage/${encodeURIComponent(manageToken)}/rate`, { stars: Number(t.dataset.n) }); toast('Thanks for rating.'); await VIEWS.manage(); break;
      case 'cancel':
        if (await confirmBox('Cancel this visit?', 'The time opens up for someone else.', 'Yes, cancel it', true)) { await api('POST', `/api/bookings/${id}/cancel`); toast('Cancelled. The time is open again.'); await VIEWS.visits(); }
        break;
      case 'move': moveDialogFor(visits(my.bookings).find((b) => b.id === Number(id)), async (body) => { await api('POST', `/api/bookings/${id}/reschedule`, body); await VIEWS.visits(); }); break;
      case 'mics': ics(manageVisit); break;
      case 'mmove': moveDialogFor(manageVisit, async (body) => { await api('POST', `/api/manage/${encodeURIComponent(manageToken)}/move`, body); await VIEWS.manage(); }); break;
      case 'mcancel':
        if (await confirmBox('Cancel this visit?', 'The time opens up for someone else.', 'Yes, cancel it', true)) { await api('POST', `/api/manage/${encodeURIComponent(manageToken)}/cancel`); toast('Cancelled. We texted you to confirm.'); await VIEWS.manage(); }
        break;
      case 'redeem': {
        const r = pub.rewards.find((x) => x.id === Number(id));
        if (await confirmBox(`Use ${r.cost} points for ${r.name}?`, 'You will get a code to show at the counter.', 'Redeem')) {
          const { code } = await api('POST', '/api/redemptions', { rewardId: r.id });
          const b = t.getBoundingClientRect(); burst(b.left + b.width / 2, b.top);
          toast(`Your code is ${code}. Show it at the counter.`); await VIEWS.rewards();
        }
        break;
      }
      case 'unredeem': t.disabled = true; await api('POST', `/api/redemptions/${id}/cancel`); await VIEWS.rewards(); break;
      case 'dprev': deskDate = addDays(deskDate, -1); await VIEWS.desk(); break;
      case 'dnext': deskDate = addDays(deskDate, 1); await VIEWS.desk(); break;
      case 'dtoday': deskDate = shopNow().date; await VIEWS.desk(); break;
      case 'slot': {
        const br = desk.barbers.find((x) => x.id === Number(t.dataset.b));
        const services = deskCat.services.filter((x) => x.active !== 0 && (!(x.staff_ids || x.staffIds || []).length || (x.staff_ids || x.staffIds).includes(br.id)));
        slotDialog({ shop: pub.shop, barber: br, date: deskDate, start: Number(t.dataset.m), services, onDone: () => VIEWS.desk().catch(fail) });
        break;
      }
      case 'stage': t.disabled = true; await api('POST', `/api/bookings/${id}/stage`, { stage: t.dataset.k }); await VIEWS.desk(); break;
      case 'move': moveDialog({ shop: pub.shop, booking: desk.bookings.find((x) => x.id === Number(id)), barbers: desk.barbers, onDone: () => VIEWS.desk().catch(fail) }); break;
      case 'checkout': case 'sale': {
        const b = act === 'checkout' ? desk.bookings.find((x) => x.id === Number(id)) : null;
        checkoutDialog({ shop: pub.shop, booking: b, services: deskCat.services.filter((x) => x.active !== 0), products: deskCat.products.filter((p) => p.active), onDone: () => VIEWS.desk().catch(fail) });
        break;
      }
      case 'seg': custSeg = t.dataset.k; await listCustomers(); break;
      case 'closeday': await closingDialog(cur()); break;
      case 'newcust': newCustomerDialog(pub.shop, (cid) => { listCustomers(); openCustomer(cid); }); break;
      case 'unblock': t.disabled = true; await api('DELETE', `/api/blocks/${id}`); toast('Time freed.'); await VIEWS.desk(); break;
      case 'pay': case 'refund': await payDialog({ base: '/api', id: Number(id), kind: t.dataset.act === 'refund' ? 'refund' : 'payment', cur: cur(), onDone: () => VIEWS.desk().catch(fail) }); break;
      case 'done': { t.disabled = true; const r = await api('POST', `/api/bookings/${id}/status`, { status: 'completed' }); const b = t.getBoundingClientRect(); burst(b.left + b.width / 2, b.top, 40); toast(r.points ? `Done. ${r.points} points added.` : 'Marked done.'); await VIEWS.desk(); break; }
      case 'noshow': if (await confirmBox('Mark as no-show?', 'No points are given and the time is freed.', 'No-show')) { await api('POST', `/api/bookings/${id}/status`, { status: 'noshow' }); await VIEWS.desk(); } break;
      case 'dcancel': {
        const b = desk.bookings.find((x) => x.id === Number(id));
        if (await confirmBox(`Cancel ${b.customer.name}'s booking?`, `Let them know on ${b.customer.phone}.`, 'Yes, cancel it', true)) { await api('POST', `/api/bookings/${id}/cancel`); toast('Cancelled.'); await VIEWS.desk(); }
        break;
      }
      case 'cust': await openCustomer(id); break;
      case 'grant': t.disabled = true; await api('POST', `/api/owner/redemptions/${id}/grant`); toast('Reward confirmed.'); await VIEWS.requests(); break;
      case 'reject': if (await confirmBox('Decline this request?', 'The points go back to the customer.', 'Decline')) { await api('POST', `/api/owner/redemptions/${id}/reject`); await VIEWS.requests(); } break;
      case 'edit': editDialog(t.dataset.k, id); break;
    }
  } catch (x) {
    fail(x);
    if (x.status === 401) location.replace('/login?next=/app');
    t.disabled = false;
    if (view === 'book' && x.status === 409) loadSlots(true).catch(() => {});
  }
});

// ======================= live updates =======================
function live() {
  if (!('EventSource' in window)) return;
  const es = new EventSource('/api/events');
  let t1, t2;
  es.addEventListener('slots', (e) => {
    const d = JSON.parse(e.data);
    if (view === 'book' && (pick.staff === 'any' || d.barberId === pick.staff)) {
      clearTimeout(t1);
      t1 = setTimeout(async () => {
        if (d.date === pick.date) await loadSlots(true).catch(() => {});
        const { days: nd } = await api('GET', `/api/public/availability?${availQs()}`).catch(() => ({ days: null }));
        if (nd) { days = nd; for (const dd of nd) { const el = $(`.day[data-id="${dd.date}"] .fr`); if (el) { el.textContent = dd.closed ? 'Closed' : dd.free ? `${dd.free} free` : 'Full'; el.classList.toggle('none', !dd.free); } } }
      }, 200);
    }
    if (view === 'desk' && d.date === deskDate && !$('dialog[open]')) { clearTimeout(t2); t2 = setTimeout(() => VIEWS.desk().catch(() => {}), 300); }
  });
  es.addEventListener('shop', async () => { pub = await api('GET', '/api/public/shop'); header(); });
  es.onerror = () => { const tag = $('#liveTag'); if (tag) tag.textContent = '○ Reconnecting'; };
  es.onopen = () => { const tag = $('#liveTag'); if (tag) tag.textContent = '● Live'; };
}

// ======================= notifications =======================
async function renderPushBox() {
  const box = $('#pushBox');
  if (!box) return;
  const st = await pushState().catch(() => 'unsupported');
  const text = {
    on: '<span class="tag ok">On for this device</span>',
    off: '<span class="tag">Off on this device</span>',
    denied: '<span class="tag bad">Blocked</span> <span class="small mute">Allow notifications for this site in your phone or browser settings, then reload.</span>',
    'ios-install': '<span class="tag warn">One step first</span> <span class="small mute">On iPhone, notifications work once the app is on your Home Screen: tap Share → Add to Home Screen, then open it from there.</span>',
    unsupported: '<span class="tag">Not available</span> <span class="small mute">This browser can\'t show notifications. You will still see them under the bell.</span>',
  }[st];
  box.innerHTML = `<p class="row">${text}</p><div class="row">${st === 'off' ? '<button class="btn go" id="pushOn">Turn on notifications</button>' : ''}${st === 'on' ? '<button class="btn ghost" id="pushTest">Send me a test</button><button class="btn ghost sm" id="pushOff">Turn off</button>' : ''}</div>`;
  $('#pushOn')?.addEventListener('click', (e) => busy(e.target, async () => { await enablePush(); toast('Notifications are on.'); }).then(renderPushBox).catch(fail));
  $('#pushOff')?.addEventListener('click', (e) => busy(e.target, disablePush).then(renderPushBox).catch(fail));
  $('#pushTest')?.addEventListener('click', (e) => busy(e.target, async () => { await api('POST', '/api/push/test'); toast('Sent. It should pop up in a few seconds.'); loadBell(); }).catch(fail));
}

let notes = { unread: 0, items: [] };
async function loadBell() {
  try { notes = await api('GET', '/api/notes'); } catch { return; }
  const b = $('#bellN');
  b.hidden = !notes.unread; b.textContent = notes.unread > 9 ? '9+' : notes.unread;
  $('#bell').classList.toggle('ring', notes.unread > 0);
}
function bell() {
  $('#bell').hidden = false;
  $('#bell').addEventListener('click', async () => {
    await loadBell();
    const d = openDialog(`<div class="in"><div class="row"><h2 class="grow">Notifications</h2><button class="btn ghost sm" data-close>Close</button></div>
      <div class="notes">${notes.items.length ? notes.items.map((n) => `<a class="note ${n.readAt ? '' : 'unread'}" href="${esc(n.url.startsWith('/') ? n.url : '/app')}" data-close>
        <strong>${esc(n.title)}</strong><span>${esc(n.body)}</span><small>${esc(when(n.at))}</small></a>`).join('') : '<p class="mute">Nothing yet. Booking updates will show up here.</p>'}</div></div>`);
    d.querySelectorAll('.note').forEach((a) => a.addEventListener('click', () => { const h = new URL(a.href).hash; if (h) location.hash = h; }));
    if (notes.unread) { await api('POST', '/api/notes/read').catch(() => {}); loadBell(); }
  });
  loadBell();
  setInterval(() => { if (!document.hidden) loadBell(); }, 45_000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) loadBell(); });
}

// ======================= start =======================
(async () => {
  let r;
  try { r = await api('GET', '/api/auth/me'); } catch (e) { V().innerHTML = empty(esc(e.message), '<button class="btn go" id="retry">Try again</button>'); $('#retry').onclick = () => location.reload(); return; }
  // Anyone can book or open their booking link without an account; everything else needs signing in.
  const open = ['', '#', '#book', '#manage'].includes(location.hash.split('?')[0]);
  if (!r.user && !open) return location.replace('/login?next=' + encodeURIComponent('/app' + location.hash));
  me = r.user || { role: 'guest', name: '' }; setCsrf(r.csrf);
  // Staff always work in their own shop, whatever shop this device last showed a customer.
  if (me.role !== 'customer' && me.shopId) setShop(me.shopId, 'staffShop');
  try { pub = await api('GET', '/api/public/shop'); } catch (e) { if (e.status === 401) return location.replace('/login'); throw e; }
  // Remember the shop actually shown, so a stale or closed one is not asked for again.
  if (['customer', 'guest'].includes(me.role)) setShop(pub.shop.slug);
  header(); tabs(); boot(); setupInstall();
  // Customers choose English or Nepali; the staff screens are English only.
  if (['customer', 'guest'].includes(me.role)) setupLang({ names: menuNe(), before: keepPick });
  if (me.role !== 'guest') { syncPush(); bell(); }
  finder();
  $('#logout').addEventListener('click', async () => { try { await forgetDevice(); await api('POST', '/api/auth/logout'); } finally { location.replace($('.brand').href); } });
  addEventListener('hashchange', route);
  route();
  // A support session from the platform admin: say so on every screen, and leave the owner's password alone.
  if (me.support) document.body.insertAdjacentHTML('afterbegin', '<p class="notice center" role="status">Support session: platform staff signed in as this business. Every change is logged.</p>');
  else if (me.mustChange) forcePassword();
  live();
  // Keep "passed" times honest when the page stays open.
  setInterval(() => { if (document.hidden) return; if (view === 'book' && !bookBusy) loadSlots(true).catch(() => {}); }, 60_000);
})();
