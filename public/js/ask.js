// Works out what someone typed in the search box: a question about times, prices, hours and so on, in English, Nepali or
// Nepali in Latin letters. No AI and no network: palette.js looks up the answer. Tested in test/ask.test.js.
const addDays = (s, n) => new Date(Date.parse(s + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10); // ui.js has one too, but it needs a page to load

const NE = '०१२३४५६७८९';
export const plain = (s) => String(s ?? '').toLowerCase().replace(/[०-९]/g, (d) => NE.indexOf(d)).replace(/[^\p{L}\p{M}\p{N}:]+/gu, ' ').trim();
const squash = (s) => plain(s).replace(/ /g, '');
// Latin words must match whole. Nepali words take endings, so anywhere will do.
const has = (q, list) => list.split('|').some((w) => (/[\u0900-\u097F]/.test(w) ? q.includes(w) : ` ${q} `.includes(` ${w} `)));

const DAYS = ['sunday|sun|aaitabar|aitabar|आइतबार', 'monday|mon|sombar|सोमबार', 'tuesday|tue|tues|mangalbar|मङ्गलबार|मंगलबार', 'wednesday|wed|budhabar|बुधबार',
  'thursday|thu|thurs|bihibar|बिहीबार|बिहिबार', 'friday|fri|sukrabar|शुक्रबार', 'saturday|sat|sanibar|शनिबार'];
const MONTH = '(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*', MONTHS = 'janfebmaraprmayjunjulaugsepoctnovdec';

// Returns the day asked for, and the text without it, so "5 jan" is not read as five o'clock.
function dayIn(q, today) {
  if (has(q, 'day after tomorrow|parsi|पर्सि')) return [addDays(today, 2), q];
  if (has(q, 'tomorrow|tmrw|bholi|भोलि')) return [addDays(today, 1), q];
  if (has(q, 'today|tonight|now|aaja|aja|आज')) return [today, q];
  const m = new RegExp(`\\b(?:(\\d{1,2})(?:st|nd|rd|th)? ${MONTH}|${MONTH} (\\d{1,2})(?:st|nd|rd|th)?)\\b`).exec(q);
  if (m) {
    const rest = q.replace(m[0], ' '), mm = String(MONTHS.indexOf(m[2] || m[3]) / 3 + 1).padStart(2, '0'), dd = (m[1] || m[4]).padStart(2, '0');
    for (const y of [0, 1]) {
      const d = `${Number(today.slice(0, 4)) + y}-${mm}-${dd}`, t = new Date(d + 'T00:00:00Z');
      if (t.getTime() && t.toISOString().slice(0, 10) === d && d >= today) return [d, rest];
    }
    return [null, rest];
  }
  const want = DAYS.findIndex((w) => has(q, w));
  return [want < 0 ? null : addDays(today, (want - new Date(today + 'T00:00:00Z').getUTCDay() + 7) % 7), q];
}

const T = '(\\d{1,2})(?::(\\d{2}))? ?(am|pm|o clock|baje|बजे)?';
function hoursIn(q, { open, close }) {
  // "4" means the four o'clock the salon is open at.
  const at = (h, m, ap) => {
    h = Number(h); m = Number(m || 0);
    if (h > 23 || m > 59) return null;
    if (ap === 'pm') h = (h % 12) + 12; else if (ap === 'am') h %= 12; else if (h < 12 && (h * 60 + m < open || h * 60 + m >= close)) h += 12;
    return h * 60 + m;
  };
  let m = new RegExp(`(?:between|from|^| )\\s*${T} (?:and|to|till|until|dekhi|देखि) ${T}`).exec(q);
  if (m) { const a = at(m[1], m[2], m[3]), b = at(m[4], m[5], m[6]); return [a, b > a ? b : null]; }
  if ((m = new RegExp(`(?:before|by|until) ${T}|${T} ?(?:aghi|agadi|अघि|अगाडि)`).exec(q))) return [null, at(m[1] ?? m[4], m[2] ?? m[5], m[3] ?? m[6])];
  if ((m = new RegExp(`(?:after|past|from|at|around|about) ${T}(?![\\d:])`).exec(q)) || (m = /(\d{1,2})(?::(\d{2}))? ?(am|pm|o clock|baje|बजे)/.exec(q)) || (m = /\b(\d{1,2}):(\d{2})\b/.exec(q))) return [at(m[1], m[2], m[3]), null];
  if (has(q, 'morning|bihana|बिहान')) return [null, 720];
  if (has(q, 'afternoon|diuso|दिउँसो')) return [720, 1020];
  if (has(q, 'evening|tonight|after work|beluka|sanjha|बेलुका|साँझ')) return [1020, null];
  return [null, null];
}

// "mens haircut" and "boys hair cut" are the same wish. Category names count too: "Hair Cutting" is under "Girls Hair Cut".
const WHO = { boy: 'men', boys: 'men', man: 'men', mens: 'men', male: 'men', gents: 'men', girl: 'women', girls: 'women', woman: 'women', womens: 'women', lady: 'women', ladies: 'women', female: 'women' };
const SKIP = new Set(['with', 'and', 'for', 'the', 'only', 'both', 'one', 'side', 'how', 'much', 'price']);
const wordsOf = (s) => plain(s).split(' ').map((w) => WHO[w] || w).filter((w) => w.length > 2 && !SKIP.has(w));
// Full names win ("haircut and beard trim" is both). A loose name that fits several is left for the person to choose.
function servicesIn(q, services, categories) {
  const sq = squash(q), full = services.filter((s) => [s.name, s.nameNe].some((n) => n && squash(n) && sq.includes(squash(n))));
  const best = full.filter((s) => !full.some((o) => o !== s && squash(o.name).length > squash(s.name).length && squash(o.name).includes(squash(s.name))));
  if (best.length) return { svcs: best.slice(0, 3).map((s) => s.id), maybe: [] };
  const words = wordsOf(q);
  const scored = services.map((s) => {
    const name = wordsOf(`${s.name} ${s.nameNe || ''}`), cat = wordsOf(categories.find((c) => c.id === s.categoryId)?.name || ''), joined = squash(s.name);
    const hit = (list, x) => list.some((w) => x === w || (x.length > 3 && w.length > 3 && (x.startsWith(w) || w.startsWith(x))));
    // "haircut" inside "Hair Cut Only" beats a name that only shares "hair". Men or women in the category settles a tie, but is not enough alone.
    const n = words.reduce((sum, x) => sum + (x.length > 4 && joined.includes(x) ? 2 : hit(name, x) ? 1 : 0), 0);
    return { id: s.id, n: n && n + words.filter((x) => cat.includes(x) && !name.includes(x)).length * 0.5 };
  });
  const top = Math.max(0, ...scored.map((x) => x.n)), hit = top ? scored.filter((x) => x.n === top).map((x) => x.id) : [];
  return hit.length === 1 ? { svcs: hit, maybe: [] } : { svcs: [], maybe: hit };
}

export function understand(text, { shop, today, services, barbers, categories = [] }) {
  const q = plain(text), [date, rest] = dayIn(q, today), [from, to] = hoursIn(rest, shop), { svcs, maybe } = servicesIn(q, services, categories);
  const barber = barbers.find((b) => has(q, plain(b.name)) || (plain(b.name).split(' ')[0].length > 2 && has(q, plain(b.name).split(' ')[0])))?.id ?? null;
  const free = has(q, 'free|available|availability|slot|slots|times|openings|book|booking|appointment|khali|खाली|बुक');
  const kind = !q ? null
    : has(q, 'my|mero|मेरो') && has(q, 'visit|visits|booking|bookings|appointment|appointments|बुकिङ') || has(q, 'cancel|reschedule|रद्द') ? 'mine'
      : has(q, 'point|points|loyalty|प्वाइन्ट') ? 'points'
        : has(q, 'कति बजे|kati baje') && has(q, 'खुल|बन्द|khulcha|khulchha|banda') ? 'hours'
          : has(q, 'price|prices|cost|costs|how much|rate|rates|charge|kati|मूल्य|कति|पैसा') ? 'price'
            : has(q, 'offer|offers|deal|deals|discount|discounts|promo|अफर|छुट') ? 'offers'
              : has(q, 'where|address|location|map|directions|kaha|thegana|कहाँ|ठेगाना') ? 'where'
                : has(q, 'open|opens|opening|close|closes|closed|closing|hours|खुल|बन्द') && !free && !svcs.length ? 'hours'
                  : has(q, 'phone|call|number|contact|whatsapp|फोन|नम्बर') ? 'phone'
                    : free || date || from != null || to != null ? 'times' : null;
  return { kind, svcs, maybe, barber, date, from, to };
}

export function search(items, text) {
  const words = plain(text).split(' ').filter(Boolean);
  return items.filter((x) => { const t = plain(`${x.label} ${x.hint || ''} ${x.keys || ''}`); return words.every((w) => t.includes(w)); })
    .sort((a, z) => plain(z.label).startsWith(words[0]) - plain(a.label).startsWith(words[0]));
}
