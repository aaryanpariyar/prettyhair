// Front page extras. The page itself comes ready from the server (src/home.js); this adds live openings, the points
// calculator, Google reviews, the gift card check and the moving parts.
import { $, $$, esc, api, boot, setShop, reduced, finePointer, stars, hm, niceDate, addDays, comb } from './ui.js';
import { floatField } from './fx.js';
import { setupInstall } from './install.js';
import { track } from './track.js';
import { setupPalette } from './palette.js';
import { dateNe, digits as deva, keepLang } from './lang.js';

const W = JSON.parse($('#words').textContent), ne = document.documentElement.lang === 'ne';
const say = (k, vars = {}) => W[k].replace(/\{(\w+)\}/g, (_, x) => vars[x]);
const digits = (s) => (ne ? deva(s) : s);
const num = (n) => digits(Number(n).toLocaleString('en-IN', { maximumFractionDigits: 2 }));
const money = (p) => `${W.currency} ${num(p / 100)}`;
const dayName = (d) => (ne ? dateNe(d) : niceDate(d));
const clock = (m) => digits(hm(m));

// Booking opens on the same salon this page shows.
setShop(document.body.dataset.shop);

// ---------- live openings ----------
let first = true;
async function openings(flashId) {
  let data;
  try { data = await api('GET', '/api/public/shop'); } catch { $('#liveText').textContent = W.offline; return; }
  if (first) { track('shop_viewed'); first = false; }
  const s = data.shop;
  let left = 0, reached = data.barbers.length === 0;
  await Promise.all(data.barbers.map(async (b) => {
    const card = $(`.stylist[data-b="${b.id}"]`);
    if (!card) return;
    try {
      const { days } = await api('GET', `/api/public/days?barber=${b.id}&mins=${s.step}`);
      const next = days.find((d) => d.free > 0);
      const at = next && (await api('GET', `/api/public/slots?barber=${b.id}&date=${next.date}`)).slots.find((x) => x.s === 'free');
      reached = true;
      left += days.find((d) => d.date === s.today.date)?.free || 0;
      const max = Math.max(1, ...days.map((d) => d.free)), bars = $('.days-mini', card), shown = days.slice(0, 14);
      if (bars.children.length !== shown.length) bars.innerHTML = '<i></i>'.repeat(shown.length);
      shown.forEach((d, i) => { bars.children[i].style.height = (d.closed ? 3 : 6 + (d.free / max) * 38) + 'px'; });
      const date = next && (next.date === s.today.date ? W.today : next.date === addDays(s.today.date, 1) ? W.tomorrow : dayName(next.date));
      const label = at ? say('nextFree', { when: `${date}, ${clock(at.m)}` }) : W.fullyBooked, nf = $('.nf', card);
      if (nf.textContent !== label) {
        nf.textContent = label;
        if (flashId === b.id) { nf.classList.remove('flash'); void nf.offsetWidth; nf.classList.add('flash'); }
      }
    } catch { $('.nf', card).textContent = W.offline; }
  }));
  $('#liveText').textContent = s.paused ? W.paused : !reached ? W.offline : left ? say('slotsLeft', { n: num(left) }) : W.full;
}

// The owner changed something: take the fresh sections from the server, unless someone is typing in the page.
async function refresh() {
  const r = await fetch(location.pathname + location.search).catch(() => null);
  if (!r?.ok) return;
  const page = new DOMParser().parseFromString(await r.text(), 'text/html');
  for (const id of ['services', 'team', 'products', 'visit']) $('#' + id).replaceWith(page.getElementById(id));
  openings();
}
function live() {
  if (!('EventSource' in window)) return setInterval(openings, 60_000);
  const es = new EventSource('/api/events');
  let t;
  es.addEventListener('slots', (e) => { const d = JSON.parse(e.data); clearTimeout(t); t = setTimeout(() => openings(d.barberId), 250); });
  es.addEventListener('shop', () => { clearTimeout(t); t = setTimeout(refresh, 250); });
}

