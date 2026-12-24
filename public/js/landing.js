import { $, $$, esc, api, boot, tilt, magnetic, reveal, reduced, finePointer, money, stars, priceOr, hm, ampm, niceDate, addDays, comb } from './ui.js';
import { floatField } from './fx.js';
import { setupInstall, standalone } from './install.js';
import { track } from './track.js';

const ICONS = {
  cut: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="6" cy="18" r="3"/><circle cx="18" cy="18" r="3"/><path d="M8 16 17 3M16 16 7 3"/></svg>',
  beard: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M4 6c0 9 4 14 8 14s8-5 8-14"/><path d="M8 13c1.5-1 6.5-1 8 0"/></svg>',
  combo: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M3 8h18M5 8v8M8 8v6M11 8v8M14 8v6M17 8v8M20 8v6"/></svg>',
  razor: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M4 20 14 10M12 4h6l2 2v4l-8 0z"/></svg>',
};
const iconFor = (n) => /beard/i.test(n) && /cut/i.test(n) ? ICONS.combo : /beard/i.test(n) ? ICONS.beard : /shave|razor/i.test(n) ? ICONS.razor : ICONS.cut;
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

let data = null;

// ---------- hero title: letters push away from the pointer ----------
function title() {
  const letters = [];
  let i = 0;
  for (const line of $$('#title .line')) {
    line.innerHTML = [...line.textContent].map((c) => `<span class="ch in">${esc(c)}</span>`).join('');
    for (const ch of $$('.ch', line)) { ch.style.setProperty('--d', (i++ * 0.06) + 's'); letters.push({ el: ch, x: 0, y: 0, r: 0 }); }
  }
  if (reduced || !finePointer) return;
  const hero = $('#hero');
  let px = -9999, py = -9999;
  hero.addEventListener('pointermove', (e) => { px = e.clientX; py = e.clientY; }, { passive: true });
  hero.addEventListener('pointerleave', () => { px = py = -9999; });
  setTimeout(() => {
    for (const l of letters) l.el.classList.remove('in');
    (function loop() {
      for (const l of letters) {
        const r = l.el.getBoundingClientRect();
        const cx = r.left + r.width / 2 - l.x, cy = r.top + r.height / 2 - l.y;
        const dx = cx - px, dy = cy - py, d = Math.hypot(dx, dy);
        let tx = 0, ty = 0, tr = 0;
        if (d < 220) { const f = (220 - d) / 220; tx = (dx / d) * f * 38; ty = (dy / d) * f * 30; tr = (dx / d) * f * 14; }
        l.x += (tx - l.x) * 0.14; l.y += (ty - l.y) * 0.14; l.r += (tr - l.r) * 0.14;
        l.el.style.transform = `translate(${l.x.toFixed(2)}px, ${l.y.toFixed(2)}px) rotate(${l.r.toFixed(2)}deg)`;
      }
      requestAnimationFrame(loop);
    })();
  }, 1500);
}

// ---------- pole follows the pointer and spins with scroll speed ----------
function pole() {
  const p = $('#pole'), glow = $('.glow');
  if (reduced) return;
  addEventListener('pointermove', (e) => {
    const x = e.clientX / innerWidth - 0.5, y = e.clientY / innerHeight - 0.5;
    p.style.setProperty('--ry', (x * 34).toFixed(1) + 'deg');
    p.style.setProperty('--rx', (-y * 18).toFixed(1) + 'deg');
    glow.style.setProperty('--gx', e.clientX + 'px'); glow.style.setProperty('--gy', e.clientY + 'px');
  }, { passive: true });
}

