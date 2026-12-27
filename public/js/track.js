// Booking funnel counting, without personal data.
// A visit is a random id kept for this tab only (sessionStorage), never tied to an account, and nothing is sent when
// the browser asks not to be tracked (Global Privacy Control or Do Not Track).
import { currentShop } from './ui.js';

const VISIT = 'iris.visit', VIA = 'iris.via';
const store = (() => { try { return window.sessionStorage; } catch { return null; } })();
const optedOut = () => navigator.globalPrivacyControl === true || navigator.doNotTrack === '1' || navigator.webdriver === true;

// Where this visit came from: a shop QR code (?qr=window), campaign tags (utm_*), or the site that linked here.
// The tags are taken off the address bar afterwards, so a reload or a shared link does not count twice.
function capture() {
  const url = new URL(location.href), p = url.searchParams, fresh = {};
  if (p.get('qr')) Object.assign(fresh, { source: 'qr', medium: 'qr', campaign: p.get('qr') });
  else if (['utm_source', 'utm_medium', 'utm_campaign'].some((k) => p.get(k))) Object.assign(fresh, { source: p.get('utm_source'), medium: p.get('utm_medium'), campaign: p.get('utm_campaign') });
  else if (document.referrer) {
    try { const h = new URL(document.referrer).hostname; if (h && h !== location.hostname) fresh.ref = h; } catch { /* no referrer */ }
  }
  let tagged = false;
  for (const k of ['qr', 'utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content']) if (p.has(k)) { p.delete(k); tagged = true; }
  if (tagged) history.replaceState(history.state, '', url.pathname + (p.toString() ? `?${p}` : '') + url.hash);
  if (Object.keys(fresh).length) store?.setItem(VIA, JSON.stringify(fresh));
}
capture();

export const via = () => { try { return JSON.parse(store?.getItem(VIA) || '{}'); } catch { return {}; } };
function visit() {
  let v = store?.getItem(VISIT);
  if (!v) { v = crypto.randomUUID?.() || Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join(''); store?.setItem(VISIT, v); }
  return v;
}

const sent = new Set();
// Record a step: shop_viewed, service_selected or time_selected. Fire and forget; never gets in the customer's way.
export function track(name) {
  if (optedOut() || sent.has(`${currentShop()}|${name}`)) return;
  sent.add(`${currentShop()}|${name}`);
  const headers = { 'Content-Type': 'application/json' };
  if (currentShop()) headers['X-Shop'] = currentShop();
  fetch('/api/public/events', { method: 'POST', keepalive: true, credentials: 'same-origin', headers, body: JSON.stringify({ name, visit: visit(), via: via() }) }).catch(() => {});
}
