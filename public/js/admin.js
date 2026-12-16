import { $, $$, esc, api, setCsrf, toast, fail, openDialog, closeDialog, confirmBox, formData, busy, boot, niceDate, addDays, money, when, plural } from './ui.js';
import { floatField } from './fx.js';
import { shopForm, readShopForm } from './shopform.js';

const ROLES = ['admin', 'owner', 'barber', 'customer'];
let me = null, view = 'overview';
const V = () => $('#view');
const paint = (html) => { V().innerHTML = `<div class="view">${html}</div>`; };

// ---------- sign in ----------
function showLock() {
  $('#panel').hidden = true; $('#lock').hidden = false;
  floatField($('#lock .fx'), { count: 14, alpha: 0.35 });
  $('#fLogin input').focus();
}
$('#fLogin').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = e.target, err = f.querySelector('.err');
  err.textContent = '';
  await busy(f.querySelector('button'), async () => {
    try { await api('POST', '/api/admin/login', formData(f)); location.reload(); }
    catch (x) { err.textContent = x.message; f.classList.remove('shake'); void f.offsetWidth; f.classList.add('shake'); }
  });
});

// ---------- panel ----------
const VIEWS = {};
function go(v) {
  if (!VIEWS[v]) v = 'overview';
  view = v;
  history.replaceState(null, '', '#' + v);
  for (const b of $$('#side [data-v]')) b.dataset.v === v ? b.setAttribute('aria-current', 'page') : b.removeAttribute('aria-current');
  V().innerHTML = '<div class="stack"><div class="skeleton"></div><div class="skeleton"></div></div>';
  VIEWS[v]().catch(handle);
}
function handle(e) { if (e.status === 401) { toast('Your admin session ended. Sign in again.', true); setTimeout(() => location.reload(), 900); } else fail(e); }
$('#side').addEventListener('click', (e) => { const b = e.target.closest('[data-v]'); if (b) go(b.dataset.v); });

VIEWS.overview = async () => {
  const s = await api('GET', '/api/admin/stats');
  const max = Math.max(1, ...s.days.map((d) => d.n));
  const today = s.today.date;
  paint(`<div class="h-row"><div><p class="eyebrow">${esc(s.shop.name)}</p><h1>Overview</h1></div></div>
    ${s.shop.paused ? '<p class="tag bad">Online booking is paused.</p>' : ''}
    <div class="figs">
      <div class="fig"><b>${s.byRole.customer || 0}</b><span>customers</span></div>
      <div class="fig"><b>${s.byRole.barber || 0}</b><span>barber logins</span></div>
      <div class="fig"><b>${(s.byRole.owner || 0) + (s.byRole.admin || 0)}</b><span>owners and admins</span></div>
      <div class="fig"><b>${s.byStatus.booked || 0}</b><span>open bookings</span></div>
      <div class="fig"><b>${s.byStatus.completed || 0}</b><span>completed visits</span></div>
      <div class="fig"><b class="num">${esc(money(s.revenue, s.shop.currency))}</b><span>revenue, all time</span></div>
    </div>
    <div class="grid2">
      <div class="card chart"><h2>Bookings per day</h2><p class="small mute">Last two weeks and the week ahead, cancellations left out. Hover a bar for its count.</p>
        <div class="bars" role="img" aria-label="${esc(s.days.map((d) => `${d.date}: ${d.n}`).join(', '))}">${s.days.map((d) => `<div class="b ${d.date > today ? 'future' : ''} ${d.date === today ? 'today' : ''}" title="${esc(niceDate(d.date))}: ${plural(d.n, 'booking')}"><em>${d.n}</em><i data-h="${(d.n / max) * 100}"></i><span>${Number(d.date.slice(8))}</span></div>`).join('')}</div>
        <p class="legend"><span><i class="s"></i>Today</span><span><i></i>Past days</span><span><i class="b"></i>Booked ahead</span></p></div>
      <div class="card stack"><h2>Security</h2>
        <div class="item"><span class="grow">Signed-in sessions</span><b>${s.sessions}</b></div>
        <div class="item"><span class="grow">Failed sign-ins, last 24 hours</span><b class="${s.failed24h > 20 ? 'tag bad' : ''}">${s.failed24h}</b></div>
        <div class="item"><span class="grow">Accounts locked right now</span><b>${s.locked}</b></div>
        <div class="item"><span class="grow">Cancelled / no-shows</span><b>${s.byStatus.cancelled || 0} / ${s.byStatus.noshow || 0}</b></div>
        <button class="btn ghost" data-go="audit">Open the audit log</button></div>
    </div>`);
  requestAnimationFrame(() => $$('.bars i').forEach((i) => { i.style.height = Math.max(2, Number(i.dataset.h) * 1.3) + 'px'; }));
};

