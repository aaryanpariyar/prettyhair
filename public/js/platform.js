// Platform Admin screens: clients, invoices, finance and plans. Money from the server is integer paisa.
import { $, esc, api, toast, openDialog, closeDialog, confirmBox, formData, busy, plural, when, niceDate, npr, toPaisa, rupees, downloadCsv, randomPassword, shareLogin } from './ui.js';

const KINDS = { barbershop: 'Barbershop', salon: 'Salon', spa: 'Spa', clinic: 'Clinic', gym: 'Gym', tutor: 'Tutor', other: 'Other' };
const STATUS = { active: ['ok', 'Active'], trial: ['teal', 'Trial'], suspended: ['warn', 'Suspended'], cancelled: ['', 'Cancelled'], archived: ['bad', 'Archived'] };
const METHODS = { cash: 'Cash', bank: 'Bank transfer', esewa: 'eSewa', khalti: 'Khalti', fonepay: 'Fonepay', other: 'Other' };
const COSTS = { hosting: 'Hosting', sms: 'SMS purchases', ads: 'Ads', salaries: 'Salaries', other: 'Other' };
const FEATURE_NAMES = { loyalty: 'Loyalty', deposits: 'Deposits', commission_reports: 'Commission reports', multi_branch: 'Multi-branch', custom_domain: 'Custom domain' };
const CHECKS = [['menu', 'Menu added'], ['staff', 'Staff added'], ['hours', 'Hours set'], ['shared', 'Booking page shared'], ['booked', 'First booking received']];
const statusTag = (s) => `<span class="tag ${STATUS[s]?.[0] ?? ''}">${STATUS[s]?.[1] ?? esc(s)}</span>`;
const invTag = (i) => i.status === 'void' ? '<span class="tag">Void</span>' : i.status === 'paid' ? '<span class="tag ok">Paid</span>'
  : i.overdue ? `<span class="tag bad">Overdue ${plural(i.daysLate, 'day')}</span>` : '<span class="tag teal">Open</span>';
const payTag = (p) => `<span class="tag ${{ paid: 'ok', pending: 'warn', failed: 'bad', refunded: '' }[p.status]}">${p.status[0].toUpperCase() + p.status.slice(1)}</span>`;
const pct = (x) => `${Math.round(x * 1000) / 10}%`;
const table = (head, rows, empty) => rows.length
  ? `<div class="tbl-wrap"><table class="tbl"><thead><tr>${head.map((h) => `<th>${h}</th>`).join('')}</tr></thead><tbody>${rows.join('')}</tbody></table></div>`
  : `<div class="empty"><p>${empty}</p></div>`;
const csvBtn = (k) => `<button class="btn ghost sm" data-p="csv" data-k="${k}">Download CSV</button>`;
const errOf = (f) => (x) => { f.querySelector('.err').textContent = x.message; };
// Bar widths are set from script: the Content-Security-Policy refuses inline style attributes.
const widths = () => document.querySelectorAll('[data-w]').forEach((el) => { el.style.width = el.dataset.w + '%'; });

