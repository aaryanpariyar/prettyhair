// Shared helpers: API calls, escaping, toasts, dialogs and the interactive effects.
export const $ = (s, el = document) => el.querySelector(s);
export const $$ = (s, el = document) => [...el.querySelectorAll(s)];
export const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
export const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
export const finePointer = matchMedia('(hover: hover) and (pointer: fine)').matches;

let csrf = null;
export const setCsrf = (t) => { csrf = t; };

// Which shop this page is about. ?shop=<web address> in the link wins and is remembered on this device.
// It only picks what to show: the server decides what each person may see, and pins owners and barbers to their own shop.
let shopKey = 'shop', shopSel = null;
try {
  const p = new URLSearchParams(location.search).get('shop');
  if (p && /^[\w-]{1,40}$/.test(p)) localStorage.setItem('shop', p);
  shopSel = localStorage.getItem('shop');
} catch { /* storage blocked */ }
export function setShop(v, key = shopKey) {
  shopKey = key; shopSel = v ? String(v) : null;
  try { if (shopSel) localStorage.setItem(key, shopSel); else localStorage.removeItem(key); } catch { /* storage blocked */ }
}
export const currentShop = () => shopSel;

export async function api(method, url, body) {
  const opt = { method, headers: { Accept: 'application/json' }, credentials: 'same-origin' };
  if (body !== undefined) { opt.headers['Content-Type'] = 'application/json'; opt.body = JSON.stringify(body); }
  if (method !== 'GET' && csrf) opt.headers['X-CSRF-Token'] = csrf;
  if (shopSel) opt.headers['X-Shop'] = shopSel;
  let r;
  try { r = await fetch(url, opt); } catch { throw Object.assign(new Error('You seem to be offline. Check your connection.'), { status: 0 }); }
  let data = {};
  try { data = await r.json(); } catch { /* empty body */ }
  if (!r.ok) throw Object.assign(new Error(data.error || 'Something went wrong.'), { status: r.status });
  return data;
}

export function randomPassword() {
  const a = new Uint8Array(12); crypto.getRandomValues(a);
  return btoa(String.fromCharCode(...a)).replace(/[+/=]/g, '') + '9k';
}
// A new login, shown once, with a WhatsApp message ready to send. A bare Nepali mobile number gets its country code.
export function shareLogin({ name, login, password, phone, url }) {
  const d = String(phone || '').replace(/\D/g, ''), to = d.length === 10 ? '977' + d : d;
  const text = `Hello ${name}, here is your salon login.\nSign in: ${url}\nUsername: ${login}\nPassword: ${password}\nYou will choose your own password the first time you sign in.`;
  openDialog(`<div class="in stack"><h2>Login ready</h2><p class="mute">This password is shown only now.</p>
    <dl class="kv"><dt>Sign in at</dt><dd>${esc(url)}</dd><dt>Username</dt><dd>${esc(login)}</dd><dt>Password</dt><dd>${esc(password)}</dd></dl>
    <div class="row"><a class="btn go" target="_blank" rel="noopener noreferrer" href="https://wa.me/${to}?text=${encodeURIComponent(text)}">Send on WhatsApp</a>
    <button type="button" class="btn ghost" data-close>Done</button></div></div>`);
}