// ---------- users ----------
let uq = '', urole = '', users = [];
VIEWS.users = async () => {
  paint(`<div class="h-row"><h1>Users</h1><button class="btn go" data-act="newUser">Add user</button></div>
    <div class="filters"><input class="input" id="uq" type="search" placeholder="Search name, email or phone" value="${esc(uq)}">
      <select class="input" id="urole"><option value="">All roles</option>${ROLES.map((r) => `<option ${r === urole ? 'selected' : ''}>${r}</option>`).join('')}</select></div>
    <div class="tbl-wrap"><table class="tbl"><thead><tr><th>Name</th><th>Role</th><th>Contact</th><th>Status</th><th>Last sign-in</th><th></th></tr></thead><tbody id="ubody"></tbody></table></div>`);
  let t;
  $('#uq').addEventListener('input', (e) => { uq = e.target.value; clearTimeout(t); t = setTimeout(() => listUsers().catch(handle), 220); });
  $('#urole').addEventListener('change', (e) => { urole = e.target.value; listUsers().catch(handle); });
  await listUsers();
};
async function listUsers() {
  ({ users } = await api('GET', `/api/admin/users?q=${encodeURIComponent(uq)}&role=${urole}`));
  const b = $('#ubody'); if (!b) return;
  b.innerHTML = users.map((u) => `<tr>
    <td><strong>${esc(u.name)}</strong>${u.id === me.id ? ' <span class="tag teal">you</span>' : ''}</td>
    <td><span class="role ${u.role}">${u.role}</span></td>
    <td class="small">${esc(u.email)}<br><span class="mute">${esc(u.phone)}</span></td>
    <td>${!u.active ? '<span class="tag bad">Disabled</span>' : u.locked ? '<span class="tag warn">Locked</span>' : '<span class="tag ok">Active</span>'}${u.mustChange ? ' <span class="tag">Temp password</span>' : ''}</td>
    <td class="small mute">${u.last_login_at ? esc(when(u.last_login_at)) : 'Never'}${u.sessions ? `<br>${plural(u.sessions, 'session')}` : ''}</td>
    <td><div class="acts"><button class="btn ghost sm" data-act="editUser" data-id="${u.id}">Edit</button><button class="btn ghost sm" data-act="pwUser" data-id="${u.id}">Password</button></div></td></tr>`).join('')
    || '<tr><td colspan="6" class="mute center">No users match.</td></tr>';
}