// The service or stylist someone tapped is already chosen when booking opens.
document.addEventListener('click', (e) => {
  const a = e.target.closest('[data-svc], [data-pick]');
  if (a) try { sessionStorage.setItem('pick', JSON.stringify(a.dataset.svc ? { svc: Number(a.dataset.svc) } : { barber: Number(a.dataset.pick) })); } catch { /* storage blocked */ }
});

// ---------- points calculator ----------
function calculator() {
  const sel = $('#calcSvc'), range = $('#visits'), tiers = $$('#tiers li');
  let shown = 0, target = 0, counting = false;
  const count = () => {
    shown += (target - shown) * (reduced ? 1 : 0.15);
    if (Math.abs(target - shown) < 0.5) shown = target;
    $('#pts').textContent = num(Math.round(shown));
    counting = shown !== target;
    if (counting) requestAnimationFrame(count);
  };
  const update = () => {
    $('#visitsOut').textContent = num(range.value);
    target = Number(range.value) * Number(sel.value || 0);
    const next = tiers.find((l) => Number(l.dataset.cost) > target);
    $('#combBox').innerHTML = comb(next ? target / Number(next.dataset.cost) : tiers.length ? 1 : 0);
    $('#nextOut').textContent = next ? say('toNext', { n: num(Number(next.dataset.cost) - target), name: next.dataset.name }) : tiers.length ? W.allUnlocked : '';
    for (const l of tiers) {
      const got = target >= Number(l.dataset.cost);
      l.classList.toggle('got', got);
      $('.st', l).textContent = got ? W.unlocked : say('toGo', { n: num(Number(l.dataset.cost) - target) });
    }
    if (!counting) count();
  };
  range.addEventListener('input', update); sel.addEventListener('change', update);
  update();
}

// ---------- Google reviews: unedited, and they slide on their own until someone touches them ----------
async function reviews() {
  if ($('#reviews').hidden) return;
  const g = await api('GET', '/api/public/reviews').catch(() => null);
  if (!g?.reviews.length) return;
  const box = $('#revTrack');
  $('#revScore').innerHTML = `${stars(g.rating)} <b>${num(g.rating)}</b> ${esc(say('reviewScore', { n: num(g.count) }))}`;
  box.innerHTML = g.reviews.map((r) => `<figure>${stars(r.stars)}<p>${esc(r.text)}</p>
    <figcaption>${/^https:/.test(r.link) ? `<a href="${esc(r.link)}" target="_blank" rel="noopener">${esc(r.author)}</a>` : esc(r.author)} <span class="mute">${esc(r.when)}</span></figcaption></figure>`).join('');
  box.hidden = false;
  if (reduced) return;
  const timer = setInterval(() => {
    if (box.matches(':hover') || document.hidden) return;
    const end = box.scrollLeft + box.clientWidth >= box.scrollWidth - 4;
    box.scrollTo({ left: end ? 0 : box.scrollLeft + box.firstElementChild.offsetWidth + 18, behavior: 'smooth' });
  }, 4500);
  for (const ev of ['pointerdown', 'wheel', 'focusin']) box.addEventListener(ev, () => clearInterval(timer), { once: true, passive: true });
}

$('#fGift').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = e.target, err = $('.err', f), out = $('#giftOut'), btn = $('button', f), code = f.elements.code.value.trim();
  err.textContent = out.textContent = '';
  if (!code) { err.textContent = W.giftEmpty; f.elements.code.focus(); return; }
  btn.disabled = true;
  try {
    const g = await api('GET', '/api/public/giftcard?code=' + encodeURIComponent(code));
    out.textContent = g.valid ? say('giftLeft', { left: money(g.balance), amount: money(g.amount) }) + (g.expires ? `, ${say('until', { date: dayName(g.expires) })}` : '') : W.giftBad;
  } catch (x) { err.textContent = ne ? W.giftFail : x.message; } finally { btn.disabled = false; }
});