// ---------- scroll: progress bar, nav, marquee direction and pole speed ----------
function scrolling() {
  const nav = $('#nav'), bar = $('.progress span'), track = $('#marquee'), p = $('#pole');
  const words = ['Skin fades', 'Beard trims', 'Hot towel shaves', 'Scissor cuts', 'Line-ups', 'Kids cuts'];
  track.innerHTML = [...words, ...words, ...words, ...words].map((w) => `<span>${esc(w)}</span>`).join('');
  let last = scrollY, vel = 0, dir = 1, x = 0;
  addEventListener('scroll', () => {
    const y = scrollY, max = document.documentElement.scrollHeight - innerHeight;
    bar.style.setProperty('--p', max > 0 ? (y / max).toFixed(4) : 0);
    nav.classList.toggle('solid', y > 30);
    vel += (y - last); if (y !== last) dir = y > last ? 1 : -1; last = y;
  }, { passive: true });
  if (reduced) return;
  (function loop() {
    vel *= 0.9;
    const speed = 1 + Math.min(14, Math.abs(vel) * 0.25);
    x -= dir * speed * 0.8;
    const half = track.scrollWidth / 2;
    if (half) { if (x < -half) x += half; if (x > 0) x -= half; }
    track.style.transform = `translate3d(${x.toFixed(1)}px,0,0)`;
    p.style.setProperty('--speed', (1.6 / Math.min(6, speed)).toFixed(2) + 's');
    requestAnimationFrame(loop);
  })();
}

// ---------- content ----------
function fillShop() {
  const s = data.shop;
  for (const el of $$('[data-shop-name]')) el.textContent = s.name;
  if (s.tagline) $('[data-tagline]').textContent = s.tagline;
  document.title = `${s.name} · Book online`;
  $('#addr').textContent = s.address || '';
  const place = s.placeId ? `&query_place_id=${encodeURIComponent(s.placeId)}` : '';
  $('#directions').href = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${s.name}, ${s.address}`)}${place}`;
  const map = $('#map');
  map.hidden = !s.mapEmbed;
  if (s.mapEmbed && map.src !== s.mapEmbed) map.src = s.mapEmbed;
  $('#contact').innerHTML = [s.phone && `<a href="tel:${esc(s.phone.replace(/\s/g, ''))}">${esc(s.phone)}</a>`, s.email && `<a href="mailto:${esc(s.email)}">${esc(s.email)}</a>`].filter(Boolean).join('');
  const today = new Date(s.today.date + 'T00:00:00Z').getUTCDay();
  $('#hours').innerHTML = [1, 2, 3, 4, 5, 6, 0].map((d) => `<li class="${d === today ? 'today' : ''}"><span>${DAYS[d]}</span><span>${s.closedDays.includes(d) ? 'Closed' : `${ampm(s.open)} – ${ampm(s.close)}`}</span></li>`).join('');
  const open = !s.closedDays.includes(today) && s.today.min >= s.open && s.today.min < s.close;
  const o = $('#openNow'); o.className = 'open-now ' + (open ? 'yes' : 'no');
  o.textContent = open ? `Open now, until ${ampm(s.close)}` : 'Closed right now';
}

function services() {
  const cur = data.shop.currency;
  $('#svcGrid').innerHTML = data.services.map((x, i) => `
    <a class="svc tilt reveal" href="/app#book" data-svc="${x.id}">
      <div class="row"><span class="ico">${iconFor(x.name)}</span><span class="go-arrow" aria-hidden="true">→</span></div>
      <div class="stack"><h3>${esc(x.name)}</h3><p class="mute">${esc(x.blurb)}</p></div>
      <div class="row"><span class="price">${esc(money(x.price, cur))}</span><span class="meta grow"><span class="tag">${x.mins} min</span><span class="tag teal">+${x.points} pts</span></span></div>
    </a>`).join('');
  // Delays are set through the style API: inline style attributes are blocked by the CSP.
  $$('#svcGrid .svc').forEach((el, i) => el.style.setProperty('--d', i * 0.08 + 's'));
  for (const a of $$('#svcGrid [data-svc]')) a.addEventListener('click', () => sessionStorage.setItem('pick', JSON.stringify({ svc: Number(a.dataset.svc) })));
}