async function userDialog(u) {
  const isNew = !u;
  u ??= { role: 'customer', active: 1, name: '', email: '', phone: '' };
  const { barbers } = await api('GET', '/api/admin/barbers');
  const free = barbers.filter((b) => !b.removed && (!b.userId || b.userId === u.id));
  openDialog(`<form class="stack" id="fUser"><h2>${isNew ? 'Add user' : 'Edit user'}</h2>
    <label class="field">Name<input name="name" required maxlength="60" value="${esc(u.name)}"></label>
    <div class="two"><label class="field">Email<input name="email" type="email" required maxlength="254" value="${esc(u.email)}"></label>
      <label class="field">Phone<input name="phone" type="tel" maxlength="20" value="${esc(u.phone)}"></label></div>
    <label class="field">Role<select name="role">${ROLES.map((r) => `<option ${r === u.role ? 'selected' : ''}>${r}</option>`).join('')}</select></label>
    <label class="field" id="barberPick">Barber profile<select name="barberId"><option value="">Create a new barber profile</option>${free.map((b) => `<option value="${b.id}" ${b.id === u.barberId ? 'selected' : ''}>${esc(b.name)}</option>`).join('')}</select></label>
    ${isNew ? `<label class="field">Temporary password <span class="hint">10+ characters, letters and numbers. They must change it on first sign-in.</span><input name="password" type="text" required minlength="10" autocomplete="off"></label>`
      : `<label class="check"><input type="checkbox" name="active" ${u.active ? 'checked' : ''}> Account active</label>${u.locked ? '<label class="check"><input type="checkbox" name="unlock" checked> Unlock (clear failed sign-ins)</label>' : ''}`}
    <p class="err" role="alert"></p>
    <div class="row"><button class="btn go">Save</button><button type="button" class="btn ghost" data-close>Cancel</button>
    ${isNew ? '' : `<span class="grow"></span><button type="button" class="btn ghost sm" id="uSignout">Sign out everywhere</button>${u.id !== me.id ? '<button type="button" class="btn danger sm" id="uDel">Delete</button>' : ''}`}</div></form>`);
  const f = $('#fUser'), role = f.elements.role;
  const sync = () => { $('#barberPick').hidden = role.value !== 'barber'; };
  role.addEventListener('change', sync); sync();
  f.addEventListener('submit', (e) => {
    e.preventDefault();
    const d = formData(f);
    if (d.role !== 'barber' || !d.barberId) delete d.barberId; else d.barberId = Number(d.barberId);
    busy(f.querySelector('button.go'), async () => {
      if (isNew) await api('POST', '/api/admin/users', d); else await api('PATCH', `/api/admin/users/${u.id}`, d);
      closeDialog(); toast('Saved.'); await listUsers();
    }).catch((x) => { f.querySelector('.err').textContent = x.message; });
  });
  $('#uSignout')?.addEventListener('click', async () => { try { const r = await api('POST', `/api/admin/users/${u.id}/signout`); toast(`Ended ${plural(r.ended, 'session')}.`); } catch (x) { handle(x); } });
  $('#uDel')?.addEventListener('click', async () => {
    if (!(await confirmBox(`Delete ${u.name}?`, 'Their personal details are erased, upcoming bookings cancelled and they can no longer sign in. Booking history stays, anonymised.', 'Delete', true))) return;
    try { await api('POST', `/api/admin/users/${u.id}/delete`); toast('User deleted.'); await listUsers(); } catch (x) { handle(x); }
  });
}

function pwDialog(u) {
  openDialog(`<form class="stack" id="fPw"><h2>Reset password</h2><p class="mute">For ${esc(u.name)} (${esc(u.email)}). They are signed out everywhere${u.id === me.id ? '' : ' and must choose a new password on next sign-in'}.</p>
    <label class="field">New password<input name="password" type="text" required minlength="10" autocomplete="off"></label>
    <button type="button" class="btn ghost sm" id="gen">Generate a strong one</button>
    <p class="err" role="alert"></p><div class="row"><button class="btn go">Reset</button><button type="button" class="btn ghost" data-close>Cancel</button></div></form>`);
  const f = $('#fPw');
  $('#gen').addEventListener('click', () => {
    const a = new Uint8Array(12); crypto.getRandomValues(a);
    f.elements.password.value = btoa(String.fromCharCode(...a)).replace(/[+/=]/g, '') + '9k';
  });
  f.addEventListener('submit', (e) => {
    e.preventDefault();
    busy(f.querySelector('button.go'), async () => { await api('POST', `/api/admin/users/${u.id}/password`, formData(f)); closeDialog(); toast('Password reset. Share it with them privately.'); await listUsers(); })
      .catch((x) => { f.querySelector('.err').textContent = x.message; });
  });
}

