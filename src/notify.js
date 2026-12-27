// Notifications: an in-app inbox for every user, phone push (Web Push) and optional email.
// Web Push is implemented here with node:crypto only (RFC 8291 encryption, RFC 8292 VAPID).
import crypto from 'node:crypto';
import { shopNow, addDays, hm, dow } from './time.js';

const b64u = (buf) => Buffer.from(buf).toString('base64url');
const fromB64u = (s) => Buffer.from(String(s), 'base64url');
const hmac = (key, data) => crypto.createHmac('sha256', key).update(data).digest();

// Push services run by the browser makers. Subscriptions pointing anywhere else are refused,
// so nobody can make this server send requests to arbitrary addresses.
const PUSH_HOSTS = [/^fcm\.googleapis\.com$/, /^updates\.push\.services\.mozilla\.com$/, /(^|\.)push\.services\.mozilla\.com$/,
  /(^|\.)notify\.windows\.com$/, /^web\.push\.apple\.com$/, /(^|\.)push\.apple\.com$/, /^android\.googleapis\.com$/];
export function validPushEndpoint(endpoint) {
  try {
    const u = new URL(endpoint);
    return u.protocol === 'https:' && !u.port && PUSH_HOSTS.some((re) => re.test(u.hostname)) && endpoint.length <= 1000;
  } catch { return false; }
}

// ---------- Web Push encryption (aes128gcm, RFC 8291) ----------
export function encryptPush(payload, p256dhB64u, authB64u) {
  const uaPublic = fromB64u(p256dhB64u), authSecret = fromB64u(authB64u);
  if (uaPublic.length !== 65 || authSecret.length !== 16) throw new Error('bad subscription keys');
  const ecdh = crypto.createECDH('prime256v1');
  ecdh.generateKeys();
  const asPublic = ecdh.getPublicKey();
  const shared = ecdh.computeSecret(uaPublic);
  const prkKey = hmac(authSecret, shared);
  const ikm = hmac(prkKey, Buffer.concat([Buffer.from('WebPush: info\0'), uaPublic, asPublic, Buffer.from([1])]));
  const salt = crypto.randomBytes(16);
  const prk = hmac(salt, ikm);
  const cek = hmac(prk, Buffer.from('Content-Encoding: aes128gcm\0\x01')).subarray(0, 16);
  const nonce = hmac(prk, Buffer.from('Content-Encoding: nonce\0\x01')).subarray(0, 12);
  const cipher = crypto.createCipheriv('aes-128-gcm', cek, nonce);
  const body = Buffer.concat([cipher.update(Buffer.concat([Buffer.from(payload), Buffer.from([2])])), cipher.final(), cipher.getAuthTag()]);
  const header = Buffer.alloc(21);
  salt.copy(header, 0); header.writeUInt32BE(4096, 16); header[20] = 65;
  return Buffer.concat([header, asPublic, body]);
}