// ---------- moving parts ----------
// English letters lean away from the pointer. Devanagari letters join up, so the Nepali title stays whole.
function title() {
  if (reduced || !finePointer || ne) return;
  const letters = [];
  for (const w of $$('#title .word')) {
    w.innerHTML = [...w.textContent].map((c) => `<span class="ch">${esc(c)}</span>`).join('');
    for (const el of $$('.ch', w)) letters.push({ el, x: 0, y: 0 });
  }
  const hero = $('#hero');
  let px = -9999, py = -9999, running = false;
  const loop = () => {
    let moving = false;
    for (const l of letters) {
      const r = l.el.getBoundingClientRect(), dx = r.left + r.width / 2 - l.x - px, dy = r.top + r.height / 2 - l.y - py, d = Math.hypot(dx, dy) || 1;
      const f = d < 200 ? (200 - d) / 200 : 0, tx = (dx / d) * f * 30, ty = (dy / d) * f * 24;
      l.x += (tx - l.x) * 0.14; l.y += (ty - l.y) * 0.14;
      if (Math.abs(tx - l.x) + Math.abs(ty - l.y) > 0.1) moving = true;
      l.el.style.transform = `translate(${l.x.toFixed(2)}px, ${l.y.toFixed(2)}px)`;
    }
    running = moving;
    if (moving) requestAnimationFrame(loop);
  };
  const start = () => { if (!running) { running = true; requestAnimationFrame(loop); } };
  hero.addEventListener('pointermove', (e) => { px = e.clientX; py = e.clientY; start(); }, { passive: true });
  hero.addEventListener('pointerleave', () => { px = py = -9999; start(); });
}
function pole() {
  if (reduced || !finePointer) return;
  $('#hero').addEventListener('pointermove', (e) => {
    $('#pole').style.transform = `perspective(700px) rotateY(${((e.clientX / innerWidth - 0.5) * 34).toFixed(1)}deg) rotateX(${((0.5 - e.clientY / innerHeight) * 14).toFixed(1)}deg)`;
  }, { passive: true });
}

// ---------- search box ----------
let user = null;
const bookWith = (p) => { try { sessionStorage.setItem('pick', JSON.stringify(p)); } catch { /* storage blocked */ } location.assign('/app#book'); };
setupPalette({
  load: () => api('GET', '/api/public/shop'), book: bookWith,
  mine: async () => {
    if (user?.role !== 'customer') return null;
    const m = await api('GET', '/api/my/summary'), { today } = (await api('GET', '/api/public/shop')).shop;
    const b = m.bookings.filter((x) => x.status === 'booked' && (x.date > today.date || (x.date === today.date && x.start > today.min))).at(-1);
    return { points: m.points.balance - m.points.reserved, next: b && { when: `${dayName(b.date)}, ${clock(b.start)}`, what: `${b.service}, ${b.barber}` } };
  },
  items: async (data) => [
    { label: W.book, key: 'b', page: true, run: () => bookWith({}) },
    ...$$('.head nav a').map((a) => ({ label: a.textContent, page: true, run: () => { location.hash = a.hash; } })),
    { label: $('#signin').textContent, page: true, run: () => $('#signin').click() },
    ...(data ? [...data.services.map((s) => ({ label: (ne && s.nameNe) || s.name, hint: `${num(s.mins)} ${W.minutes}`, keys: `${s.name} ${s.nameNe || ''} ${s.blurb || ''}`, run: () => bookWith({ svcs: [s.id] }) })),
      ...data.barbers.map((b) => ({ label: b.name, hint: W.team, run: () => bookWith({ barber: b.id }) })),
      ...data.products.map((p) => ({ label: p.name, hint: W.products, run: () => { location.hash = 'products'; } }))] : []),
  ],
});

// Booking and sign-in open in the language picked here.
if (ne) keepLang('ne');
$('.lang').addEventListener('click', () => keepLang(ne ? 'en' : 'ne'));
setupInstall();
if ($('[data-install]').hidden) $('#app').hidden = true; // already opened as the installed app
boot();
title(); pole();
floatField($('.fx'), { count: innerWidth < 700 ? 8 : 18, colors: ['#ff653f', '#ffffff', '#ffc85c'], alpha: 0.3 });
calculator(); reviews(); openings(); live();
api('GET', '/api/auth/me').then((r) => { user = r.user; if (user) { $('#signin').textContent = W.account; $('#signin').href = '/app'; } }, () => { /* signed out */ });
