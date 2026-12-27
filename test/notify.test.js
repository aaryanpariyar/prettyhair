// Notifications: push encryption, booking alerts, reminders and unsubscribe.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import path from 'node:path';
import { createApp } from '../src/app.js';
import { testConfig, stop, dropDbs } from './helpers.js';
import { encryptPush, validPushEndpoint } from '../src/notify.js';
import { hashPassword } from '../src/security.js';
import { shopNow, addDays } from '../src/time.js';

const hmac = (k, d) => crypto.createHmac('sha256', k).update(d).digest();

test('push payloads decrypt on the phone side (RFC 8291)', () => {
  const ua = crypto.createECDH('prime256v1'); ua.generateKeys();
  const auth = crypto.randomBytes(16);
  const msg = JSON.stringify({ title: 'New booking', body: 'Rajan, 10:00 ✂️' });
  const body = encryptPush(msg, ua.getPublicKey().toString('base64url'), auth.toString('base64url'));
  const salt = body.subarray(0, 16), idlen = body[20], asPublic = body.subarray(21, 21 + idlen), ct = body.subarray(21 + idlen);
  assert.equal(body.readUInt32BE(16), 4096);
  const ikm = hmac(hmac(auth, ua.computeSecret(asPublic)), Buffer.concat([Buffer.from('WebPush: info\0'), ua.getPublicKey(), asPublic, Buffer.from([1])]));
  const prk = hmac(salt, ikm);
  const d = crypto.createDecipheriv('aes-128-gcm', hmac(prk, Buffer.from('Content-Encoding: aes128gcm\0\x01')).subarray(0, 16), hmac(prk, Buffer.from('Content-Encoding: nonce\0\x01')).subarray(0, 12));
  d.setAuthTag(ct.subarray(-16));
  const plain = Buffer.concat([d.update(ct.subarray(0, -16)), d.final()]);
  assert.equal(plain.at(-1), 2);
  assert.equal(plain.subarray(0, -1).toString(), msg);
});

test('only real push services are accepted as endpoints', () => {
  assert.ok(validPushEndpoint('https://fcm.googleapis.com/fcm/send/abc'));
  assert.ok(validPushEndpoint('https://web.push.apple.com/QGx'));
  assert.ok(validPushEndpoint('https://updates.push.services.mozilla.com/wpush/v2/x'));
  for (const bad of ['http://fcm.googleapis.com/x', 'https://169.254.169.254/latest', 'https://evil.com/fcm.googleapis.com', 'https://fcm.googleapis.com:8443/x', 'https://localhost/x'])
    assert.ok(!validPushEndpoint(bad), bad);
});

