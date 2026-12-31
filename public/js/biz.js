// The business app's desk tools and settings: booking a walk-in or caller, moving a booking, checkout,
// a customer's record, and how the business runs (team mode, rules, roles, categories, products, staff hours).
import { $, $$, esc, api, toast, openDialog, closeDialog, formData, busy, money, hm, rupees, priceOr, toPaisa, plural } from './ui.js';
import { METHODS } from './pay.js';
import { photoDialog, photoUrl } from './photo.js';

const reqId = () => crypto.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`;
const WORD = { customer: 'Customer', client: 'Client', patient: 'Patient', member: 'Member', student: 'Student' };
export const word = (shop, n = 1) => { const w = WORD[shop.word] || 'Customer'; return n === 1 ? w : w + 's'; };
const errTo = (f) => (x) => { f.querySelector('.err').textContent = x.message; };

// ---------- a new booking at a free time on the desk calendar (or block it instead) ----------
export function slotDialog({ shop, barber, date, start, services, onDone }) {
  const w = word(shop).toLowerCase();
  openDialog(`<form class="stack" id="fSlot"><h2>${esc(hm(start))} with ${esc(barber.name)}</h2>
    <div class="two"><label class="field">Name<input name="name" required maxlength="60" autocomplete="off"></label>
      <label class="field">Phone <span class="hint">finds a ${esc(w)} you know</span><input name="phone" type="tel" maxlength="20" autocomplete="off"></label></div>
    <label class="field">Service<select name="serviceId" required>${services.map((s) => `<option value="${s.id}">${esc(s.name)} · ${s.mins} min · ${esc(money(s.price, shop.currency))}</option>`).join('')}</select></label>
    <div class="two"><label class="field">How they booked<select name="source"><option value="walk_in">Walked in</option><option value="phone">Phoned</option><option value="staff">Other</option></select></label>
      <label class="field">Repeat weekly <span class="hint">extra weeks</span><select name="repeatWeeks">${[0, 1, 2, 3, 4, 5, 6, 7, 8, 10, 12].map((n) => `<option value="${n}">${n ? `${n} more week${n > 1 ? 's' : ''}` : 'No'}</option>`).join('')}</select></label></div>
    <label class="field">Note <span class="hint">optional</span><input name="note" maxlength="200"></label>
    <label class="check"><input type="checkbox" name="arrived"> They are here now</label>
    <p class="err" role="alert"></p>
    <div class="row"><button class="btn go">Book</button><button type="button" class="btn ghost" id="slotBlock">Block for a break instead</button><button type="button" class="btn ghost" data-close>Cancel</button></div></form>`);
  const f = $('#fSlot');
  f.addEventListener('submit', (e) => {
    e.preventDefault();
    const d = formData(f);
    busy(f.querySelector('button.go'), async () => {
      const r = await api('POST', '/api/desk/bookings', { ...d, barberId: barber.id, date, start, serviceId: Number(d.serviceId), repeatWeeks: Number(d.repeatWeeks), arrived: !!d.arrived });
      closeDialog(); toast(r.bookings.length > 1 ? `Booked ${r.bookings.length} weeks in a row.` : 'Booked.'); onDone();
    }).catch(errTo(f));
  });
  $('#slotBlock').addEventListener('click', (e) => busy(e.target, async () => {
    await api('POST', '/api/blocks', { barberId: barber.id, date, start, mins: shop.step });
    closeDialog(); toast(`Blocked ${hm(start)}.`); onDone();
  }).catch(errTo(f)));
}

// ---------- move a booking to another time, day or person ----------
export function moveDialog({ shop, booking: b, barbers, onDone }) {
  const times = []; for (let m = shop.open; m + shop.step <= shop.close; m += shop.step) times.push(m);
  openDialog(`<form class="stack" id="fMove"><h2>Move ${esc(b.customer.name)}</h2><p class="mute">${esc(b.service)} · now ${esc(b.time)} with ${esc(b.barber)}</p>
    <div class="two"><label class="field">Day<input name="date" type="date" required value="${esc(b.date)}"></label>
      <label class="field">Time<select name="start">${times.map((m) => `<option value="${m}" ${m === b.start ? 'selected' : ''}>${hm(m)}</option>`).join('')}</select></label></div>
    <label class="field">With<select name="barberId">${barbers.map((x) => `<option value="${x.id}" ${x.id === b.barberId ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}</select></label>
    <p class="hint small">If the new time is taken, nothing changes.</p><p class="err" role="alert"></p>
    <div class="row"><button class="btn go">Move</button><button type="button" class="btn ghost" data-close>Cancel</button></div></form>`);
  const f = $('#fMove');
  f.addEventListener('submit', (e) => {
    e.preventDefault(); const d = formData(f);
    busy(f.querySelector('button.go'), async () => {
      await api('POST', `/api/bookings/${b.id}/move`, { date: d.date, start: Number(d.start), barberId: Number(d.barberId) });
      closeDialog(); toast('Moved.'); onDone();
    }).catch(errTo(f));
  });
}