// ---------- barbers ----------
let barberList = [];
VIEWS.barbers = async () => {
  ({ barbers: barberList } = await api('GET', '/api/admin/barbers'));
  const live = barberList.filter((b) => !b.removed), gone = barberList.filter((b) => b.removed);
  const status = (b) => b.removed ? '<span class="tag">Removed</span>' : b.active ? '<span class="tag ok">Taking bookings</span>' : '<span class="tag warn">On leave</span>';
  const login = (b) => b.login ? `${esc(b.login)}${b.loginActive ? '' : ' <span class="tag bad">disabled</span>'}` : '<span class="dim">No login</span>';
  const row = (b) => `<tr><td><strong>${esc(b.name)}</strong><br><span class="small mute">${esc(b.bio || '')}</span></td><td class="small">${login(b)}</td><td>${status(b)}</td>
    <td class="num">${b.upcoming}</td><td class="num">${b.done}</td>
    <td><div class="acts">${b.removed ? `<button class="btn ghost sm" data-act="restoreBarber" data-id="${b.id}">Restore</button>`
      : `<button class="btn ghost sm" data-act="editBarber" data-id="${b.id}">Edit</button><button class="btn danger sm" data-act="removeBarber" data-id="${b.id}">Remove</button>`}</div></td></tr>`;
  paint(`<div class="h-row"><h1>Barbers</h1><button class="btn go" data-act="newBarber">Add barber</button></div>
    <p class="mute">Barbers marked “On leave” stay on the team but can't be booked. Removing takes them off the site for good; their past visits stay in the records.</p>
    <div class="tbl-wrap"><table class="tbl"><thead><tr><th>Barber</th><th>Login</th><th>Status</th><th>Upcoming</th><th>Done</th><th></th></tr></thead>
    <tbody>${live.map(row).join('') || '<tr><td colspan="6" class="mute center">No barbers yet.</td></tr>'}</tbody></table></div>
    ${gone.length ? `<h2 class="section">Removed</h2><div class="tbl-wrap"><table class="tbl"><tbody>${gone.map(row).join('')}</tbody></table></div>` : ''}`);
};

function barberDialog(b) {
  const isNew = !b;
  b ??= { name: '', bio: '', active: 1, sort: '' };
  openDialog(`<form class="stack" id="fBarber"><h2>${isNew ? 'Add barber' : `Edit ${esc(b.name)}`}</h2>
    <label class="field">Name<input name="name" required maxlength="40" value="${esc(b.name)}"></label>
    <label class="field">Short bio <span class="hint">shown on the website</span><input name="bio" maxlength="160" value="${esc(b.bio)}"></label>
    ${isNew ? '' : `<label class="field">Order on the website <span class="hint">lower comes first</span><input name="sort" type="number" min="0" max="999" value="${b.sort}"></label>`}
    <label class="check"><input type="checkbox" name="active" ${b.active ? 'checked' : ''}> Taking bookings</label>
    ${b.login ? `<p class="small mute">Signs in as ${esc(b.login)}. Reset their password under Users.</p>`
      : `<fieldset class="stack card"><legend class="small mute">Optional: a login so they see their own day and get booking alerts</legend>
        <label class="field">Login email<input name="email" type="email" maxlength="254" autocomplete="off"></label>
        <label class="field">Temporary password <span class="hint">10+ characters, letters and numbers. They change it on first sign-in.</span><input name="password" type="text" minlength="10" maxlength="200" autocomplete="off"></label></fieldset>`}
    <p class="err" role="alert"></p>
    <div class="row"><button class="btn go">Save</button><button type="button" class="btn ghost" data-close>Cancel</button></div></form>`);
  const f = $('#fBarber');
  f.addEventListener('submit', (e) => {
    e.preventDefault();
    const d = formData(f);
    if (!d.email) { delete d.email; delete d.password; }
    busy(f.querySelector('button.go'), async () => {
      const r = isNew ? await api('POST', '/api/admin/barbers', d) : await api('PATCH', `/api/admin/barbers/${b.id}`, d);
      closeDialog();
      toast(!isNew && !d.active && r.upcoming ? `Saved. ${plural(r.upcoming, 'upcoming booking')} with ${d.name} still stand.` : 'Saved.');
      await VIEWS.barbers();
    }).catch((x) => { f.querySelector('.err').textContent = x.message; });
  });
}

function removeBarberDialog(b) {
  openDialog(`<form class="stack" id="fRemove"><h2>Remove ${esc(b.name)}?</h2>
    <p class="mute">${esc(b.name)} disappears from the website and the booking screen. ${b.done ? 'Their past visits stay in the records.' : 'They have no past visits, so they are deleted completely.'}</p>
    ${b.upcoming ? `<label class="check"><input type="checkbox" name="cancelUpcoming" required> Cancel their ${plural(b.upcoming, 'upcoming booking')} and let the customers know</label>` : ''}
    ${b.login ? `<label class="check"><input type="checkbox" name="disableLogin" checked> Disable their login (${esc(b.login)})</label>` : ''}
    <p class="err" role="alert"></p>
    <div class="row"><button class="btn danger">Remove</button><button type="button" class="btn ghost" data-close>Keep</button></div></form>`);
  const f = $('#fRemove');
  f.addEventListener('submit', (e) => {
    e.preventDefault();
    const d = formData(f);
    if (b.upcoming && !d.cancelUpcoming) { f.querySelector('.err').textContent = 'Tick the box to cancel their upcoming bookings, or move them to another barber first.'; return; }
    busy(f.querySelector('button.danger'), async () => {
      const r = await api('POST', `/api/admin/barbers/${b.id}/remove`, d);
      closeDialog();
      toast(`${b.name} removed${r.cancelled ? `, ${plural(r.cancelled, 'booking')} cancelled and customers told` : ''}.`);
      await VIEWS.barbers();
    }).catch((x) => { f.querySelector('.err').textContent = x.message; });
  });
}

