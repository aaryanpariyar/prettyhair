// Taking payment and giving refunds at the desk. Shared by the owner's and barbers' app and the admin panel.
import { $, esc, api, toast, openDialog, closeDialog, money, when } from './ui.js';

export const METHODS = [['cash', 'Cash'], ['esewa', 'eSewa'], ['khalti', 'Khalti'], ['fonepay', 'Fonepay'], ['card', 'Card'], ['bank', 'Bank transfer'], ['gift_card', 'Gift card'], ['other', 'Other']];
export const METHOD_NAME = { ...Object.fromEntries(METHODS), mixed: 'Mixed' };
const LABEL = { unknown: 'Payment not recorded', unpaid: 'Unpaid', partially_paid: 'Part paid', paid: 'Paid', partially_refunded: 'Part refunded', refunded: 'Refunded' };

// A small tag saying where the money stands on a booking.
export function payTag(b, cur) {
  const p = b.payment;
  if (!p || (b.status === 'cancelled' && !p.paid)) return '';
  if (p.status === 'unpaid' && b.status === 'booked') return '';
  const cls = p.status === 'paid' ? 'ok' : p.status === 'unknown' ? '' : p.status.includes('refund') ? 'bad' : 'warn';
  const extra = p.status === 'paid' && p.method ? ` · ${METHOD_NAME[p.method] || p.method}` : p.due && b.status !== 'cancelled' ? ` · ${money(p.due, cur)} due` : '';
  return `<span class="tag ${cls}">${esc(LABEL[p.status] + extra)}</span>`;
}

// "Take payment" while something is owed; "Refund" for the owner and admin once money has come in.
export function payButtons(b, role) {
  const p = b.payment;
  if (!p) return '';
  const out = [];
  if (b.status !== 'cancelled' && p.due > 0) out.push(`<button class="btn teal sm" data-act="pay" data-id="${b.id}">Take payment</button>`);
  if (role !== 'barber' && p.paid - p.refunded > 0) out.push(`<button class="btn ghost sm" data-act="refund" data-id="${b.id}">Refund</button>`);
  return out.join('');
}

export async function payDialog({ base, id, kind = 'payment', cur, onDone }) {
  const { booking: b, payments } = await api('GET', `${base}/bookings/${id}/payments`);
  const p = b.payment, net = p.paid - p.refunded, max = kind === 'refund' ? net : p.due;
  if (max <= 0) { toast(kind === 'refund' ? 'Nothing has been paid on this booking.' : 'Nothing is owed on this booking.'); return onDone?.(); }
  // One id per dialog: pressing the button twice, or again after a dropped connection, records the money once.
  const requestId = crypto.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const methods = kind === 'refund' ? METHODS.filter(([k]) => k !== 'gift_card') : METHODS;
  const refund = kind === 'refund';
  openDialog(`<form class="stack" id="fPay"><h2>${refund ? 'Give a refund' : 'Take payment'}</h2>
    <p class="mute">${esc(b.customer?.name || '')} · ${esc(b.service)} · ${esc(money(b.price, cur))}${net ? ` · ${esc(money(net, cur))} paid so far` : ''}</p>
    <label class="field">Amount (${esc(cur)}) <span class="hint">${refund ? `up to ${esc(money(max, cur))}` : `${esc(money(max, cur))} owed`}</span>
      <input name="amount" type="number" inputmode="numeric" min="1" max="${max}" step="1" required value="${max}"></label>
    <div class="field">${refund ? 'Given back as' : 'Paid by'}<div class="days-pick">${methods.map(([k, l], i) => `<label><input type="radio" name="method" value="${k}" ${i === 0 ? 'checked' : ''}>${l}</label>`).join('')}</div></div>
    <label class="field" id="giftField" hidden>Gift card code<input name="giftCode" maxlength="12" autocomplete="off" autocapitalize="characters"></label>
    <label class="field">Note <span class="hint">optional${refund ? ', for example why' : ''}</span><input name="note" maxlength="160"></label>
    ${payments.length ? `<div class="small mute">${payments.map((x) => `${esc(when(x.at))} · ${x.kind === 'refund' ? 'refund ' : ''}${esc(money(x.amount, cur))} ${esc(METHOD_NAME[x.method] || x.method)}${x.by ? ` · ${esc(x.by)}` : ''}`).join('<br>')}</div>` : ''}
    <p class="err" role="alert"></p>
    <div class="row"><button class="btn ${refund ? 'danger' : 'go'}">${refund ? 'Refund' : 'Record payment'}</button><button type="button" class="btn ghost" data-close>Cancel</button></div></form>`);
  const f = $('#fPay'), btn = f.querySelector('button.btn');
  f.addEventListener('change', () => { $('#giftField').hidden = f.elements.method.value !== 'gift_card'; });
  f.addEventListener('submit', async (e) => {
    e.preventDefault();
    btn.disabled = true;
    try {
      await api('POST', `${base}/bookings/${b.id}/payments`, {
        kind, amount: Number(f.elements.amount.value), method: f.elements.method.value, note: f.elements.note.value, requestId,
        ...(f.elements.method.value === 'gift_card' ? { giftCode: f.elements.giftCode.value } : {}),
      });
      closeDialog();
      toast(refund ? 'Refund recorded.' : 'Payment recorded.');
      onDone?.();
    } catch (x) { f.querySelector('.err').textContent = x.message; btn.disabled = false; }
  });
}
