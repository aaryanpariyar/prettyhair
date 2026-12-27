// The super admin and a salon's own site, side by side on one database: usernames, no customer side on the first,
// one salon only on the second.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';
import { ensureAdmin } from '../src/bootstrap.js';
import { render, SMS_DEFAULTS } from '../src/sms.js';
import { shopNow, addDays } from '../src/time.js';
import { testConfig, stop, dropDbs } from './helpers.js';

const PW = 'correct-horse-1', NEW = 'correct-horse-2';
let hq, site, boss, slug, printed = '';

const listen = async (app) => { await new Promise((r) => app.server.listen(0, '127.0.0.1', r)); app.base = `http://127.0.0.1:${app.server.address().port}`; return app; };
function client(app) {
  let cookie = '', csrf = '';
  const call = async (method, url, body) => {
    const r = await fetch(app.base + url, { method, redirect: 'manual', headers: { 'Content-Type': 'application/json', Origin: app.base, Cookie: cookie, 'X-CSRF-Token': csrf }, body: body && JSON.stringify(body) });
    for (const c of r.headers.getSetCookie()) cookie = c.split(';')[0];
    return { status: r.status, data: await r.json().catch(() => null) };
  };
  return { call, async login(email, password, scope = 'auth') { const r = await call('POST', `/api/${scope}/login`, { email, password }); if (r.status === 200) csrf = (await call('GET', `/api/${scope}/me`)).data.csrf; return r.status; } };
}

before(async () => {
  const cfg = await testConfig();
  hq = await listen(await createApp({ ...cfg, adminOnly: true }));
  await hq.db.prepare("INSERT INTO users (role, name, email, password_hash) VALUES ('admin', 'Old admin', 'old@t.local', 'disabled')").run();
  const log = console.log;
  console.log = (s) => { printed += s; };
  try { await ensureAdmin(hq.db, { ADMIN_USERNAME: 'TheBoss', ADMIN_PASSWORD: PW }); await ensureAdmin(hq.db, { ADMIN_USERNAME: 'theboss' }); } finally { console.log = log; }
  slug = (await hq.db.prepare('SELECT slug FROM shops WHERE id = 1').get()).slug;
  site = await listen(await createApp({ ...cfg, siteShop: slug }));
});
after(async () => { for (const a of [site, hq]) if (a) await stop(a); await dropDbs(); });

test('the super admin signs in by username with the random password printed once', async () => {
  const pws = [...printed.matchAll(/One-time password: (\S+)/g)].map((m) => m[1]);
  assert.equal(pws.length, 1);
  assert.notEqual(pws[0], PW, 'ADMIN_PASSWORD is not used for it');
  boss = client(hq);
  assert.equal(await boss.login('theboss', PW, 'admin'), 401);
  assert.equal(await boss.login('TheBoss', pws[0], 'admin'), 200);
  assert.equal((await boss.call('GET', '/api/admin/me')).data.user.mustChange, true);
  assert.equal((await boss.call('POST', '/api/admin/password', { current: pws[0], next: NEW })).status, 200);
});

test('a salon with an owner username: they manage their own salon and nothing else', async () => {
  const add = (o) => boss.call('POST', '/api/admin/clients', { name: 'Lakeside Cuts', preset: 'barbershop', ownerName: 'Lake Owner', ownerEmail: 'lake.owner', ownerPassword: PW, ...o });
  assert.equal((await add({ ownerEmail: 'a b' })).status, 400);
  const { data, status } = await add({});
  assert.equal(status, 200);
  assert.equal((await add({ name: 'Other', ownerEmail: 'LAKE.owner' })).status, 409, 'usernames are unique');
  assert.equal((await boss.call('POST', '/api/admin/users', { role: 'owner', name: 'Pretty Owner', email: 'pretty', password: PW, shopId: 1 })).status, 200);
  assert.equal((await boss.call('GET', `/api/admin/clients/${data.id}`)).data.owners[0].email, 'lake.owner');

  const o = client(hq);
  assert.equal(await o.login('lake.owner', PW), 200);
  assert.equal((await o.call('GET', '/api/owner/catalog')).data.shop.id, data.id);
  assert.equal((await o.call('GET', '/api/admin/clients')).status, 401);
  assert.equal(await client(hq).login('lake.owner', PW, 'admin'), 401);
});

