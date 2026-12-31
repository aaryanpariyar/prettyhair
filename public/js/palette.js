// The search box (Ctrl+K, / or the search button) on the website and in the app: finds pages, services, stylists and
// visits, and answers plain questions from the salon's own prices and open times. Also the single-key shortcuts.
import { $, $$, esc, api, openDialog, closeDialog, fail, hm, money, niceDate, addDays } from './ui.js';
import { understand, search } from './ask.js';
import { dateNe, digits as deva, weekdayNe } from './lang.js';

let ne = false, L; // set when the page is ready: the app only knows its language then
const NE = {
  hint: 'सेवा, मूल्य वा खाली समय सोध्नुहोस्', results: 'नतिजा', close: 'बन्द', tip: 'यसरी सोध्नुहोस्', looking: 'खाली समय हेर्दै…',
  whichSvc: 'कुन सेवा?', whichPrice: 'सेवा र मूल्य', paused: 'अहिले अनलाइन बुकिङ बन्द छ।', callUs: 'फोन गर्नुहोस्',
  free: '{what}: खाली समय रोज्नुहोस्।', other: 'त्यो बेला खाली छैन। सबैभन्दा नजिकको खाली समय:', none: 'आउने दिनहरूमा त्यस्तो खाली समय भेटिएन।',
  open: 'हामी {hours} खुला हुन्छौं।', closedOn: '{days} बन्द हुन्छ।', closedDay: '{day} बन्द छ।', askShop: 'सलुनमा सोध्नुहोस्', min: 'मिनेट',
  offers: 'अहिलेका अफर', noOffers: 'अहिले कुनै अफर छैन।', signIn: 'यो हेर्न साइन इन गर्नुहोस्।', signInGo: 'साइन इन', points: 'तपाईंसँग {n} प्वाइन्ट छ।',
  next: 'तपाईंको अर्को भेट: {when}, {what}।', noNext: 'तपाईंको कुनै बुकिङ छैन।', seeVisits: 'मेरो बुकिङ हेर्नुहोस्', seePoints: 'पुरस्कार हेर्नुहोस्', book: 'बुक गर्नुहोस्',
  nothing: 'यो बुझिएन। सेवा, मूल्य, खुल्ने समय वा "भोलि ४ बजेपछि" जस्तो समय सोध्नुहोस्।', map: 'नक्सामा हेर्नुहोस्', today: 'आज', tomorrow: 'भोलि', off: 'छुट',
  keys: 'किबोर्ड सर्टकट', keysOn: 'एक अक्षरका सर्टकट चलाउनुहोस्', find: 'खोज्नुहोस् वा सोध्नुहोस्', help: 'यो सूची', done: 'ठीक छ',
  egTime: '{s} भोलि ४ बजेपछि', egPrice: '{s} कति हो?', egOpen: 'कति बजे खुल्छ?',
}, EN = {
  hint: 'Search, or ask about prices and free times', results: 'Results', close: 'Close', tip: 'Try asking', looking: 'Looking for free times…',
  whichSvc: 'Which service?', whichPrice: 'Services and prices', paused: 'Online booking is paused right now.', callUs: 'Call the salon',
  free: '{what}: pick a free time.', other: 'Nothing is free then. The closest free times are:', none: 'No free time like that in the days open for booking.',
  open: 'We are open {hours}.', closedOn: 'Closed on {days}.', closedDay: 'Closed on {day}.', askShop: 'Ask the salon', min: 'min',
  offers: 'Offers right now', noOffers: 'There are no offers right now.', signIn: 'Sign in to see that.', signInGo: 'Sign in', points: 'You have {n} points.',
  next: 'Your next visit: {when}, {what}.', noNext: 'You have nothing booked.', seeVisits: 'See my visits', seePoints: 'See rewards', book: 'Book a visit',
  nothing: 'I did not understand that. Ask for a service, a price, our hours, or a time like "tomorrow after 4".', map: 'Open in Maps', today: 'today', tomorrow: 'tomorrow', off: 'off',
  keys: 'Keyboard shortcuts', keysOn: 'Use single-key shortcuts', find: 'Search or ask', help: 'This list', done: 'Done',
  egTime: '{s} tomorrow after 4', egPrice: 'How much is {s}?', egOpen: 'When are you open?',
};
const say = (k, v = {}) => L[k].replace(/\{(\w+)\}/g, (_, x) => v[x]);
const cap = (s) => s[0].toUpperCase() + s.slice(1);
const digits = (s) => (ne ? deva(s) : s);
const num = (n) => digits(Number(n).toLocaleString('en-IN', { maximumFractionDigits: 2 }));
const clock = (m) => digits(hm(m));
const mac = /Mac|iPhone|iPad/.test(navigator.platform);
const stored = (k) => { try { return localStorage.getItem(k); } catch { return null; } };

