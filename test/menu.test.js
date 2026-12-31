// 009_menu.sql: the printed menu reaches the salon's running database and no other shop, and keeps what was there.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { mapEmbed } from '../src/google.js';
import { createApp } from '../src/app.js';
import { testConfig, stop, dropDbs } from './helpers.js';

after(dropDbs);
const sql = fs.readFileSync('migrations/009_menu.sql', 'utf8');
const all = (app, q) => app.db.prepare(q).all();

test('the salon gets its menu, phone and hours; a priced service and other shops stay as they are', async () => {
  const app = await createApp(await testConfig());
  try {
    await app.db.exec("UPDATE services SET price_set = true, price = 45000 WHERE name = 'Hot towel shave'");
    await app.db.exec("UPDATE shops SET google_place_id = 'ChIJDyPKHR4Z6zkRysEOFjLm6IE' WHERE id = 1"); // the listing used before
    await app.db.exec("INSERT INTO shops (id, slug, name, phone, open_min, close_min) VALUES (99, 'other', 'Other', '+977 971-4093466', 480, 1140)");
    await app.db.exec("INSERT INTO services (shop_id, name, mins, price, price_set) VALUES (99, 'Haircut', 30, 100, false)");
    await app.db.tx(() => app.db.exec(sql));
    const live = await all(app, 'SELECT * FROM services WHERE shop_id = 1 AND active = 1');
    assert.equal(live.length, 63);
    assert.ok(live.some((s) => s.name === 'Hot towel shave' && s.price === 45000));
    const cut = live.find((s) => s.name === 'Hair Cutting');
    assert.deepEqual([cut.price, cut.price_max, cut.price_set], [25000, 50000, true]);
    assert.ok(live.every((s) => s.mins >= 5 && s.mins % 5 === 0 && s.price > 0 && s.name.length <= 60 && (s.price_max === null || s.price_max > s.price)));
    assert.equal((await all(app, 'SELECT 1 FROM services WHERE shop_id = 1 AND active = 0')).length, 3);
    const [salon, other] = await all(app, 'SELECT phone, close_min, google_place_id FROM shops ORDER BY id');
    assert.deepEqual([salon.phone, salon.close_min], ['+977 9843291762', 1200]);
    assert.equal(mapEmbed(salon.google_place_id), 'https://maps.google.com/maps?cid=10254042252967902101&output=embed');
    assert.equal(other.phone, '+977 971-4093466');
    assert.equal((await all(app, 'SELECT 1 FROM services WHERE shop_id = 99 AND active = 1')).length, 1);
  } finally { await stop(app); }
});
