// The shop settings form, shared by the owner's Shop tab and the admin panel.
import { esc, hm, formData } from './ui.js';

const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

export function shopForm(s) {
  return `<h2>Settings</h2>
    <label class="field">Shop name<input name="name" required maxlength="60" value="${esc(s.name)}"></label>
    <label class="field">Tagline<input name="tagline" maxlength="120" value="${esc(s.tagline)}"></label>
    <label class="field">Address<input name="address" maxlength="160" value="${esc(s.address)}"></label>
    <div class="two"><label class="field">Phone<input name="phone" type="tel" maxlength="20" value="${esc(s.phone)}"></label><label class="field">Email<input name="email" type="email" maxlength="254" value="${esc(s.email)}"></label></div>
    <div class="two"><label class="field">Opens<input name="open" type="time" step="1800" required value="${hm(s.open)}"></label><label class="field">Closes<input name="close" type="time" step="1800" required value="${hm(s.close)}"></label></div>
    <div class="field">Closed on<div class="days-pick">${[1, 2, 3, 4, 5, 6, 0].map((d) => `<label><input type="checkbox" name="closedDays" data-multi="1" value="${d}" ${s.closedDays.includes(d) ? 'checked' : ''}>${DOW[d]}</label>`).join('')}</div></div>
    <div class="two"><label class="field">Currency<input name="currency" maxlength="8" required value="${esc(s.currency)}"></label><label class="field">Days bookable ahead<input name="bookingDays" type="number" min="1" max="90" required value="${s.bookingDays}"></label></div>
    <div class="two"><label class="field">Cancel online up to (hours before)<input name="cancelHours" type="number" min="0" max="72" required value="${s.cancelHours}"></label><label class="field">Upcoming bookings per customer<input name="maxUpcoming" type="number" min="1" max="20" required value="${s.maxUpcoming}"></label></div>
    <label class="field">Time zone<input name="tz" maxlength="60" required value="${esc(s.tz)}"></label>
    <label class="field">“Time for a cut” reminder after (days) <span class="hint">sent to customers after their last visit, 0 turns it off</span><input name="remindDays" type="number" min="0" max="120" required value="${s.remindDays ?? 20}"></label>
    <label class="field">Referral bonus (points) <span class="hint">both the customer and the friend they invite get this after the friend's first cut, 0 turns it off</span><input name="refPoints" type="number" min="0" max="10000" required value="${s.refPoints ?? 100}"></label>
    <label class="field">Notice for everyone <span class="hint">leave empty for none</span><input name="notice" maxlength="200" value="${esc(s.notice)}"></label>
    <label class="check"><input type="checkbox" name="paused" ${s.paused ? 'checked' : ''}> Pause online booking</label>`;
}

export function readShopForm(f) {
  const d = formData(f);
  d.closedDays ??= [];
  return d;
}