// ---------- checkout ----------
// Lines are kept here and the totals shown as they change; the server works them out again from its own prices.
export function checkoutDialog({ shop, booking: b, services = [], products = [], onDone }) {
  const cur = shop.currency, extra = [];
  const prepaid = b ? b.payment.paid - b.payment.refunded : 0;
  const draw = () => {
    const sub = (b ? b.price : 0) + extra.reduce((n, x) => n + x.unit * x.qty, 0);
    const disc = Math.min(toPaisa($('#coDisc').value || 0) || 0, sub), tip = toPaisa($('#coTip').value || 0) || 0;
    const due = sub - disc + tip - prepaid;
    $('#coLines').innerHTML = `${b ? `<div class="item"><span class="grow">${esc(b.service)}</span><strong class="num">${esc(money(b.price, cur))}</strong></div>` : ''}
      ${extra.map((x, i) => `<div class="item"><span class="grow">${esc(x.name)}${x.qty > 1 ? ` × ${x.qty}` : ''}</span><strong class="num">${esc(money(x.unit * x.qty, cur))}</strong><button type="button" class="iconbtn" data-rm="${i}" aria-label="Remove ${esc(x.name)}">×</button></div>`).join('')}`;
    $('#coSum').innerHTML = `<dl class="kv"><dt>Subtotal</dt><dd class="num">${esc(money(sub, cur))}</dd>${disc ? `<dt>Discount</dt><dd class="num">−${esc(money(disc, cur))}</dd>` : ''}${tip ? `<dt>Tip</dt><dd class="num">${esc(money(tip, cur))}</dd>` : ''}${prepaid ? `<dt>Paid before</dt><dd class="num">−${esc(money(prepaid, cur))}</dd>` : ''}<dt><strong>To pay</strong></dt><dd class="num"><strong>${esc(money(due, cur))}</strong></dd></dl>`;
    // A single payment line follows the total until it is split.
    const amts = $$('#coPays [name=amount]');
    if (amts.length === 1 && !amts[0].dataset.touched) amts[0].value = rupees(Math.max(due, 0));
    const paying = amts.reduce((n, i) => n + (toPaisa(i.value || 0) || 0), 0);
    $('#coLeft').textContent = paying === due ? '' : paying < due ? `${money(due - paying, cur)} still to take` : `${money(paying - due, cur)} too much`;
  };
  const payRow = () => `<div class="two co-pay"><label class="field">Paid by<select name="method">${METHODS.map(([k, l]) => `<option value="${k}">${l}</option>`).join('')}</select></label>
    <label class="field">Amount (${esc(cur)})<input name="amount" inputmode="decimal" required></label><label class="field co-gift" hidden>Gift card code<input name="giftCode" maxlength="12" autocapitalize="characters"></label></div>`;
  openDialog(`<form class="stack" id="fCo"><h2>Checkout${b ? ` · ${esc(b.customer.name)}` : ''}</h2>
    <div class="list" id="coLines"></div>
    <div class="row wrap-row">${services.length ? `<select class="input auto" id="coSvc" aria-label="Add a service"><option value="">+ Service…</option>${services.map((s) => `<option value="${s.id}">${esc(s.name)} · ${esc(money(s.price, cur))}</option>`).join('')}</select>` : ''}
      ${products.length ? `<select class="input auto" id="coProd" aria-label="Add a product"><option value="">+ Product…</option>${products.map((p) => `<option value="${p.id}" ${p.stock > 0 ? '' : 'disabled'}>${esc(p.name)} · ${esc(money(p.price, cur))} · ${p.stock} left</option>`).join('')}</select>` : ''}</div>
    <div class="two"><label class="field">Discount (${esc(cur)})<input id="coDisc" inputmode="decimal" value="0"></label><label class="field">Tip (${esc(cur)})<input id="coTip" inputmode="decimal" value="0"></label></div>
    <div id="coSum"></div>
    <div id="coPays" class="stack">${payRow()}</div>
    <div class="row"><button type="button" class="btn ghost sm" id="coSplit">Split payment</button><span class="small mute" id="coLeft" role="status"></span></div>
    <label class="field">Note <span class="hint">optional</span><input name="note" maxlength="160"></label>
    <p class="err" role="alert"></p>
    <div class="row"><button class="btn go">Take payment</button><button type="button" class="btn ghost" data-close>Cancel</button></div></form>`);
  const f = $('#fCo'), requestId = reqId();
  const add = (list, id, kind) => {
    const x = list.find((y) => y.id === Number(id)); if (!x) return;
    const same = extra.find((y) => y.kind === kind && y.id === x.id);
    if (same) same.qty++; else extra.push({ kind, id: x.id, name: x.name, unit: x.price, qty: 1 });
    draw();
  };
  $('#coSvc')?.addEventListener('change', (e) => { add(services, e.target.value, 'service'); e.target.value = ''; });
  $('#coProd')?.addEventListener('change', (e) => { add(products, e.target.value, 'product'); e.target.value = ''; });
  f.addEventListener('click', (e) => { const rm = e.target.closest('[data-rm]'); if (rm) { extra.splice(Number(rm.dataset.rm), 1); draw(); } });
  f.addEventListener('input', (e) => { if (e.target.name === 'amount') e.target.dataset.touched = 1; draw(); });
  f.addEventListener('change', (e) => { if (e.target.name === 'method') e.target.closest('.co-pay').querySelector('.co-gift').hidden = e.target.value !== 'gift_card'; });
  $('#coSplit').addEventListener('click', () => { if ($$('#coPays .co-pay').length < 5) { $('#coPays').insertAdjacentHTML('beforeend', payRow()); $$('#coPays [name=amount]').forEach((i) => { i.dataset.touched = 1; }); draw(); } });
  draw();
  f.addEventListener('submit', (e) => {
    e.preventDefault();
    const payments = $$('#coPays .co-pay').map((r) => ({ method: r.querySelector('[name=method]').value, amount: toPaisa(r.querySelector('[name=amount]').value), giftCode: r.querySelector('[name=giftCode]').value || undefined }))
      .filter((p) => p.amount > 0);
    busy(f.querySelector('button.go'), async () => {
      const { sale } = await api('POST', '/api/checkout', {
        bookingId: b?.id, items: extra.map((x) => (x.kind === 'service' ? { kind: 'service', serviceId: x.id, qty: x.qty } : { kind: 'product', productId: x.id, qty: x.qty })),
        discount: toPaisa($('#coDisc').value || 0), tip: toPaisa($('#coTip').value || 0), payments, note: f.elements.note.value, requestId,
      });
      closeDialog(); toast(`Paid: ${money(sale.total, cur)}. Thank you!`); onDone(sale);
    }).catch(errTo(f));
  });
}

