// The signed-in customer's first screen: cards they can hide and reorder (kept on this device), and the first-time tour.
import { $, $$, esc, comb, money, plural, niceDate } from './ui.js';
import { dealText } from './growth.js';

const NAMES = { next: 'Next visit', points: 'Points', again: 'Book again', offers: 'Offers', chart: 'Your last 6 months', feed: 'Activity' };
const read = (k) => { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } };
const save = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* storage blocked */ } };

// c: paint, root, pub, my, me, list (visits), dayLabel, isPast, minsUntil
export function homeView(c) {
  const { pub, my, me, list } = c, cur = pub.shop.currency;
  const saved = read('homeCards') || {}, ids = Object.keys(NAMES);
  const order = [...new Set([...(saved.order || []), ...ids])].filter((x) => NAMES[x]), off = new Set(saved.off || []);
  let arranging = false, measure = 'visits';

  const up = list.filter((b) => b.status === 'booked' && !c.isPast(b)).at(-1); // newest first, so the last is the soonest
  const done = list.filter((b) => b.status === 'completed'), free = my.points.balance - my.points.reserved;
  const here = done.find((b) => !b.shopId || b.shopId === pub.shop.id);
  const local = (at) => new Date(at).toLocaleString('sv-SE', { timeZone: pub.shop.tz }).slice(0, 16).replace(' ', 'T');

  // ---------- months ----------
  const today = pub.shop.today.date, months = [];
  for (let i = 5; i >= 0; i--) months.push(new Date(Date.UTC(Number(today.slice(0, 4)), Number(today.slice(5, 7)) - 1 - i, 1)).toISOString().slice(0, 7));
  const inMonth = (m) => done.filter((b) => b.date.startsWith(m));
  const value = (m) => (measure === 'visits' ? inMonth(m).length : my.ledger.filter((x) => x.delta > 0 && local(x.at).startsWith(m)).reduce((n, x) => n + x.delta, 0));
  const monthName = (m, month = 'long') => new Date(m + '-01T00:00:00Z').toLocaleDateString('en-GB', { timeZone: 'UTC', month });
  const detail = (m) => `${monthName(m)}: ${measure === 'visits' ? plural(value(m), 'visit') + (value(m) ? ` (${inMonth(m).map((b) => b.service).slice(0, 3).join(', ')})` : '') : plural(value(m), 'point') + ' earned'}`;
  const chart = () => {
    const max = Math.max(1, ...months.map(value));
    return `<div class="seg-row">${[['visits', 'Visits'], ['points', 'Points earned']].map(([k, l]) => `<button class="chip" data-h="measure" data-k="${k}" aria-pressed="${measure === k}">${l}</button>`).join('')}</div>
      <div class="bars months">${months.map((m) => `<button class="b" data-h="month" data-k="${m}" aria-label="${esc(detail(m))}"><em>${value(m)}</em><i data-h100="${(value(m) / max) * 100}"></i><span>${monthName(m, 'short')}</span></button>`).join('')}</div>
      <p class="small mute" id="monthSay" aria-live="polite">Tap a month to see more.</p>`;
  };

  // ---------- activity ----------
  const events = [
    ...list.flatMap((b) => [
      { at: local(b.createdAt), text: `Booked ${b.service}`, sub: `for ${niceDate(b.date)}, ${b.time}`, k: 'book' },
      b.status === 'completed' && { at: `${b.date}T${b.end}`, text: `${b.service} with ${b.barber}`, sub: b.points ? `+${b.points} points` : 'Visit done', k: 'done' },
      b.status === 'cancelled' && b.cancelledAt && { at: local(b.cancelledAt), text: `Cancelled ${b.service}`, sub: `was ${niceDate(b.date)}, ${b.time}`, k: 'off' },
      b.status === 'noshow' && { at: `${b.date}T${b.time}`, text: `Missed ${b.service}`, sub: 'No points', k: 'off' },
    ]),
    ...my.ledger.filter((x) => x.kind !== 'visit').map((x) => ({ at: local(x.at), text: x.label, sub: `${x.delta > 0 ? '+' : '−'}${plural(Math.abs(x.delta), 'point')}`, k: x.delta > 0 ? 'done' : 'gift' })),
  ].filter(Boolean).sort((a, z) => (a.at < z.at ? 1 : -1)).slice(0, 6);

  const deal = pub.deals.slice(0, 3).map((p) => { const d = dealText(p, pub.services.find((s) => s.id === p.serviceId)?.name); return `<a class="item" href="#book${p.serviceId ? `?s=${p.serviceId}` : ''}"><span class="grow"><strong>${esc(p.name)}</strong><br><span class="small mute">${esc(d.when || 'Any time')}</span></span><b class="tag teal">${esc(p.kind === 'percent' ? d.off : `${money(p.value, cur)} off`)}</b></a>`; }).join('');
  const inDays = up && Math.max(0, Math.round((Date.parse(up.date) - Date.parse(today)) / 864e5));
  const next = pub.rewards.find((r) => r.cost > free);
  const CARDS = {
    next: () => (up ? `<p class="eyebrow">${inDays ? `In ${plural(inDays, 'day')}` : 'Today'}</p><p class="big">${esc(c.dayLabel(up.date))}, ${esc(up.time)}</p><p class="mute">${esc(up.service)} with ${esc(up.barber)}${up.shopId && up.shopId !== pub.shop.id ? ` · ${esc(up.shop)}` : ''}</p>
      <div class="row"><a class="btn go sm" href="#visits">Move or cancel</a><button class="btn ghost sm" data-act="ics" data-id="${up.id}">Add to calendar</button></div>`
      : `<p class="big">Nothing booked yet</p><p class="mute">Pick a service and see the open times.</p><div class="row"><a class="btn go sm" href="#book">Book a visit</a><button class="btn ghost sm" data-h="find">Ask for a time</button></div>`),
    points: () => `<p><b class="pts num">${free}</b> <span class="mute">points</span></p>${comb(next ? free / next.cost : pub.rewards.length ? 1 : 0)}<p class="small mute">${next ? `${next.cost - free} more for ${esc(next.name)}` : pub.rewards.length ? 'You can use every reward' : 'Points are added after each visit'}</p><a class="btn ghost sm" href="#rewards">See rewards</a>`,
    again: () => (here ? `<p class="big">${esc(here.service)}</p><p class="mute">Last time: ${esc(niceDate(here.date))} with ${esc(here.barber)}</p><button class="btn go sm" data-act="again" data-id="${here.id}">Same again</button>`
      : `<p class="mute">Your last visit will show here, ready to repeat. Start with one of these:</p><div class="chips">${pub.services.slice(0, 4).map((s) => `<a class="chip" href="#book?s=${s.id}">${esc(s.name)}</a>`).join('')}</div>`),
    offers: () => (deal ? `<div class="list">${deal}</div>` : my.referral.points ? `<p class="mute">No deals today. Bring a friend instead: you both get <b>${my.referral.points} points</b> after their first visit.</p><a class="btn ghost sm" href="#rewards">Invite a friend</a>` : '<p class="mute">No deals right now. New ones show here first.</p><a class="btn ghost sm" href="#book">See services</a>'),
    chart: () => (done.length || my.ledger.length ? chart() : '<p class="mute">After your first visit you can follow your visits and points here.</p><a class="btn ghost sm" href="#book">Book the first one</a>'),
    feed: () => (events.length ? `<ol class="feed">${events.map((e) => `<li class="f-${e.k}"><strong>${esc(e.text)}</strong><span class="small mute">${esc(e.sub)}</span><time class="tiny dim" datetime="${e.at}">${esc(c.dayLabel(e.at.slice(0, 10)))}, ${e.at.slice(11)}</time></li>`).join('')}</ol><a class="btn ghost sm" href="#visits">All visits</a>` : '<p class="mute">Bookings, visits and points will be listed here as they happen.</p>'),
  };

  function draw(focus) {
    const on = order.filter((x) => !off.has(x)), hour = Math.floor(pub.shop.today.min / 60);
    c.paint(`<div class="h-row"><div><p class="eyebrow">Good ${hour < 12 ? 'morning' : hour < 17 ? 'afternoon' : 'evening'}</p><h1>${esc(me.name.split(' ')[0])}</h1></div>
        <button class="btn ghost sm" id="arrange" data-h="arrange" aria-pressed="${arranging}">${arranging ? 'Done' : 'Arrange cards'}</button></div>
      <div class="home-grid">${on.map((x, i) => `<section class="card stack w-${x}" aria-label="${NAMES[x]}"><div class="row"><h2 class="grow">${NAMES[x]}</h2>${arranging ? `
        <button class="iconbtn" data-h="up" data-k="${x}" aria-label="Move ${NAMES[x]} earlier" ${i ? '' : 'disabled'}>↑</button><button class="iconbtn" data-h="down" data-k="${x}" aria-label="Move ${NAMES[x]} later" ${i < on.length - 1 ? '' : 'disabled'}>↓</button>
        <button class="btn ghost sm" data-h="hide" data-k="${x}" aria-label="Hide ${NAMES[x]}">Hide</button>` : ''}</div>${CARDS[x]()}</section>`).join('')}</div>
      ${!on.length && !arranging ? '<div class="empty"><p>Every card is hidden.</p><button class="btn go sm" data-h="arrange">Choose cards</button></div>' : ''}
      ${arranging && off.size ? `<div class="section"><h2>Hidden</h2><div class="chips">${order.filter((x) => off.has(x)).map((x) => `<button class="chip" data-h="add" data-k="${x}">+ ${NAMES[x]}</button>`).join('')}</div></div>` : ''}`);
    requestAnimationFrame(() => $$('.months i', c.root()).forEach((i) => { i.style.height = Math.max(2, Number(i.dataset.h100) * 0.9) + 'px'; }));
    $('.view', c.root()).addEventListener('click', click);
    if (focus) ($(`${focus}:not(:disabled)`, c.root()) || $('#arrange')).focus();
  }
  function click(e) {
    const b = e.target.closest('[data-h]');
    if (!b) return;
    const { h, k } = b.dataset;
    if (h === 'find') return c.find();
    if (h === 'month') { $('#monthSay').textContent = detail(k); return; }
    if (h === 'measure') { measure = k; return draw(`[data-h=measure][data-k=${k}]`); }
    if (h === 'arrange') { arranging = !arranging; return draw('#arrange'); }
    if (h === 'hide') off.add(k); else if (h === 'add') off.delete(k);
    else { // swap with the neighbour that shows
      const on = order.filter((x) => !off.has(x)), other = on[on.indexOf(k) + (h === 'up' ? -1 : 1)], i = order.indexOf(k), j = order.indexOf(other);
      [order[i], order[j]] = [order[j], order[i]];
    }
    save('homeCards', { order, off: [...off] });
    draw(h === 'hide' || h === 'add' ? '#arrange' : `[data-h=${h}][data-k=${k}]`);
  }
  draw();
}

