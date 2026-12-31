// The public front page, in English (/) and Nepali (/ne). Services, prices, hours, staff and offers come from the
// database on every request; the rest of the wording is in site.json (this salon) and words.json (labels).
// In site.json null means "still to do", and the page says so.
import fs from 'node:fs';

const read = (f) => JSON.parse(fs.readFileSync(new URL(f, import.meta.url), 'utf8'));
const site = read('./site.json'), words = read('./words.json');

// What the admin panel's Website page can change, as paths into site.json. Kept per shop as { path: text }.
export const PHOTO_SLOTS = ['hero', ...site.gallery.map((_, i) => `gallery.${i}`)];
export const SITE_FIELDS = ['nameNe', 'addressNe', ...Object.keys(site.social).map((k) => `social.${k}`),
  ...['promise', 'metaTitle', 'metaDescription', 'payments', ...site.why.flatMap((_, i) => [`why.${i}.title`, `why.${i}.text`]), ...PHOTO_SLOTS.map((s) => `${s}.alt`)]
    .flatMap((p) => [`${p}.en`, `${p}.ne`])];
export const siteDefault = (path) => path.split('.').reduce((o, k) => o?.[k], site) ?? '';
// site.json with a shop's own wording and photos ({ slot: address }) over it.
function siteFor(own, photos) {
  const out = structuredClone(site);
  const set = (path, v) => { const ks = path.split('.'), last = ks.pop(); ks.reduce((o, k) => (o[k] ??= {}), out)[last] = v; };
  for (const [slot, src] of Object.entries(photos)) set(`${slot}.src`, src);
  for (const path of SITE_FIELDS) if (own[path]) set(path, own[path]);
  // Once there are gallery photos, the places still empty are left out.
  if (out.gallery.some((p) => p.src)) out.gallery = out.gallery.filter((p) => p.src);
  return out;
}

const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const json = (v) => JSON.stringify(v).replace(/</g, '\\u003c');
const todo = (what) => `<span class="todo" lang="en">TODO: ${esc(what)}</span>`;
const ALL_DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const NE_DAYS = ['आइतबार', 'सोमबार', 'मङ्गलबार', 'बुधबार', 'बिहीबार', 'शुक्रबार', 'शनिबार'];
const hhmm = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;

// wa.me needs the country code; owners often type a bare Nepali mobile number.
export const waNumber = (phone) => { const d = String(phone).replace(/\D/g, ''); return d.length === 10 ? '977' + d : d; };

