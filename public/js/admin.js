import { $, $$, esc, api, setCsrf, setShop, currentShop, toast, fail, openDialog, closeDialog, confirmBox, formData, busy, boot, niceDate, addDays, money, when, plural, hm, initials } from './ui.js';
import { floatField } from './fx.js';
import { shopForm, readShopForm } from './shopform.js';
import { growthView } from './growth.js';
import { payTag, payButtons, payDialog } from './pay.js';

const ROLES = ['admin', 'owner', 'barber', 'customer'];
const STAFF_ROLES = ['owner', 'barber'];
let me = null, view = 'overview', shops = [];
// The admin's chosen shop is kept apart from the one a customer last browsed on this device.
try { setShop(localStorage.getItem('adminShop'), 'adminShop'); } catch { setShop(null, 'adminShop'); }
const shopName = (id) => shops.find((s) => s.id === id)?.name || `Shop ${id}`;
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
      <div class="fig"><b class="num">${esc(money(s.revenue, s.shop.currency))}</b><span>taken, all time, after refunds</span></div>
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
    <td><span class="role ${u.role}">${u.role}</span>${STAFF_ROLES.includes(u.role) && shops.length > 1 ? `<br><span class="small mute">${esc(u.shop || '')}</span>` : ''}</td>
    <td class="small">${esc(u.email)}<br><span class="mute">${esc(u.phone)}</span></td>
    <td>${!u.active ? '<span class="tag bad">Disabled</span>' : u.locked ? '<span class="tag warn">Locked</span>' : '<span class="tag ok">Active</span>'}${u.mustChange ? ' <span class="tag">Temp password</span>' : ''}</td>
    <td class="small mute">${u.last_login_at ? esc(when(u.last_login_at)) : 'Never'}${u.sessions ? `<br>${plural(u.sessions, 'session')}` : ''}</td>
    <td><div class="acts"><button class="btn ghost sm" data-act="editUser" data-id="${u.id}">Edit</button><button class="btn ghost sm" data-act="pwUser" data-id="${u.id}">Password</button></div></td></tr>`).join('')
    || '<tr><td colspan="6" class="mute center">No users match.</td></tr>';
}

async function userDialog(u) {
  const isNew = !u;
  u ??= { role: 'customer', active: 1, name: '', email: '', phone: '', shopId: Number(currentShop()) || shops[0]?.id };
  const barberOpts = async (shopId) => {
    const { barbers } = await api('GET', `/api/admin/barbers?shop=${shopId}`);
    return `<option value="">Create a new barber profile</option>${barbers.filter((b) => !b.removed && (!b.userId || b.userId === u.id))
      .map((b) => `<option value="${b.id}" ${b.id === u.barberId ? 'selected' : ''}>${esc(b.name)}</option>`).join('')}`;
  };
  openDialog(`<form class="stack" id="fUser"><h2>${isNew ? 'Add user' : 'Edit user'}</h2>
    <label class="field">Name<input name="name" required maxlength="60" value="${esc(u.name)}"></label>
    <div class="two"><label class="field">Email<input name="email" type="email" required maxlength="254" value="${esc(u.email)}"></label>
      <label class="field">Phone<input name="phone" type="tel" maxlength="20" value="${esc(u.phone)}"></label></div>
    <label class="field">Role<select name="role">${ROLES.map((r) => `<option ${r === u.role ? 'selected' : ''}>${r}</option>`).join('')}</select></label>
    <label class="field" id="shopField">Shop <span class="hint">owners and barbers only see this shop</span><select name="shopId">${shops.map((s) => `<option value="${s.id}" ${s.id === u.shopId ? 'selected' : ''}>${esc(s.name)}${s.active ? '' : ' (closed)'}</option>`).join('')}</select></label>
    <label class="field" id="barberPick">Barber profile<select name="barberId">${await barberOpts(u.shopId)}</select></label>
    ${isNew ? `<label class="field">Temporary password <span class="hint">10+ characters, letters and numbers. They must change it on first sign-in.</span><input name="password" type="text" required minlength="10" autocomplete="off"></label>`
      : `<label class="check"><input type="checkbox" name="active" ${u.active ? 'checked' : ''}> Account active</label>${u.locked ? '<label class="check"><input type="checkbox" name="unlock" checked> Unlock (clear failed sign-ins)</label>' : ''}`}
    <p class="err" role="alert"></p>
    <div class="row"><button class="btn go">Save</button><button type="button" class="btn ghost" data-close>Cancel</button>
    ${isNew ? '' : `<span class="grow"></span><button type="button" class="btn ghost sm" id="uSignout">Sign out everywhere</button>${u.id !== me.id ? '<button type="button" class="btn danger sm" id="uDel">Delete</button>' : ''}`}</div></form>`);
  const f = $('#fUser'), role = f.elements.role;
  const sync = () => { $('#barberPick').hidden = role.value !== 'barber'; $('#shopField').hidden = !STAFF_ROLES.includes(role.value); };
  role.addEventListener('change', sync); sync();
  f.elements.shopId.addEventListener('change', async (e) => { f.elements.barberId.innerHTML = await barberOpts(Number(e.target.value)).catch(() => '<option value="">Create a new barber profile</option>'); });
  f.addEventListener('submit', (e) => {
    e.preventDefault();
    const d = formData(f);
    if (d.role !== 'barber' || !d.barberId) delete d.barberId; else d.barberId = Number(d.barberId);
    if (STAFF_ROLES.includes(d.role)) d.shopId = Number(d.shopId); else delete d.shopId;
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

// ---------- today: the whole shop's day, like the owner's desk ----------
const STATUS = { booked: 'Booked', completed: 'Done', noshow: 'No-show', cancelled: 'Cancelled' };
let deskDate = null, deskShop = null;
const dayLabel = (d, today) => d === today ? 'Today' : d === addDays(today, 1) ? 'Tomorrow' : d === addDays(today, -1) ? 'Yesterday' : niceDate(d);
VIEWS.today = async () => {
  if (!deskShop) ({ shop: deskShop } = await api('GET', '/api/admin/shop'));
  const [d, ov] = await Promise.all([api('GET', `/api/admin/day${deskDate ? `?date=${deskDate}` : ''}`), api('GET', '/api/admin/today')]);
  deskDate = d.date;
  const s = deskShop, step = s.step, rowOf = (m) => (m - s.open) / step + 1, rows = (s.close - s.open) / step, now = d.today, cur = s.currency;
  const past = (b) => b.date < now.date || (b.date === now.date && b.start + b.mins <= now.min);
  const tag = (b) => b.status === 'booked' && past(b) ? '<span class="tag warn">Awaiting check-off</span>'
    : `<span class="tag ${b.status === 'completed' ? 'ok' : b.status === 'booked' ? 'teal' : b.status === 'noshow' ? 'warn' : ''}">${STATUS[b.status]}</span>`;
  const live = d.bookings.filter((b) => b.status === 'booked' || b.status === 'completed');
  const off = d.bookings.filter((b) => b.status === 'cancelled' || b.status === 'noshow');
  const appt = (b) => {
    const canClose = b.status === 'booked' && b.date <= now.date;
    return `<div class="appt ${b.status}${b.status === 'booked' && past(b) ? ' awaiting' : ''}" data-r="${rowOf(b.start)}" data-span="${Math.ceil(b.mins / step)}">
      <div class="row"><span class="t">${esc(b.time)}–${esc(b.end)}</span><span class="grow"></span>${tag(b)}${payTag(b, cur)}</div>
      <div><strong>${esc(b.customer.name)}</strong> · ${esc(b.customer.phone)}</div>
      <div class="small mute">${esc(b.service)} · ${esc(money(b.price, cur))} · ref ${esc(b.ref)}</div>
      ${b.note ? `<div class="small">“${esc(b.note)}”</div>` : ''}
      <div class="acts">${b.status === 'booked' ? `${canClose ? `<button class="btn teal sm" data-act="done" data-id="${b.id}">Done +${b.points}</button><button class="btn ghost sm" data-act="noshow" data-id="${b.id}">No-show</button>` : ''}<button class="btn danger sm" data-act="dcancel" data-id="${b.id}">Cancel</button>` : ''}${payButtons(b, 'admin')}</div></div>`;
  };
  const lane = (br) => {
    let h = '';
    for (let i = 0; i < rows; i++) h += `<span class="tm" data-r="${i + 1}" data-span="1">${hm(s.open + i * step)}</span>`;
    const mine = live.filter((x) => x.barberId === br.id), covered = new Set();
    for (const b of mine) for (let k = 0; k < Math.ceil(b.mins / step); k++) covered.add(b.start + k * step);
    for (const c of br.slots) {
      if (covered.has(c.m) || c.s === 'booked') continue;
      const r = rowOf(c.m);
      if (c.s === 'blocked') h += `<button class="cell blocked" data-r="${r}" data-span="1" data-act="unblock" data-id="${c.block}" title="Free this time">Blocked · free it</button>`;
      else if (c.s === 'past') h += `<span class="cell past" data-r="${r}" data-span="1"></span>`;
      else h += `<button class="cell" data-r="${r}" data-span="1" data-act="block" data-b="${br.id}" data-m="${c.m}" title="Block for a walk-in or a break">+ Block</button>`;
    }
    for (const b of mine) if (b.start >= s.open && b.start + b.mins <= s.close) h += appt(b);
    return h;
  };
  const outside = live.filter((b) => b.start < s.open || b.start + b.mins > s.close);
  paint(`<div class="h-row"><div><p class="eyebrow">Shop desk</p><h1>${esc(dayLabel(deskDate, now.date))}${dayLabel(deskDate, now.date) === niceDate(deskDate) ? '' : `, ${esc(niceDate(deskDate))}`}</h1></div>
      <div class="deskbar"><button class="iconbtn" data-act="dprev" aria-label="Previous day">‹</button><button class="btn ghost sm" data-act="dtoday">Today</button><button class="iconbtn" data-act="dnext" aria-label="Next day">›</button><input type="date" class="input date-in" id="dpick" value="${deskDate}" aria-label="Pick a day"></div></div>
    <div class="figs">
      <div class="fig"><b>${ov.today}</b><span>still to come today</span></div><div class="fig"><b>${ov.upcoming}</b><span>upcoming in total</span></div>
      <div class="fig ${ov.awaiting ? 'hot' : ''}"><b>${ov.awaiting}</b><span>awaiting check-off</span></div><div class="fig"><b>${ov.customers}</b><span>customers</span></div>
      <div class="fig"><b class="num">${esc(money(ov.revenue, cur))}</b><span>taken this month, after refunds</span></div><div class="fig"><b class="num">${esc(money(ov.expected, cur))}</b><span>expected from upcoming bookings</span></div><div class="fig ${ov.requests ? 'hot' : ''}"><b>${ov.requests}</b><span>reward requests</span></div></div>
    <p class="mute small">${plural(live.filter((b) => b.status === 'booked').length, 'booking')} open. Mark cuts done (this gives the points) or no-show, cancel, or block a free time for a walk-in or a break.</p>
    ${d.closed ? '<p class="tag warn">The shop is closed on this day.</p>' : ''}
    ${outside.length ? `<div class="section"><h2>Outside current hours</h2><div class="lane">${outside.map((b) => appt(b).replace(/data-r="[^"]*"/, '')).join('')}</div></div>` : ''}
    <div class="board section">${d.barbers.map((br) => `<div class="col"><div class="col-h"><span class="av">${esc(initials(br.name))}</span><h3>${esc(br.name)}</h3></div><div class="lane">${lane(br)}</div></div>`).join('') || '<p class="mute">No barbers are taking bookings. Add or edit one under Barbers.</p>'}</div>
    ${off.length ? `<div class="section"><h2>Cancelled and no-shows</h2><div class="list cancelled-list">${off.map((b) => `<div class="item"><span class="grow"><strong>${esc(b.time)}</strong> ${esc(b.customer.name)} · ${esc(b.service)} with ${esc(b.barber)}</span>${tag(b)}${payTag(b, cur)}${payButtons(b, 'admin')}</div>`).join('')}</div></div>` : ''}`);
  for (const el of $$('[data-r]', V())) { const r = Number(el.dataset.r); if (r > 0) el.style.gridRow = `${r} / span ${el.dataset.span}`; }
  $('#dpick').addEventListener('change', (e) => { if (e.target.value) { deskDate = e.target.value; VIEWS.today().catch(handle); } });
};

// ---------- customers and points ----------
let custQ = '';
VIEWS.customers = async () => {
  paint(`<div class="h-row"><h1>Customers</h1></div>
    <p class="mute">Loyalty balances and visit history. To edit details, reset a password or delete an account, use Users.</p>
    <div class="filters"><input class="input" id="cq" type="search" placeholder="Search by name, phone or email" value="${esc(custQ)}" autocomplete="off"></div>
    <div class="tbl-wrap"><table class="tbl"><thead><tr><th>Customer</th><th>Contact</th><th>Visits</th><th>Points</th><th></th></tr></thead><tbody id="cbody"></tbody></table></div>`);
  let t;
  $('#cq').addEventListener('input', (e) => { custQ = e.target.value; clearTimeout(t); t = setTimeout(() => listCustomers().catch(handle), 220); });
  await listCustomers();
};
async function listCustomers() {
  const { customers } = await api('GET', '/api/admin/customers?q=' + encodeURIComponent(custQ));
  const b = $('#cbody'); if (!b) return;
  b.innerHTML = customers.map((c) => `<tr><td><strong>${esc(c.name)}</strong></td><td class="small">${esc(c.email)}<br><span class="mute">${esc(c.phone)}</span></td>
    <td class="num">${c.visits}</td><td class="num"><span class="tag teal">${c.balance} pts</span></td>
    <td><div class="acts"><button class="btn ghost sm" data-act="cust" data-id="${c.id}">Open</button></div></td></tr>`).join('')
    || `<tr><td colspan="5" class="mute center">${custQ ? 'No customer matches that.' : 'No customers yet.'}</td></tr>`;
}
async function openCustomer(id) {
  const { customer: c, bookings, ledger } = await api('GET', `/api/admin/customers/${id}`);
  const tag = (b) => `<span class="tag ${b.status === 'completed' ? 'ok' : b.status === 'booked' ? 'teal' : ''}">${STATUS[b.status]}</span>`;
  openDialog(`<div class="in"><h2>${esc(c.name)}</h2><p class="mute">${esc(c.phone)} · ${esc(c.email)} · joined ${esc(niceDate(c.created_at.slice(0, 10)))}</p>
    <p><b class="num">${c.balance}</b> points</p>
    <form class="stack" id="fAdj"><div class="two"><label class="field">Add or remove points<input name="delta" type="number" required value="0" step="1"></label><label class="field">Reason<input name="reason" maxlength="80" value="Adjusted by admin"></label></div><p class="err" role="alert"></p><button class="btn go">Update points</button></form>
    <h3>Bookings</h3><div class="list">${bookings.slice(0, 12).map((b) => `<div class="item"><span class="grow">${esc(niceDate(b.date))}, ${esc(b.time)} · ${esc(b.service)} with ${esc(b.barber)}</span>${tag(b)}</div>`).join('') || '<p class="mute">None yet.</p>'}</div>
    <h3>Points</h3><div class="list">${ledger.slice(0, 12).map((x) => `<div class="item"><span class="grow">${esc(x.label)} <span class="dim small">${esc(when(x.at))}</span></span><strong>${x.delta > 0 ? '+' : ''}${x.delta}</strong></div>`).join('') || '<p class="mute">None yet.</p>'}</div>
    <button class="btn ghost" data-close>Close</button></div>`);
  const f = $('#fAdj');
  f.addEventListener('submit', (e) => {
    e.preventDefault();
    busy(f.querySelector('button'), async () => { const r = await api('POST', `/api/admin/customers/${id}/points`, formData(f)); toast(`Balance is now ${r.balance}.`); await openCustomer(id); listCustomers().catch(handle); })
      .catch((x) => { f.querySelector('.err').textContent = x.message; });
  });
}

// ---------- reward requests ----------
VIEWS.requests = async () => {
  const { redemptions } = await api('GET', '/api/admin/redemptions');
  const open = redemptions.filter((x) => x.status === 'asked'), done = redemptions.filter((x) => x.status !== 'asked');
  paint(`<div class="h-row"><h1>Reward requests</h1></div>
    <p class="mute">Customers show a code at the counter. Confirming takes the points from their balance.</p>
    <div class="section"><h2>Waiting</h2><div class="list">${open.length ? open.map((x) => `<div class="item"><span class="code">${esc(x.code)}</span><span class="grow"><strong>${esc(x.reward)}</strong> · ${x.cost} pts<br><span class="mute small">${esc(x.name)} · ${esc(x.phone)} · has ${x.balance} pts</span></span>
      <button class="btn go sm" data-act="grant" data-id="${x.id}" ${x.balance < x.cost ? 'disabled' : ''}>Confirm</button><button class="btn ghost sm" data-act="reject" data-id="${x.id}">Decline</button></div>`).join('') : '<p class="mute">No requests right now.</p>'}</div></div>
    <div class="section"><h2>Recent</h2><div class="list">${done.slice(0, 30).map((x) => `<div class="item"><span class="grow"><strong>${esc(x.reward)}</strong> · ${esc(x.name)}<br><span class="mute small">${esc(when(x.at))}</span></span><span class="tag ${x.status === 'granted' ? 'ok' : ''}">${esc(x.status)}</span></div>`).join('') || '<p class="mute">Nothing yet.</p>'}</div></div>`);
};

// ---------- menu and rewards ----------
let catalog = null;
VIEWS.menu = async () => {
  catalog = await api('GET', '/api/admin/catalog');
  const c = catalog.shop.currency;
  const hidden = (x) => x.active ? '<span class="tag ok">Shown</span>' : '<span class="tag">Hidden</span>';
  paint(`<div class="h-row"><h1>Menu and rewards</h1></div>
    <div class="h-row section"><h2>Services</h2><button class="btn go sm" data-act="editItem" data-k="services">Add service</button></div>
    <div class="tbl-wrap"><table class="tbl"><thead><tr><th>Service</th><th>Price</th><th>Length</th><th>Points</th><th>Status</th><th></th></tr></thead><tbody>
    ${catalog.services.map((x) => `<tr><td><strong>${esc(x.name)}</strong><br><span class="small mute">${esc(x.blurb || '')}</span></td><td class="num">${esc(money(x.price, c))}</td><td class="num">${x.mins} min</td><td class="num">${x.points}</td><td>${hidden(x)}</td>
      <td><div class="acts"><button class="btn ghost sm" data-act="editItem" data-k="services" data-id="${x.id}">Edit</button></div></td></tr>`).join('') || '<tr><td colspan="6" class="mute center">No services yet.</td></tr>'}
    </tbody></table></div>
    <div class="h-row section"><h2>Rewards</h2><button class="btn go sm" data-act="editItem" data-k="rewards">Add reward</button></div>
    <div class="tbl-wrap"><table class="tbl"><thead><tr><th>Reward</th><th>Points needed</th><th>Status</th><th></th></tr></thead><tbody>
    ${catalog.rewards.map((x) => `<tr><td><strong>${esc(x.name)}</strong></td><td class="num">${x.cost}</td><td>${hidden(x)}</td>
      <td><div class="acts"><button class="btn ghost sm" data-act="editItem" data-k="rewards" data-id="${x.id}">Edit</button></div></td></tr>`).join('') || '<tr><td colspan="4" class="mute center">No rewards yet.</td></tr>'}
    </tbody></table></div>`);
};
function itemDialog(k, id) {
  const x = catalog[k].find((y) => y.id === id) || { active: 1 }, isNew = !id;
  const F = (n, l, v, a = '') => `<label class="field">${l}<input name="${n}" value="${esc(v ?? '')}" ${a}></label>`;
  const body = k === 'services'
    ? `${F('name', 'Service', x.name, 'required maxlength="60"')}${F('blurb', 'Description', x.blurb, 'maxlength="160"')}
      <div class="two"><label class="field">Minutes<select name="mins">${[30, 60, 90, 120, 150, 180, 210, 240].map((m) => `<option ${m === (x.mins || 30) ? 'selected' : ''}>${m}</option>`).join('')}</select></label>${F('price', 'Price', x.price ?? 0, 'type="number" min="0" required')}</div>
      ${F('points', 'Points earned', x.points ?? 0, 'type="number" min="0" required')}`
    : `${F('name', 'Reward', x.name, 'required maxlength="60"')}${F('cost', 'Points needed', x.cost ?? 100, 'type="number" min="1" required')}`;
  openDialog(`<form class="stack" id="fItem"><h2>${isNew ? 'Add' : 'Edit'} ${k === 'services' ? 'service' : 'reward'}</h2>${body}
    <label class="check"><input type="checkbox" name="active" ${x.active ? 'checked' : ''}> Show to customers</label>
    <p class="err" role="alert"></p><div class="row"><button class="btn go">Save</button><button type="button" class="btn ghost" data-close>Cancel</button></div></form>`);
  const f = $('#fItem');
  f.addEventListener('submit', (e) => {
    e.preventDefault();
    const d = formData(f);
    if (k === 'services') d.mins = Number(d.mins);
    busy(f.querySelector('button.go'), async () => {
      await api(isNew ? 'POST' : 'PATCH', `/api/admin/${k}${isNew ? '' : '/' + id}`, d);
      closeDialog(); toast('Saved.'); await VIEWS.menu();
    }).catch((x2) => { f.querySelector('.err').textContent = x2.message; });
  });
}

// ---------- bookings ----------
let bFrom = null, bTo = null, bookingsCur = 'Rs';
VIEWS.bookings = async () => {
  const t = new Date().toISOString().slice(0, 10);
  bFrom ??= addDays(t, -7); bTo ??= addDays(t, 14);
  const [{ bookings }, { shop: bs }] = await Promise.all([api('GET', `/api/admin/bookings?from=${bFrom}&to=${bTo}`), api('GET', '/api/admin/shop')]);
  bookingsCur = bs.currency;
  paint(`<div class="h-row"><h1>Bookings</h1></div>
    <div class="filters"><label class="field">From<input class="input" type="date" id="bf" value="${bFrom}"></label><label class="field">To<input class="input" type="date" id="bt" value="${bTo}"></label></div>
    <div class="tbl-wrap"><table class="tbl"><thead><tr><th>When</th><th>Customer</th><th>Service</th><th>Barber</th><th>Status</th><th>Payment</th><th></th></tr></thead><tbody>
    ${bookings.map((b) => `<tr><td class="num"><strong>${esc(niceDate(b.date))}</strong><br>${esc(b.time)}–${esc(b.end)}</td><td>${esc(b.customer.name)}<br><span class="small mute">${esc(b.customer.phone)}</span></td>
      <td>${esc(b.service)}<br><span class="small mute">ref ${esc(b.ref)}</span></td><td>${esc(b.barber)}</td><td><span class="tag ${b.status === 'completed' ? 'ok' : b.status === 'booked' ? 'teal' : ''}">${esc(b.status)}</span></td>
      <td class="num">${esc(money(b.price, bookingsCur))}<br>${payTag(b, bookingsCur) || '<span class="small mute">Not paid yet</span>'}</td>
      <td><div class="acts">${b.status === 'booked' ? `<button class="btn danger sm" data-act="bcancel" data-id="${b.id}">Cancel</button>` : ''}${payButtons(b, 'admin')}</div></td></tr>`).join('') || '<tr><td colspan="7" class="mute center">No bookings in this range.</td></tr>'}
    </tbody></table></div>`);
  const ch = () => { bFrom = $('#bf').value || bFrom; bTo = $('#bt').value || bTo; VIEWS.bookings().catch(handle); };
  $('#bf').addEventListener('change', ch); $('#bt').addEventListener('change', ch);
};

// ---------- growth: money report, deals, gift cards ----------
VIEWS.growth = async () => {
  if (!deskShop) ({ shop: deskShop } = await api('GET', '/api/admin/shop'));
  await growthView({ base: '/api/admin', paint, onError: handle, root: V(), currency: deskShop.currency });
};

// ---------- shops: add, rename, open and close ----------
VIEWS.shops = async () => {
  ({ shops } = await api('GET', '/api/admin/shops'));
  renderPicker();
  const sel = Number(currentShop()) || shops[0]?.id;
  paint(`<div class="h-row"><h1>Shops</h1><button class="btn go" data-act="newShop">Add shop</button></div>
    <p class="mute">Each shop has its own barbers, menu, bookings, points and money. Owners and barbers only ever see their own shop. Pick the shop you are working on at the top of the menu.</p>
    <div class="tbl-wrap"><table class="tbl"><thead><tr><th>Shop</th><th>Web address</th><th>Status</th><th>Owners</th><th>Barbers</th><th>Open bookings</th><th></th></tr></thead><tbody>
    ${shops.map((s) => `<tr><td><strong>${esc(s.name)}</strong>${s.id === sel ? ' <span class="tag teal">selected</span>' : ''}<br><span class="small mute">${esc(s.address || '')}</span></td>
      <td class="small"><code>/?shop=${esc(s.slug)}</code></td><td>${s.active ? '<span class="tag ok">Open</span>' : '<span class="tag">Closed</span>'}</td>
      <td class="num">${s.owners}</td><td class="num">${s.barbers}</td><td class="num">${s.open}</td>
      <td><div class="acts">${s.id === sel ? '' : `<button class="btn ghost sm" data-act="pickShop" data-id="${s.id}">Work on this shop</button>`}<button class="btn ghost sm" data-act="editShop" data-id="${s.id}">Edit</button></div></td></tr>`).join('')
      || '<tr><td colspan="7" class="mute center">No shops yet.</td></tr>'}</tbody></table></div>`);
};
// ---------- billing: what each shop pays you for the app, kept apart from the shops' own money ----------
let billing = null;
VIEWS.billing = async () => {
  billing = await api('GET', '/api/admin/billing');
  const KIND = { charge: 'Charged', payment: 'Paid you', credit: 'Credit' };
  const owedTotal = billing.shops.reduce((n, s) => n + Math.max(0, s.owed), 0);
  paint(`<div class="h-row"><div><h1>Billing</h1><p class="mute">What shops pay you for using the app. This is your money, not theirs: it never shows in any shop's revenue, and owners cannot see it.</p></div>
      <button class="btn go" data-act="newCharge">Add entry</button></div>
    <div class="figs"><div class="fig ${owedTotal ? 'hot' : ''}"><b class="num">${esc(money(owedTotal))}</b><span>owed to you by all shops</span></div>
      <div class="fig"><b class="num">${esc(money(billing.shops.reduce((n, s) => n + s.paid, 0)))}</b><span>received, all time</span></div></div>
    <div class="tbl-wrap"><table class="tbl"><thead><tr><th>Shop</th><th class="num">Charged</th><th class="num">Paid</th><th class="num">Credits</th><th class="num">Owed</th><th></th></tr></thead><tbody>
    ${billing.shops.map((s) => `<tr><td><strong>${esc(s.name)}</strong>${s.active ? '' : ' <span class="tag">Closed</span>'}</td><td class="num">${esc(money(s.charged))}</td><td class="num">${esc(money(s.paid))}</td>
      <td class="num">${esc(money(s.credited))}</td><td class="num"><b>${esc(money(s.owed))}</b></td>
      <td><div class="acts"><button class="btn ghost sm" data-act="newCharge" data-id="${s.id}" data-k="charge">Charge</button><button class="btn ghost sm" data-act="newCharge" data-id="${s.id}" data-k="payment">Payment received</button></div></td></tr>`).join('')}
    </tbody></table></div>
    <h2 class="section">History</h2>
    ${billing.entries.length ? `<div class="tbl-wrap"><table class="tbl"><thead><tr><th>When</th><th>Shop</th><th>Entry</th><th>For</th><th class="num">Amount</th><th>By</th></tr></thead><tbody>
      ${billing.entries.map((e) => `<tr><td class="small">${esc(when(e.at))}</td><td>${esc(e.shop)}</td><td>${KIND[e.kind]}${e.note ? `<br><span class="small mute">${esc(e.note)}</span>` : ''}</td><td>${esc(e.period)}</td>
        <td class="num">${e.kind === 'charge' ? '' : '−'}${esc(money(e.amount))}</td><td class="small">${esc(e.by || '')}</td></tr>`).join('')}</tbody></table></div>`
      : '<div class="empty"><p>No entries yet. Add a charge when you bill a shop, and a payment when it pays you.</p></div>'}`);
};
function chargeDialog(shopId, kind = 'charge') {
  openDialog(`<form class="stack" id="fCharge"><h2>Billing entry</h2>
    <label class="field">Shop<select class="input" name="shopId">${billing.shops.map((s) => `<option value="${s.id}" ${s.id === shopId ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}</select></label>
    <div class="field">Type<div class="days-pick">${[['charge', 'Charge'], ['payment', 'Payment received'], ['credit', 'Credit or discount']].map(([k, l]) => `<label><input type="radio" name="kind" value="${k}" ${k === kind ? 'checked' : ''}>${l}</label>`).join('')}</div></div>
    <label class="field">Amount (Rs)<input name="amount" type="number" inputmode="numeric" min="1" step="1" required></label>
    <label class="field">For <span class="hint">optional, for example 2026-05 or "Setup"</span><input name="period" maxlength="40"></label>
    <label class="field">Note <span class="hint">optional</span><input name="note" maxlength="160"></label>
    <p class="err" role="alert"></p>
    <div class="row"><button class="btn go">Save</button><button type="button" class="btn ghost" data-close>Cancel</button></div></form>`);
  const f = $('#fCharge');
  f.addEventListener('submit', (e) => {
    e.preventDefault();
    busy(f.querySelector('button.go'), async () => {
      await api('POST', '/api/admin/billing', { shopId: Number(f.elements.shopId.value), kind: f.elements.kind.value, amount: Number(f.elements.amount.value), period: f.elements.period.value, note: f.elements.note.value });
      closeDialog(); toast('Saved.'); await VIEWS.billing();
    }).catch((x) => { f.querySelector('.err').textContent = x.message; });
  });
}
function shopDialog(s) {
  const isNew = !s;
  openDialog(`<form class="stack" id="fShops"><h2>${isNew ? 'Add a shop' : 'Edit shop'}</h2>
    <label class="field">Name<input name="name" required maxlength="60" value="${esc(s?.name || '')}"></label>
    <label class="field">Web address <span class="hint">letters, numbers and dashes; customers use /?shop=this. Leave empty to make one from the name.</span><input name="slug" maxlength="40" pattern="[a-z0-9-]*" value="${esc(s?.slug || '')}"></label>
    ${isNew ? '<p class="small mute">It starts with the same hours and rules as your first shop and an empty menu. Add its barbers, menu and owner next.</p>'
      : `<label class="check"><input type="checkbox" name="active" ${s.active ? 'checked' : ''}> Open: shown to customers and taking bookings</label>`}
    <p class="err" role="alert"></p>
    <div class="row"><button class="btn go">Save</button><button type="button" class="btn ghost" data-close>Cancel</button></div></form>`);
  const f = $('#fShops');
  f.addEventListener('submit', (e) => {
    e.preventDefault();
    busy(f.querySelector('button.go'), async () => {
      const d = formData(f);
      if (isNew) { const r = await api('POST', '/api/admin/shops', d); setShop(r.id, 'adminShop'); deskShop = null; deskDate = null; }
      else await api('PATCH', `/api/admin/shops/${s.id}`, d);
      closeDialog(); toast(isNew ? 'Shop added. You are now working on it.' : 'Saved.'); await VIEWS.shops();
    }).catch((x) => { f.querySelector('.err').textContent = x.message; });
  });
}
function renderPicker() {
  const sel = Number(currentShop()) || shops[0]?.id;
  let box = $('#side .shop-pick');
  if (shops.length < 2) { box?.remove(); return; }
  if (!box) {
    $('#side .brand').insertAdjacentHTML('afterend', '<label class="shop-pick"><span class="sr">Shop you are working on</span><select class="input" id="adminShop"></select></label>');
    box = $('#side .shop-pick');
    $('#adminShop').addEventListener('change', (e) => pickShop(Number(e.target.value)));
  }
  $('#adminShop').innerHTML = shops.map((s) => `<option value="${s.id}" ${s.id === sel ? 'selected' : ''}>${esc(s.name)}${s.active ? '' : ' (closed)'}</option>`).join('');
}
function pickShop(id) {
  setShop(id, 'adminShop'); deskShop = null; deskDate = null;
  renderPicker(); toast(`Working on ${shopName(id)}.`); go(view);
}

