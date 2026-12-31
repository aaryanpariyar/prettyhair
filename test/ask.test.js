// What the search box understands: the same words a customer would type, in English, Nepali and Nepali in Latin letters.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { understand, search } from '../public/js/ask.js';

const data = {
  shop: { open: 480, close: 1140, closedDays: [6] }, today: '2026-12-31', // a Thursday
  services: [{ id: 1, name: 'Haircut', nameNe: 'कपाल काट्ने' }, { id: 2, name: 'Beard Trim', nameNe: 'दाह्री ट्रिम' }, { id: 3, name: 'Hair Colour (men)' }, { id: 4, name: 'Hair Colour (women)' }],
  barbers: [{ id: 7, name: 'Raju Khan' }, { id: 8, name: 'Sita Rai' }],
};
const ask = (t) => { const r = understand(t, data); return [r.kind, r.svcs, r.barber, r.date, r.from, r.to]; };

test('free times: service, person, day and hours', () => {
  const D = '2027-01-01';
  assert.deepEqual(ask('haircut tomorrow after 4'), ['times', [1], null, D, 960, null]);
  assert.deepEqual(ask('Hair cut & beard trim tomorrow, between 2 and 5'), ['times', [1, 2], null, D, 840, 1020]);
  assert.deepEqual(ask('beard trim with raju on friday morning'), ['times', [2], 7, D, null, 720]);
  assert.deepEqual(ask('haircut 5 jan before 11am'), ['times', [1], null, '2027-01-05', null, 660]);
  assert.deepEqual(ask('haircut Jan 5 at 3:30'), ['times', [1], null, '2027-01-05', 930, null]);
  assert.deepEqual(ask('book haircut today at 10'), ['times', [1], null, '2026-12-31', 600, null]);
  assert.deepEqual(ask('is sita free today?'), ['times', [], 8, '2026-12-31', null, null]);
  assert.deepEqual(ask('भोलि ४ बजेपछि कपाल काट्ने'), ['times', [1], null, D, 960, null]);
  assert.deepEqual(ask('haircut bholi 4 baje pachi'), ['times', [1], null, D, 960, null]);
});

test('nonsense dates and hours are ignored, not guessed', () => {
  assert.equal(understand('haircut 31 feb', data).date, null);
  assert.equal(understand('haircut today at 99', data).from, null);
  assert.equal(understand('haircut today between 5 and 2', data).to, null);
});

test('a loose service name asks which one instead of picking', () => {
  const r = understand('hair colour tomorrow', data);
  assert.deepEqual([r.svcs, r.maybe], [[], [3, 4]]);
  assert.deepEqual(understand('women hair colour price', data).svcs, [4]);
});

test('the real menu: joined and loose names, men or women from the category', () => {
  const menu = { ...data, categories: [{ id: 1, name: 'Boys Hair Cut & Style' }, { id: 2, name: 'Girls Hair Cut & Style' }, { id: 3, name: 'Beauty Care – Women' }], services: [
    { id: 1, name: 'Hair Cut Only', categoryId: 1 }, { id: 2, name: 'Hair Wash', categoryId: 1 }, { id: 3, name: 'Hair Cutting', categoryId: 2 }, { id: 4, name: 'Threading', categoryId: 3 },
    { id: 5, name: 'Upper Lips Threading', categoryId: 3 }, { id: 6, name: 'Oil Massage with Steam', categoryId: 3 }, { id: 7, name: 'Full Highlight (Men)', categoryId: 1 }, { id: 8, name: 'Full Highlight (Women)', categoryId: 2 }] };
  const got = (t) => { const r = understand(t, menu); return [r.svcs, r.maybe]; };
  assert.deepEqual(got('haircut tomorrow after 4'), [[], [1, 3]]);
  assert.deepEqual(got('mens haircut tomorrow'), [[1], []]);
  assert.deepEqual(got('haircut for girls'), [[3], []]);
  assert.deepEqual(got('upper lips threading price'), [[5], []]);
  assert.deepEqual(got('full highlight'), [[], [7, 8]]);
  assert.deepEqual(got('ladies full highlight'), [[8], []]);
  assert.deepEqual(got('free times with raju'), [[], []]);
});

test('the other questions', () => {
  for (const [text, kind] of [['how much is a haircut', 'price'], ['कपाल काट्ने कति हो', 'price'], ['are you open on saturday', 'hours'], ['what time do you close', 'hours'], ['कति बजे खुल्छ', 'hours'],
    ['where are you', 'where'], ['any offers?', 'offers'], ['how many points do I have', 'points'], ['when is my next appointment', 'mine'], ['cancel my booking', 'mine'],
    ['phone number', 'phone'], ['open times tomorrow', 'times'], ['haircut', null], ['asdf', null], ['', null]]) assert.equal(understand(text, data).kind, kind, text);
});

test('search needs every word, best match first', () => {
  const items = [{ label: 'My haircuts' }, { label: 'Haircut', keys: 'कपाल' }, { label: 'Rewards' }];
  assert.deepEqual(search(items, 'hair').map((x) => x.label), ['Haircut', 'My haircuts']);
  assert.deepEqual(search(items, 'कपाल').map((x) => x.label), ['Haircut']);
  assert.deepEqual(search(items, 'hair zzz'), []);
});