// ---------- bookings ----------
let bFrom = null, bTo = null;
VIEWS.bookings = async () => {
  const t = new Date().toISOString().slice(0, 10);
  bFrom ??= addDays(t, -7); bTo ??= addDays(t, 14);
  const { bookings } = await api('GET', `/api/admin/bookings?from=${bFrom}&to=${bTo}`);
  paint(`<div class="h-row"><h1>Bookings</h1></div>
    <div class="filters"><label class="field">From<input class="input" type="date" id="bf" value="${bFrom}"></label><label class="field">To<input class="input" type="date" id="bt" value="${bTo}"></label></div>
    <div class="tbl-wrap"><table class="tbl"><thead><tr><th>When</th><th>Customer</th><th>Service</th><th>Barber</th><th>Status</th><th></th></tr></thead><tbody>
    ${bookings.map((b) => `<tr><td class="num"><strong>${esc(niceDate(b.date))}</strong><br>${esc(b.time)}–${esc(b.end)}</td><td>${esc(b.customer.name)}<br><span class="small mute">${esc(b.customer.phone)}</span></td>
      <td>${esc(b.service)}<br><span class="small mute">ref ${esc(b.ref)}</span></td><td>${esc(b.barber)}</td><td><span class="tag ${b.status === 'completed' ? 'ok' : b.status === 'booked' ? 'teal' : ''}">${esc(b.status)}</span></td>
      <td><div class="acts">${b.status === 'booked' ? `<button class="btn danger sm" data-act="bcancel" data-id="${b.id}">Cancel</button>` : ''}</div></td></tr>`).join('') || '<tr><td colspan="6" class="mute center">No bookings in this range.</td></tr>'}
    </tbody></table></div>`);
  const ch = () => { bFrom = $('#bf').value || bFrom; bTo = $('#bt').value || bTo; VIEWS.bookings().catch(handle); };
  $('#bf').addEventListener('change', ch); $('#bt').addEventListener('change', ch);
};

// ---------- shop ----------
VIEWS.shop = async () => {
  const { shop } = await api('GET', '/api/admin/shop');
  paint(`<div class="h-row"><h1>Shop settings</h1></div><form class="card stack" id="fShop">${shopForm(shop)}<button class="btn go">Save</button></form>`);
  $('#fShop').addEventListener('submit', (e) => { e.preventDefault(); const f = e.target; busy(f.querySelector('button.go'), async () => { await api('PUT', '/api/admin/shop', readShopForm(f)); toast('Saved.'); }).catch(handle); });
};

// ---------- audit ----------
let aq = '';
VIEWS.audit = async () => {
  const { audit } = await api('GET', '/api/admin/audit?q=' + encodeURIComponent(aq));
  paint(`<div class="h-row"><h1>Audit log</h1></div>
    <div class="filters"><input class="input" id="aq" type="search" placeholder="Filter by action, detail or email" value="${esc(aq)}"></div>
    <div class="tbl-wrap"><table class="tbl"><thead><tr><th>When</th><th>Who</th><th>Action</th><th>Detail</th><th>IP</th></tr></thead><tbody>
    ${audit.map((a) => `<tr><td class="small num">${esc(when(a.at))}</td><td class="small">${esc(a.email || '—')}</td><td><span class="tag ${/failed|locked|deleted/.test(a.action) ? 'bad' : ''}">${esc(a.action)}</span></td><td class="small mute">${esc(a.detail)}</td><td class="small dim">${esc(a.ip)}</td></tr>`).join('') || '<tr><td colspan="5" class="mute center">Nothing logged.</td></tr>'}
    </tbody></table></div>`);
  let t;
  $('#aq').addEventListener('input', (e) => { aq = e.target.value; clearTimeout(t); t = setTimeout(() => VIEWS.audit().then(() => { const i = $('#aq'); i.focus(); i.setSelectionRange(i.value.length, i.value.length); }).catch(handle), 300); });
};