export function renderHome(data, lang, origin) {
  const { shop } = data, ne = lang === 'ne', site = siteFor(data.site.text, data.site.photos);
  const num = (n) => Number(n).toLocaleString(ne ? 'ne-NP' : 'en-IN', { maximumFractionDigits: 2 });
  const time = (m) => {
    const h = Math.floor(m / 60), mm = m % 60, h12 = h % 12 || 12;
    if (!ne) return `${h12}:${String(mm).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
    const min = mm ? ':' + mm.toLocaleString('ne-NP', { minimumIntegerDigits: 2 }) : '';
    return `${h < 12 ? 'बिहान' : h < 16 ? 'दिउँसो' : 'साँझ'} ${num(h12)}${min} बजे`;
  };
  const hours = ne ? `${time(shop.open)}देखि ${time(shop.close)}सम्म` : `${time(shop.open)} to ${time(shop.close)}`;
  const tr = (v) => v[lang].replace('{hours}', hours);
  const t = (k, vars = {}) => esc(words[k][lang].replace(/\{(\w+)\}/g, (_, x) => vars[x]));
  const money = (p) => `${words.currency[lang]} ${num(p / 100)}`;
  const named = (x) => (ne && x.nameNe) || x.name;
  const name = ne ? site.nameNe : shop.name, address = ne ? site.addressNe : shop.address;
  const book = '/app#book', wa = shop.phone && `https://wa.me/${waNumber(shop.phone)}`, tel = shop.phone && `tel:${shop.phone.replace(/[^\d+]/g, '')}`;
  const maps = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${shop.name}, ${shop.address}`)}${shop.placeId ? `&query_place_id=${encodeURIComponent(shop.placeId)}` : ''}`;
  const day = new Date(shop.today.date + 'T00:00:00Z').getUTCDay();
  const openNow = !shop.closedDays.includes(day) && shop.today.min >= shop.open && shop.today.min < shop.close;
  const days = ne ? NE_DAYS : ALL_DAYS;
  const photo = (p, what, cls, eager) => (p.src
    ? `<img class="${cls}" src="${esc(p.src)}" alt="${esc(p.alt?.[lang])}" ${eager ? 'fetchpriority="high"' : 'loading="lazy"'} decoding="async">`
    : `<div class="${cls} hatch">${todo(what)}</div>`);

  const service = (s) => `<li><a class="svc" href="${book}" data-svc="${s.id}">
      <strong>${esc(named(s))}</strong><b class="num">${s.priceSet ? `${esc(money(s.price))}${s.priceMax ? `–${num(s.priceMax / 100)}` : ''}` : todo('price')}</b>
      <span>${esc(s.blurb)}</span><span class="num">${num(s.mins)} ${t('minutes')}${s.points ? ` · +${num(s.points)} ${t('pts')}` : ''}</span></a></li>`;
  const groups = data.categories.map((c) => ({ title: named(c), items: data.services.filter((s) => s.categoryId === c.id) }));
  const loose = data.services.filter((s) => !data.categories.some((c) => c.id === s.categoryId));
  if (loose.length) groups.push({ title: words.other[lang], items: loose });

  const deal = (p) => {
    const when = [p.days.length ? p.days.map((d) => days[d]).join(', ') : '', p.from != null || p.to != null ? `${time(p.from ?? shop.open)} – ${time(p.to ?? shop.close)}` : '',
      p.ends ? words.until[lang].replace('{date}', new Date(p.ends + 'T00:00:00Z').toLocaleDateString(ne ? 'ne-NP' : 'en-GB', { timeZone: 'UTC', day: 'numeric', month: 'short' })) : ''].filter(Boolean).join(' · ');
    const svc = data.services.find((x) => x.id === p.serviceId);
    return `<li><a class="deal" href="${book}"><b>${p.kind === 'percent' ? `${num(p.value)}%` : esc(money(p.value))} ${t('off')}</b>
      <span><strong>${esc(p.name)}</strong><br>${svc ? esc(named(svc)) : t('anyService')}${p.firstVisit ? `, ${t('firstVisit')}` : ''}${when ? `<br>${esc(when)}` : ''}</span></a></li>`;
  };

  const path = ne ? '/ne' : '/', abs = (p) => (origin ? origin + p : undefined);
  const title = tr(site.metaTitle), description = tr(site.metaDescription);
  const priced = data.services.filter((s) => s.priceSet);
  // JSON.stringify drops undefined, so facts we do not have are left out. Ratings are not claimed here.
  const schema = {
    '@context': 'https://schema.org', '@type': 'HairSalon', name: shop.name, alternateName: site.nameNe, description,
    url: abs(path), image: abs(site.shareImage), telephone: shop.phone || undefined,
    address: { '@type': 'PostalAddress', streetAddress: site.address.street, addressLocality: site.address.city, postalCode: site.address.postalCode, addressCountry: site.address.country },
    geo: { '@type': 'GeoCoordinates', latitude: site.geo.lat, longitude: site.geo.lng },
    openingHoursSpecification: { '@type': 'OpeningHoursSpecification', dayOfWeek: ALL_DAYS.filter((_, d) => !shop.closedDays.includes(d)), opens: hhmm(shop.open), closes: hhmm(shop.close) },
    paymentAccepted: site.payments.en, currenciesAccepted: 'NPR', sameAs: Object.values(site.social).filter(Boolean),
    makesOffer: priced.length ? priced.map((s) => ({ '@type': 'Offer', price: s.price / 100, priceCurrency: 'NPR', itemOffered: { '@type': 'Service', name: named(s) } })) : undefined,
  };
  const social = Object.entries(site.social).filter(([, url]) => url);
  const nav = [['services', 'services'], ['team', 'team'], ['points', 'points'], ['offers', 'offers'], ['visit', 'visit']];

  return `<!DOCTYPE html>
<html lang="${lang}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>${esc(title)}</title>
<meta name="description" content="${esc(description)}">
<meta name="theme-color" content="#16115e">
<meta property="og:type" content="website">
<meta property="og:site_name" content="${esc(name)}">
<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(description)}">
<meta property="og:locale" content="${ne ? 'ne_NP' : 'en_US'}">
<meta name="twitter:card" content="summary_large_image">
${origin ? `<link rel="canonical" href="${esc(abs(path))}">
<link rel="alternate" hreflang="en" href="${esc(abs('/'))}">
<link rel="alternate" hreflang="ne" href="${esc(abs('/ne'))}">
<link rel="alternate" hreflang="x-default" href="${esc(abs('/'))}">
<meta property="og:url" content="${esc(abs(path))}">
<meta property="og:image" content="${esc(abs(site.shareImage))}">
<meta property="og:image:alt" content="${esc(name)}">` : ''}
<link rel="icon" href="/img/icon.svg" type="image/svg+xml">
<link rel="manifest" href="/manifest.webmanifest">
<link rel="apple-touch-icon" href="/img/apple-touch-icon.png">
<meta name="apple-mobile-web-app-title" content="${esc(shop.name)}">
<link rel="stylesheet" href="/css/base.css">
<link rel="stylesheet" href="/css/home.css">
<script type="application/ld+json">${json(schema)}</script>
<script type="application/json" id="words">${json(Object.fromEntries(Object.entries(words).map(([k, v]) => [k, v[lang]])))}</script>
<script type="module" src="/js/landing.js"></script>
</head>
<body class="home glass" data-shop="${esc(shop.slug)}">
<a class="skip" href="#main">${t('skip')}</a>
<div class="hero" id="hero">
  <canvas class="fx" aria-hidden="true"></canvas>
  <header class="wrap head">
    <nav aria-label="${t('menu')}">${nav.map(([id, w]) => `<a href="#${id}">${t(w)}</a>`).join('')}</nav>
    <div class="row"><button class="find" id="find" data-find hidden aria-label="${t('find')}"><svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-4-4"/></svg><span>${t('find')}</span><span class="kbd" aria-hidden="true">Ctrl K</span></button>
      <a class="signin" href="/login" id="signin">${t('signIn')}</a>
      <a class="lang" href="${ne ? '/' : '/ne'}" hreflang="${ne ? 'en' : 'ne'}" lang="${ne ? 'en' : 'ne'}">${ne ? 'English' : 'नेपाली'}</a></div>
  </header>
  <main id="main" tabindex="-1" class="wrap hero-grid">
    <div class="hero-copy">
      <h1 id="title"${ne ? '' : ` aria-label="${esc(name)}"`}>${ne ? esc(name) : name.split(' ').map((w) => `<span class="word" aria-hidden="true">${esc(w)}</span>`).join(' ')}</h1>
      <p class="promise">${esc(tr(site.promise))}</p>
      <div class="row cta"><a class="btn go" href="${book}">${t('book')}</a>${shop.phone ? `<a class="btn ghost" href="${esc(tel)}">${t('call')}</a><a class="btn ghost" href="${esc(wa)}">${t('whatsapp')}</a>` : ''}</div>
      <p class="live" aria-live="polite"><span class="pulse" aria-hidden="true"></span><span id="liveText">${t('checking')}</span></p>
    </div>
    <div class="hero-pic">
      ${photo(site.hero, 'main salon photo', 'pic', true)}
      <div class="pole" id="pole" aria-hidden="true"><i class="cap"></i><i class="tube"></i><i class="cap end"></i></div>
    </div>
  </main>
</div>

<section class="sec" id="services"><div class="wrap">
  <h2>${t('servicesTitle')}</h2>
  <div class="board">${groups.map((g) => `<div class="group"><h3>${esc(g.title)}</h3><ul>${g.items.map(service).join('') || `<li>${todo('add these services in the app')}</li>`}</ul></div>`).join('')}</div>
</div></section>

<section class="sec"><div class="wrap">
  <h2>${t('why')}</h2>
  <ul class="why">${site.why.map((w) => `<li><h3>${esc(tr(w.title))}</h3><p>${esc(tr(w.text))}</p></li>`).join('')}</ul>
</div></section>

<section class="sec tint" id="team"${data.barbers.length ? '' : ' hidden'}><div class="wrap">
  <h2>${t('teamTitle')}</h2><p class="lead">${t('teamText')}</p>
  <ul class="team">${data.barbers.map((b) => `<li class="stylist" data-b="${b.id}">
    <h3>${esc(b.name)}</h3>
    <p class="mute">${Number(b.ratings) ? `<span class="stars" aria-hidden="true">★</span> <b>${num(b.rating)}</b> ${t('ratings', { n: num(b.ratings) })}` : t('noRatings')}</p>
    ${b.bio ? `<p>${esc(b.bio)}</p>` : ''}
    <div class="days-mini" aria-hidden="true"></div>
    <p class="nf">${t('checking')}</p>
    <a class="btn ghost" href="${book}" data-pick="${b.id}">${t('bookWith', { name: b.name })}</a></li>`).join('')}</ul>
</div></section>

<section class="sec" id="gallery"><div class="wrap">
  <h2>${t('gallery')}</h2>
  <ul class="gallery">${site.gallery.map((p, i) => `<li>${photo(p, `gallery photo ${i + 1}`, 'pic')}</li>`).join('')}</ul>
</div></section>

<section class="sec" id="points"><div class="wrap points">
  <div>
    <h2>${t('pointsTitle')}</h2><p class="lead">${t('pointsText')}</p>
    <label class="field">${t('service')}<select id="calcSvc">${data.services.map((s) => `<option value="${s.points}">${esc(named(s))} (+${num(s.points)})</option>`).join('')}</select></label>
    <label class="field"><span>${t('visits')}: <output id="visitsOut">${num(4)}</output></span><input type="range" id="visits" min="0" max="15" value="4"></label>
  </div>
  <div>
    <p class="total"><b class="num" id="pts">0</b> ${t('yourPoints')}</p>
    <div id="combBox"></div>
    <p id="nextOut" aria-live="polite">&nbsp;</p>
    <ul class="tiers" id="tiers">${data.rewards.map((r) => `<li data-cost="${r.cost}" data-name="${esc(r.name)}"><b class="num">${num(r.cost)}</b><span>${esc(r.name)}</span><span class="st"></span></li>`).join('')}</ul>
  </div>
</div></section>

<section class="sec" id="products"${data.products.length ? '' : ' hidden'}><div class="wrap">
  <h2>${t('products')}</h2><p class="lead">${t('productsText')}</p>
  <ul class="prods">${data.products.map((p) => `<li>${p.photo ? `<img src="/api/public/products/${p.id}/photo?v=${p.photo}" alt="" loading="lazy">` : ''}<strong>${esc(p.name)}</strong><span>${p.price ? esc(money(p.price)) : t('askPrice')}</span></li>`).join('')}</ul>
</div></section>

<section class="sec tint" id="reviews"${shop.placeId ? '' : ' hidden'}><div class="wrap">
  <h2>${t('reviews')}</h2><p class="lead" id="revScore"></p>
  <div class="rev-track" id="revTrack" tabindex="0" role="region" aria-label="${t('reviews')}" hidden></div>
  <p class="row"><a class="btn ghost" target="_blank" rel="noopener" href="https://search.google.com/local/reviews?placeid=${encodeURIComponent(shop.placeId)}">${t('readReviews')}</a>
    <a class="btn ghost" target="_blank" rel="noopener" href="https://search.google.com/local/writereview?placeid=${encodeURIComponent(shop.placeId)}">${t('writeReview')}</a></p>
</div></section>

<section class="sec" id="offers"><div class="wrap">
  <h2>${t('offersTitle')}</h2>
  ${data.deals.length ? `<ul class="deals">${data.deals.map(deal).join('')}</ul>` : ''}
  <div class="gift"><p class="lead">${t('giftText')}</p>
    <form id="fGift" novalidate><label class="field">${t('giftCode')}<input name="code" required maxlength="12" placeholder="ABCD-EFGH" autocapitalize="characters" autocomplete="off" spellcheck="false"></label>
      <p class="err" role="alert"></p><p id="giftOut" aria-live="polite"></p><button class="btn">${t('giftCheck')}</button></form></div>
</div></section>

<section class="sec tint" id="app"><div class="wrap">
  <h2>${t('app')}</h2><p class="lead">${t('appText')}</p>
  <button class="btn go" data-install hidden>${t('app')}</button>
</div></section>

<section class="sec" id="visit"><div class="wrap">
  <h2>${t('visit')}</h2>
  <div class="visit">
    <div class="facts"><dl>
      <div><dt>${t('address')}</dt><dd>${esc(address)}</dd></div>
      <div><dt>${t('hours')} <span class="state">${openNow ? t('openNow') : t('closedNow')}</span></dt>
        <dd><ul class="hours">${days.map((d, i) => `<li${i === day ? ' class="now"' : ''}><span>${d}</span><span>${shop.closedDays.includes(i) ? t('closed') : esc(hours)}</span></li>`).join('')}</ul></dd></div>
      ${shop.phone ? `<div><dt>${t('phone')}</dt><dd><a href="${esc(tel)}">${esc(shop.phone)}</a></dd></div>` : ''}
      <div><dt>${t('payment')}</dt><dd>${esc(tr(site.payments))}</dd></div>
    </dl>
      <div class="row">${wa ? `<a class="btn ghost" href="${esc(wa)}">${t('whatsapp')}</a>` : ''}<a class="btn ghost" target="_blank" rel="noopener" href="${esc(maps)}">${t('directions')}</a></div></div>
    ${shop.mapEmbed ? `<iframe src="${esc(shop.mapEmbed)}&amp;hl=${lang}" title="${t('map')}" loading="lazy"></iframe>` : ''}
  </div>
</div></section>

<footer class="foot"><div class="wrap">
  <div><p class="foot-name">${esc(name)}</p><p>${esc(address)}</p></div>
  <div><p>${esc(hours)}</p>${shop.phone ? `<p><a href="${esc(tel)}">${esc(shop.phone)}</a></p><p><a href="${esc(wa)}">${t('whatsapp')}</a></p>` : ''}</div>
  <div>${social.length ? `<p>${t('social')}</p><p class="row">${social.map(([n, url]) => `<a href="${esc(url)}">${esc(n)}</a>`).join('')}</p>` : ''}
    <p><a href="/privacy.html">${t('privacy')}</a></p><p>${t('credit')}</p></div>
</div></footer>
<div class="bookbar"><a class="btn go" href="${book}">${t('book')}</a></div>
</body>
</html>`;
}