export async function createNotifier({ db, config, shopOf, shopIds }) {
  const q = (sql) => db.prepare(sql);
  const kvGet = async (k) => (await q('SELECT v FROM kv WHERE k = ?').get(k))?.v;
  const kvSet = async (k, v) => await q('INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v').run(k, v);

  // VAPID key pair, made once and kept in the database (or given in the environment).
  let vapid;
  {
    let jwk = process.env.VAPID_PRIVATE_JWK ? JSON.parse(process.env.VAPID_PRIVATE_JWK) : await kvGet('vapid') && JSON.parse(await kvGet('vapid'));
    if (!jwk) {
      jwk = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey.export({ format: 'jwk' });
      await kvSet('vapid', JSON.stringify(jwk));
    }
    const key = crypto.createPrivateKey({ key: jwk, format: 'jwk' });
    const pub = Buffer.concat([Buffer.from([4]), fromB64u(jwk.x), fromB64u(jwk.y)]);
    vapid = { key, publicKey: b64u(pub) };
  }
  let secret = await kvGet('secret');
  if (!secret) { secret = crypto.randomBytes(32).toString('hex'); await kvSet('secret', secret); }

  const subject = () => process.env.VAPID_SUBJECT || (process.env.ADMIN_EMAIL ? 'mailto:' + process.env.ADMIN_EMAIL : config.origin ? 'https://' + config.origin : 'mailto:admin@prettyhair.local');
  function vapidHeader(endpoint) {
    const aud = new URL(endpoint).origin;
    const head = b64u(JSON.stringify({ typ: 'JWT', alg: 'ES256' }));
    const claims = b64u(JSON.stringify({ aud, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: subject() }));
    const sig = crypto.sign('sha256', Buffer.from(`${head}.${claims}`), { key: vapid.key, dsaEncoding: 'ieee-p1363' });
    return `vapid t=${head}.${claims}.${b64u(sig)}, k=${vapid.publicKey}`;
  }

  async function sendPush(sub, message) {
    try {
      const body = encryptPush(JSON.stringify(message), sub.p256dh, sub.auth);
      const res = await fetch(sub.endpoint, {
        method: 'POST',
        headers: { Authorization: vapidHeader(sub.endpoint), 'Content-Encoding': 'aes128gcm', 'Content-Type': 'application/octet-stream', TTL: '86400', Urgency: 'high' },
        body, signal: AbortSignal.timeout(10_000),
      });
      if (res.status === 404 || res.status === 410) await q('DELETE FROM push_subs WHERE id = ?').run(sub.id);
      else if (!res.ok) console.warn('Push refused', res.status, new URL(sub.endpoint).host);
      return res.status;
    } catch (e) { console.warn('Push failed', e.message); return 0; }
  }

  // ---------- email (optional, via Resend) ----------
  const mailReady = () => !!(process.env.RESEND_API_KEY && process.env.MAIL_FROM);
  async function sendMail(to, subjectLine, text, extraHtml = '', shopId = 1) {
    if (!mailReady() || !to || to.endsWith('@invalid')) return false;
    const esc = (v) => String(v).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
    const name = (await shopOf(shopId)).name;
    const html = `<div style="font-family:system-ui,sans-serif;max-width:520px;margin:auto;padding:24px;background:#071518;color:#eef7f6;border-radius:16px">
      <div style="height:6px;border-radius:3px;background:repeating-linear-gradient(120deg,#e2382f 0 14px,#fff 14px 28px,#1d4fa3 28px 42px,#fff 42px 56px)"></div>
      <h2 style="margin:18px 0 8px">${esc(subjectLine)}</h2><p style="font-size:16px;line-height:1.5">${esc(text).replace(/\n/g, '<br>')}</p>${extraHtml}
      <p style="color:#9dbcc0;font-size:13px;margin-top:24px">${esc(name)}</p></div>`;
    try {
      const res = await fetch('https://api.resend.com/emails', {
        method: 'POST', headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ from: process.env.MAIL_FROM, to: [to], subject: subjectLine, text, html }), signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) console.warn('Email refused', res.status, await res.text().catch(() => ''));
      return res.ok;
    } catch (e) { console.warn('Email failed', e.message); return false; }
  }

  const siteUrl = (path, s) => s?.website ? s.website + path : (config.origin ? `https://${config.origin}` : '') + path;
  const unsubToken = (uid) => hmac(secret, 'unsub:' + uid).toString('base64url').slice(0, 32);

  // Save to the inbox, then push to every device the person turned notifications on for.
  async function notify(userId, { title, body, url = '/app', email = true, emailExtra = '', shopId }) {
    const u = await q('SELECT id, email, active, email_notes, shop_id FROM users WHERE id = ?').get(userId);
    if (!u || !u.active) return;
    await q('INSERT INTO notifications (user_id, title, body, url) VALUES (?, ?, ?, ?)').run(u.id, title.slice(0, 120), body.slice(0, 500), url);
    await q('DELETE FROM notifications WHERE user_id = ? AND id NOT IN (SELECT id FROM notifications WHERE user_id = ? ORDER BY id DESC LIMIT 200)').run(u.id, u.id);
    const subs = await q('SELECT * FROM push_subs WHERE user_id = ?').all(u.id);
    const work = subs.map((s) => sendPush(s, { title, body, url, tag: url }));
    if (email && u.email_notes) work.push(sendMail(u.email, title, body, emailExtra, shopId ?? u.shop_id));
    // Push and email are not awaited here: callers get control back once the inbox row is saved.
    return { sent: Promise.allSettled(work) };
  }

  // The barber in the chair plus the owners of that barber's shop. Owners of other shops never hear about it.
  const staffFor = async (barberId) => [
    ...(await q("SELECT u.id FROM barbers b JOIN users u ON u.id = b.user_id WHERE b.id = ? AND u.active = 1").all(barberId)).map((x) => x.id),
    ...(await q("SELECT u.id FROM users u JOIN barbers b ON b.shop_id = u.shop_id WHERE b.id = ? AND u.role = 'owner' AND u.active = 1").all(barberId)).map((x) => x.id),
  ];
  const niceDay = (d) => new Date(d + 'T00:00:00Z').toLocaleDateString('en-GB', { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short' });
  const once = async (key) => (await q('INSERT INTO notify_log (key) VALUES (?) ON CONFLICT DO NOTHING').run(key)).changes > 0;

  // ---------- events from bookings ----------
  async function bookingEvent(kind, b, { by, from } = {}) {
    const c = await q('SELECT name, phone FROM users WHERE id = ?').get(b.customer_id) || {};
    const barber = (await q('SELECT name FROM barbers WHERE id = ?').get(b.barber_id))?.name || 'your barber';
    const when = `${niceDay(b.date)}, ${hm(b.start_min)}`;
    if (kind === 'created') {
      for (const id of new Set(await staffFor(b.barber_id))) await notify(id, { title: `New booking: ${when}`, body: `${c.name} (${c.phone}) booked ${b.service} with ${barber}.${b.note ? ` Note: “${b.note}”` : ''}`, url: '/app#desk', shopId: b.shop_id });
    }
    if (kind === 'moved') {
      for (const id of new Set([...await staffFor(b.barber_id), ...(from && from.barber_id !== b.barber_id ? await staffFor(from.barber_id) : [])])) {
        await notify(id, { title: `Moved: now ${when}`, body: `${c.name} moved their ${b.service}${from ? ` from ${niceDay(from.date)}, ${hm(from.start_min)}` : ''}. With ${barber}.`, url: '/app#desk', shopId: b.shop_id });
      }
    }
    if (kind === 'cancelled') {
      for (const id of new Set(await staffFor(b.barber_id))) if (id !== by) await notify(id, { title: `Cancelled: ${when}`, body: `${c.name}'s ${b.service} with ${barber} was cancelled. The time is free again.`, url: '/app#desk', shopId: b.shop_id });
      if (by !== b.customer_id) await notify(b.customer_id, { title: 'Your booking was cancelled', body: `The shop cancelled your ${b.service} with ${barber} on ${when}. Sorry about that! Pick a new time in the app.`, url: '/app#book', shopId: b.shop_id });
    }
  }

  // ---------- scheduled messages ----------
  const JOKES = [
    'Hey {name}, it\'s been {days} days. Your hair has started making its own decisions. Let {barber} take back control. ✂️',
    '{name}, your fade has faded. Come back before it turns into a mullet by accident.',
    'Breaking news: local legend {name} spotted with "just woke up" hair for the third week running. {barber} is on standby.',
    'Your comb filed a complaint, {name}. It says it\'s overworked. Book a trim and give it a break.',
    '{barber} keeps asking about you. We said you\'re fine. Your hair says otherwise. 😅',
    'Roses are red, clippers go buzz, it\'s been {days} days, time to sort out that fuzz.',
    'Hair growth since your last cut: about {mm} mm. Style points lost: all of them. Fix it with a fresh cut, {name}.',
    '{name}, a hat is not a hairstyle. We can help.',
    'It\'s been {days} days, {name}. The barber chair is lonely and has started talking to the mirror.',
    'Even your shadow wants a line-up, {name}. Book {barber} before it leaves you.',
    'Scientists confirm: {days} days is the exact point where "effortless look" becomes "lost a fight with the wind". Time for a cut, {name}.',
    '{name}, your hair called. It wants its shape back. {barber} has your number.',
  ];
  const joke = (vars) => JOKES[crypto.randomInt(JOKES.length)].replace(/\{(\w+)\}/g, (_, k) => vars[k] ?? '');

  // One pass per active shop: each runs on its own clock and opening hours.
  async function tick(at = new Date()) {
    for (const id of await shopIds()) {
      try { await tickShop(await shopOf(id), at); } catch (e) { console.error('Scheduler, shop', id, e); }
    }
  }

  async function tickShop(s, at) {
    const now = shopNow(s.tz, at), today = now.date;
    if (s.closedDays.includes(dow(today))) return await tickReminders(s, now);
    // Morning summary for each barber, an hour before opening (or as soon as the server is up after that).
    if (now.min >= s.open - 60 && now.min < s.close) {
      for (const br of await q('SELECT b.id, b.name, b.user_id FROM barbers b WHERE b.active = 1 AND b.user_id IS NOT NULL AND b.shop_id = ?').all(s.id)) {
        const list = await q("SELECT start_min, service, mins, customer_id FROM bookings WHERE barber_id = ? AND date = ? AND status = 'booked' AND start_min >= ? ORDER BY start_min").all(br.id, today, now.min);
        if (!list.length || !await once(`day:${br.id}:${today}`)) continue;
        const lines = [];
        for (const x of list) lines.push(`${hm(x.start_min)} ${x.service} · ${(await q('SELECT name FROM users WHERE id = ?').get(x.customer_id))?.name || 'Customer'}`);
        await notify(br.user_id, { title: `Today: ${list.length} cut${list.length === 1 ? '' : 's'} booked`, body: lines.join('\n'), url: '/app#desk', shopId: s.id });
      }
    }
    // Heads-up 15 minutes before each cut.
    for (const b of await q("SELECT b.*, br.user_id AS barber_user FROM bookings b JOIN barbers br ON br.id = b.barber_id WHERE b.shop_id = ? AND b.date = ? AND b.status = 'booked' AND b.start_min > ? AND b.start_min <= ? AND br.user_id IS NOT NULL").all(s.id, today, now.min, now.min + 15)) {
      if (!await once(`soon:${b.id}`)) continue;
      const c = await q('SELECT name FROM users WHERE id = ?').get(b.customer_id);
      await notify(b.barber_user, { title: `Next up at ${hm(b.start_min)}: ${c?.name || 'Customer'}`, body: `${b.service}, ${b.mins} min.${b.note ? ` Note: “${b.note}”` : ''}`, url: '/app#desk', email: false, shopId: s.id });
    }
    await tickReminders(s, now);
  }

  // "Time for a cut" nudges, a set number of days after the last visit to this shop. Sent in the daytime only.
  async function tickReminders(s, now) {
    if (config.adminOnly && !s.website) return; // nowhere to book online
    if (!s.remindDays || now.min < 10 * 60 || now.min > 19 * 60) return;
    const cutoff = addDays(now.date, -s.remindDays);
    const rows = await q(`SELECT u.id, u.name, MAX(b.date) AS last FROM users u JOIN bookings b ON b.customer_id = u.id AND b.status = 'completed' AND b.shop_id = ?
      WHERE u.role = 'customer' AND u.active = 1 AND u.reminders = 1 GROUP BY u.id HAVING MAX(b.date) <= ? AND MAX(b.date) >= ?`).all(s.id, cutoff, addDays(cutoff, -60));
    for (const u of rows) {
      const upcoming = await q("SELECT 1 FROM bookings WHERE customer_id = ? AND shop_id = ? AND status = 'booked' AND (date > ? OR (date = ? AND start_min > ?))").get(u.id, s.id, now.date, now.date, now.min);
      // Shop 1 keeps the key format from before shops existed, so nobody gets a reminder twice after the upgrade.
      if (upcoming || !await once(s.id === 1 ? `cut:${u.id}:${u.last}` : `cut:${s.id}:${u.id}:${u.last}`)) continue;
      const lastB = await q("SELECT br.name FROM bookings b JOIN barbers br ON br.id = b.barber_id WHERE b.customer_id = ? AND b.shop_id = ? AND b.status = 'completed' ORDER BY b.date DESC, b.start_min DESC").get(u.id, s.id);
      const days = Math.round((Date.parse(now.date) - Date.parse(u.last)) / 864e5);
      const first = u.name.split(' ')[0];
      const body = joke({ name: first, barber: lastB?.name || 'Your barber', days, mm: Math.round(days * 0.4) });
      const unsub = siteUrl(`/api/unsubscribe?u=${u.id}&t=${unsubToken(u.id)}`, s);
      await notify(u.id, {
        title: `Time for a fresh cut, ${first}? ✂️`, body, url: s.id === 1 ? '/app#book' : `/app?shop=${encodeURIComponent(s.slug)}#book`, shopId: s.id,
        emailExtra: `<p><a href="${siteUrl(s.id === 1 ? '/app#book' : `/app?shop=${encodeURIComponent(s.slug)}#book`, s)}" style="display:inline-block;background:#e2382f;color:#fff;padding:12px 22px;border-radius:99px;text-decoration:none;font-weight:700">Book a chair</a></p>
          <p style="font-size:12px;color:#6f9196">Don't want these? <a style="color:#6f9196" href="${unsub}">Turn off haircut reminders</a>.</p>`,
      });
    }
  }

  function start() {
    const run = async () => { try { await tick(); } catch (e) { console.error('Scheduler', e); } };
    setTimeout(run, 5_000).unref();
    setInterval(run, 60_000).unref();
  }

  return { vapidPublicKey: vapid.publicKey, notify, bookingEvent, tick, start, sendPush, unsubToken, mailReady, validPushEndpoint };
}