export function platformViews({ VIEWS, paint, handle, go, loginUrl, pickShop, reloadShops }) {
  let list = [], plans = null, invoices = [], payments = [], fin = null, expenses = [], detail = null;
  let clientId = Number(sessionStorage.getItem('client')) || null;
  const csv = {}; // name -> () => [file, head, rows], for whatever is on screen
  const f = { q: '', status: 'open', plan: '', city: '', kind: '', overdue: false, idle: false, min: '' };
  const loadPlans = async () => (plans = await api('GET', '/api/admin/plans'));
  let presets = null;
  const loadPresets = async () => (presets = (await api('GET', '/api/admin/presets')).presets);

  // ---------- clients ----------
  VIEWS.clients = async () => {
    const [r] = await Promise.all([api('GET', '/api/admin/clients'), plans ? null : loadPlans()]);
    list = r.clients;
    const live = list.filter((c) => c.status !== 'archived');
    const opt = (k, xs, all) => `<select class="input" data-f="${k}"><option value="">${all}</option>${xs.map(([v, l]) => `<option value="${esc(v)}" ${String(f[k]) === String(v) ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>`;
    paint(`<div class="h-row"><div><h1>Salons</h1><p class="mute">Every salon on the platform, its plan and what it owes you.</p></div><button class="btn go" data-p="newClient">Add salon</button></div>
      <div class="figs">
        <div class="fig"><b>${live.filter((c) => c.status === 'active').length}</b><span>active</span></div>
        <div class="fig"><b>${live.filter((c) => c.status === 'trial').length}</b><span>on trial</span></div>
        <div class="fig"><b>${live.filter((c) => c.status === 'suspended').length}</b><span>suspended</span></div>
        <div class="fig ${live.some((c) => c.overdue) ? 'hot' : ''}"><b class="num">${esc(npr(live.reduce((s, c) => s + c.overdue, 0)))}</b><span>overdue</span></div>
      </div>
      <div class="filters">
        <input class="input" type="search" data-f="q" placeholder="Search name, owner, phone, tag" value="${esc(f.q)}">
        ${opt('status', [['open', 'Not archived'], ...Object.entries(STATUS).map(([k, v]) => [k, v[1]])], 'Any status')}
        ${opt('plan', plans.plans.map((p) => [p.name, p.name]), 'Any plan')}
        ${opt('city', [...new Set(list.map((c) => c.city).filter(Boolean))].sort().map((c) => [c, c]), 'Any city')}
        ${opt('kind', Object.entries(KINDS), 'Any type')}
        <input class="input" type="number" min="0" step="1" data-f="min" placeholder="Min Rs / month" value="${esc(f.min)}">
        <label class="check"><input type="checkbox" data-f="overdue" ${f.overdue ? 'checked' : ''}> Overdue</label>
        <label class="check"><input type="checkbox" data-f="idle" ${f.idle ? 'checked' : ''}> No owner sign-in for 14 days</label>
      </div>
      <div id="clientRows"></div>`);
    rows();
  };
  function filtered() {
    const q = f.q.trim().toLowerCase(), idleBefore = Date.now() - 14 * 864e5;
    return list.filter((c) => (!q || [c.name, c.slug, c.ownerName, c.phone, c.email, c.city, c.salesperson, ...c.tags].some((x) => String(x || '').toLowerCase().includes(q)))
      && (f.status === 'open' ? c.status !== 'archived' : !f.status || c.status === f.status)
      && (!f.plan || c.plan === f.plan) && (!f.city || c.city === f.city) && (!f.kind || c.kind === f.kind)
      && (!f.min || c.perMonth >= Number(f.min) * 100) && (!f.overdue || c.overdue > 0)
      && (!f.idle || !c.lastActive || Date.parse(c.lastActive) < idleBefore));
  }
  function rows() {
    const xs = filtered();
    csv.clients = () => ['clients.csv', ['Name', 'Web address', 'Type', 'City', 'Owner', 'Phone', 'Email', 'Tags', 'Salesperson', 'Status', 'Plan', 'Cycle', 'Rs per month', 'Overdue Rs', 'Last owner sign-in', 'Setup steps done', 'Joined'],
      xs.map((c) => [c.name, c.slug, KINDS[c.kind], c.city, c.ownerName, c.phone, c.email, c.tags.join('; '), c.salesperson, c.status, c.plan, c.cycle, c.perMonth / 100, c.overdue / 100,
        c.lastActive || '', CHECKS.filter(([k]) => c.checklist[k]).length, c.createdAt.slice(0, 10)])];
    const done = (c) => CHECKS.filter(([k]) => c.checklist[k]).length;
    $('#clientRows').innerHTML = `<div class="h-row"><p class="small mute">${plural(xs.length, 'salon')}</p>${csvBtn('clients')}</div>` + table(
      ['Business', 'Plan', 'Status', 'Rs / month', 'Overdue', 'Owner last in', 'Setup'],
      xs.map((c) => `<tr><td><button class="linkish" data-p="open" data-id="${c.id}"><strong>${esc(c.name)}</strong></button><br><span class="small mute">${esc(KINDS[c.kind])}${c.city ? ` · ${esc(c.city)}` : ''}${c.tags.length ? ` · ${c.tags.map(esc).join(', ')}` : ''}</span></td>
        <td>${esc(c.plan || '–')}${c.cycle === 'year' ? ' <span class="small mute">yearly</span>' : ''}</td><td>${statusTag(c.status)}</td>
        <td class="num">${c.perMonth ? esc(npr(c.perMonth)) : '–'}</td><td class="num">${c.overdue ? `<b class="bad-text">${esc(npr(c.overdue))}</b>` : '–'}</td>
        <td class="small">${c.lastActive ? esc(when(c.lastActive)) : '<span class="dim">Never</span>'}</td>
        <td><div class="meter" title="${done(c)} of 5 setup steps"><i data-s="${done(c)}" data-w="${done(c) * 20}"></i></div><span class="tiny mute">${done(c)}/5</span></td></tr>`),
      'No salons match.');
    widths();
  }

  async function clientDialog(c) {
    const isNew = !c;
    if (isNew) await loadPresets();
    c ??= { name: '', slug: '', kind: 'barbershop', ownerName: '', phone: '', email: '', address: '', city: '', panVat: '', notes: '', tags: [], salesperson: '', website: '' };
    const field = (label, name, v, attrs = '') => `<label class="field">${label}<input name="${name}" value="${esc(v)}" ${attrs}></label>`;
    openDialog(`<form class="stack" id="fClient"><h2>${isNew ? 'Add salon' : `Edit ${esc(c.name)}`}</h2>
      <div class="two">${field('Business name', 'name', c.name, 'required maxlength="60"')}
        ${isNew ? `<label class="field">Business type <span class="hint">sets their rules and a starting menu</span><select name="preset">${presets.map((p) => `<option value="${esc(p.code)}">${esc(p.name)}</option>`).join('')}</select></label>`
    : `<label class="field">Business type<select name="kind">${Object.entries(KINDS).map(([k, l]) => `<option value="${k}" ${k === c.kind ? 'selected' : ''}>${l}</option>`).join('')}</select></label>`}</div>
      ${field('Short name <span class="hint">used in links; leave empty to make one from the name</span>', 'slug', c.slug, 'maxlength="40" pattern="[a-z0-9-]*"')}
      ${field('Its own website <span class="hint">only if it runs this booking app; the owner then signs in there. Otherwise leave empty</span>', 'website', c.website, 'maxlength="200" inputmode="url"')}
      <div class="two">${field('Owner name', 'ownerName', c.ownerName, 'maxlength="60"')}${field('Phone', 'phone', c.phone, 'type="tel" maxlength="20"')}</div>
      <div class="two">${field('Email', 'email', c.email, 'type="email" maxlength="254"')}${field('PAN/VAT number', 'panVat', c.panVat, 'maxlength="20"')}</div>
      <div class="two">${field('Address', 'address', c.address, 'maxlength="160"')}${field('Area / city', 'city', c.city, 'maxlength="60"')}</div>
      <div class="two">${field('Tags <span class="hint">comma separated, e.g. pilot, founding customer</span>', 'tags', c.tags.join(', '), 'maxlength="300"')}${field('Salesperson', 'salesperson', c.salesperson, 'maxlength="60"')}</div>
      <label class="field">Notes<textarea name="notes" maxlength="2000" rows="3">${esc(c.notes)}</textarea></label>
      ${isNew ? `<fieldset class="stack card"><legend class="small mute">Plan</legend><div class="two">
          <label class="field">Plan<select name="planId">${plans.plans.filter((p) => p.active).map((p) => `<option value="${p.id}">${esc(p.name)}, ${esc(npr(p.monthly_paisa))}/month</option>`).join('')}</select></label>
          <label class="field">Billing<select name="cycle"><option value="month">Monthly</option><option value="year">Yearly (10 x monthly)</option></select></label></div>
          <label class="field">Free trial, days <span class="hint">0 bills the first period now</span><input name="trialDays" type="number" min="0" max="90" value="14"></label></fieldset>
        <fieldset class="stack card"><legend class="small mute">The owner's login. You can send it on WhatsApp after saving</legend><div class="two">
          ${field('Owner username or email', 'ownerEmail', '', 'maxlength="254" autocapitalize="none" autocomplete="off"')}
          ${field('Temporary password <span class="hint">10+ characters; they change it on first sign-in</span>', 'ownerPassword', randomPassword(), 'minlength="10" autocomplete="off"')}</div></fieldset>` : ''}
      <p class="err" role="alert"></p>
      <div class="row"><button class="btn go">Save</button><button type="button" class="btn ghost" data-close>Cancel</button></div></form>`);
    const fm = $('#fClient');
    fm.addEventListener('submit', (e) => {
      e.preventDefault();
      const d = formData(fm);
      if (isNew) { d.planId = Number(d.planId); d.trialDays = Number(d.trialDays); if (!d.ownerEmail) { delete d.ownerEmail; delete d.ownerPassword; } }
      busy(fm.querySelector('button.go'), async () => {
        if (isNew) { const r = await api('POST', '/api/admin/clients', d); clientId = r.id; sessionStorage.setItem('client', r.id); }
        else await api('PATCH', `/api/admin/clients/${c.id}`, d);
        closeDialog(); toast(isNew ? 'Salon added.' : 'Saved.'); await reloadShops(); go('client');
        if (d.ownerEmail) shareLogin({ name: d.ownerName || d.name, login: d.ownerEmail, password: d.ownerPassword, phone: d.phone, url: loginUrl(clientId) });
      }).catch(errOf(fm));
    });
  }

  // ---------- one client ----------
  VIEWS.client = async () => {
    if (!clientId) return go('clients');
    const [d, l] = await Promise.all([api('GET', `/api/admin/clients/${clientId}`), api('GET', '/api/admin/clients'), plans ? null : loadPlans()]);
    detail = d;
    const c = d.client, s = d.subscription, row = l.clients.find((x) => x.id === c.id);
    const done = CHECKS.filter(([k]) => row.checklist[k]).length;
    const kv = (k, v) => (v ? `<dt>${k}</dt><dd>${v}</dd>` : '');
    const subLines = s ? [
      kv('Plan', `${esc(s.plan)}, ${s.cycle === 'year' ? 'yearly' : 'monthly'}`), kv('Status', statusTag(s.status)),
      kv('Price per cycle', esc(npr(s.cyclePrice)) + (s.customPaisa != null ? ` <span class="tag teal">custom${s.customUntil ? ` until ${esc(niceDate(s.customUntil, { year: 'numeric' }))}` : ''}</span>` : '')),
      kv('Per month', esc(npr(s.perMonth))), kv('Trial ends', s.status === 'trial' && s.trialEnds && esc(niceDate(s.trialEnds, { year: 'numeric' }))),
      kv('Next invoice', s.nextInvoiceOn ? esc(niceDate(s.nextInvoiceOn, { year: 'numeric' })) : s.status === 'cancelled' ? '' : '<span class="tag warn">Not set: nothing is invoiced</span>'),
      kv('Free months left', s.freeMonths || ''), kv('Extra branches', s.extraBranches || ''),
      kv('Limits', `${s.limits.staff} staff, ${s.limits.branches} branch${s.limits.branches === 1 ? '' : 'es'}, ${s.limits.sms} SMS a month`),
      kv('Features', s.features.map((x) => esc(FEATURE_NAMES[x])).join(', ') || 'Core booking only'),
    ].join('') : '';
    csv.invoices = () => invoiceCsv(d.invoices, `${c.slug}-invoices.csv`);
    csv.payments = () => paymentCsv(d.payments, `${c.slug}-payments.csv`);
    paint(`<div class="h-row"><div><p class="eyebrow"><button class="linkish" data-go="clients">Salons</button></p><h1>${esc(c.name)} ${statusTag(c.status)}</h1>
        <p class="small mute">/${esc(c.slug)} · joined ${esc(niceDate(c.createdAt.slice(0, 10), { year: 'numeric' }))}</p></div>
      <div class="acts"><button class="btn ghost sm" data-p="edit">Edit profile</button><button class="btn ghost sm" data-p="support">Log in as this business</button>
        ${c.status === 'archived' ? '' : `<button class="btn ghost sm" data-p="work">Work on its shop</button>`}
        ${c.status === 'archived' ? (c.canRestore ? '<button class="btn ghost sm" data-p="status" data-k="restore">Restore</button>' : '')
          : c.status === 'suspended' ? '<button class="btn ghost sm" data-p="status" data-k="reactivate">Reactivate</button>' : '<button class="btn ghost sm" data-p="status" data-k="suspend">Suspend</button>'}
        ${c.status === 'archived' ? '' : '<button class="btn danger sm" data-p="status" data-k="archive">Archive</button>'}</div></div>
      ${c.status === 'archived' ? `<p class="tag bad">Archived ${esc(when(c.archivedAt))}. ${c.canRestore ? 'It can be restored for 30 days.' : 'The 30-day restore window has passed; the data is kept.'}</p>` : ''}
      <div class="grid2">
        <div class="card stack"><h2>Profile</h2><dl class="kv">
          ${kv('Type', esc(KINDS[c.kind]))}${kv('Owner', esc(c.ownerName))}${kv('Phone', esc(c.phone))}${kv('Email', esc(c.email))}${kv('Address', esc([c.address, c.city].filter(Boolean).join(', ')))}
          ${kv('PAN/VAT', esc(c.panVat))}${kv('Tags', c.tags.map((t) => `<span class="tag">${esc(t)}</span>`).join(' '))}${kv('Salesperson', esc(c.salesperson))}
          ${kv('Website', esc(c.website))}${kv('Owner logins', d.owners.map((o) => `${esc(o.email)}${o.active ? '' : ' (disabled)'}`).join('<br>') || '<span class="dim">None yet: add one under Users</span>')}</dl>
          ${c.notes ? `<p class="small">${esc(c.notes)}</p>` : ''}</div>
        <div class="card stack"><h2>Getting started <span class="small mute">${done} of 5</span></h2>
          <div class="meter big"><i data-s="${done}" data-w="${done * 20}"></i></div>
          <ul class="checks">${CHECKS.map(([k, label]) => `<li class="${row.checklist[k] ? 'ok' : ''}">${label}<span class="sr">${row.checklist[k] ? ': done' : ': not yet'}</span></li>`).join('')}</ul></div>
        <div class="card stack"><div class="h-row"><h2>Subscription</h2><button class="btn ghost sm" data-p="sub">Change</button></div>${s ? `<dl class="kv">${subLines}</dl>` : '<p class="mute">No subscription yet.</p>'}</div>
      </div>
      <div class="h-row section"><h2>Invoices</h2><div class="acts">${csvBtn('invoices')}<button class="btn go sm" data-p="oneoff">New invoice</button></div></div>
      ${invoiceTable(d.invoices, false)}
      <div class="h-row section"><h2>Payments</h2>${csvBtn('payments')}</div>
      ${paymentTable(d.payments)}`);
    widths();
  };

  function subDialog() {
    const s = detail.subscription ?? { planId: plans.plans[0].id, cycle: 'month', status: 'active', unlocks: [], freeMonths: 0, extraBranches: 0 };
    openDialog(`<form class="stack" id="fSub"><h2>Subscription</h2>
      <div class="two"><label class="field">Plan<select name="planId">${plans.plans.map((p) => `<option value="${p.id}" ${p.id === s.planId ? 'selected' : ''}>${esc(p.name)}${p.active ? '' : ' (retired)'}</option>`).join('')}</select></label>
        <label class="field">Billing<select name="cycle"><option value="month" ${s.cycle === 'month' ? 'selected' : ''}>Monthly</option><option value="year" ${s.cycle === 'year' ? 'selected' : ''}>Yearly</option></select></label></div>
      <div class="two"><label class="field">Status<select name="status">${['trial', 'active', 'cancelled'].map((x) => `<option value="${x}" ${x === s.status ? 'selected' : ''}>${STATUS[x][1]}</option>`).join('')}</select></label>
        <label class="field">Trial ends<input name="trialEnds" type="date" value="${esc(s.trialEnds || '')}"></label></div>
      <label class="field">Next invoice on <span class="hint">the first day of the next period to bill; empty means nothing is invoiced. A date today or earlier bills now.</span><input name="nextInvoiceOn" type="date" value="${esc(s.nextInvoiceOn || '')}"></label>
      <div class="two"><label class="field">Custom price per cycle, Rs <span class="hint">empty uses the plan's price</span><input name="custom" inputmode="decimal" value="${esc(rupees(s.customPaisa))}"></label>
        <label class="field">Custom price until <span class="hint">a founding price lock; empty means for good</span><input name="customUntil" type="date" value="${esc(s.customUntil || '')}"></label></div>
      <div class="two"><label class="field">Free months<input name="freeMonths" type="number" min="0" max="36" value="${s.freeMonths}"></label>
        <label class="field">Extra branches<input name="extraBranches" type="number" min="0" max="50" value="${s.extraBranches}"></label></div>
      <div class="field">Unlocked on top of the plan<div class="days-pick">${plans.features.map((x) => `<label><input type="checkbox" name="unlock" value="${x}" ${s.unlocks.includes(x) ? 'checked' : ''}>${FEATURE_NAMES[x]}</label>`).join('')}</div></div>
      <p class="small mute">Changes apply from the next invoice; there is no part-month pricing.</p>
      <p class="err" role="alert"></p>
      <div class="row"><button class="btn go">Save</button><button type="button" class="btn ghost" data-close>Cancel</button></div></form>`);
    const fm = $('#fSub');
    fm.addEventListener('submit', (e) => {
      e.preventDefault();
      const el = fm.elements, custom = el.custom.value.trim();
      const body = { planId: Number(el.planId.value), cycle: el.cycle.value, status: el.status.value, trialEnds: el.trialEnds.value || null, nextInvoiceOn: el.nextInvoiceOn.value || null,
        customPaisa: custom ? toPaisa(custom) : null, customUntil: el.customUntil.value || null, freeMonths: Number(el.freeMonths.value), extraBranches: Number(el.extraBranches.value),
        unlocks: [...fm.querySelectorAll('[name=unlock]:checked')].map((x) => x.value) };
      if (Number.isNaN(body.customPaisa)) return errOf(fm)(new Error('Write the custom price like 999 or 999.50.'));
      busy(fm.querySelector('button.go'), async () => {
        const r = await api('PUT', `/api/admin/clients/${clientId}/subscription`, body);
        closeDialog(); toast(r.invoiced ? `Saved. ${plural(r.invoiced, 'invoice')} made.` : 'Saved.'); await VIEWS.client();
      }).catch(errOf(fm));
    });
  }

  // ---------- invoices and payments ----------
  const invoiceCsv = (xs, file) => [file, ['Number', 'Client', 'Kind', 'Period start', 'Period end', 'Issued', 'Due', 'Subtotal Rs', 'Discount Rs', 'VAT Rs', 'Total Rs', 'Paid Rs', 'Balance Rs', 'Status', 'Days late'],
    xs.map((i) => [i.number, i.shop, i.kind, i.periodStart || '', i.periodEnd || '', i.issuedOn, i.dueOn, i.subtotal / 100, i.discount / 100, i.vat / 100, i.total / 100, i.paid / 100, i.balance / 100, i.overdue ? 'overdue' : i.status, i.daysLate])];
  const paymentCsv = (xs, file) => [file, ['Date', 'Client', 'Invoice', 'Amount Rs', 'Method', 'Reference', 'Status', 'Note', 'Recorded by'],
    xs.map((p) => [p.paidOn, p.shop, p.number || '', p.amount / 100, METHODS[p.method], p.reference, p.status, p.note, p.by || ''])];
  const invoiceTable = (xs, withClient) => table(
    ['Invoice', ...(withClient ? ['Client'] : []), 'For', 'Due', 'Total', 'Balance', 'Status', ''],
    xs.map((i) => `<tr><td><strong>${esc(i.number)}</strong><br><span class="small mute">${esc(niceDate(i.issuedOn))}</span></td>
      ${withClient ? `<td><button class="linkish" data-p="open" data-id="${i.shopId}">${esc(i.shop)}</button></td>` : ''}
      <td class="small">${i.periodStart ? `${esc(niceDate(i.periodStart))} – ${esc(niceDate(i.periodEnd))}` : 'One-off'}${i.discount ? `<br><span class="mute">${esc(i.discountNote || 'Discount')}</span>` : ''}</td>
      <td class="small">${esc(niceDate(i.dueOn))}</td><td class="num">${esc(npr(i.total))}${i.vat ? '<br><span class="tiny mute">incl. VAT</span>' : ''}</td>
      <td class="num">${i.balance ? esc(npr(i.balance)) : '–'}</td><td>${invTag(i)}</td>
      <td><div class="acts"><a class="btn ghost sm" href="/api/admin/invoices/${i.id}/pdf" download>PDF</a>
        ${i.status === 'open' ? `<button class="btn ghost sm" data-p="pay" data-id="${i.id}">Record payment</button>` : ''}
        ${i.status !== 'void' && !i.paid ? `<button class="btn ghost sm" data-p="void" data-id="${i.id}">Void</button>` : ''}</div></td></tr>`),
    'No invoices yet.');
  const paymentTable = (xs) => table(['Date', 'Client', 'Invoice', 'Amount', 'Method', 'Status', ''],
    xs.map((p) => `<tr><td class="small">${esc(niceDate(p.paidOn))}</td><td>${esc(p.shop)}</td><td class="small">${esc(p.number || '')}</td><td class="num">${esc(npr(p.amount))}</td>
      <td class="small">${METHODS[p.method]}${p.reference ? `<br><span class="mute">${esc(p.reference)}</span>` : ''}${p.note ? `<br><span class="mute">${esc(p.note)}</span>` : ''}</td><td>${payTag(p)}</td>
      <td><div class="acts">${p.status === 'pending' ? `<button class="btn ghost sm" data-p="payset" data-k="paid" data-id="${p.id}">Received</button><button class="btn ghost sm" data-p="payset" data-k="failed" data-id="${p.id}">Failed</button>`
        : p.status === 'paid' ? `<button class="btn ghost sm" data-p="payset" data-k="refunded" data-id="${p.id}">Refund</button>` : ''}</div></td></tr>`),
    'No payments recorded yet.');

  let invStatus = '';
  VIEWS.invoices = async () => {
    const [i, p] = await Promise.all([api('GET', '/api/admin/invoices'), api('GET', '/api/admin/payments')]);
    invoices = i.invoices; payments = p.payments;
    const shown = invoices.filter((x) => !invStatus || (invStatus === 'overdue' ? x.overdue : x.status === invStatus && !(invStatus === 'open' && x.overdue)));
    csv.invoices = () => invoiceCsv(shown, 'invoices.csv');
    csv.payments = () => paymentCsv(payments, 'payments.csv');
    paint(`<div class="h-row"><div><h1>Invoices</h1><p class="mute">Subscription invoices are made automatically every hour as each period starts. Payments are recorded by hand until the payment gateways arrive.</p></div>
        <button class="btn go" data-p="run">Invoice due periods now</button></div>
      <div class="filters"><select class="input" id="invStatus">${[['', 'All'], ['open', 'Open, not yet due'], ['overdue', 'Overdue'], ['paid', 'Paid'], ['void', 'Void']].map(([k, l]) => `<option value="${k}" ${k === invStatus ? 'selected' : ''}>${l}</option>`).join('')}</select>${csvBtn('invoices')}</div>
      ${invoiceTable(shown, true)}
      <div class="h-row section"><h2>Payments</h2>${csvBtn('payments')}</div>
      ${paymentTable(payments)}`);
    $('#invStatus').addEventListener('change', (e) => { invStatus = e.target.value; VIEWS.invoices().catch(handle); });
  };
  // The same invoice and payment buttons appear on a client's page and on the Invoices page.
  const onClient = () => !!document.querySelector('[data-p="sub"]');
  const refresh = () => (onClient() ? VIEWS.client() : VIEWS.invoices());

  function payDialog(inv) {
    openDialog(`<form class="stack" id="fPay"><h2>Record payment</h2><p class="mute">${esc(inv.number)} for ${esc(inv.shop)}: ${esc(npr(inv.balance))} still owed.</p>
      <div class="two"><label class="field">Amount, Rs<input name="amount" inputmode="decimal" required value="${esc(rupees(inv.balance))}"></label>
        <label class="field">Date<input name="paidOn" type="date" required value="${new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kathmandu' })}"></label></div>
      <div class="two"><label class="field">Method<select name="method">${Object.entries(METHODS).map(([k, l]) => `<option value="${k}">${l}</option>`).join('')}</select></label>
        <label class="field">Reference number <span class="hint">needed for bank, eSewa, Khalti and Fonepay</span><input name="reference" maxlength="80"></label></div>
      <label class="check"><input type="checkbox" name="pending"> Not confirmed yet (pending)</label>
      <label class="field">Note <span class="hint">optional</span><input name="note" maxlength="160"></label>
      <p class="err" role="alert"></p>
      <div class="row"><button class="btn go">Save</button><button type="button" class="btn ghost" data-close>Cancel</button></div></form>`);
    const fm = $('#fPay');
    fm.addEventListener('submit', (e) => {
      e.preventDefault();
      const d = formData(fm), amountPaisa = toPaisa(d.amount);
      if (Number.isNaN(amountPaisa)) return errOf(fm)(new Error('Write the amount like 1699 or 1699.50.'));
      busy(fm.querySelector('button.go'), async () => {
        await api('POST', '/api/admin/payments', { invoiceId: inv.id, amountPaisa, paidOn: d.paidOn, method: d.method, reference: d.reference, note: d.note, status: d.pending ? 'pending' : 'paid' });
        closeDialog(); toast('Payment recorded.'); await refresh();
      }).catch(errOf(fm));
    });
  }

  function oneoffDialog() {
    openDialog(`<form class="stack" id="fInv"><h2>New invoice for ${esc(detail.client.name)}</h2><p class="small mute">For an add-on, setup work or anything outside the plan. VAT is added if it is switched on under Plans.</p>
      <label class="field">What<select name="what">${plans.addons.map((a) => `<option value="${a.id}">${esc(a.name)}, ${esc(npr(a.price_paisa))}${a.monthly ? ' a month' : ''}</option>`).join('')}<option value="">Something else</option></select></label>
      <div class="two"><label class="field">Quantity<input name="qty" type="number" min="1" max="1000" value="1"></label>
        <label class="field" id="ownPrice" hidden>Price each, Rs<input name="price" inputmode="decimal"></label></div>
      <label class="field" id="ownText" hidden>Description<input name="description" maxlength="120"></label>
      <label class="field">Note on the invoice <span class="hint">optional</span><input name="note" maxlength="200"></label>
      <p class="err" role="alert"></p>
      <div class="row"><button class="btn go">Create invoice</button><button type="button" class="btn ghost" data-close>Cancel</button></div></form>`);
    const fm = $('#fInv'), el = fm.elements;
    const sync = () => { $('#ownPrice').hidden = $('#ownText').hidden = !!el.what.value; };
    el.what.addEventListener('change', sync); sync();
    fm.addEventListener('submit', (e) => {
      e.preventDefault();
      const qty = Number(el.qty.value);
      const line = el.what.value ? { addonId: Number(el.what.value), qty } : { description: el.description.value, qty, unitPaisa: toPaisa(el.price.value) };
      if (Number.isNaN(line.unitPaisa)) return errOf(fm)(new Error('Write the price like 600 or 600.50.'));
      busy(fm.querySelector('button.go'), async () => {
        await api('POST', '/api/admin/invoices', { shopId: clientId, lines: [line], note: el.note.value });
        closeDialog(); toast('Invoice created.'); await VIEWS.client();
      }).catch(errOf(fm));
    });
  }

  // ---------- finance ----------
  let finMonths = 12;
  VIEWS.finance = async () => {
    [fin, { expenses }] = await Promise.all([api('GET', `/api/admin/finance?months=${finMonths}`), api('GET', '/api/admin/expenses')]);
    const n = fin.now, max = Math.max(1, ...fin.months.map((m) => m.mrr)), ms = [...fin.months].reverse();
    const mLabel = (m) => new Date(m + '-01T00:00:00Z').toLocaleDateString('en-GB', { timeZone: 'UTC', month: 'short', year: '2-digit' });
    csv.mrr = () => ['mrr.csv', ['Month', 'MRR Rs', 'New Rs', 'Expansion Rs', 'Contraction Rs', 'Churned Rs', 'Net Rs', 'Paying clients', 'Churn rate'],
      fin.months.map((m) => [m.month, m.mrr / 100, m.new / 100, m.expansion / 100, m.contraction / 100, m.churned / 100, m.net / 100, m.paying, pct(m.churnRate)])];
    csv.money = () => ['money.csv', ['Month', 'Invoiced Rs', 'Collected Rs', 'VAT in collected Rs', 'Costs Rs', 'Profit Rs'], fin.months.map((m) => [m.month, m.invoiced / 100, m.collected / 100, m.vat / 100, m.costs / 100, m.profit / 100])];
    csv.ageing = () => ['ageing.csv', ['Invoice', 'Client', 'Due', 'Days late', 'Balance Rs'], fin.open.map((i) => [i.number, i.shop, i.dueOn, i.daysLate, i.balance / 100])];
    csv.plans = () => ['plan-mix.csv', ['Plan', 'Clients'], fin.planMix.map((p) => [p.plan, p.clients])];
    csv.cohorts = () => ['cohorts.csv', ['Joined', 'Clients', ...fin.months.map((_, i) => `Month ${i}`)], fin.cohorts.map((c) => [c.month, c.clients, ...c.paying])];
    csv.costs = () => ['costs.csv', ['Date', 'Category', 'Amount Rs', 'Note', 'By'], expenses.map((e) => [e.spentOn, COSTS[e.category], e.amount / 100, e.note, e.by || ''])];
    const money = (v) => esc(npr(v));
    paint(`<div class="h-row"><div><h1>Platform finance</h1><p class="mute">MRR is what clients were invoiced for each month, without VAT, spread evenly over yearly plans. Profit is cash collected, less the VAT in it, less your costs.</p></div>
        <select class="input auto" id="finMonths">${[6, 12, 24, 36].map((k) => `<option value="${k}" ${k === finMonths ? 'selected' : ''}>Last ${k} months</option>`).join('')}</select></div>
      <div class="figs">
        <div class="fig"><b class="num">${money(n.mrr)}</b><span>MRR</span></div>
        <div class="fig"><b class="num">${money(n.arr)}</b><span>ARR</span></div>
        <div class="fig"><b>${n.paying}</b><span>paying clients</span></div>
        <div class="fig"><b class="num">${money(n.arpc)}</b><span>average per paying client</span></div>
        <div class="fig"><b>${pct(n.churnRate)}</b><span>churn this month</span></div>
        <div class="fig"><b class="num">${money(n.outstanding)}</b><span>outstanding</span></div>
        <div class="fig ${n.overdue ? 'hot' : ''}"><b class="num">${money(n.overdue)}</b><span>overdue</span></div>
      </div>
      <div class="figs">
        <div class="fig"><b>${n.clients.active}</b><span>active clients</span></div><div class="fig"><b>${n.clients.trial}</b><span>on trial</span></div>
        <div class="fig"><b>${n.clients.suspended}</b><span>suspended</span></div><div class="fig"><b>${n.clients.churned}</b><span>churned (cancelled or archived)</span></div>
      </div>
      <div class="card chart"><h2>MRR by month</h2>
        <div class="bars" role="img" aria-label="${esc(fin.months.map((m) => `${m.month}: ${npr(m.mrr)}`).join(', '))}">${fin.months.map((m) => `<div class="b" title="${esc(mLabel(m.month))}: ${esc(npr(m.mrr))}"><i data-h="${(m.mrr / max) * 100}"></i><span>${esc(mLabel(m.month).split(' ')[0])}</span></div>`).join('')}</div></div>
      <div class="h-row section"><h2>MRR movements</h2>${csvBtn('mrr')}</div>
      ${table(['Month', 'MRR', 'New', 'Expansion', 'Contraction', 'Churned', 'Net', 'Paying', 'Churn'], ms.map((m) => `<tr><td>${esc(mLabel(m.month))}</td><td class="num">${money(m.mrr)}</td><td class="num">${money(m.new)}</td>
        <td class="num">${money(m.expansion)}</td><td class="num">${money(m.contraction)}</td><td class="num">${money(m.churned)}</td><td class="num"><b>${m.net < 0 ? '−' : ''}${money(Math.abs(m.net))}</b></td><td>${m.paying}</td><td>${pct(m.churnRate)}</td></tr>`), '')}
      <div class="h-row section"><h2>Invoiced, collected and profit</h2>${csvBtn('money')}</div>
      ${table(['Month', 'Invoiced', 'Collected', 'VAT', 'Costs', 'Profit'], ms.map((m) => `<tr><td>${esc(mLabel(m.month))}</td><td class="num">${money(m.invoiced)}</td><td class="num">${money(m.collected)}</td>
        <td class="num">${money(m.vat)}</td><td class="num">${money(m.costs)}</td><td class="num"><b>${m.profit < 0 ? '−' : ''}${money(Math.abs(m.profit))}</b></td></tr>`), '')}
      <div class="grid2">
        <div><div class="h-row section"><h2>Unpaid, by age</h2>${csvBtn('ageing')}</div>
          ${table(['Age', 'Invoices', 'Amount'], fin.ageing.map((a) => `<tr><td>${a.label}</td><td>${a.invoices}</td><td class="num">${money(a.amount)}</td></tr>`), '')}</div>
        <div><div class="h-row section"><h2>Plan mix</h2>${csvBtn('plans')}</div>
          ${table(['Plan', 'Clients'], fin.planMix.map((p) => `<tr><td>${esc(p.plan)}</td><td class="num">${p.clients}</td></tr>`), 'No clients on a plan.')}</div>
      </div>
      <div class="h-row section"><h2>Retention by month joined</h2>${csvBtn('cohorts')}</div>
      <p class="small mute">How many of the clients who joined each month were paying 0, 1, 2… months later.</p>
      ${table(['Joined', 'Clients', ...fin.months.map((_, i) => `+${i}`)], fin.cohorts.map((c) => `<tr><td>${esc(mLabel(c.month))}</td><td>${c.clients}</td>${c.paying.map((p) => `<td class="small">${pct(p / c.clients)}</td>`).join('')}</tr>`), 'No clients joined in this period.')}
      <div class="h-row section"><h2>Your costs</h2><div class="acts">${csvBtn('costs')}<button class="btn go sm" data-p="cost">Add cost</button></div></div>
      ${table(['Date', 'Category', 'Amount', 'Note', ''], expenses.map((e) => `<tr><td class="small">${esc(niceDate(e.spentOn))}</td><td>${COSTS[e.category]}</td><td class="num">${money(e.amount)}</td>
        <td class="small">${esc(e.note)}</td><td><button class="btn ghost sm" data-p="uncost" data-id="${e.id}">Delete</button></td></tr>`), 'No costs entered yet. Add hosting, SMS purchases, ads and salaries to see profit.')}`);
    requestAnimationFrame(() => document.querySelectorAll('.bars i').forEach((i) => { i.style.height = Math.max(2, Number(i.dataset.h) * 1.3) + 'px'; }));
    $('#finMonths').addEventListener('change', (e) => { finMonths = Number(e.target.value); VIEWS.finance().catch(handle); });
  };

  function costDialog() {
    openDialog(`<form class="stack" id="fCost"><h2>Add a cost</h2>
      <div class="two"><label class="field">Category<select name="category">${Object.entries(COSTS).map(([k, l]) => `<option value="${k}">${l}</option>`).join('')}</select></label>
        <label class="field">Date<input name="spentOn" type="date" required value="${new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kathmandu' })}"></label></div>
      <label class="field">Amount, Rs<input name="amount" inputmode="decimal" required></label>
      <label class="field">Note <span class="hint">optional</span><input name="note" maxlength="160"></label>
      <p class="err" role="alert"></p>
      <div class="row"><button class="btn go">Save</button><button type="button" class="btn ghost" data-close>Cancel</button></div></form>`);
    const fm = $('#fCost');
    fm.addEventListener('submit', (e) => {
      e.preventDefault();
      const d = formData(fm), amountPaisa = toPaisa(d.amount);
      if (Number.isNaN(amountPaisa)) return errOf(fm)(new Error('Write the amount like 2500 or 2500.50.'));
      busy(fm.querySelector('button.go'), async () => { await api('POST', '/api/admin/expenses', { ...d, amountPaisa }); closeDialog(); toast('Saved.'); await VIEWS.finance(); }).catch(errOf(fm));
    });
  }

  // ---------- plans, add-ons, VAT ----------
  VIEWS.plans = async () => {
    await loadPlans();
    const p = plans.platform;
    paint(`<div class="h-row"><div><h1>Plans and pricing</h1><p class="mute">Prices and limits are data: changes apply to each client's next invoice. Clients on a custom price keep it.</p></div><button class="btn go" data-p="plan">Add plan</button></div>
      ${table(['Plan', 'Monthly', 'Yearly', 'Staff', 'Branches', 'SMS / month', 'Features', 'Clients', ''], plans.plans.map((x) => `<tr><td><strong>${esc(x.name)}</strong>${x.active ? '' : ' <span class="tag">Retired</span>'}<br><span class="small mute">${esc(x.code)}</span></td>
        <td class="num">${esc(npr(x.monthly_paisa))}</td><td class="num">${esc(npr(x.annual_paisa))}</td><td>${x.max_staff}</td><td>${x.max_branches}</td><td>${x.sms_included}</td>
        <td class="small">${x.features.map((k) => FEATURE_NAMES[k]).join(', ') || '–'}</td><td>${x.clients}</td><td><button class="btn ghost sm" data-p="plan" data-id="${x.id}">Edit</button></td></tr>`), '')}
      <h2 class="section">Add-ons</h2>
      ${table(['Add-on', 'Price', 'Billed', ''], plans.addons.map((a) => `<tr><td>${esc(a.name)}</td><td class="num">${esc(npr(a.price_paisa))}</td><td>${a.monthly ? 'Every month, per branch' : 'Once'}</td>
        <td><button class="btn ghost sm" data-p="addon" data-id="${a.id}">Edit</button></td></tr>`), '')}
      <h2 class="section">Business types</h2>
      <p class="mute small">What a new client starts with: booking rules, the word for their customers, team mode and a menu with suggested prices (in paisa). Editing one changes new clients only.</p>
      ${table(['Type', 'Team', 'Step / gap', 'Menu', ''], (await loadPresets()).map((x) => `<tr><td><strong>${esc(x.name)}</strong><br><span class="small mute">${esc(x.code)}</span></td><td>${esc(x.data.teamMode)}</td>
        <td>${x.data.rules.step} / ${x.data.rules.buffer} min</td><td>${plural(x.data.categories.reduce((n, k) => n + k.services.length, 0), 'service')}</td><td><button class="btn ghost sm" data-p="preset" data-k="${esc(x.code)}">Edit</button></td></tr>`), '')}
      <h2 class="section">Invoices and VAT</h2>
      <form class="card stack narrow" id="fPlatform">
        <label class="check"><input type="checkbox" name="vatOn" ${p.vat_on ? 'checked' : ''}> Add VAT to new invoices (switch on once you are VAT registered)</label>
        <div class="two"><label class="field">VAT rate, %<input name="vat" inputmode="decimal" value="${p.vat_bp / 100}"></label><label class="field">Days to pay<input name="dueDays" type="number" min="0" max="60" value="${p.due_days}"></label></div>
        <label class="field">Business name on invoices<input name="sellerName" required maxlength="80" value="${esc(p.seller_name)}"></label>
        <div class="two"><label class="field">Your PAN/VAT number<input name="sellerPan" maxlength="20" value="${esc(p.seller_pan)}"></label><label class="field">Address<input name="sellerAddress" maxlength="160" value="${esc(p.seller_address)}"></label></div>
        <p class="err" role="alert"></p><div class="row"><button class="btn go">Save</button></div></form>`);
    const fm = $('#fPlatform');
    fm.addEventListener('submit', (e) => {
      e.preventDefault();
      const d = formData(fm), vatBp = toPaisa(d.vat); // percent with 2 decimals -> basis points, same arithmetic as rupees -> paisa
      if (Number.isNaN(vatBp)) return errOf(fm)(new Error('Write the VAT rate like 13.'));
      busy(fm.querySelector('button.go'), async () => {
        await api('PUT', '/api/admin/platform', { vatOn: !!d.vatOn, vatBp, dueDays: Number(d.dueDays), sellerName: d.sellerName, sellerPan: d.sellerPan, sellerAddress: d.sellerAddress });
        toast('Saved.'); await VIEWS.plans();
      }).catch(errOf(fm));
    });
  };

  // ---------- text messages: usage per client and the standard wording ----------
  const SMS_KIND = { otp: 'Sign-in code', confirm: 'Booking made', reminder: 'Reminder', moved: 'Booking moved', cancelled: 'Booking cancelled', thanks: 'Thank you', birthday: 'Birthday wish' };
  let smsMonth = '';
  VIEWS.sms = async () => {
    const r = await api('GET', `/api/admin/sms${smsMonth ? `?month=${smsMonth}` : ''}`);
    smsMonth = r.month;
    paint(`<div class="h-row"><div><h1>Text messages</h1><p class="mute">${r.provider === 'test' ? 'Test mode: set SPARROW_TOKEN (and SMS_FROM) to send for real. Until then texts are only recorded.' : `Sending through Sparrow SMS as ${esc(r.sender)}.`}</p></div>
      <input class="input" type="month" id="smsMonth" value="${esc(r.month)}"></div>
      <h2>Use per client, ${esc(r.month)}</h2>
      ${table(['Client', 'Texts', 'SMS parts', 'In plan', ''], r.clients.map((c) => `<tr><td><strong>${esc(c.name)}</strong>${c.on ? '' : ' <span class="tag">Texts off</span>'}</td><td class="num">${c.texts}</td><td class="num">${c.parts}</td>
        <td class="num">${c.included ?? '–'}</td><td>${c.over ? '<span class="tag warn">Over the plan</span>' : ''}</td></tr>`), 'No clients yet.')}
      <h2 class="section">Standard wording</h2>
      <p class="mute small">Used by every business that has not written its own. Fields: {name} {business} {service} {staff} {date} {time} {ref} {link} {review} {phone}; the sign-in text needs {code}.</p>
      <form class="stack" id="fSms">${r.templates.map((x) => `<label class="field">${esc(SMS_KIND[x.kind])} · ${x.lang === 'ne' ? 'नेपाली' : 'English'}${x.own ? ' <span class="tag teal">Changed</span>' : ''}
        <textarea rows="2" maxlength="480" data-kind="${x.kind}" data-lang="${x.lang}">${esc(x.body)}</textarea></label>`).join('')}
        <p class="err" role="alert"></p><button class="btn go">Save wording</button></form>`);
    $('#smsMonth').addEventListener('change', (e) => { smsMonth = e.target.value; VIEWS.sms().catch(handle); });
    const fm = $('#fSms');
    fm.addEventListener('submit', (e) => {
      e.preventDefault();
      const templates = [...fm.querySelectorAll('textarea')].map((t) => ({ kind: t.dataset.kind, lang: t.dataset.lang, body: t.value.trim() }));
      busy(fm.querySelector('button.go'), async () => { await api('PUT', '/api/admin/sms', { templates }); toast('Saved.'); await VIEWS.sms(); }).catch(errOf(fm));
    });
  };

  function presetDialog(x) {
    openDialog(`<form class="stack" id="fPreset"><h2>${esc(x.name)}</h2>
      <label class="field">Name<input name="name" required maxlength="60" value="${esc(x.name)}"></label>
      <label class="field">Settings and menu <span class="hint">JSON; prices in paisa (Rs 500 is 50000)</span><textarea name="data" rows="18" class="mono" spellcheck="false">${esc(JSON.stringify(x.data, null, 2))}</textarea></label>
      <p class="err" role="alert"></p><div class="row"><button class="btn go">Save</button><button type="button" class="btn ghost" data-close>Cancel</button></div></form>`);
    const fm = $('#fPreset');
    fm.addEventListener('submit', (e) => {
      e.preventDefault();
      const d = formData(fm);
      let data;
      try { data = JSON.parse(d.data); } catch (x) { return errOf(fm)(new Error(`That is not valid JSON: ${x.message}`)); }
      busy(fm.querySelector('button.go'), async () => { await api('PUT', `/api/admin/presets/${x.code}`, { name: d.name, data }); closeDialog(); toast('Saved.'); await VIEWS.plans(); }).catch(errOf(fm));
    });
  }

  function planDialog(x) {
    const isNew = !x;
    x ??= { code: '', name: '', monthly_paisa: '', annual_paisa: '', max_staff: 3, max_branches: 1, sms_included: 100, features: [], active: true };
    openDialog(`<form class="stack" id="fPlan"><h2>${isNew ? 'Add plan' : `Edit ${esc(x.name)}`}</h2>
      <div class="two"><label class="field">Name<input name="name" required maxlength="40" value="${esc(x.name)}"></label>
        ${isNew ? '<label class="field">Code <span class="hint">short, never changes</span><input name="code" required maxlength="30" pattern="[a-z][a-z0-9_-]+"></label>' : ''}</div>
      <div class="two"><label class="field">Monthly price, Rs<input name="monthly" inputmode="decimal" required value="${esc(rupees(x.monthly_paisa === '' ? null : x.monthly_paisa))}"></label>
        <label class="field">Yearly price, Rs <span class="hint">usually 10 x monthly</span><input name="annual" inputmode="decimal" required value="${esc(rupees(x.annual_paisa === '' ? null : x.annual_paisa))}"></label></div>
      <div class="two"><label class="field">Max staff<input name="maxStaff" type="number" min="1" max="1000" value="${x.max_staff}"></label><label class="field">Max branches<input name="maxBranches" type="number" min="1" max="100" value="${x.max_branches}"></label></div>
      <label class="field">SMS included a month<input name="smsIncluded" type="number" min="0" max="100000" value="${x.sms_included}"></label>
      <div class="field">Features<div class="days-pick">${plans.features.map((k) => `<label><input type="checkbox" name="feature" value="${k}" ${x.features.includes(k) ? 'checked' : ''}>${FEATURE_NAMES[k]}</label>`).join('')}</div></div>
      <label class="check"><input type="checkbox" name="active" ${x.active ? 'checked' : ''}> Offered to new clients</label>
      <p class="err" role="alert"></p>
      <div class="row"><button class="btn go">Save</button><button type="button" class="btn ghost" data-close>Cancel</button></div></form>`);
    const fm = $('#fPlan'), el = fm.elements;
    el.monthly.addEventListener('change', () => { if (isNew && !el.annual.value) el.annual.value = rupees(toPaisa(el.monthly.value) * 10); });
    fm.addEventListener('submit', (e) => {
      e.preventDefault();
      const body = { name: el.name.value, monthlyPaisa: toPaisa(el.monthly.value), annualPaisa: toPaisa(el.annual.value), maxStaff: Number(el.maxStaff.value), maxBranches: Number(el.maxBranches.value),
        smsIncluded: Number(el.smsIncluded.value), features: [...fm.querySelectorAll('[name=feature]:checked')].map((i) => i.value), active: el.active.checked };
      if (Number.isNaN(body.monthlyPaisa) || Number.isNaN(body.annualPaisa)) return errOf(fm)(new Error('Write prices like 999 or 999.50.'));
      busy(fm.querySelector('button.go'), async () => {
        if (isNew) await api('POST', '/api/admin/plans', { ...body, code: el.code.value }); else await api('PUT', `/api/admin/plans/${x.id}`, body);
        closeDialog(); toast('Saved.'); await VIEWS.plans();
      }).catch(errOf(fm));
    });
  }

  function addonDialog(a) {
    openDialog(`<form class="stack" id="fAddon"><h2>Edit ${esc(a.name)}</h2>
      <label class="field">Name<input name="name" required maxlength="60" value="${esc(a.name)}"></label>
      <label class="field">Price, Rs${a.monthly ? ' a month' : ''}<input name="price" inputmode="decimal" required value="${esc(rupees(a.price_paisa))}"></label>
      <p class="err" role="alert"></p>
      <div class="row"><button class="btn go">Save</button><button type="button" class="btn ghost" data-close>Cancel</button></div></form>`);
    const fm = $('#fAddon');
    fm.addEventListener('submit', (e) => {
      e.preventDefault();
      const pricePaisa = toPaisa(fm.elements.price.value);
      if (Number.isNaN(pricePaisa)) return errOf(fm)(new Error('Write the price like 600 or 600.50.'));
      busy(fm.querySelector('button.go'), async () => { await api('PUT', `/api/admin/addons/${a.id}`, { name: fm.elements.name.value, pricePaisa }); closeDialog(); toast('Saved.'); await VIEWS.plans(); }).catch(errOf(fm));
    });
  }

  // ---------- clicks and filters ----------
  const V = document.getElementById('view');
  V.addEventListener('input', (e) => {
    const k = e.target.dataset?.f; if (!k || !list.length) return;
    f[k] = e.target.type === 'checkbox' ? e.target.checked : e.target.value;
    rows();
  });
  V.addEventListener('click', async (e) => {
    const t = e.target.closest('[data-p]'); if (!t) return;
    const id = Number(t.dataset.id);
    try {
      switch (t.dataset.p) {
        case 'csv': { const [file, head, rs] = csv[t.dataset.k](); downloadCsv(file, head, rs); break; }
        case 'newClient': await clientDialog(null); break;
        case 'preset': presetDialog(presets.find((x) => x.code === t.dataset.k)); break;
        case 'open': clientId = id; sessionStorage.setItem('client', id); go('client'); break;
        case 'edit': clientDialog(detail.client); break;
        case 'sub': subDialog(); break;
        case 'work': pickShop(clientId); break;
        case 'support': {
          const r = await api('POST', `/api/admin/clients/${clientId}/impersonate`);
          if (!window.open(r.url, '_blank', 'noopener')) location.href = r.url;
          break;
        }
        case 'status': {
          const k = t.dataset.k, name = detail.client.name;
          const ask = { suspend: [`Suspend ${name}?`, 'Their booking page stops taking bookings. Their data stays and their owner can still sign in. Billing carries on.', 'Suspend'],
            archive: [`Archive ${name}?`, 'Their booking page goes away and billing stops. Nothing is deleted; you can restore them for 30 days.', 'Archive'] }[k];
          if (ask && !(await confirmBox(ask[0], ask[1], ask[2], true))) break;
          await api('POST', `/api/admin/clients/${clientId}/status`, { action: k });
          await reloadShops(); toast(k === 'restore' ? 'Restored. It is suspended until you reactivate it.' : 'Done.'); await VIEWS.client();
          break;
        }
        case 'oneoff': oneoffDialog(); break;
        case 'pay': payDialog((onClient() ? detail.invoices : invoices).find((i) => i.id === id)); break;
        case 'void':
          if (await confirmBox('Void this invoice?', 'It stays on record, marked void, and is no longer owed.', 'Void', true)) { await api('POST', `/api/admin/invoices/${id}/void`); toast('Voided.'); await refresh(); }
          break;
        case 'payset': await api('PATCH', `/api/admin/payments/${id}`, { status: t.dataset.k }); toast('Updated.'); await refresh(); break;
        case 'run': { const r = await api('POST', '/api/admin/invoices/run'); toast(r.created ? `${plural(r.created, 'invoice')} made.` : 'Nothing is due right now.'); await VIEWS.invoices(); break; }
        case 'cost': costDialog(); break;
        case 'uncost': if (await confirmBox('Delete this cost?', 'It is removed from profit. The deletion is kept in the audit log.', 'Delete', true)) { await api('DELETE', `/api/admin/expenses/${id}`); await VIEWS.finance(); } break;
        case 'plan': planDialog(plans.plans.find((x) => x.id === id)); break;
        case 'addon': addonDialog(plans.addons.find((a) => a.id === id)); break;
      }
    } catch (x) { handle(x); }
  });
}