let app, base, barberUid, custUid;
before(async () => {
  app = await createApp(await testConfig());
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${app.server.address().port}`;
  const add = async (role, email) => Number((await app.db.prepare('INSERT INTO users (role, name, email, phone, password_hash) VALUES (?, ?, ?, ?, ?)').run(role, role === 'customer' ? 'Aarav Sharma' : role + ' user', email, '9800000000', await hashPassword('correct-horse-1'))).lastInsertRowid);
  barberUid = await add('barber', 'barber@n.local');
  custUid = await add('customer', 'cust@n.local');
  await app.db.prepare('UPDATE barbers SET user_id = ? WHERE id = 1').run(barberUid);
});
after(async () => { await stop(app); await dropDbs(); });

async function login(email) {
  let cookie = '';
  const call = async (method, url, body) => {
    const r = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json', Origin: base, Cookie: cookie, 'X-CSRF-Token': call.csrf || '' }, body: body ? JSON.stringify(body) : undefined });
    const c = r.headers.getSetCookie?.()[0]; if (c) cookie = c.split(';')[0];
    return { status: r.status, data: await r.json().catch(() => ({})) };
  };
  await call('POST', '/api/auth/login', { email, password: 'correct-horse-1' });
  call.csrf = (await call('GET', '/api/auth/me')).data.csrf;
  return call;
}

test('the barber hears about new bookings and cancellations, nobody else does', async () => {
  const c = await login('cust@n.local'), b = await login('barber@n.local');
  const r = await c('POST', '/api/bookings', { barberId: 1, serviceId: 1, date: addDays(shopNow('Asia/Kathmandu').date, 2), start: 600 });
  assert.equal(r.status, 200);
  let n = (await b('GET', '/api/notes')).data;
  assert.ok(n.items.some((x) => x.title.startsWith('New booking') && x.body.includes('Aarav Sharma')));
  assert.ok(!(await c('GET', '/api/notes')).data.items.some((x) => x.title.startsWith('New booking')), 'customer does not get staff alerts');
  await c('POST', `/api/bookings/${r.data.booking.id}/cancel`);
  n = (await b('GET', '/api/notes')).data;
  assert.ok(n.items.some((x) => x.title.startsWith('Cancelled')));
  await b('POST', '/api/notes/read');
  assert.equal((await b('GET', '/api/notes')).data.unread, 0);
});

test('push subscriptions refuse unknown hosts', async () => {
  const c = await login('cust@n.local');
  const keys = { p256dh: crypto.createECDH('prime256v1').generateKeys().toString('base64url'), auth: crypto.randomBytes(16).toString('base64url') };
  assert.equal((await c('POST', '/api/push/subscribe', { endpoint: 'https://internal.example/hook', keys })).status, 400);
  assert.equal((await c('POST', '/api/push/subscribe', { endpoint: 'https://fcm.googleapis.com/fcm/send/test123', keys })).status, 200);
  assert.equal((await c('POST', '/api/push/unsubscribe', { endpoint: 'https://fcm.googleapis.com/fcm/send/test123' })).status, 200);
  assert.equal((await app.db.prepare('SELECT COUNT(*) AS n FROM push_subs').get()).n, 0);
});

test('haircut reminder comes once, after the set number of days, and can be turned off', async () => {
  // 12:00 in Kathmandu on a fixed day.
  const at = new Date('2027-03-10T06:15:00Z'), today = shopNow('Asia/Kathmandu', at).date;
  await app.db.prepare(`INSERT INTO bookings (shop_id, ref, customer_id, barber_id, service_id, service, date, start_min, mins, price, points, status)
    VALUES (1, 'OLD001', ?, 1, 1, 'Haircut', ?, 600, 30, 500, 40, 'completed')`).run(custUid, addDays(today, -21));
  const count = async () => (await app.db.prepare("SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND title LIKE 'Time for a fresh cut%'").get(custUid)).n;
  await app.notifier.tick(new Date('2027-03-10T00:15:00Z')); // 06:00 local: too early, nothing sent
  assert.equal(await count(), 0);
  await app.notifier.tick(at);
  assert.equal(await count(), 1);
  const msg = (await app.db.prepare("SELECT body FROM notifications WHERE user_id = ? AND title LIKE 'Time for a fresh cut%'").get(custUid)).body;
  assert.ok(!msg.includes('{'), 'placeholders are filled: ' + msg);
  await app.notifier.tick(at);
  assert.equal(await count(), 1, 'never sent twice');
  // Unsubscribe link from the email turns reminders off.
  const t = app.notifier.unsubToken(custUid);
  assert.equal((await fetch(`${base}/api/unsubscribe?u=${custUid}&t=${'x'.repeat(32)}`)).status, 400);
  assert.equal((await fetch(`${base}/api/unsubscribe?u=${custUid}&t=${t}`)).status, 200);
  assert.equal((await app.db.prepare('SELECT reminders FROM users WHERE id = ?').get(custUid)).reminders, 0);
});

test('barber gets a heads-up shortly before a cut', async () => {
  const at = new Date('2027-03-11T06:15:00Z'), today = shopNow('Asia/Kathmandu', at).date; // 12:00 local
  const id = Number((await app.db.prepare(`INSERT INTO bookings (shop_id, ref, customer_id, barber_id, service_id, service, date, start_min, mins, price, points)
    VALUES (1, 'SOON01', ?, 1, 1, 'Haircut', ?, 730, 30, 500, 40)`).run(custUid, today)).lastInsertRowid);
  await app.notifier.tick(at);
  await app.notifier.tick(at);
  const rows = await app.db.prepare("SELECT title FROM notifications WHERE user_id = ? AND title LIKE 'Next up at 12:10%'").all(barberUid);
  assert.equal(rows.length, 1);
  assert.ok(await app.db.prepare("SELECT 1 FROM notifications WHERE user_id = ? AND title LIKE 'Today: 1 cut%'").get(barberUid), 'morning summary');
  assert.ok(id > 0);
});