// ---------- a customer's record ----------
export const SEGMENT_NAME = { new: 'New', regular: 'Regulars', vip: 'VIP', lapsed: 'Not seen in 60 days', birthday: 'Birthday this week' };
export function customerForm(c) {
  return `<form class="stack" id="fCust"><div class="two"><label class="field">Name<input name="name" required maxlength="60" value="${esc(c.name)}"></label>
      <label class="field">Phone<input name="phone" type="tel" maxlength="20" value="${esc(c.phone)}"></label></div>
    <div class="two"><label class="field">Birthday<input name="birthday" type="date" value="${esc(c.birthday || '')}"></label>
      <label class="field">Gender<select name="gender">${[['', 'Not said'], ['female', 'Female'], ['male', 'Male'], ['other', 'Other']].map(([k, l]) => `<option value="${k}" ${c.gender === k ? 'selected' : ''}>${l}</option>`).join('')}</select></label></div>
    <label class="field">Tags <span class="hint">commas between</span><input name="tags" maxlength="200" value="${esc((c.tags || []).join(', '))}"></label>
    <label class="field">Notes <span class="hint">only your team sees these</span><textarea name="notes" maxlength="2000" rows="3">${esc(c.notes || '')}</textarea></label>
    <p class="err" role="alert"></p><button class="btn go">Save</button></form>`;
}
export function bindCustomerForm(id, onDone) {
  const f = $('#fCust');
  f.addEventListener('submit', (e) => {
    e.preventDefault();
    busy(f.querySelector('button.go'), async () => { await api('PATCH', `/api/owner/customers/${id}`, formData(f)); toast('Saved.'); onDone(); }).catch(errTo(f));
  });
}
export function newCustomerDialog(shop, onDone) {
  openDialog(`<form class="stack" id="fNewC"><h2>Add a ${esc(word(shop).toLowerCase())}</h2>
    <div class="two"><label class="field">Name<input name="name" required maxlength="60"></label><label class="field">Phone<input name="phone" type="tel" maxlength="20"></label></div>
    <p class="err" role="alert"></p><div class="row"><button class="btn go">Add</button><button type="button" class="btn ghost" data-close>Cancel</button></div></form>`);
  const f = $('#fNewC');
  f.addEventListener('submit', (e) => {
    e.preventDefault();
    busy(f.querySelector('button.go'), async () => { const r = await api('POST', '/api/owner/customers', formData(f)); closeDialog(); onDone(r.id); }).catch(errTo(f));
  });
}