// ---------- shop ----------
VIEWS.shop = async () => {
  const { shop } = await api('GET', '/api/admin/shop');
  paint(`<div class="h-row"><h1>Shop settings</h1></div><form class="card stack" id="fShop">${shopForm(shop)}<button class="btn go">Save</button></form>`);
  $('#fShop').addEventListener('submit', (e) => { e.preventDefault(); const f = e.target; busy(f.querySelector('button.go'), async () => { await api('PUT', '/api/admin/shop', readShopForm(f)); deskShop = null; toast('Saved.'); }).catch(handle); });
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
    <div class="card stack"><h2>Backup</h2><p class="mute">Writes a consistent copy of the whole database (a <code>pg_dump</code> file) to the server's backups folder. Keep copies off the server too.</p>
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
      case 'newShop': shopDialog(null); break;
      case 'editShop': shopDialog(shops.find((s) => s.id === id)); break;
      case 'newCharge': chargeDialog(id || undefined, t.dataset.k); break;
      case 'pickShop': pickShop(id); break;
      case 'newUser': await userDialog(null); break;
      case 'editUser': await userDialog(u); break;
      case 'pwUser': pwDialog(u); break;
      case 'dprev': deskDate = addDays(deskDate, -1); await VIEWS.today(); break;
      case 'dnext': deskDate = addDays(deskDate, 1); await VIEWS.today(); break;
      case 'dtoday': deskDate = null; await VIEWS.today(); break;
      case 'pay': case 'refund': await payDialog({ base: '/api/admin', id, kind: t.dataset.act === 'refund' ? 'refund' : 'payment', cur: deskShop?.currency || bookingsCur,
        onDone: () => (view === 'bookings' ? VIEWS.bookings() : VIEWS.today()).catch(handle) }); break;
      case 'done': case 'noshow': {
        t.disabled = true;
        const r = await api('POST', `/api/admin/bookings/${id}/status`, { status: t.dataset.act === 'done' ? 'completed' : 'noshow' });
        toast(t.dataset.act === 'done' ? `Marked done. ${plural(r.points, 'point')} added.` : 'Marked as no-show.'); await VIEWS.today(); break;
      }
      case 'dcancel': if (await confirmBox('Cancel this booking?', 'The customer is told, and the time opens up again.', 'Yes, cancel', true)) { await api('POST', `/api/admin/bookings/${id}/cancel`); toast('Cancelled.'); await VIEWS.today(); } break;
      case 'block': t.disabled = true; await api('POST', '/api/admin/blocks', { barberId: Number(t.dataset.b), date: deskDate, start: Number(t.dataset.m), mins: deskShop.step }); toast(`Blocked ${hm(Number(t.dataset.m))}.`); await VIEWS.today(); break;
      case 'unblock': t.disabled = true; await api('DELETE', `/api/admin/blocks/${id}`); toast('Time freed.'); await VIEWS.today(); break;
      case 'cust': await openCustomer(id); break;
      case 'grant': case 'reject': t.disabled = true; await api('POST', `/api/admin/redemptions/${id}/${t.dataset.act}`); toast(t.dataset.act === 'grant' ? 'Reward confirmed.' : 'Request declined.'); await VIEWS.requests(); break;
      case 'editItem': itemDialog(t.dataset.k, id || null); break;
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
  ({ shops } = await api('GET', '/api/admin/shops').catch(() => ({ shops: [] })));
  // Forget a remembered shop that no longer exists, then show the picker.
  if (!shops.some((s) => s.id === Number(currentShop()))) setShop(shops[0]?.id ?? null, 'adminShop');
  renderPicker();
  $('#logout').addEventListener('click', async () => { try { await api('POST', '/api/admin/logout'); } finally { location.reload(); } });
  go(location.hash.slice(1) || 'overview');
  addEventListener('hashchange', () => { const v = location.hash.slice(1); if (v && v !== view) go(v); });
  if (me.mustChange) forcePw();
})();
