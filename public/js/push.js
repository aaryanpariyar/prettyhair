// Phone notifications (Web Push). Works on Android, desktop, and on iPhone once the app is on the Home Screen.
import { api } from './ui.js';
import { standalone } from './install.js';

const isIOS = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const supported = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window && window.isSecureContext;

async function registration() {
  const reg = await navigator.serviceWorker.getRegistration('/');
  return reg || navigator.serviceWorker.register('/sw.js');
}
const keyBytes = (b64u) => { const s = atob(b64u.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((b64u.length + 3) % 4)); return Uint8Array.from(s, (c) => c.charCodeAt(0)); };

// 'on' | 'off' | 'denied' | 'ios-install' (iPhone needs the app on the Home Screen first) | 'unsupported'
export async function pushState() {
  if (!supported()) return isIOS && !standalone() ? 'ios-install' : 'unsupported';
  if (Notification.permission === 'denied') return 'denied';
  const sub = await (await registration()).pushManager.getSubscription();
  return sub && Notification.permission === 'granted' ? 'on' : 'off';
}

export async function enablePush() {
  const perm = await Notification.requestPermission();
  if (perm !== 'granted') throw new Error('Notifications are blocked. Allow them for this site in your phone or browser settings.');
  const reg = await registration();
  await navigator.serviceWorker.ready;
  const { key } = await api('GET', '/api/push/key');
  let sub = await reg.pushManager.getSubscription();
  if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(key) });
  await api('POST', '/api/push/subscribe', sub.toJSON());
}

export async function disablePush() {
  const sub = await (await registration()).pushManager.getSubscription();
  if (!sub) return;
  await api('POST', '/api/push/unsubscribe', { endpoint: sub.endpoint }).catch(() => {});
  await sub.unsubscribe();
}

// Make sure this device's subscription belongs to whoever is signed in now.
export async function syncPush() {
  try {
    if (!supported() || Notification.permission !== 'granted') return;
    const sub = await (await registration()).pushManager.getSubscription();
    if (sub) await api('POST', '/api/push/subscribe', sub.toJSON());
  } catch { /* not critical */ }
}

// On sign-out, stop this device getting the previous person's notifications.
export async function forgetDevice() {
  try {
    if (!supported()) return;
    const sub = await (await registration()).pushManager.getSubscription();
    if (sub) await api('POST', '/api/push/unsubscribe', { endpoint: sub.endpoint });
  } catch { /* not critical */ }
}
