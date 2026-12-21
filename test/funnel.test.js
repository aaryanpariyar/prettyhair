// Booking funnel: anonymous steps, where visits come from (UTM, QR, other sites), QR codes, and the funnel report.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { createApp } from '../src/app.js';
import { testConfig, stop, dropDbs } from './helpers.js';
import { hashPassword } from '../src/security.js';
import { shopNow, addDays } from '../src/time.js';
import { qrMatrix } from '../public/js/qr.js';

const PW = 'correct-horse-1';
let app, base;

before(async () => {
  app = await createApp(await testConfig());
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${app.server.address().port}`;
  for (const [role, email] of [['admin', 'admin@f.local'], ['owner', 'owner@f.local'], ['barber', 'barber@f.local'], ['customer', 'cust@f.local']])
    await app.db.prepare('INSERT INTO users (role, name, email, phone, password_hash) VALUES (?, ?, ?, ?, ?)').run(role, role, email, '9800000000', await hashPassword(PW));
  await app.db.prepare("UPDATE barbers SET user_id = (SELECT id FROM users WHERE email = 'barber@f.local') WHERE id = 1").run();
});
after(async () => { await stop(app); await dropDbs(); });

function client(origin) {
  let cookie = '', csrf = '';
  const call = async (method, url, body, headers = {}) => {
    const h = { 'Content-Type': 'application/json', Origin: origin || base, ...headers };
    if (cookie) h.Cookie = cookie;
    if (csrf && method !== 'GET') h['X-CSRF-Token'] = csrf;
    const r = await fetch(base + url, { method, headers: h, body: body ? JSON.stringify(body) : undefined });
    for (const c of r.headers.getSetCookie?.() || []) { const kv = c.split(';')[0]; cookie = kv.endsWith('=') ? '' : kv; }
    let data = {}; try { data = await r.json(); } catch { /* none */ }
    return { status: r.status, data };
  };
  return { call, async login(email, scope = 'auth') { await call('POST', `/api/${scope}/login`, { email, password: PW }); csrf = (await call('GET', `/api/${scope}/me`)).data.csrf; } };
}
const row = async (sql, ...a) => await app.db.prepare(sql).get(...a);
const visitId = (n) => `visit-${String(n).padStart(12, '0')}`;
const event = (c, name, visit, via, headers) => c.call('POST', '/api/public/events', { name, visit, via }, headers);
const today = () => shopNow('Asia/Kathmandu').date;
const funnelOf = async (c, prefix = '/api/owner') => (await c.call('GET', `${prefix}/funnel?range=today`)).data;

test('events are anonymous, checked, and counted once per visit', async () => {
  const anon = client();
  assert.equal((await event(anon, 'shop_viewed', visitId(1))).status, 200);
  assert.equal((await event(anon, 'shop_viewed', visitId(1))).status, 200);
  assert.equal((await row("SELECT COUNT(*) AS n FROM events WHERE visit = ?", visitId(1))).n, 1, 'a reload is not a second visit');
  assert.equal((await event(anon, 'booking_confirmed', visitId(1))).status, 400, 'only the server records bookings');
  assert.equal((await event(anon, 'shop_viewed', 'short')).status, 400);
  assert.equal((await event(anon, 'shop_viewed', 'x'.repeat(20) + '<script>')).status, 400);
  assert.equal((await event(client('https://evil.example'), 'shop_viewed', visitId(2))).status, 403, 'other sites cannot post');
  // Even a signed-in customer's events carry nothing about them.
  const cust = client(); await cust.login('cust@f.local');
  await event(cust, 'service_selected', visitId(1));
  const cols = (await app.db.prepare("SELECT column_name AS name FROM information_schema.columns WHERE table_name = 'events'").all()).map((c) => c.name).sort();
  assert.deepEqual(cols, ['campaign', 'channel', 'created_at', 'id', 'medium', 'name', 'shop_id', 'source', 'visit']);
});

test('where a visit came from: QR, social, campaign, search, other sites, direct', async () => {
  const anon = client();
  const cases = [
    [{ source: 'qr', medium: 'qr', campaign: 'Window Poster' }, 'qr', 'window-poster'],
    [{ source: 'Instagram', medium: 'bio' }, 'social', null],
    [{ source: 'newsletter', campaign: 'Dashain 2026!' }, 'campaign', 'dashain-2026'],
    [{ ref: 'www.google.com' }, 'search', null],
    [{ ref: 'm.facebook.com' }, 'social', null],
    [{ ref: 'nepalibarbers.example' }, 'referral', null],
    [{}, 'direct', null],
    ['nonsense', 'direct', null],
  ];
  for (const [i, [via, channel, campaign]] of cases.entries()) {
    await event(anon, 'shop_viewed', visitId(100 + i), via);
    const e = await row('SELECT channel, campaign, source FROM events WHERE visit = ?', visitId(100 + i));
    assert.equal(e.channel, channel, JSON.stringify(via)); assert.equal(e.campaign, campaign, JSON.stringify(via));
  }
  assert.equal((await row('SELECT source FROM events WHERE visit = ?', visitId(103))).source, 'google.com', 'only the site name is kept');
});

test('a QR visit that books and is completed shows up all the way through the funnel', async () => {
  const owner = client(); await owner.login('owner@f.local');
  const qr = (await owner.call('POST', '/api/owner/qr', { label: 'Window poster' })).data.link;
  assert.equal(qr.code, 'window-poster');
  assert.match(qr.path, /^\/\?shop=[a-z0-9-]+&qr=window-poster$/);
  assert.equal((await owner.call('POST', '/api/owner/qr', { label: 'Window poster' })).data.link.code, 'window-poster-2');

  const start = await funnelOf(owner);
  const via = { source: 'qr', medium: 'qr', campaign: 'window-poster' };
  const anon = client();
  for (const n of [201, 202, 203, 204]) await event(anon, 'shop_viewed', visitId(n), via);
  for (const n of [201, 202]) await event(anon, 'service_selected', visitId(n), via);
  await event(anon, 'time_selected', visitId(201), via);
  const cust = client(); await cust.login('cust@f.local');
  const b = await cust.call('POST', '/api/bookings', { barberId: 1, serviceId: 1, date: today(), start: 20 * 60, via });
  const booked = b.status === 200 ? b : await cust.call('POST', '/api/bookings', { barberId: 1, serviceId: 1, date: addDays(today(), 1), start: 600, via });
  assert.equal(booked.status, 200, JSON.stringify(booked.data));
  const bid = booked.data.booking.id;
  assert.deepEqual({ ...await row('SELECT channel, campaign FROM bookings WHERE id = ?', bid) }, { channel: 'qr', campaign: 'window-poster' });
  const conf = await row("SELECT * FROM events WHERE name = 'booking_confirmed' ORDER BY id DESC LIMIT 1");
  assert.equal(conf.visit, null, 'the booking is never linked to the browsing visit');
  assert.equal(conf.campaign, 'window-poster');

  let f = await funnelOf(owner);
  assert.equal(f.now.viewed - start.now.viewed, 4); assert.equal(f.now.service - start.now.service, 2);
  assert.equal(f.now.time - start.now.time, 1); assert.equal(f.now.booked - start.now.booked, 1);
  const camp = f.campaigns.find((c) => c.campaign === 'window-poster');
  assert.equal(camp.label, 'Window poster'); assert.equal(camp.channel, 'qr');
  assert.equal(camp.booked, 1);
  assert.equal(f.channels.find((c) => c.channel === 'qr').booked, 1);

  // Completed (staff can only close it on its day, so move it to today for the test).
  await app.db.prepare('UPDATE bookings SET date = ? WHERE id = ?').run(today(), bid);
  assert.equal((await owner.call('POST', `/api/bookings/${bid}/status`, { status: 'completed' })).status, 200);
  assert.ok(await row("SELECT 1 FROM events WHERE name = 'booking_completed' AND campaign = 'window-poster'"));
  await owner.call('POST', `/api/bookings/${bid}/payments`, { amount: (await row('SELECT price FROM bookings WHERE id = ?', bid)).price, method: 'cash' });
  f = await funnelOf(owner);
  assert.equal(f.campaigns.find((c) => c.campaign === 'window-poster').completed, 1);
  assert.ok(f.campaigns.find((c) => c.campaign === 'window-poster').revenue > 0);
});

test('each shop sees only its own funnel and QR codes; barbers see none', async () => {
  const admin = client(); await admin.login('admin@f.local', 'admin');
  const B = (await admin.call('POST', '/api/admin/clients', { name: 'Funnel Two' })).data.id;
  await admin.call('POST', '/api/admin/users', { role: 'owner', name: 'Owner Two', email: 'owner2@f.local', password: PW, shopId: B });
  const anon = client();
  await event(anon, 'shop_viewed', visitId(301), { source: 'qr', medium: 'qr', campaign: 'b-only' }, { 'X-Shop': 'funnel-two' });
  assert.equal((await row('SELECT shop_id FROM events WHERE visit = ?', visitId(301))).shop_id, B);
  const ownerA = client(); await ownerA.login('owner@f.local');
  const ownerB = client(); await ownerB.login('owner2@f.local');
  assert.ok(!(await funnelOf(ownerA)).campaigns.some((c) => c.campaign === 'b-only'));
  assert.ok((await funnelOf(ownerB)).campaigns.some((c) => c.campaign === 'b-only'));
  assert.equal((await funnelOf(admin, '/api/admin')).now.viewed >= 4, true);
  const qrA = (await ownerA.call('GET', '/api/owner/qr')).data.links[0];
  assert.equal((await ownerB.call('PATCH', `/api/owner/qr/${qrA.id}`, { active: false })).status, 404);
  assert.equal((await ownerA.call('PATCH', `/api/owner/qr/${qrA.id}`, { active: false })).data.link.active, false);
  const barber = client(); await barber.login('barber@f.local');
  assert.equal((await barber.call('GET', '/api/owner/funnel?range=today')).status, 403);
  assert.equal((await barber.call('POST', '/api/owner/qr', { label: 'x' })).status, 403);
});

test('QR codes decode back to the link (when zbarimg is installed)', (t) => {
  try { execFileSync('zbarimg', ['--version'], { stdio: 'ignore' }); } catch { t.skip('zbarimg not installed'); return; }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qr-'));
  try {
    for (const len of [10, 40, 80, 120, 160, 213]) {
      const text = ('https://irisbarber.example/?shop=lakeside-branch&qr=window-poster&x=' + 'a1'.repeat(120)).slice(0, len);
      const m = qrMatrix(text), s = 4, n = (m.length + 8) * s;
      const px = Array.from({ length: n }, (_, y) => Array.from({ length: n }, (_, x) => (m[Math.floor(y / s) - 4]?.[Math.floor(x / s) - 4] ? '1' : '0')).join(' ')).join('\n');
      const file = path.join(dir, `q${len}.pbm`);
      fs.writeFileSync(file, `P1\n${n} ${n}\n${px}\n`);
      assert.equal(execFileSync('zbarimg', ['-q', '--raw', file]).toString().replace(/\n$/, ''), text, `length ${len}`);
    }
    assert.throws(() => qrMatrix('x'.repeat(214)), /too long/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
