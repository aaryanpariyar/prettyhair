// "Get the app": installs the site to the home screen on Android and iPhone.
import { $$, esc, openDialog, toast } from './ui.js';

let deferred = null;
const ua = navigator.userAgent;
const isIOS = /iPhone|iPad|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const isAndroid = /Android/.test(ua);
export const standalone = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;

// Catch Chrome's install prompt as early as possible, so the button can show it later.
addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); deferred = e; });
addEventListener('appinstalled', () => { deferred = null; hide(); toast('Installed. Pretty Hair Unisex Salon is on your home screen.'); });

const hide = () => $$('[data-install]').forEach((b) => { b.hidden = true; });

export function registerSW() {
  if (!('serviceWorker' in navigator) || !window.isSecureContext) return;
  const go = () => navigator.serviceWorker.register('/sw.js').catch(() => {});
  document.readyState === 'complete' ? go() : addEventListener('load', go);
}

export function setupInstall() {
  registerSW();
  if (standalone()) return hide();
  for (const b of $$('[data-install]')) {
    b.hidden = false;
    if (!b.dataset.wired) { b.dataset.wired = 1; b.addEventListener('click', install); }
  }
}

const SHARE = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" class="inl"><path d="M12 3v12M8 7l4-4 4 4"/><path d="M5 11v9h14v-9"/></svg>';
const DOTS = '<b class="kbd">⋮</b>';

export async function install() {
  if (deferred) {
    deferred.prompt();
    const { outcome } = await deferred.userChoice.catch(() => ({}));
    deferred = null;
    if (outcome === 'accepted') hide();
    return;
  }
  const url = location.origin + '/app';
  const ios = `<div class="step-card"><h3>iPhone and iPad</h3><ol>
      <li>Go to <b>${esc(location.host)}</b> in <b>Safari</b>.</li>
      <li>Tap the Share button ${SHARE} at the bottom (in Chrome it's at the top right).</li>
      <li>Scroll down and tap <b>Add to Home Screen</b>, then <b>Add</b>.</li></ol></div>`;
  const android = `<div class="step-card"><h3>Android</h3><ol>
      <li>Go to <b>${esc(location.host)}</b> in <b>Chrome</b>.</li>
      <li>Tap the menu ${DOTS} at the top right.</li>
      <li>Tap <b>Install app</b> (or <b>Add to Home screen</b>), then <b>Install</b>.</li></ol></div>`;
  const desktop = `<p class="mute">Open this address on your phone, then follow the steps for your phone.</p>
      <p class="row"><span class="code link-code">${esc(url)}</span><button class="btn ghost sm" id="copyLink">Copy link</button></p>`;
  openDialog(`<div class="in"><p class="eyebrow">No app store needed</p><h2>Get the Pretty Hair Unisex Salon app</h2>
    <p class="mute">It goes on your home screen, opens full screen and keeps you signed in.</p>
    ${isIOS ? ios : isAndroid ? android : desktop + ios + android}
    <button class="btn go" data-close>Got it</button></div>`);
  document.getElementById('copyLink')?.addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(url); toast('Link copied.'); } catch { toast('Select the link to copy it.'); }
  });
}