// opts: load() gives what /api/public/shop gives; items() the things to find; book(pick) opens booking with those choices;
// mine() the signed-in customer's { points, next: { when, what } } or null; ask: false for staff, who only search.
export function setupPalette(opts) {
  ne = document.documentElement.lang === 'ne'; L = ne ? NE : EN;
  let data = null, items = [], shown = [], at = 0, turn = 0, timer;

  const named = (s) => (ne && s.nameNe) || s.name;
  const groupOf = (s) => { const c = data.categories.find((x) => x.id === s.categoryId); return c && named(c); };
  const cash = (p) => (ne ? `रु ${num(p / 100)}` : money(p, data.shop.currency));
  const price = (s) => (s.priceSet === false ? L.askShop : `${cash(s.price)}${s.priceMax ? `–${num(s.priceMax / 100)}` : ''}`);
  const dayName = (d) => (d === data.today ? L.today : d === addDays(data.today, 1) ? L.tomorrow
    : ne ? dateNe(d) : niceDate(d));
  const weekday = (i) => (ne ? weekdayNe(i) : new Date(Date.UTC(2023, 0, 1 + i)).toLocaleDateString('en-GB', { timeZone: 'UTC', weekday: 'long' }));
  const link = (label, href, blank) => ({ label, run: () => (blank ? open(href, '_blank', 'noopener') : location.assign(href)) });
  const call = () => (data.shop.phone ? [{ ...link(L.callUs, `tel:${data.shop.phone.replace(/[^\d+]/g, '')}`), hint: data.shop.phone }] : []);

  async function times(q) {
    if (data.shop.paused) return { text: L.paused, options: call() };
    const again = (s) => ({ label: named(s), hint: groupOf(s) || `${num(s.mins)} ${L.min}`, stay: true, run: () => reply({ ...q, svcs: [s.id], maybe: [] }) });
    if (!q.svcs.length) return { text: L.whichSvc, options: data.services.filter((s) => !q.maybe.length || q.maybe.includes(s.id)).slice(0, 12).map(again) };
    const svcs = q.svcs.map((id) => data.services.find((s) => s.id === id)), who = data.barbers.find((b) => b.id === q.barber);
    const url = `/api/public/availability?services=${q.svcs.join(',')}&staff=${q.barber ?? 'any'}`;
    const days = (await api('GET', url)).days.filter((d) => d.free && !d.closed);
    const find = async (list) => {
      // shortcut: looks at 5 days at most, so "after 6pm" can miss a sixth day; raise it if people ask for rare hours.
      for (const d of list.slice(0, 5)) {
        const free = (await api('GET', `${url}&date=${d.date}`)).slots.filter((x) => x.s === 'free' && x.m >= (q.from ?? 0) && x.m < (q.to ?? 1440));
        if (free.length) return free.slice(0, 8).map((x) => ({ label: `${cap(dayName(d.date))}, ${clock(x.m)}`, hint: L.book, run: () => opts.book({ svcs: q.svcs, barber: q.barber ?? undefined, date: d.date, time: x.m }) }));
      }
      return [];
    };
    const what = svcs.map(named).join(' + ') + (who ? `, ${who.name}` : '');
    const wanted = await find(q.date ? days.filter((d) => d.date === q.date) : days);
    if (wanted.length) return { text: say('free', { what }), options: wanted };
    const later = q.date ? await find(days.filter((d) => d.date > q.date)) : [];
    return later.length ? { text: L.other, options: later } : { text: L.none, options: call() };
  }

  async function answer(q) {
    const s = data.shop, hours = `${clock(s.open)}–${clock(s.close)}`;
    switch (q.kind) {
      case 'times': return times(q);
      case 'price': {
        const ids = [...q.svcs, ...q.maybe], list = data.services.filter((x) => !ids.length || ids.includes(x.id));
        return { text: list.length === 1 ? `${named(list[0])}: ${price(list[0])}` : L.whichPrice, options: list.slice(0, 12).map((x) => ({ label: named(x), hint: price(x), run: () => opts.book({ svcs: [x.id] }) })) };
      }
      case 'hours': {
        const shut = q.date && s.closedDays.includes(new Date(q.date + 'T00:00:00Z').getUTCDay());
        return { text: shut ? say('closedDay', { day: dayName(q.date) }) : [say('open', { hours }), s.closedDays.length && !q.date ? say('closedOn', { days: s.closedDays.map(weekday).join(', ') }) : ''].join(' '), options: call() };
      }
      case 'where': return { text: s.address || L.askShop, options: [...(s.address ? [link(L.map, `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${s.name}, ${s.address}`)}${s.placeId ? `&query_place_id=${encodeURIComponent(s.placeId)}` : ''}`, true)] : []), ...call()] };
      case 'phone': return { text: s.phone || L.askShop, options: call() };
      case 'offers': return data.deals.length ? { text: L.offers, options: data.deals.map((p) => ({ label: p.name, hint: `${p.kind === 'percent' ? `${num(p.value)}%` : cash(p.value)} ${L.off}`, run: () => opts.book(p.serviceId ? { svcs: [p.serviceId] } : {}) })) } : { text: L.noOffers, options: [] };
      case 'points': case 'mine': {
        const m = await opts.mine();
        if (!m) return { text: L.signIn, options: [link(L.signInGo, '/login?next=' + encodeURIComponent(q.kind === 'points' ? '/app#rewards' : '/app#visits'))] };
        if (q.kind === 'points') return { text: say('points', { n: num(m.points) }), options: [link(L.seePoints, '/app#rewards')] };
        return m.next ? { text: say('next', m.next), options: [link(L.seeVisits, '/app#visits')] } : { text: L.noNext, options: [{ label: L.book, run: () => opts.book({}) }] };
      }
    }
    return null;
  }

  // ---------- drawing ----------
  const mark = () => {
    $$('#palList [role=option]').forEach((el, i) => el.setAttribute('aria-selected', i === at));
    const el = $(`#pal-${at}`);
    if (el) { $('#palIn').setAttribute('aria-activedescendant', el.id); el.scrollIntoView({ block: 'nearest' }); } else $('#palIn').removeAttribute('aria-activedescendant');
  };
  function draw(text, list) {
    if (!$('#palIn')) return;
    shown = list; at = 0;
    $('#palSay').textContent = text;
    const ul = $('#palList');
    ul.hidden = !list.length; $('#palIn').setAttribute('aria-expanded', !!list.length);
    ul.innerHTML = list.map((x, i) => `<li role="option" id="pal-${i}" data-i="${i}" aria-selected="${!i}"><span>${esc(x.label)}</span>${x.key ? `<span class="kbd">${esc(x.key)}</span>` : x.hint ? `<span class="small mute">${esc(x.hint)}</span>` : ''}</li>`).join('');
    mark();
  }
  async function reply(q) {
    const mineTurn = ++turn;
    if (q.kind === 'times' && q.svcs.length) draw(L.looking, []);
    const a = await answer(q).catch((e) => ({ text: e.message, options: [] }));
    if (a && mineTurn === turn) draw(a.text, a.options);
  }
  function typed() {
    clearTimeout(timer); turn++;
    const text = $('#palIn').value.trim();
    if (!text) {
      const s = opts.ask !== false && data?.services[0], eg = s ? ['egTime', 'egPrice', 'egOpen'].map((k) => say(k, { s: named(s) })) : [];
      return draw(eg.length ? L.tip : '', [...eg.map((label) => ({ label, stay: true, run: () => { $('#palIn').value = label; typed(); } })), ...items.filter((x) => x.page)]);
    }
    const found = search(items, text).slice(0, 12), q = opts.ask !== false && data ? understand(text, data) : { kind: null };
    // Just a service or a person: their next free times, unless the words found something by name.
    if (!q.kind && !found.length && (q.svcs?.length || q.maybe?.length)) q.kind = 'times';
    if (!q.kind) return draw(found.length ? '' : opts.ask === false ? '' : L.nothing, found.length || opts.ask === false || !data ? found : call());
    timer = setTimeout(() => reply(q), 250);
  }
  const pick = (i) => { const x = shown[i]; if (!x) return; if (!x.stay) closeDialog(); x.run(); if (x.stay) $('#palIn')?.focus(); };

  async function show() {
    if ($('dialog[open]')) return;
    const d = openDialog(`<div class="pal"><div class="pal-in"><input id="palIn" class="input" role="combobox" aria-expanded="false" aria-controls="palList" aria-autocomplete="list" aria-label="${L.find}" placeholder="${L.hint}" autocomplete="off" spellcheck="false" maxlength="120"><button type="button" class="btn ghost sm" data-close>${L.close}</button></div>
      <p id="palSay" role="status"></p><ul id="palList" role="listbox" aria-label="${L.results}" hidden></ul></div>`);
    d.addEventListener('close', () => { clearTimeout(timer); turn++; $('.pal', d)?.remove(); }, { once: true }); // "#palIn exists" means the box is open
    $('#palIn').addEventListener('input', typed);
    $('#palIn').addEventListener('keydown', (e) => {
      if (e.isComposing) return;
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); if (shown.length) { at = (at + (e.key === 'ArrowDown' ? 1 : -1) + shown.length) % shown.length; mark(); } }
      if (e.key === 'Enter') { e.preventDefault(); pick(at); }
    });
    $('.pal', d).addEventListener('click', (e) => { const li = e.target.closest('[data-i]'); if (li) pick(Number(li.dataset.i)); });
    try {
      const got = await opts.load();
      data = { ...got, today: got.shop.today.date };
      items = await opts.items(data);
      if ($('#palIn')) typed();
    } catch (e) { fail(e); }
  }

  // ---------- keys ----------
  let keyed = [];
  const keysOff = () => stored('keysOff') === '1';
  function help() {
    if ($('dialog[open]')) return;
    const row = (k, label) => `<li><span class="kbd">${esc(k)}</span> ${esc(label)}</li>`;
    openDialog(`<div class="in"><h2>${L.keys}</h2><ul class="keys">${row(mac ? '⌘ K' : 'Ctrl K', L.find)}${row('/', L.find)}${keyed.map((x) => row(x.key, x.label)).join('')}${row('?', L.help)}</ul>
      <label class="check"><input type="checkbox" id="keysOn" ${keysOff() ? '' : 'checked'}> ${L.keysOn}</label><button class="btn go" data-close>${L.done}</button></div>`);
    $('#keysOn').addEventListener('change', (e) => { try { localStorage.setItem('keysOff', e.target.checked ? '0' : '1'); } catch { /* storage blocked */ } });
  }
  document.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'k') { e.preventDefault(); if ($('#palIn')) closeDialog(); else show(); return; }
    if (e.ctrlKey || e.metaKey || e.altKey || e.repeat || keysOff() || $('dialog[open]') || e.target.closest?.('input, textarea, select, [contenteditable]')) return;
    if (e.key === '/') { e.preventDefault(); show(); } else if (e.key === '?') help();
    else keyed.find((x) => x.key === e.key.toLowerCase())?.run();
  });
  Promise.resolve(opts.items(null)).then((list) => { keyed = list.filter((x) => x.key); });
  for (const b of $$('[data-find]')) { b.hidden = false; b.addEventListener('click', show); }
  return { show, help };
}