// ---------- formatting ----------
const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
export const dowName = (d) => DOW[new Date(d + 'T00:00:00Z').getUTCDay()];
export const niceDate = (d, opt = {}) => new Date(d + 'T00:00:00Z').toLocaleDateString('en-GB', { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short', ...opt });
export const hm = (m) => String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0');
export const ampm = (m) => { const h = Math.floor(m / 60), mm = m % 60; return `${((h + 11) % 12) + 1}${mm ? ':' + String(mm).padStart(2, '0') : ''} ${h < 12 ? 'am' : 'pm'}`; };
// Shop money is integer paisa too: Rs 500 is 50000.
export const money = (n, cur = 'Rs') => `${cur} ${(Number(n || 0) / 100).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
export const addDays = (s, n) => { const d = new Date(s + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
export const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
// Platform money is integer paisa (NPR x 100). Typed rupees like "1,699.50" become 169950 without floating point.
export const npr = (p) => 'Rs ' + (Number(p || 0) / 100).toLocaleString('en-IN', { minimumFractionDigits: p % 100 ? 2 : 0, maximumFractionDigits: 2 });
export function toPaisa(v) {
  const m = /^\s*(\d{1,9})(?:\.(\d{1,2}))?\s*$/.exec(String(v ?? '').replace(/,/g, ''));
  return m ? Number(m[1]) * 100 + Number((m[2] || '').padEnd(2, '0')) : NaN;
}
export const rupees = (p) => (p == null ? '' : String(p / 100));
// A CSV file from rows already on the page. Cells that start like a formula are quoted so spreadsheets do not run them.
export function downloadCsv(name, head, rows) {
  const cell = (v) => { let t = v == null ? '' : String(v); if (/^[=+\-@\t\r]/.test(t) && typeof v === 'string') t = "'" + t; return /[",\r\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t; };
  const blob = new Blob(['\ufeff' + [head, ...rows].map((r) => r.map(cell).join(',')).join('\r\n') + '\r\n'], { type: 'text/csv;charset=utf-8' });
  const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(blob), download: name });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
export const when = (iso) => { try { return new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }); } catch { return iso; } };
// "★★★★☆"; the words are for screen readers.
export const stars = (n) => `<span class="stars" role="img" aria-label="${n} out of 5 stars">${'★'.repeat(Math.round(n))}${'☆'.repeat(5 - Math.round(n))}</span>`;
export const priceOr = (p, cur) => (p ? money(p, cur) : 'Ask at the counter');
export const initials = (n) => String(n || '?').split(/\s+/).map((x) => x[0]).join('').slice(0, 2).toUpperCase();

// ---------- toast ----------
export function toast(msg, bad = false) {
  let box = $('#toasts');
  if (!box) { box = document.createElement('div'); box.id = 'toasts'; box.setAttribute('role', 'status'); box.setAttribute('aria-live', 'polite'); document.body.append(box); }
  const t = document.createElement('div');
  t.className = 'toast' + (bad ? ' bad' : '');
  t.textContent = msg;
  box.append(t);
  setTimeout(() => { t.classList.add('out'); setTimeout(() => t.remove(), 320); }, 4200);
}
export const fail = (e) => toast(e?.message || 'Something went wrong.', true);

// ---------- dialog ----------
let dlg;
export function openDialog(html, { locked = false } = {}) {
  if (!dlg) {
    dlg = document.createElement('dialog');
    dlg.className = 'dlg';
    document.body.append(dlg);
    dlg.addEventListener('click', (e) => { if (!dlg.dataset.locked && (e.target === dlg || e.target.closest('[data-close]'))) dlg.close(); });
    dlg.addEventListener('cancel', (e) => { if (dlg.dataset.locked) e.preventDefault(); });
  }
  if (locked) dlg.dataset.locked = '1'; else delete dlg.dataset.locked;
  dlg.innerHTML = html;
  if (!dlg.open) dlg.showModal();
  dlg.querySelector('input:not([type=hidden]),select,textarea,button.go')?.focus();
  return dlg;
}
export const closeDialog = () => { if (dlg?.open) { delete dlg.dataset.locked; dlg.close(); } };
export function confirmBox(title, text, yes = 'Yes', danger = false) {
  return new Promise((res) => {
    const d = openDialog(`<div class="in"><h2>${esc(title)}</h2>${text ? `<p class="mute">${esc(text)}</p>` : ''}
      <div class="row"><button class="btn ${danger ? 'danger' : 'go'}" data-yes>${esc(yes)}</button><button class="btn ghost" data-close>Go back</button></div></div>`);
    const done = (v) => { d.removeEventListener('close', onClose); res(v); };
    const onClose = () => done(false);
    d.addEventListener('close', onClose);
    d.querySelector('[data-yes]').addEventListener('click', () => { d.removeEventListener('close', onClose); d.close(); res(true); }, { once: true });
  });
}

// Submit handler for forms: disables the button and shows errors inline.
export function formData(form) {
  const o = {};
  for (const el of form.elements) {
    if (!el.name || el.disabled) continue;
    if (el.type === 'checkbox') { if (el.dataset.multi) { (o[el.name] ??= []); if (el.checked) o[el.name].push(Number(el.value)); } else o[el.name] = el.checked; }
    else if (el.type === 'number') o[el.name] = el.value === '' ? '' : Number(el.value);
    else o[el.name] = el.value;
  }
  return o;
}
export async function busy(btn, fn) {
  if (btn) { btn.disabled = true; btn.dataset.label ??= btn.textContent; btn.textContent = 'Working…'; }
  try { return await fn(); } finally { if (btn) { btn.disabled = false; btn.textContent = btn.dataset.label; } }
}

// ---------- effects ----------
export function ripple(e) {
  const b = e.target.closest('.btn');
  if (!b || reduced) return;
  const r = b.getBoundingClientRect(), s = document.createElement('span'), size = Math.max(r.width, r.height);
  s.className = 'ripple';
  s.style.width = s.style.height = size + 'px';
  s.style.left = (e.clientX - r.left - size / 2) + 'px';
  s.style.top = (e.clientY - r.top - size / 2) + 'px';
  b.append(s);
  setTimeout(() => s.remove(), 650);
}

// Buttons drift toward the pointer.
export function magnetic(root = document) {
  if (!finePointer || reduced) return;
  for (const el of $$('[data-magnetic]', root)) {
    if (el.dataset.mag) continue; el.dataset.mag = 1;
    el.addEventListener('pointermove', (e) => {
      const r = el.getBoundingClientRect();
      el.style.transform = `translate(${(e.clientX - r.left - r.width / 2) * 0.25}px, ${(e.clientY - r.top - r.height / 2) * 0.35}px)`;
    });
    el.addEventListener('pointerleave', () => { el.style.transform = ''; });
  }
}

// Cards lean toward the pointer, with a moving glare.
export function tilt(root = document, max = 10) {
  if (!finePointer || reduced) return;
  for (const el of $$('.tilt', root)) {
    if (el.dataset.tlt) continue; el.dataset.tlt = 1;
    if (!el.querySelector('.glare')) el.insertAdjacentHTML('beforeend', '<span class="glare"></span>');
    el.addEventListener('pointermove', (e) => {
      const r = el.getBoundingClientRect(), x = (e.clientX - r.left) / r.width, y = (e.clientY - r.top) / r.height;
      el.style.transition = 'transform .08s linear';
      el.style.transform = `perspective(900px) rotateX(${(0.5 - y) * max}deg) rotateY(${(x - 0.5) * max}deg) translateZ(6px)`;
      el.style.setProperty('--gx', x * 100 + '%'); el.style.setProperty('--gy', y * 100 + '%');
    });
    el.addEventListener('pointerleave', () => { el.style.transition = ''; el.style.transform = ''; });
  }
}

export function reveal(root = document) {
  const els = $$('.reveal:not(.in)', root);
  if (reduced || !('IntersectionObserver' in window)) { els.forEach((e) => e.classList.add('in')); return; }
  const io = new IntersectionObserver((list) => {
    for (const x of list) if (x.isIntersecting) { x.target.classList.add('in'); io.unobserve(x.target); }
  }, { threshold: 0.12, rootMargin: '0px 0px -40px 0px' });
  els.forEach((e) => io.observe(e));
}

// A ring that trails the pointer and swells over anything clickable.
export function cursor() {
  if (!finePointer || reduced || $('.cursor')) return;
  const ring = document.createElement('div'), dot = document.createElement('div');
  ring.className = 'cursor'; dot.className = 'cursor-dot';
  ring.setAttribute('aria-hidden', 'true'); dot.setAttribute('aria-hidden', 'true');
  document.body.append(ring, dot);
  let x = innerWidth / 2, y = innerHeight / 2, rx = x, ry = y;
  addEventListener('pointermove', (e) => {
    x = e.clientX; y = e.clientY;
    dot.style.transform = `translate(${x}px, ${y}px)`;
    ring.classList.toggle('hot', !!e.target.closest?.('a, button, .tilt, [data-hot], input, select, label'));
  }, { passive: true });
  (function loop() { rx += (x - rx) * 0.18; ry += (y - ry) * 0.18; ring.style.transform = `translate(${rx}px, ${ry}px)`; requestAnimationFrame(loop); })();
}

// Hair clippings and stripes burst from a point. Used when a booking lands.
export function burst(x, y, n = 70) {
  if (reduced) return;
  const c = document.createElement('canvas');
  c.width = innerWidth * devicePixelRatio; c.height = innerHeight * devicePixelRatio;
  Object.assign(c.style, { position: 'fixed', inset: '0', width: '100vw', height: '100vh', pointerEvents: 'none', zIndex: 150 });
  document.body.append(c);
  const g = c.getContext('2d'); g.scale(devicePixelRatio, devicePixelRatio);
  const cols = ['#ff653f', '#ffffff', '#3730aa', '#ffc85c', '#ffe9bd', '#ffc85c'];
  const ps = Array.from({ length: n }, () => {
    const a = Math.random() * Math.PI * 2, v = 4 + Math.random() * 9;
    return { x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v - 6, r: Math.random() * 6, vr: (Math.random() - 0.5) * 0.4, w: 2 + Math.random() * 3, h: 8 + Math.random() * 14, c: cols[(Math.random() * cols.length) | 0], life: 1 };
  });
  let t = 0;
  (function step() {
    g.clearRect(0, 0, innerWidth, innerHeight);
    for (const p of ps) {
      p.vy += 0.32; p.vx *= 0.985; p.x += p.vx; p.y += p.vy; p.r += p.vr; p.life -= 0.009;
      g.save(); g.globalAlpha = Math.max(0, p.life); g.translate(p.x, p.y); g.rotate(p.r); g.fillStyle = p.c; g.fillRect(-p.w / 2, -p.h / 2, p.w, p.h); g.restore();
    }
    if (++t < 130) requestAnimationFrame(step); else c.remove();
  })();
}

export function boot() {
  document.addEventListener('pointerdown', ripple);
  cursor(); magnetic(); tilt(); reveal();
}

// Comb drawing from the original loyalty card: teeth fill as points grow.
export function comb(p) {
  const n = 26, on = Math.round(n * Math.min(1, Math.max(0, p)));
  let t = '';
  for (let i = 0; i < n; i++) t += `<rect class="tooth${i < on ? ' on' : ''}" x="${14 + i * 14.6}" y="20" width="${i < 13 ? 8 : 6.5}" height="58" rx="3.5"/>`;
  return `<svg class="comb" viewBox="0 0 400 82" aria-hidden="true">${t}<path d="M8 26V16Q8 4 24 3Q200 -2 376 3Q392 4 392 16V26Z" fill="#ffe9bd"/><circle cx="376" cy="14" r="4" fill="#16115e"/></svg>`;
}