// ---------- security ----------
VIEWS.security = async () => {
  paint(`<div class="h-row"><h1>Security</h1></div><div class="grid2">
    <form class="card stack" id="fMyPw"><h2>Your password</h2>
      <label class="field">Current password<input name="current" type="password" required autocomplete="current-password"></label>
      <label class="field">New password<input name="next" type="password" required minlength="10" autocomplete="new-password"></label>
      <button class="btn go">Change password</button></form>
    <div class="card stack"><h2>Backup</h2><p class="mute">Writes a consistent copy of the whole database to <code>data/backups/</code> on the server. Keep copies off the server too.</p>
      <button class="btn teal" id="backup">Make a backup now</button></div></div>`);
  $('#fMyPw').addEventListener('submit', (e) => { e.preventDefault(); const f = e.target; busy(f.querySelector('button'), async () => { await api('POST', '/api/admin/password', formData(f)); f.reset(); toast('Password changed.'); }).catch(handle); });
  $('#backup').addEventListener('click', (e) => busy(e.target, async () => { const r = await api('POST', '/api/admin/backup'); toast('Saved ' + r.file); }).catch(handle));
};

// ---------- actions ----------
V().addEventListener('click', async (e) => {
  const g = e.target.closest('[data-go]'); if (g) return go(g.dataset.go);
  const t = e.target.closest('[data-act]'); if (!t) return;
  const id = Number(t.dataset.id), u = users.find((x) => x.id === id);
  try {
    switch (t.dataset.act) {
      case 'newBarber': barberDialog(null); break;
      case 'editBarber': barberDialog(barberList.find((b) => b.id === id)); break;
      case 'removeBarber': removeBarberDialog(barberList.find((b) => b.id === id)); break;
      case 'restoreBarber': await api('POST', `/api/admin/barbers/${id}/restore`); toast('Restored as “On leave”. Edit them to start taking bookings again.'); await VIEWS.barbers(); break;
      case 'newUser': await userDialog(null); break;
      case 'editUser': await userDialog(u); break;
      case 'pwUser': pwDialog(u); break;
      case 'bcancel': if (await confirmBox('Cancel this booking?', 'Let the customer know.', 'Yes, cancel', true)) { await api('POST', `/api/admin/bookings/${id}/cancel`); toast('Cancelled.'); await VIEWS.bookings(); } break;
    }
  } catch (x) { handle(x); }
});

function forcePw() {
  openDialog(`<form class="stack" id="fForce"><h2>Set your admin password</h2><p class="mute">You signed in with a one-time password. Choose your own to continue.</p>
    <label class="field">One-time password<input name="current" type="password" required></label>
    <label class="field">New password <span class="hint">10+ characters, letters and numbers</span><input name="next" type="password" required minlength="10" autocomplete="new-password"></label>
    <p class="err" role="alert"></p><button class="btn go">Save</button></form>`, { locked: true });
  const f = $('#fForce');
  f.addEventListener('submit', (e) => { e.preventDefault(); busy(f.querySelector('button'), async () => { await api('POST', '/api/admin/password', formData(f)); closeDialog(); toast('Password saved.'); }).catch((x) => { f.querySelector('.err').textContent = x.message; }); });
}

(async () => {
  boot();
  const r = await api('GET', '/api/admin/me').catch(() => ({ user: null }));
  if (!r.user) return showLock();
  me = r.user; setCsrf(r.csrf);
  $('#lock').hidden = true; $('#panel').hidden = false;
  $('#adminWho').textContent = me.email;
  $('#logout').addEventListener('click', async () => { try { await api('POST', '/api/admin/logout'); } finally { location.reload(); } });
  go(location.hash.slice(1) || 'overview');
  addEventListener('hashchange', () => { const v = location.hash.slice(1); if (v && v !== view) go(v); });
  if (me.mustChange) forcePw();
})();