// ---------- first visit tour: lights up one thing at a time ----------
export function tour(force) {
  if ((!force && read('toured')) || $('dialog[open]')) return;
  const steps = [['[data-tab=book]', 'Book in seconds', 'Pick a service, a person and an open time. Taken times update as you look.'],
    ['[data-tab=visits]', 'Your visits', 'Move or cancel here, rate a visit, or book the same again.'],
    ['[data-tab=rewards]', 'Points for every visit', 'Trade them for rewards, and get more when friends join.'],
    ['#find', 'Just ask', 'Type “haircut tomorrow after 4” or “how much is a beard trim”. Ctrl K opens this too.'],
    ['#arrange', 'Make it yours', 'Hide or reorder the cards on this screen.']].filter(([s]) => $(s)?.getClientRects().length);
  const d = document.createElement('dialog');
  let i = 0;
  d.className = 'tour'; d.setAttribute('aria-labelledby', 'tourT');
  document.body.append(d);
  const place = () => {
    const r = $(steps[i][0]).getBoundingClientRect(), spot = $('.spot', d), box = $('.tour-box', d), low = r.top > innerHeight / 2;
    Object.assign(spot.style, { left: r.left - 6 + 'px', top: r.top - 6 + 'px', width: r.width + 12 + 'px', height: r.height + 12 + 'px' });
    Object.assign(box.style, { left: Math.max(12, Math.min(r.left, innerWidth - box.offsetWidth - 12)) + 'px', top: (low ? r.top - box.offsetHeight - 20 : r.bottom + 20) + 'px' });
  };
  const end = () => { save('toured', 1); removeEventListener('resize', place); d.remove(); };
  const step = () => {
    const [sel, title, text] = steps[i], last = i === steps.length - 1;
    $(sel).scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
    $('.tour-box', d).innerHTML = `<p class="eyebrow">${i + 1} of ${steps.length}</p><h2 id="tourT">${title}</h2><p class="mute" aria-live="polite">${text}</p><div class="row"><button class="btn go sm" data-t="next">${last ? 'Start' : 'Next'}</button>${last ? '' : '<button class="btn ghost sm" data-t="skip">Skip</button>'}</div>`;
    place(); $('[data-t=next]', d).focus();
  };
  d.innerHTML = '<div class="spot"></div><div class="tour-box"></div>';
  d.addEventListener('click', (e) => { const t = e.target.closest('[data-t]')?.dataset.t; if (t === 'next' && ++i < steps.length) step(); else if (t) end(); });
  addEventListener('resize', place);
  d.addEventListener('close', end); // Esc
  d.showModal(); step();
}
