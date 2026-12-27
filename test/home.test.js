// The public front page: both languages, live data, nothing unsafe from what the owner types, and no guessed prices.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';
import { waNumber } from '../src/home.js';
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
