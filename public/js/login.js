import { $, $$, api, boot, formData } from './ui.js';
import { floatField } from './fx.js';
import { setupLang, isNepali } from './lang.js';
import { setupInstall } from './install.js';
import './track.js'; // keeps where the visit came from (QR code, campaign) through sign-in

const params = new URLSearchParams(location.search);
// Only same-site paths are allowed as a redirect target.
const next = (() => { const n = params.get('next') || ''; return /^\/(?!\/)[\w\-/#?=&.]*$/.test(n) && !n.startsWith('/admin') ? n : '/app'; })();

function show(up) {
  $('#fIn').hidden = up; $('#fUp').hidden = !up; $('#fPhone').hidden = true;
  $('#tabIn').setAttribute('aria-selected', !up); $('#tabUp').setAttribute('aria-selected', up);
  $('.seg').classList.toggle('right', up);
  history.replaceState(null, '', (up ? '/register' : '/login') + location.search);
  (up ? $('#fUp') : $('#fIn')).querySelector('input').focus();
}
$('#tabIn').addEventListener('click', () => show(false));
$('#tabUp').addEventListener('click', () => show(true));

for (const b of $$('.pw-eye')) b.addEventListener('click', () => {
  const i = b.previousElementSibling, vis = i.type === 'password';
  i.type = vis ? 'text' : 'password'; b.textContent = vis ? 'Hide' : 'Show'; b.setAttribute('aria-label', vis ? 'Hide password' : 'Show password');
});

const pw = $('#fUp [name=password]');
pw.addEventListener('input', () => {
  const v = pw.value; let s = 0;
  if (v.length >= 10) s++; if (v.length >= 14) s++; if (/[a-z]/.test(v) && /[A-Z]/.test(v)) s++; if (/\d/.test(v)) s++; if (/[^a-zA-Z0-9]/.test(v)) s++;
  const m = $('.meter i'); m.style.width = (s / 5) * 100 + '%'; m.dataset.s = s;
});

async function submit(form, url, check) {
  const err = form.querySelector('.err'), btn = form.querySelector('button.go');
  err.textContent = '';
  const data = formData(form);
  const msg = check?.(data);
  if (msg) { err.textContent = msg; form.classList.remove('shake'); void form.offsetWidth; form.classList.add('shake'); return; }
  btn.disabled = true; btn.textContent = 'One moment…';
  try {
    await api('POST', url, data);
    btn.textContent = 'Done ✓';
    document.body.classList.add('leaving');
    setTimeout(() => location.assign(next), 350);
  } catch (e) {
    err.textContent = e.message;
    form.classList.remove('shake'); void form.offsetWidth; form.classList.add('shake');
    btn.disabled = false; btn.textContent = form.id === 'fIn' ? 'Sign in' : 'Create account';
  }
}
// Phone sign-in: number, then the texted code (and a name the first time).
const fp = $('#fPhone');
const phoneMode = (on) => { fp.hidden = !on; $('#fIn').hidden = on; (on ? fp : $('#fIn')).querySelector('input').focus(); };
$('#toPhone').addEventListener('click', () => phoneMode(true));
$('#toEmail').addEventListener('click', () => phoneMode(false));
fp.addEventListener('submit', async (e) => {
  e.preventDefault();
  const err = fp.querySelector('.err'), btn = fp.querySelector('button.go'), d = formData(fp);
  err.textContent = '';
  btn.disabled = true;
  try {
    if ($('#codeRow').hidden) {
      await api('POST', '/api/auth/otp', { phone: d.phone, lang: isNepali() ? 'ne' : 'en' });
      $('#codeRow').hidden = false; fp.elements.code.focus(); btn.textContent = 'Sign in';
      return;
    }
    const r = await api('POST', '/api/auth/otp/verify', { phone: d.phone, code: d.code, ...(d.name ? { name: d.name } : {}), ...(ref ? { ref } : {}) });
    if (r.needName) { $('#nameRow').hidden = false; fp.elements.name.focus(); btn.textContent = 'Create my account'; return; }
    btn.textContent = 'Done ✓';
    document.body.classList.add('leaving');
    setTimeout(() => location.assign(next), 350);
  } catch (x) {
    err.textContent = x.message;
    fp.classList.remove('shake'); void fp.offsetWidth; fp.classList.add('shake');
  } finally { btn.disabled = false; }
});

$('#fIn').addEventListener('submit', (e) => { e.preventDefault(); submit(e.target, '/api/auth/login', (d) => (!d.email || !d.password ? 'Enter your username or email, and your password.' : '')); });
$('#fUp').addEventListener('submit', (e) => {
  e.preventDefault();
  submit(e.target, '/api/auth/register', (d) => {
    if (!d.name || !d.email || !d.phone || !d.password) return 'Fill in every field.';
    if (d.password.length < 10 || !/[a-zA-Z]/.test(d.password) || !/\d/.test(d.password)) return 'Password needs 10+ characters with letters and numbers.';
    if (!d.agree) return 'Please accept the privacy notice.';
    delete d.agree;
  });
});

(async () => {
  try { const { user } = await api('GET', '/api/auth/me'); if (user) return location.replace(next); } catch { /* not signed in */ }
})();
// Invite links look like /register?ref=CODE. The code is checked by the server; a wrong one is ignored.
const ref = (params.get('ref') || '').replace(/[^A-Za-z0-9]/g, '').slice(0, 12);
if (ref) {
  $('#refIn').value = ref;
  const n = $('#refNote'); n.hidden = false;
  n.textContent = '🎁 A friend invited you. You both get bonus points after your first cut.';
}
if (location.pathname === '/register' || ref) show(true);
if (params.get('phone') === '1') phoneMode(true);
setupInstall();
setupLang();
boot();
floatField($('#art .fx'), { count: 18, alpha: 0.5 });