test('editing a user keeps the username, and swaps it for an email when given one', async () => {
  const u = (await boss.call('GET', '/api/admin/users?q=Lake')).data.users[0];
  assert.equal(u.email, 'lake.owner');
  assert.equal((await boss.call('PATCH', `/api/admin/users/${u.id}`, { name: 'Lake Boss', email: u.email })).status, 200);
  assert.equal((await boss.call('PATCH', `/api/admin/users/${u.id}`, { email: 'pretty' })).status, 409);
  assert.equal(await client(hq).login('lake.owner', PW), 200);
  assert.equal((await boss.call('PATCH', `/api/admin/users/${u.id}`, { email: 'lake@t.local' })).status, 200);
  assert.equal(await client(hq).login('lake.owner', PW), 401);
  assert.equal(await client(hq).login('lake@t.local', PW), 200);
  assert.equal((await boss.call('PATCH', `/api/admin/users/${u.id}`, { email: 'lake.owner' })).status, 200);
});

test('the super admin has no customer side', async () => {
  const c = client(hq);
  for (const [m, u] of [['POST', '/api/auth/register'], ['POST', '/api/auth/otp'], ['POST', '/api/auth/otp/verify'], ['POST', '/api/bookings'], ['GET', '/api/manage/abcdefghijklmnop']]) assert.equal((await c.call(m, u, m === 'POST' ? {} : undefined)).status, 404, u);
  for (const u of ['/api/public/shop', '/api/public/shops', '/api/public/availability']) assert.equal((await c.call('GET', u)).status, 401, u);
  for (const u of [`/${slug}`, '/m/abcdefghijklmnop']) assert.equal((await c.call('GET', u)).status, 404, u);
  // A customer made on the salon's site cannot sign in here.
  assert.equal((await client(site).call('POST', '/api/auth/register', { name: 'Cust', email: 'cust@t.local', phone: '9811111111', password: PW })).status, 200);
  assert.equal(await c.login('cust@t.local', PW), 401);
  assert.equal(await client(site).login('cust@t.local', PW), 200);
});

test('a salon\'s own site shows and signs in that salon only', async () => {
  const c = client(site);
  assert.equal((await c.call('GET', '/api/public/shop?shop=lakeside-cuts')).data.shop.slug, slug);
  assert.equal((await c.call('GET', '/api/public/shop')).data.shopCount, 1);
  assert.deepEqual((await c.call('GET', '/api/public/shops')).data.shops.map((s) => s.slug), [slug]);
  assert.equal((await c.call('GET', '/admin')).status, 404);
  assert.equal(await c.login('theboss', NEW, 'admin'), 404);
  assert.equal(await client(site).login('lake.owner', PW), 401);
  assert.equal(await client(site).login('pretty', PW), 200);
  await assert.rejects(createApp({ ...site.config, siteShop: 'nobody' }), /no salon has that short name/);
});

test('a desk booking on the super admin links to the salon\'s own website, or gives no link', async () => {
  const day = addDays(shopNow('Asia/Kathmandu').date, 2), o = client(hq);
  assert.equal(await o.login('pretty', PW), 200);
  const cat = (await o.call('GET', '/api/owner/catalog')).data;
  const book = async (time, phone) => {
    const r = await o.call('POST', '/api/desk/bookings', { barberId: cat.barbers[0].id, serviceId: cat.services[0].id, date: day, start: time, name: 'Sita Rai', phone, source: 'phone' });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    return hq.sms.outbox.at(-1).body;
  };
  const none = await book(600, '9801234567');
  assert.doesNotMatch(none, /\/m\/|link|Change or cancel/);
  assert.equal((await boss.call('PATCH', '/api/admin/clients/1', { website: 'prettyhair.example/' })).status, 200);
  assert.match(await book(720, '9801234568'), /https:\/\/prettyhair\.example\/m\//);
  assert.equal((await boss.call('PATCH', '/api/admin/clients/1', { website: 'not a site' })).status, 400);
});

test('a text without a link drops only the sentence that offers it', () => {
  assert.equal(render('Booked at {business}. Ref {ref}. Change or cancel: {link}', { business: 'X', ref: 'A1', link: '' }), 'Booked at X. Ref A1.');
  for (const k of Object.keys(SMS_DEFAULTS)) for (const l of ['en', 'ne']) assert.doesNotMatch(render(SMS_DEFAULTS[k][l], { link: '', name: 'S' }), /link/);
});