function barbers() {
  $('#barberGrid').innerHTML = data.barbers.map((b) => `
    <article class="barber tilt reveal" data-b="${b.id}">
      <div class="avatar"><span>${esc(b.name[0] || '?')}</span></div>
      <h3>${esc(b.name)}</h3>
      ${b.ratings ? `<p class="small">${stars(b.rating)} <b>${b.rating}</b> <span class="mute">from ${b.ratings} rating${b.ratings === 1 ? '' : 's'}</span></p>` : '<p class="small mute">No ratings yet</p>'}
      <p class="mute">${esc(b.bio)}</p>
      <div class="days-mini" aria-hidden="true"></div>
      <p class="next-free small"><span class="pulse"></span><span class="nf">Checking…</span></p>
      <a class="btn ghost sm" href="/app#book" data-pick="${b.id}">Book with ${esc(b.name)}</a>
    </article>`).join('');
  $$('#barberGrid .barber').forEach((el, i) => el.style.setProperty('--d', i * 0.1 + 's'));
  for (const a of $$('#barberGrid [data-pick]')) a.addEventListener('click', () => sessionStorage.setItem('pick', JSON.stringify({ barber: Number(a.dataset.pick) })));
}

const BOTTLE = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 2h4v4h-4zM8 6h8a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2zM6 12h12M6 17h12"/></svg>';
function products() {
  $('#products').hidden = !data.products.length;
  $('#prodGrid').innerHTML = data.products.map((p) => `
    <article class="prod reveal">${p.photo ? `<img class="pic" src="/api/public/products/${p.id}/photo?v=${p.photo}" alt="${esc(p.name)}" loading="lazy">` : `<div class="pic">${BOTTLE}</div>`}
      <div class="stack"><h3>${esc(p.name)}</h3><p class="mute">${esc(priceOr(p.price, data.shop.currency))}</p></div></article>`).join('');
}

// Reviews come from Google, unedited. They slide on their own until someone touches them.
async function reviews() {
  const { placeId } = data.shop;
  if (!placeId) return;
  $('#revAll').href = `https://search.google.com/local/reviews?placeid=${encodeURIComponent(placeId)}`;
  $('#revWrite').href = `https://search.google.com/local/writereview?placeid=${encodeURIComponent(placeId)}`;
  $('#reviews').hidden = false;
  const g = await api('GET', '/api/public/reviews').catch(() => null);
  if (!g?.reviews.length) return;
  const box = $('#revTrack');
  $('#revScore').innerHTML = `${stars(g.rating)} <b>${g.rating}</b> from ${g.count} reviews on Google`;
  box.innerHTML = g.reviews.map((r) => `<figure class="rev">${stars(r.stars)}<p>${esc(r.text)}</p>
    <figcaption class="small">${/^https:/.test(r.link) ? `<a href="${esc(r.link)}" target="_blank" rel="noopener">${esc(r.author)}</a>` : esc(r.author)} <span class="mute">${esc(r.when)}</span></figcaption></figure>`).join('');
  box.hidden = false;
  if (reduced) return;
  const timer = setInterval(() => {
    if (box.matches(':hover') || document.hidden) return;
    const end = box.scrollLeft + box.clientWidth >= box.scrollWidth - 4;
    box.scrollTo({ left: end ? 0 : box.scrollLeft + box.firstElementChild.offsetWidth + 18, behavior: 'smooth' });
  }, 4500);
  for (const ev of ['pointerdown', 'wheel', 'focusin']) box.addEventListener(ev, () => clearInterval(timer), { once: true, passive: true });
}

