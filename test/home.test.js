// The public front page: both languages, live data, nothing unsafe from what the owner types, and no guessed prices.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';
import { waNumber } from '../src/home.js';
import { hashPassword } from '../src/security.js';
import { testConfig, stop, dropDbs } from './helpers.js';

let app, base;
const run = (sql, ...v) => app.db.prepare(sql).run(...v);
const page = async (p) => { const r = await fetch(base + p); return { status: r.status, html: await r.text() }; };
const schema = (html) => JSON.parse(/ld\+json">(.*?)<\/script>/s.exec(html)[1]);

before(async () => {
  app = await createApp({ ...(await testConfig()), origin: 'salon.example' });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${app.server.address().port}`;
});
after(async () => { await stop(app); await dropDbs(); });

test('a new shop: English and Nepali, unconfirmed prices stay TODO and out of the search data', async () => {
  const en = await page('/'), ne = await page('/ne');
  assert.equal(en.status, 200); assert.equal(ne.status, 200);
  assert.match(en.html, /<html lang="en">/); assert.match(ne.html, /<html lang="ne">/);
  assert.match(en.html, /8:00 AM to 7:00 PM/); assert.match(ne.html, /बिहान ८ बजेदेखि साँझ ७ बजेसम्म/); assert.match(ne.html, /कपाल काट्ने/);
  assert.match(en.html, /TODO: price/); assert.doesNotMatch(en.html, /Rs 500/);
  const s = schema(en.html);
  assert.equal(s['@type'], 'HairSalon'); assert.equal(s.makesOffer, undefined); assert.equal(s.openingHoursSpecification.opens, '08:00');
  assert.match(en.html, /hreflang="ne" href="http:\/\/salon\.example\/ne"/);
});

test('what the owner saves shows at once, escaped', async () => {
  await run("UPDATE services SET name = ?, price = 65000, price_set = true WHERE name = 'Haircut'", '</script><img src=x>');
  await run("UPDATE shops SET closed_days = '[6]', open_min = 570 WHERE id = 1");
  const { html } = await page('/');
  assert.doesNotMatch(html, /<img src=x>/); assert.match(html, /Rs 650/); assert.match(html, /9:30 AM to 7:00 PM/);
  const s = schema(html);
  assert.equal(s.makesOffer[0].price, 650); assert.equal(s.openingHoursSpecification.dayOfWeek.length, 6);
});

test('WhatsApp numbers get the country code', () => {
  assert.equal(waNumber('9714093466'), '9779714093466'); assert.equal(waNumber('+977 971-4093466'), '9779714093466');
});

test('a live shop starts with online booking paused, because its prices are guesses', async () => {
  const was = process.env.NODE_ENV;
  process.env.NODE_ENV = 'production';
  let live;
  try { live = await createApp(await testConfig()); } finally { if (was === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = was; }
  assert.equal((await live.db.prepare('SELECT paused FROM shops WHERE id = 1').get()).paused, 1);
  await stop(live);
});

test('the admin edits the website: wording, links and photos show at once, escaped; empty goes back to standard', async () => {
  const PW = 'correct-horse-1', hash = await hashPassword(PW);
  for (const role of ['admin', 'owner']) await run('INSERT INTO users (role, name, email, password_hash, shop_id) VALUES (?, ?, ?, ?, 1)', role, role, `${role}@h.local`, hash);
  const client = async (email, scope) => {
    let cookie = '', csrf = '';
    const call = async (method, url, body) => {
      const r = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json', Origin: base, Cookie: cookie, 'X-CSRF-Token': csrf }, body: body && JSON.stringify(body) });
      if (r.headers.getSetCookie()[0]) cookie = r.headers.getSetCookie()[0].split(';')[0];
      return { status: r.status, data: await r.json() };
    };
    assert.equal((await call('POST', `/api/${scope}/login`, { email, password: PW })).status, 200);
    csrf = (await call('GET', `/api/${scope}/me`)).data.csrf;
    return call;
  };
  const admin = await client('admin@h.local', 'admin'), owner = await client('owner@h.local', 'auth');
  const save = (b) => admin('PUT', '/api/admin/site', b);
  const photo = 'data:image/jpeg;base64,' + Buffer.concat([Buffer.from('ffd8ffe0', 'hex'), Buffer.alloc(200_000, 7)]).toString('base64');

  assert.equal((await owner('PUT', '/api/admin/site', { 'promise.en': 'x' })).status, 401);
  assert.equal((await owner('PUT', '/api/admin/site/photos/hero', { photo })).status, 401);
  for (const bad of ['javascript:alert(1)', 'http://facebook.com/x', 'facebook']) assert.equal((await save({ 'social.Facebook': bad })).status, 400, bad);

  assert.equal((await save({ 'promise.en': '<img src=x> {hours}', 'social.Facebook': 'https://facebook.com/pretty', 'gallery.2.alt.en': 'A fresh fade', __proto__x: 'no', 'why.0.title.ne': 'नयाँ' })).status, 200);
  for (const slot of ['hero', 'gallery.2']) assert.equal((await admin('PUT', `/api/admin/site/photos/${slot}`, { photo })).status, 200);
  assert.equal((await admin('PUT', '/api/admin/site/photos/nope', { photo })).status, 404);
  assert.equal((await admin('PUT', '/api/admin/site/photos/hero', { photo: 'data:image/jpeg;base64,PHN2Zz4=' })).status, 400);

  const { html } = await page('/');
  assert.doesNotMatch(html, /<img src=x>/); assert.match(html, /&#60;img src=x&#62; 9:30 AM to 7:00 PM/);
  assert.match(html, /href="https:\/\/facebook\.com\/pretty"/); assert.match(html, /alt="A fresh fade"/);
  assert.doesNotMatch(html, /TODO: (main|gallery)/, 'empty gallery places are left out once there are photos');
  assert.match((await page('/ne')).html, /नयाँ/);
  const src = /src="(\/api\/public\/site\/photos\/hero[^"]*)"/.exec(html)[1].replace(/&#38;/g, '&');
  const got = await fetch(base + src);
  assert.equal(got.status, 200); assert.equal(got.headers.get('content-type'), 'image/jpeg');

  assert.equal((await save({})).status, 200);
  assert.match((await page('/')).html, /for men and women in Chakrapath/);
  assert.equal((await admin('PUT', '/api/admin/site/photos/hero', { photo: '' })).status, 200);
  assert.match((await page('/')).html, /TODO: main salon photo/);
});
