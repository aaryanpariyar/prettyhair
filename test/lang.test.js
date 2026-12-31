// The app in Nepali: whole lines, lines made of parts, and the things that must never change.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { translate, dateNe } from '../public/js/lang.js';

const names = { 'Hair Wash': 'कपाल धुने', 'Hair Cut Only': 'कपाल काट्ने मात्र', 'No Nepali Yet': '' };
const ne = (s) => translate(s, names);

test('whole lines and the space around them', () => {
  assert.equal(ne('Book a visit'), 'भेट बुक गर्नुहोस्');
  assert.equal(ne('  Sign in\n'), ' साइन इन ');
  assert.equal(ne('Hair Wash'), 'कपाल धुने'); assert.equal(ne('No Nepali Yet'), 'No Nepali Yet');
});

test('lines made of parts', () => {
  assert.equal(ne('Sun 3 Jan, 10:00 – 10:30'), 'आइतबार, ३ जनवरी, १०:०० – १०:३०');
  assert.equal(ne('Tomorrow, 16:00'), 'भोलि, १६:००');
  assert.equal(ne('Hair Cut Only + Hair Wash with Raju Khan'), 'कपाल काट्ने मात्र + कपाल धुने, Raju Khanसँग');
  assert.equal(ne('30 min · earns 25 points'), '३० मिनेट · २५ प्वाइन्ट पाइने');
  assert.equal(ne('Rs 1,500–2,500'), 'रु १,५००–२,५००');
  assert.equal(ne('150 more for Free haircut'), 'निःशुल्क कपाल कटाइका लागि १५० बाँकी');
  assert.equal(ne('December: 1 visit (Hair Wash)'), 'डिसेम्बर: १ भेट (कपाल धुने)');
  assert.equal(dateNe('2027-01-03'), 'आइतबार, ३ जनवरी');
});

test('phones, codes, addresses, names and unknown text stay as they are', () => {
  for (const s of ['+977 9843291762', '9843291762', 'AB12-CD34', 'raju@example.com', 'https://x.example/m/abc', 'Raju Khan', 'constructor', 'नमस्ते', 'A line nobody wrote a row for']) assert.equal(ne(s), s);
});