async function availability(flashId) {
  const s = data.shop;
  const out = await Promise.all(data.barbers.map(async (b) => {
    try {
      const { days } = await api('GET', `/api/public/days?barber=${b.id}&mins=${s.step}`);
      const first = days.find((d) => d.free > 0);
      let at = null;
      if (first) {
        const { slots } = await api('GET', `/api/public/slots?barber=${b.id}&date=${first.date}`);
        at = slots.find((x) => x.s === 'free');
      }
      return { b, days, first, at };
    } catch { return { b, days: [], first: null }; }
  }));
  let todayFree = 0;
  for (const { b, days, first, at } of out) {
    const card = $(`.barber[data-b="${b.id}"]`);
    if (!card) continue;
    const max = Math.max(1, ...days.map((d) => d.free));
    const bars = card.querySelector('.days-mini');
    if (bars.children.length !== Math.min(14, days.length)) bars.innerHTML = days.slice(0, 14).map((d) => `<i class="${d.closed ? 'closed' : ''}" title="${esc(niceDate(d.date))}"></i>`).join('');
    days.slice(0, 14).forEach((d, i) => bars.children[i].style.height = (d.closed ? 3 : 6 + (d.free / max) * 38) + 'px');
    const label = first && at ? `Next free: ${first.date === s.today.date ? 'Today' : first.date === addDays(s.today.date, 1) ? 'Tomorrow' : niceDate(first.date)}, ${hm(at.m)}` : 'Fully booked for now';
    const nf = card.querySelector('.nf');
    if (nf.textContent !== label) { nf.textContent = label; if (flashId === b.id) { const p = nf.parentElement; p.classList.remove('flash'); void p.offsetWidth; p.classList.add('flash'); } }
    todayFree += days.find((d) => d.date === s.today.date)?.free || 0;
  }
  $('#liveText').textContent = s.paused ? 'Online booking is paused right now' : todayFree ? `${todayFree} open slot${todayFree === 1 ? '' : 's'} left today` : 'Today is full. Tomorrow is open';
}

// ---------- offers: live deals and the gift card balance checker ----------
function offers() {
  const s = data.shop, cur = s.currency, DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const svc = (id) => data.services.find((x) => x.id === id)?.name;
  $('#dealGrid').innerHTML = (data.deals || []).map((p) => {
    const when = [p.days.length ? p.days.map((d) => DOW[d]).join(', ') : 'Every day',
      p.from != null || p.to != null ? `${ampm(p.from ?? s.open)} – ${ampm(p.to ?? s.close)}` : '', p.ends ? `until ${niceDate(p.ends)}` : ''].filter(Boolean).join(' · ');
    return `<a class="deal reveal tilt" href="/app#book"><span class="off">${p.kind === 'percent' ? `${p.value}%` : esc(money(p.value, cur))}<small>off</small></span>
      <span class="grow"><strong>${esc(p.name)}</strong><span class="mute">${esc(svc(p.serviceId) || 'Any service')}${p.firstVisit ? ', first visit' : ''}</span><span class="small">${esc(when)}</span></span><span class="go-arrow" aria-hidden="true">→</span></a>`;
  }).join('');
  $('#giftPhone').textContent = s.phone ? ` or call ${s.phone}` : '';
}
$('#fGiftCheck').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = e.target, err = f.querySelector('.err'), out = $('#giftOut'), btn = f.querySelector('button');
  err.textContent = ''; out.textContent = '';
  const code = f.elements.code.value.trim();
  if (!code) { err.textContent = 'Type the code from the card.'; return; }
  btn.disabled = true;
  try {
    const g = await api('GET', '/api/public/giftcard?code=' + encodeURIComponent(code));
    const cur = data?.shop.currency || 'Rs';
    out.innerHTML = g.valid ? `<b>${esc(money(g.balance, cur))}</b> left of ${esc(money(g.amount, cur))}${g.expires ? `, valid until ${esc(niceDate(g.expires))}` : ''}. <a href="/app#book">Book a chair</a>`
      : 'This card has expired or been cancelled. Please ask the shop.';
  } catch (x) { err.textContent = x.message; } finally { btn.disabled = false; }
});