// ---------- how the business runs ----------
const PERMS = [['bookings', 'Bookings'], ['customers', 'Customers'], ['checkout', 'Checkout'], ['menu', 'Menu & products'], ['team', 'Team'], ['settings', 'Settings'], ['finance', 'Money reports'], ['marketing', 'Deals & rewards']];
const MODES = { solo: 'Solo: just me', reception: 'Reception: the desk books for the team', team: 'Team: everyone has their own login' };

export async function businessPanel(box, { me, catalog, refresh }) {
  const biz = await api('GET', '/api/owner/business');
  const s = biz.shop, cur = s.currency, owner = me.role === 'owner';
  const unpriced = catalog.services.filter((x) => !x.price_set).length;
  box.innerHTML = `
    ${unpriced ? `<p class="tag warn">${plural(unpriced, 'service')} still ha${unpriced === 1 ? 's' : 've'} a suggested price. Check each one and save it to confirm.</p>` : ''}
    <form class="card stack" id="fBiz"><h2>How you work</h2>
      <div class="two"><label class="field">Team<select name="teamMode">${Object.entries(MODES).map(([k, l]) => `<option value="${k}" ${s.teamMode === k ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
        <label class="field">You call them<select name="word">${Object.entries(WORD).map(([k, l]) => `<option value="${k}" ${s.word === k ? 'selected' : ''}>${l}s</option>`).join('')}</select></label></div>
      <div class="two"><label class="field">Gap after each appointment (min)<input name="bufferMin" type="number" min="0" max="120" value="${s.bufferMin}"></label>
        <label class="field">Book at least (hours ahead)<input name="noticeH" type="number" min="0" max="168" step="0.5" value="${s.noticeMin / 60}"></label></div>
      <div class="two"><label class="field">Bookings per person per day <span class="hint">0 = no limit</span><input name="maxPerDay" type="number" min="0" max="20" value="${s.maxPerDay}"></label>
        <label class="field">Reminder before (hours)<input name="reminderHours" type="number" min="0" max="72" value="${s.reminderHours}"></label></div>
      ${owner ? `<div class="field">What your staff may do<div class="tbl-wrap"><table class="tbl perms"><thead><tr><th></th><th>Manager</th><th>Receptionist</th></tr></thead><tbody>
        ${PERMS.map(([k, l]) => `<tr><td>${l}</td>${['manager', 'receptionist'].map((r) => `<td class="center"><input type="checkbox" data-perm="${r}.${k}" aria-label="${l}: ${r}" ${biz.perms[r]?.[k] ? 'checked' : ''}></td>`).join('')}</tr>`).join('')}</tbody></table></div></div>` : ''}
      <p class="err" role="alert"></p><button class="btn go">Save</button></form>
    ${owner ? `<div class="card stack"><div class="h-row"><h2>Desk logins</h2><button class="btn go sm" id="addLogin">Add login</button></div>
      <div class="list">${biz.logins.map((u) => `<div class="item"><span class="grow"><strong>${esc(u.name)}</strong> <span class="tag">${esc(u.role)}</span>${u.active ? '' : ' <span class="tag warn">Off</span>'}<br><span class="small mute">${esc(u.email)}</span></span>
        <button class="btn ghost sm" data-login="${u.id}" data-on="${u.active ? 0 : 1}">${u.active ? 'Switch off' : 'Switch on'}</button></div>`).join('') || '<p class="mute small">Managers and receptionists sign in with their own username.</p>'}</div></div>` : ''}
    <div class="card stack"><div class="h-row"><h2>Categories</h2><button class="btn go sm" id="addCat">Add</button></div>
      <div class="list">${catalog.categories.map((c) => `<div class="item"><span class="grow">${esc(c.name)} <span class="small mute">${plural(catalog.services.filter((x) => x.category_id === c.id).length, 'service')}</span></span><button class="btn ghost sm" data-cat="${c.id}">Rename</button><button class="btn ghost sm" data-delcat="${c.id}">Remove</button></div>`).join('') || '<p class="mute small">Group the menu, for example Hair, Nails, Massage.</p>'}</div></div>
    <div class="card stack"><div class="h-row"><h2>Products</h2><button class="btn go sm" id="addProd">Add</button></div>
      <div class="list">${catalog.products.map((p) => `<div class="item">${p.photo ? `<img class="thumb" src="${photoUrl('/api/public', p)}" alt="">` : ''}<span class="grow"><strong>${esc(p.name)}</strong> ${p.active ? '' : '<span class="tag">Hidden</span>'}<br><span class="small mute">${esc(priceOr(p.price, cur))}</span></span>
        <span class="tag ${p.stock <= p.low_stock ? 'warn' : ''}">${p.stock} in stock</span><button class="btn ghost sm" data-stock="${p.id}">Stock</button><button class="btn ghost sm" data-photo="${p.id}">Photo</button><button class="btn ghost sm" data-prod="${p.id}">Edit</button></div>`).join('') || '<p class="mute small">Things you sell at the counter. Stock goes down at checkout.</p>'}</div></div>
    <div class="card stack"><h2>Working hours</h2><p class="small mute">Each person's days and hours, if not the same as the business's.</p>
      <div class="list">${catalog.barbers.filter((b) => b.active).map((b) => `<div class="item"><span class="grow"><strong>${esc(b.name)}</strong><br><span class="small mute">${b.work ? `${b.work.days.map((d) => ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][d]).join(', ')} · ${hm(b.work.open)}–${hm(b.work.close)}` : 'Business hours'}</span></span><button class="btn ghost sm" data-work="${b.id}">Change</button></div>`).join('')}</div></div>`;

  const f = $('#fBiz', box);
  f.addEventListener('submit', (e) => {
    e.preventDefault();
    const d = formData(f);
    const body = { teamMode: d.teamMode, word: d.word, bufferMin: Number(d.bufferMin), noticeMin: Math.round(Number(d.noticeH) * 60), maxPerDay: Number(d.maxPerDay), reminderHours: Number(d.reminderHours) };
    if (owner) {
      body.perms = { manager: {}, receptionist: {} };
      for (const c of $$('[data-perm]', f)) { const [r, k] = c.dataset.perm.split('.'); body.perms[r][k] = c.checked; }
    }
    busy(f.querySelector('button.go'), async () => { await api('PUT', '/api/owner/business', body); toast('Saved.'); await refresh(); }).catch(errTo(f));
  });
  const simple = (title, fields, url, method, mapper = (x) => x) => {
    openDialog(`<form class="stack" id="fSimple"><h2>${title}</h2>${fields}<p class="err" role="alert"></p><div class="row"><button class="btn go">Save</button><button type="button" class="btn ghost" data-close>Cancel</button></div></form>`);
    const g = $('#fSimple');
    g.addEventListener('submit', (e) => { e.preventDefault(); busy(g.querySelector('button.go'), async () => { await api(method, url, mapper(formData(g))); closeDialog(); toast('Saved.'); await refresh(); }).catch(errTo(g)); });
  };
  const F = (n, l, v = '', a = '') => `<label class="field">${l}<input name="${n}" value="${esc(v)}" ${a}></label>`;
  box.addEventListener('click', async (e) => {
    const t = e.target.closest('button'); if (!t) return;
    const ds = t.dataset;
    if (t.id === 'addLogin') simple('Add a desk login', `<label class="field">Role<select name="role"><option value="receptionist">Receptionist</option><option value="manager">Manager</option></select></label>${F('name', 'Name', '', 'required maxlength="60"')}${F('email', 'Username or email', '', 'maxlength="254" autocapitalize="none" autocomplete="off" required')}${F('password', 'Temporary password', '', 'required minlength="10" autocomplete="off"')}<p class="hint small">They choose their own password the first time they sign in.</p>`, '/api/owner/logins', 'POST');
    else if (ds.login) busy(t, async () => { await api('PATCH', `/api/owner/logins/${ds.login}`, { active: ds.on === '1' }); await refresh(); }).catch((x) => toast(x.message, true));
    else if (t.id === 'addCat') simple('Add a category', F('name', 'Name', '', 'required maxlength="40"') + F('nameNe', 'Name in Nepali <span class="hint">optional</span>', '', 'maxlength="40"'), '/api/owner/categories', 'POST');
    else if (ds.cat) { const c = catalog.categories.find((x) => x.id === Number(ds.cat)); simple('Rename category', F('name', 'Name', c.name, 'required maxlength="40"') + F('nameNe', 'Name in Nepali', c.name_ne, 'maxlength="40"'), `/api/owner/categories/${c.id}`, 'PATCH'); }
    else if (ds.delcat) busy(t, async () => { await api('DELETE', `/api/owner/categories/${ds.delcat}`); toast('Removed. Its services stay on the menu.'); await refresh(); }).catch((x) => toast(x.message, true));
    else if (t.id === 'addProd') simple('Add a product', F('name', 'Name', '', 'required maxlength="60"') + `<div class="two">${F('price', `Price (${esc(cur)})`, '', 'inputmode="decimal" required')}${F('stock', 'In stock', '0', 'type="number" min="0"')}</div>${F('lowStock', 'Warn when down to', '3', 'type="number" min="0"')}`,
      '/api/owner/products', 'POST', (d) => ({ ...d, price: toPaisa(d.price), stock: Number(d.stock), lowStock: Number(d.lowStock) }));
    else if (ds.prod) {
      const p = catalog.products.find((x) => x.id === Number(ds.prod));
      simple('Edit product', F('name', 'Name', p.name, 'required maxlength="60"') + `<div class="two">${F('price', `Price (${esc(cur)})`, rupees(p.price), 'inputmode="decimal" required')}${F('lowStock', 'Warn when down to', p.low_stock, 'type="number" min="0"')}</div><label class="check"><input type="checkbox" name="active" ${p.active ? 'checked' : ''}> For sale</label>`,
        `/api/owner/products/${p.id}`, 'PATCH', (d) => ({ ...d, price: toPaisa(d.price), lowStock: Number(d.lowStock), active: !!d.active }));
    } else if (ds.photo) {
      const p = catalog.products.find((x) => x.id === Number(ds.photo));
      photoDialog({ name: p.name, src: p.photo && photoUrl('/api/public', p), path: `/api/owner/products/${p.id}/photo`, onDone: refresh });
    } else if (ds.stock) {
      simple('Stock', `<label class="field">What happened<select name="reason"><option value="restock">A delivery came in</option><option value="adjust">I counted again (+ or −)</option></select></label>${F('delta', 'How many', '', 'type="number" required')}`,
        `/api/owner/products/${ds.stock}/stock`, 'POST', (d) => ({ reason: d.reason, delta: Number(d.delta) }));
    } else if (ds.work) {
      const b = catalog.barbers.find((x) => x.id === Number(ds.work)), w = b.work || { days: [0, 1, 2, 3, 4, 5, 6].filter((d) => !s.closedDays.includes(d)), open: s.open, close: s.close };
      openDialog(`<form class="stack" id="fWork"><h2>${esc(b.name)}'s hours</h2>
        <div class="field">Works on<div class="days-pick">${[1, 2, 3, 4, 5, 6, 0].map((d) => `<label><input type="checkbox" name="days" data-multi="1" value="${d}" ${w.days.includes(d) ? 'checked' : ''}>${['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][d]}</label>`).join('')}</div></div>
        <div class="two">${F('open', 'From', hm(w.open), 'type="time" step="900" required')}${F('close', 'Until', hm(w.close), 'type="time" step="900" required')}</div>
        <p class="err" role="alert"></p><div class="row"><button class="btn go">Save</button><button type="button" class="btn ghost" id="workReset">Use business hours</button><button type="button" class="btn ghost" data-close>Cancel</button></div></form>`);
      const g = $('#fWork');
      const save = (work, btn) => busy(btn, async () => { await api('PUT', `/api/owner/barbers/${b.id}/work`, { work }); closeDialog(); toast('Saved.'); await refresh(); }).catch(errTo(g));
      g.addEventListener('submit', (e) => { e.preventDefault(); const d = formData(g); save({ days: (d.days || []).map(Number), open: d.open, close: d.close }, g.querySelector('button.go')); });
      $('#workReset').addEventListener('click', (e) => save(null, e.target));
    }
  });
}

// ---------- small tags for the desk card ----------
export const seriesNote = (b) => (b.series ? '<span class="tag teal" title="Part of a weekly series">Weekly</span>' : '');
export const stageTag = (b) => (b.status !== 'booked' ? '' : b.startedAt ? '<span class="tag ok">In service</span>' : b.arrivedAt ? '<span class="tag teal">Arrived</span>' : '');
