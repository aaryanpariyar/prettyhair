// Barber ratings, product photos and the Google listing.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';
import { hashPassword } from '../src/security.js';
import { shopNow, addDays } from '../src/time.js';
import { testConfig, stop, dropDbs } from './helpers.js';

const PW = 'correct-horse-1';
let app, base;
const run = async (sql, ...a) => await app.db.prepare(sql).run(...a);

function client() {
  let cookie = '', csrf = '';
  const call = async (method, url, body) => {
    const r = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json', Origin: base, Cookie: cookie, 'X-CSRF-Token': csrf }, body: body && JSON.stringify(body) });
    for (const c of r.headers.getSetCookie()) cookie = c.split(';')[0];
    return { status: r.status, type: r.headers.get('content-type'), data: r.headers.get('content-type')?.startsWith('image/') ? Buffer.from(await r.arrayBuffer()) : await r.json() };
  };
  return { call, async login(email, scope) { assert.equal((await call('POST', `/api/${scope}/login`, { email, password: PW })).status, 200); csrf = (await call('GET', `/api/${scope}/me`)).data.csrf; } };
}
const shop = async () => (await client().call('GET', '/api/public/shop')).data;

before(async () => {
  app = await createApp({ ...(await testConfig()), placesKey: 'test-key' });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${app.server.address().port}`;
  const hash = await hashPassword(PW);
  for (const [role, email] of [['admin', 'admin@s.local'], ['owner', 'owner@s.local'], ['customer', 'c1@s.local'], ['customer', 'c2@s.local']]) {
    await run('INSERT INTO users (role, name, email, phone, password_hash) VALUES (?, ?, ?, ?, ?)', role, email, email, '9800000000', hash);
  }
});
after(async () => { await stop(app); await dropDbs(); });

test('the shop starts with its name, two barbers, three products and its place on the map', async () => {
  const d = await shop();
  assert.equal(d.shop.name, 'Pretty Hair Unisex Salon');
  assert.equal(d.shop.mapEmbed, 'https://maps.google.com/maps?cid=10254042252967902101&output=embed');
  assert.deepEqual(d.barbers.map((b) => b.name), ['Raju Khan', 'Binod Thakur']);
  assert.deepEqual(d.products.map((p) => [p.name, p.photo]), [['Hair mask', null], ['Hair serum', null], ['Shampoo', null]]);
});

test('ratings: only after the visit, only the customer\'s own, once per visit, averaged per barber', async () => {
  const day = addDays(shopNow('Asia/Kathmandu').date, 2), c1 = client(), c2 = client(), guest = client();
  await c1.login('c1@s.local', 'auth'); await c2.login('c2@s.local', 'auth');
  const made = await c1.call('POST', '/api/bookings', { serviceIds: [1, 2], barberId: 1, date: day, start: 600 });
  assert.equal(made.status, 200);
  const [a, b] = made.data.bookings;
  assert.equal((await c1.call('POST', `/api/bookings/${a.id}/rate`, { stars: 5 })).status, 409, 'not before the cut');
  await run("UPDATE bookings SET status = 'completed' WHERE id IN (?, ?)", a.id, b.id);
  assert.equal((await c2.call('POST', `/api/bookings/${a.id}/rate`, { stars: 1 })).status, 404, 'not someone else\'s');
  assert.equal((await client().call('POST', `/api/bookings/${a.id}/rate`, { stars: 1 })).status, 401);
  for (const stars of [0, 6, 2.5, 'x']) assert.equal((await c1.call('POST', `/api/bookings/${a.id}/rate`, { stars })).status, 400, String(stars));
  assert.equal((await c1.call('POST', `/api/bookings/${a.id}/rate`, { stars: 2 })).status, 200);
  assert.equal((await c1.call('POST', `/api/bookings/${b.id}/rate`, { stars: 5 })).status, 200, 'rating again replaces it');

  const g = await guest.call('POST', '/api/bookings', { serviceIds: [1], barberId: 1, date: day, start: 780, guest: { name: 'Guest', phone: '9801112223' } });
  await run("UPDATE bookings SET status = 'completed' WHERE id = ?", g.data.booking.id);
  assert.equal((await guest.call('POST', `/api/manage/${g.data.manage}/rate`, { stars: 4 })).status, 200);
  assert.equal((await guest.call('GET', `/api/manage/${g.data.manage}`)).data.bookings[0].rating, 4);

  const [raju, binod] = (await shop()).barbers;
  assert.deepEqual([raju.rating, raju.ratings], [4.5, 2]);
  assert.deepEqual([binod.rating, binod.ratings], [null, 0]);
});

test('product photos: owner and admin set them, everyone sees them, only real JPEGs of a sane size', async () => {
  const owner = client(), admin = client(), cust = client();
  await owner.login('owner@s.local', 'auth'); await admin.login('admin@s.local', 'admin'); await cust.login('c1@s.local', 'auth');
  const id = (await shop()).products[0].id;
  const jpeg = Buffer.concat([Buffer.from('ffd8ffe0', 'hex'), Buffer.alloc(200_000, 7)]);
  const photo = 'data:image/jpeg;base64,' + jpeg.toString('base64');
  assert.equal((await cust.call('PUT', `/api/owner/products/${id}/photo`, { photo })).status, 403);
  assert.equal((await owner.call('PUT', `/api/owner/products/${id}/photo`, { photo })).status, 200, 'larger than the usual request limit');
  const p = (await shop()).products[0];
  assert.ok(p.photo > 0);
  const got = await client().call('GET', `/api/public/products/${id}/photo?v=${p.photo}`);
  assert.equal(got.type, 'image/jpeg'); assert.ok(got.data.equals(jpeg));
  for (const bad of [undefined, 'hello', 'data:image/svg+xml;base64,PHN2Zz4=', 'data:image/jpeg;base64,PHN2Zz4=']) {
    assert.equal((await owner.call('PUT', `/api/owner/products/${id}/photo`, { photo: bad })).status, 400, String(bad));
  }
  assert.equal((await owner.call('PATCH', `/api/owner/products/${id}`, { name: 'x'.repeat(40_000) })).status, 413, 'other requests keep the small limit');
  assert.equal((await admin.call('GET', `/api/admin/products/${id}/photo`)).status, 200);
  assert.equal((await admin.call('PUT', `/api/admin/products/${id}/photo`, { photo: '' })).status, 200);
  assert.equal((await client().call('GET', `/api/public/products/${id}/photo`)).status, 404);
});

test('Google reviews: fetched once, passed on as written; the key never leaves the server', async (t) => {
  const real = globalThis.fetch;
  let asked = 0;
  t.mock.method(globalThis, 'fetch', async (url, opt) => {
    if (!String(url).startsWith('https://places.googleapis.com/')) return real(url, opt);
    asked++;
    assert.equal(opt.headers['X-Goog-Api-Key'], 'test-key');
    return Response.json({ rating: 5, userRatingCount: 10, reviews: [{ rating: 5, text: { text: 'Great cut' }, authorAttribution: { displayName: 'Sita', uri: 'https://g.co/x' }, relativePublishTimeDescription: 'a week ago' }, { rating: 4 }] });
  });
  const a = await client().call('GET', '/api/public/reviews'), b = await client().call('GET', '/api/public/reviews');
  assert.deepEqual(a.data, { rating: 5, count: 10, reviews: [{ author: 'Sita', link: 'https://g.co/x', stars: 5, text: 'Great cut', when: 'a week ago' }] });
  assert.deepEqual(b.data, a.data); assert.equal(asked, 1);
  assert.ok(!JSON.stringify(await shop()).includes('test-key'));
});