// ---------- loyalty calculator ----------
function calculator() {
  const sel = $('#calcSvc'), range = $('#visits'), rewards = data.rewards;
  sel.innerHTML = data.services.map((x) => `<option value="${x.points}">${esc(x.name)} (+${x.points})</option>`).join('');
  const combo = data.services.find((x) => /beard/i.test(x.name) && /cut/i.test(x.name));
  if (combo) sel.value = combo.points;
  $('#tiers').innerHTML = rewards.map((r) => `<li data-cost="${r.cost}"><b>${r.cost}</b><span>${esc(r.name)}</span><span class="st tag">Locked</span></li>`).join('');
  let shown = 0, target = 0, prevGot = new Set();
  const update = () => {
    const v = Number(range.value);
    $('#visitsOut').textContent = v;
    range.style.setProperty('--fill', (v / Number(range.max)) * 100 + '%');
    target = v * Number(sel.value);
    const next = rewards.find((r) => r.cost > target);
    $('#combBox').innerHTML = comb(next ? target / next.cost : 1);
    $('#nextOut').textContent = next ? `${next.cost - target} points to ${next.name}` : rewards.length ? 'Every reward unlocked' : '';
    for (const li of $$('#tiers li')) {
      const got = target >= Number(li.dataset.cost);
      li.classList.toggle('got', got);
      li.querySelector('.st').textContent = got ? 'Unlocked' : `${Number(li.dataset.cost) - target} to go`;
      li.querySelector('.st').className = 'st tag' + (got ? ' ok' : '');
      if (got && !prevGot.has(li.dataset.cost)) { li.classList.remove('pop'); void li.offsetWidth; li.classList.add('pop'); }
    }
    prevGot = new Set($$('#tiers li.got').map((l) => l.dataset.cost));
  };
  range.addEventListener('input', update); sel.addEventListener('change', update);
  update();
  (function count() { shown += (target - shown) * (reduced ? 1 : 0.15); if (Math.abs(target - shown) < 0.5) shown = target; $('#pts').textContent = Math.round(shown); requestAnimationFrame(count); })();
}

// ---------- live updates ----------
function live() {
  if (!('EventSource' in window)) return setInterval(() => availability(), 60_000);
  const es = new EventSource('/api/events');
  let t;
  es.addEventListener('slots', (e) => { const d = JSON.parse(e.data); clearTimeout(t); t = setTimeout(() => availability(d.barberId), 250); });
  es.addEventListener('shop', () => load(false));
}

// With more than one shop, visitors pick which one they are looking at. The choice carries over to booking.
async function shopPicker() {
  const { shops } = await api('GET', '/api/public/shops').catch(() => ({ shops: [] }));
  if (shops.length < 2 || $('#shopPick')) return;
  $('.nav-in .brand').insertAdjacentHTML('afterend', `<label class="shop-pick"><span class="sr">Shop</span><select class="input" id="shopPick">${shops.map((s) => `<option value="${esc(s.slug)}" ${s.slug === data.shop.slug ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}</select></label>`);
  $('#shopPick').addEventListener('change', (e) => location.replace(`/?shop=${encodeURIComponent(e.target.value)}`));
}

async function signedIn() {
  try { const { user } = await api('GET', '/api/auth/me'); if (user) { const a = $('#signin'); a.textContent = 'My account'; a.href = '/app'; } } catch { /* signed out */ }
}

async function load(first = true) {
  try { data = await api('GET', '/api/public/shop'); } catch { $('#liveText').textContent = 'Could not reach the shop just now'; return; }
  track('shop_viewed');
  fillShop(); services(); barbers(); products(); offers();
  if (first && data.shopCount > 1) shopPicker();
  if (first) { calculator(); reviews(); }
  reveal(); tilt(); magnetic();
  availability();
  if (first) live();
}

if (!finePointer) $('.hint').textContent = 'Tap to scatter';
setupInstall();
if (standalone()) $('#installedNote').hidden = false;
title();
boot();
pole();
scrolling();
floatField($('.fx'), { count: innerWidth < 700 ? 14 : 30 });
signedIn();
load();
