// The customer side: sign in with a code sent by SMS, book one or more services with a chosen person or whoever is
// free, as a guest or signed in, then see, move or cancel the visit (guests through a private link). Texts go out for
// each change, plus reminders, thank-yous and birthday wishes; owners get a summary at closing time.
import crypto from 'node:crypto';
import { shopNow, isDate, addDays, dow, hm, utcRange } from './time.js';
import { HttpError, bad, str, int, bool, newToken, shortCode, safeEqual } from './security.js';
import { createSms, mobile, SMS_KINDS, SMS_DEFAULTS, SMS_FIELDS, segments } from './sms.js';

const conflict = (m) => new HttpError(409, m);
const notFound = (m = 'Not found.') => new HttpError(404, m);
const OPTIONAL = new Set(['reminder', 'thanks', 'birthday']); // the texts a customer can turn off
const MAX_SERVICES = 3;
const niceDay = (d) => new Date(d + 'T00:00:00Z').toLocaleDateString('en-GB', { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short' });
const hashCode = (salt, code) => crypto.createHash('sha256').update(`${salt}:${code}`).digest('hex');

// Services booked together run back to back with the same person; each starts on the time grid.
export function pieces(step, svcs, start) {
  let t = start;
  return svcs.map((svc) => { const p = { svc, start: t }; t += Math.ceil(svc.mins / step) * step; return p; });
}
export const spanOf = (step, svcs) => { const l = pieces(step, svcs, 0).at(-1); return l.start + l.svc.mins; };

export function registerCustomer(app, d) {
  const { router: r, sessions } = app;
  const {
    q, db, tx, rate, audit, ctxShop, shopOf, jobShopIds, forStaff, activeBarber, openService, checkTime, claimSlots, freeStarts, minutesUntil,
    pricing, knowCustomer, slotsChanged, freed, track, via, notifier, fire, serialBooking, publicUser, refCode, can, CUSTOMER, ADMIN,
  } = d;
  const sms = createSms({ db, echo: !app.config.production && !process.env.NODE_TEST_CONTEXT });
  app.sms = sms;
  // The salon's own website if it has one. The super admin has no customer pages, so without one there is no link.
  const site = (s, path) => (s.website ? s.website + path : app.config.adminOnly ? '' : (app.config.origin ? `https://${app.config.origin}` : '') + path);
  const once = async (key) => (await q('INSERT INTO notify_log (key) VALUES (?) ON CONFLICT DO NOTHING').run(key)).changes > 0;

  // ---------- one-time codes ----------
  async function checkCode(phone, code) {
    const row = await q('SELECT * FROM otp_codes WHERE phone = ? AND used_at IS NULL AND expires_at > now() ORDER BY id DESC LIMIT 1').get(phone);
    if (!row) throw bad('That code has expired. Ask for a new one.');
    if (row.tries >= 5) throw bad('Too many wrong tries. Ask for a new code.');
    const [salt, hash] = row.code_hash.split(':');
    if (!/^\d{6}$/.test(String(code ?? '')) || !safeEqual(hashCode(salt, String(code)), hash)) {
      await q('UPDATE otp_codes SET tries = tries + 1 WHERE id = ?').run(row.id);
      throw bad('That code is not right.');
    }
    return row;
  }
  const useCode = (row) => q('UPDATE otp_codes SET used_at = now() WHERE id = ?').run(row.id);
  app.checkCode = async (phone, code) => useCode(await checkCode(mobile(phone), code));

  r.add('POST', '/api/auth/otp', async (ctx) => {
    rate(ctx, 'otp', 5, 15 * 60_000);
    const phone = mobile(ctx.body.phone);
    if (!phone) throw bad('Enter a Nepali mobile number, like 98XXXXXXXX.');
    const recent = await q(`SELECT COUNT(*) FILTER (WHERE created_at > now() - interval '15 minutes') AS q, COUNT(*) AS day,
      MAX(created_at) > now() - interval '30 seconds' AS fresh FROM otp_codes WHERE phone = ? AND created_at > now() - interval '1 day'`).get(phone);
    if (recent.fresh) throw new HttpError(429, 'A code is on its way. Wait half a minute before asking again.');
    if (recent.q >= 3 || recent.day >= 10) throw new HttpError(429, 'Too many codes for this number. Try again later.');
    const code = String(crypto.randomInt(1_000_000)).padStart(6, '0'), salt = crypto.randomBytes(8).toString('hex');
    await q("INSERT INTO otp_codes (phone, code_hash, expires_at) VALUES (?, ?, now() + interval '10 minutes')").run(phone, `${salt}:${hashCode(salt, code)}`);
    const s = await ctxShop(ctx);
    await sms.send({ shopId: s.id, to: phone, kind: 'otp', vars: { code, business: s.name }, lang: ctx.body.lang === 'ne' ? 'ne' : 'en' });
    return { sent: true };
  });

  // Signs in the person who owns the number. First time: their name is asked, and a record the shop made for them
  // at the desk becomes their account, so their past visits come with it.
  r.add('POST', '/api/auth/otp/verify', async (ctx) => {
    rate(ctx, 'otpcheck', 20, 15 * 60_000);
    const phone = mobile(ctx.body.phone);
    if (!phone) throw bad('Enter a Nepali mobile number, like 98XXXXXXXX.');
    const row = await checkCode(phone, ctx.body.code);
    const s = await ctxShop(ctx);
    let u = await q('SELECT * FROM users WHERE phone = ? AND phone_verified').get(phone);
    if (u && u.role !== 'customer') throw new HttpError(403, 'Staff sign in with email and password.');
    if (!u) {
      // Only records that cannot sign in themselves are taken over: never somebody's email account.
      u = await q(`SELECT * FROM users WHERE role = 'customer' AND active = 1 AND password_hash = 'disabled' AND email LIKE '%@invalid'
        AND right(regexp_replace(phone, '\\D', '', 'g'), 10) = ? ORDER BY id LIMIT 1`).get(phone);
      if (u) await q('UPDATE users SET phone = ?, phone_verified = true WHERE id = ?').run(phone, u.id);
    }
    if (!u) {
      if (!ctx.body.name) return { needName: true }; // the code stays good for the second try
      const name = str(ctx.body.name, 'Name', { min: 2, max: 60 });
      const ref = typeof ctx.body.ref === 'string' && /^[A-Za-z0-9]{4,12}$/.test(ctx.body.ref.trim()) ? ctx.body.ref.trim().toUpperCase() : '';
      const friend = ref ? await q("SELECT id FROM users WHERE ref_code = ? AND role = 'customer' AND active = 1").get(ref) : null;
      const id = Number((await q(`INSERT INTO users (role, name, email, phone, password_hash, phone_verified, referred_by, shop_id, email_notes)
        VALUES ('customer', ?, ?, ?, 'disabled', true, ?, ?, 0)`).run(name, `p${phone}-${newToken().slice(0, 8).toLowerCase()}@invalid`, phone, friend?.id ?? null, s.id)).lastInsertRowid);
      await refCode(id);
      await knowCustomer(s.id, id);
      u = await q('SELECT * FROM users WHERE id = ?').get(id);
      await audit({ ...ctx, user: u }, 'register.phone', friend ? `invited by #${friend.id}` : '');
    }
    if (!u.active) throw new HttpError(403, 'This account is closed.');
    await useCode(row);
    await q('UPDATE users SET last_login_at = now() WHERE id = ?').run(u.id);
    await sessions.destroy(ctx.res, ctx, 'app');
    await sessions.create(ctx.res, u, 'app', ctx.req, ctx.ip);
    await audit({ ...ctx, user: u }, 'app.login.phone', '');
    return { user: await publicUser(u) };
  });

  // ---------- who can do the chosen services, and when ----------
  async function chosen(ctx, raw) {
    const ids = [...new Set(String(Array.isArray(raw) ? raw.join(',') : raw ?? '').split(',').filter(Boolean).map((x) => int(x, 'Service', { min: 1 })))];
    if (!ids.length) throw bad('Pick a service.');
    if (ids.length > MAX_SERVICES) throw bad(`Pick up to ${MAX_SERVICES} services.`);
    const svcs = [];
    for (const id of ids) svcs.push(await openService(id));
    const s = await shopOf(svcs[0].shop_id);
    if (svcs.some((v) => v.shop_id !== s.id)) throw bad('Those services are from different businesses.');
    if (svcs.some((v) => !v.online)) throw conflict('One of those services is booked at the counter. Please call.');
    return { s, svcs };
  }
  // Staff who do every chosen service; one named person, or everyone ("any").
  async function team(s, svcs, who) {
    let staff = await q('SELECT * FROM barbers WHERE shop_id = ? AND active = 1 AND removed = 0 ORDER BY sort, id').all(s.id);
    const named = await q('SELECT service_id, barber_id FROM service_staff WHERE service_id = ANY(?)').all(svcs.map((v) => v.id));
    staff = staff.filter((b) => svcs.every((v) => { const n = named.filter((x) => x.service_id === v.id); return !n.length || n.some((x) => x.barber_id === b.id); }));
    if (who && who !== 'any' && Number(who)) {
      const id = int(who, 'Staff', { min: 1 });
      const one = staff.find((b) => b.id === id);
      if (!one) {
        if (await q('SELECT 1 FROM barbers WHERE id = ? AND shop_id = ? AND active = 1 AND removed = 0').get(id, s.id)) throw conflict('That person does not do all of these services.');
        throw notFound('That person is not taking bookings.');
      }
      return [one];
    }
    return staff;
  }
  async function takenBy(staff, from, to) {
    const map = new Map();
    for (const x of await q('SELECT barber_id, booking_id, date, start_min, end_min FROM busy WHERE barber_id = ANY(?) AND date BETWEEN ? AND ?').all(staff.map((b) => b.id), from, to)) {
      const k = `${x.barber_id}:${x.date}`;
      if (!map.has(k)) map.set(k, []);
      map.get(k).push(x);
    }
    return (b, day) => map.get(`${b.id}:${day}`) || [];
  }

  // Days with how many start times fit, or one day's times: free (fits), short (free but the visit does not fit),
  // booked or past. "Any" shows a time as free when at least one person is free for the whole visit.
  r.add('GET', '/api/public/availability', async (ctx) => {
    rate(ctx, 'avail', 600, 15 * 60_000);
    const { s, svcs } = await chosen(ctx, ctx.query.get('services'));
    const staff = await team(s, svcs, ctx.query.get('staff') || 'any');
    const span = spanOf(s.step, svcs), now = shopNow(s.tz), date = ctx.query.get('date');
    if (!date) {
      const last = addDays(now.date, s.bookingDays - 1), taken = await takenBy(staff, now.date, last), days = [];
      for (let i = 0; i < s.bookingDays; i++) {
        const day = addDays(now.date, i), open = new Set();
        let closed = true;
        for (const b of staff) {
          const sb = forStaff(s, b);
          if (sb.closedDays.includes(dow(day))) continue;
          closed = false;
          for (const m of await freeStarts(sb, b.id, day, span, taken(b, day))) open.add(m);
        }
        days.push({ date: day, closed, free: open.size });
      }
      return { span, staff: staff.map((b) => b.id), days };
    }
    if (!isDate(date)) throw bad('Pick a valid day.');
    const taken = await takenBy(staff, date, date), fits = new Set(), cells = new Map();
    let closed = true;
    for (const b of staff) {
      const sb = forStaff(s, b);
      if (sb.closedDays.includes(dow(date))) continue;
      closed = false;
      const t = taken(b, date);
      for (const m of await freeStarts(sb, b.id, date, span, t)) fits.add(m);
      for (let m = sb.open; m + s.step <= sb.close; m += s.step) if (!t.some((x) => x.start_min <= m && m < x.end_min)) cells.set(m, true);
    }
    const slots = [];
    for (let m = s.open; m + s.step <= s.close; m += s.step) {
      const past = date < now.date || (date === now.date && m <= now.min + 10);
      slots.push({ m, s: fits.has(m) ? 'free' : past ? 'past' : cells.has(m) ? 'short' : 'booked' });
    }
    return { date, closed, step: s.step, span, slots };
  });

  // Prices for each service at its own start time: automatic deals on each, a typed code on the first it fits.
  async function priceVisit(svcs, date, ps, uid, code) {
    const out = [];
    let codeUsed = !code, codeError = '';
    for (const p of ps) {
      let pr = await pricing(p.svc, date, p.start, uid, codeUsed ? '' : code);
      if (!codeUsed && (!pr.codeError || pr.codeError.startsWith('A better deal'))) codeUsed = true;
      else if (!codeUsed) { codeError ||= pr.codeError; pr = await pricing(p.svc, date, p.start, uid, ''); }
      out.push(pr);
    }
    return { lines: out, codeError: codeUsed ? '' : codeError, list: out.reduce((n, x) => n + x.list, 0), discount: out.reduce((n, x) => n + x.discount, 0),
      price: out.reduce((n, x) => n + x.price, 0), label: [...new Set(out.map((x) => x.label).filter(Boolean))].join(', ') };
  }
  r.add('GET', '/api/public/quote', async (ctx) => {
    rate(ctx, 'quote', 300, 15 * 60_000);
    const { s, svcs } = await chosen(ctx, ctx.query.get('services'));
    const date = ctx.query.get('date') || null, startRaw = ctx.query.get('start');
    if (date && !isDate(date)) throw bad('Pick a valid day.');
    const start = startRaw ? int(startRaw, 'Start time', { min: 0, max: 1439 }) : s.open;
    const user = await sessions.load(ctx.req, 'app');
    const x = await priceVisit(svcs, date, pieces(s.step, svcs, start), user?.user.role === 'customer' ? user.user.id : null, String(ctx.query.get('code') || '').trim().slice(0, 30));
    return { list: x.list, discount: x.discount, price: x.price, label: x.label, codeError: x.codeError };
  });

  // ---------- booking: signed in, or as a guest with a name and a mobile number ----------
  // A guest is the business's own record of that number (made like a walk-in), so their visits join up later.
  async function guestCustomer(s, name, phone) {
    const known = await q("SELECT user_id FROM customers WHERE shop_id = ? AND right(regexp_replace(phone, '\\D', '', 'g'), 10) = ? ORDER BY id LIMIT 1").get(s.id, phone);
    if (known) return known.user_id;
    const verified = await q("SELECT id FROM users WHERE phone = ? AND phone_verified AND role = 'customer' AND active = 1").get(phone);
    if (verified) { await knowCustomer(s.id, verified.id); return verified.id; }
    const uid = Number((await q("INSERT INTO users (role, name, email, phone, password_hash, shop_id, email_notes, reminders) VALUES ('customer', ?, ?, ?, 'disabled', ?, 0, 0)")
      .run(name, `guest-${newToken().slice(0, 20).toLowerCase()}@invalid`, phone, s.id)).lastInsertRowid);
    await q('INSERT INTO customers (shop_id, user_id, name, phone) VALUES (?, ?, ?, ?)').run(s.id, uid, name, phone);
    return uid;
  }

  r.add('POST', '/api/bookings', async (ctx) => {
    // Signed in or not: a session, when there is one, must come with its token like any other change.
    const sess = await sessions.load(ctx.req, 'app');
    if (sess && sess.user.role !== 'customer') throw new HttpError(403, 'Staff book from the desk.');
    if (sess && !safeEqual(ctx.req.headers['x-csrf-token'] || '', sess.csrf)) throw new HttpError(403, 'Your session token is out of date. Reload the page.');
    ctx.user = sess?.user ?? null;
    rate(ctx, ctx.user ? 'book' : 'guestbook', ctx.user ? 20 : 8, 60 * 60_000);
    const b = ctx.body;
    const { s: shop, svcs } = await chosen(ctx, b.serviceIds ?? b.serviceId);
    if (shop.paused) throw conflict('Online booking is paused right now. Please call.');
    let guest = null;
    if (!ctx.user) {
      const g = b.guest || {};
      guest = { name: str(g.name, 'Name', { min: 2, max: 60 }), phone: mobile(g.phone) };
      if (!guest.phone) throw bad('Enter a Nepali mobile number, like 98XXXXXXXX, so we can text you the booking.');
    }
    const span = spanOf(shop.step, svcs), date = b.date;
    const staff = await team(shop, svcs, b.barberId ? String(b.barberId) : 'any');
    if (!staff.length) throw conflict('Nobody here does all of these services together. Book them separately.');
    const start = int(b.start, 'Start time', { min: 0, max: 1439 });
    checkTime(shop, date, start, span); // the business's hours; each person's own hours are checked below
    // Whoever is free for the whole visit; with "any", the person with the least booked that day.
    const taken = await takenBy(staff, date, date), free = [];
    for (const x of staff) {
      const sx = forStaff(shop, x);
      if ((await freeStarts(sx, x.id, date, span, taken(x, date))).includes(start)) free.push({ x, sx, load: taken(x, date).reduce((n, t) => n + t.end_min - t.start_min, 0) });
    }
    if (!free.length) throw conflict(staff.length === 1 ? 'Someone just booked that time. Please pick another.' : 'Nobody is free for that whole time any more. Please pick another.');
    free.sort((a, z) => a.load - z.load);
    const note = str(b.note, 'Note', { max: 200, required: false });
    const from = via(b.via), ps = pieces(shop.step, svcs, start);
    const visit = svcs.length > 1 ? newToken().slice(0, 12) : null, token = newToken().slice(0, 16);
    // If someone takes the time from the first choice in the meantime, the next free person gets the visit.
    let barber, ids;
    for (const [n, f] of free.entries()) {
      barber = f.x;
      try { ids = await book(f.sx); break; } catch (e) { if (!(e.status === 409 && e.slotTaken && n < free.length - 1)) throw e; }
    }
    async function book(s) {
      checkTime(s, date, start, span);
      const now = shopNow(s.tz);
      return await tx(db, async () => {
        const uid = ctx.user ? ctx.user.id : await guestCustomer(s, guest.name, guest.phone);
        // Counted inside the transaction, so a burst of requests cannot get past the limits together. A visit counts once.
        const upcoming = (await q(`SELECT COUNT(DISTINCT COALESCE(visit, id::text)) AS n FROM bookings WHERE customer_id = ? AND shop_id = ? AND status = 'booked'
          AND (date > ? OR (date = ? AND start_min > ?))`).get(uid, s.id, now.date, now.date, now.min)).n;
        if (upcoming >= s.maxUpcoming) throw conflict(`${ctx.user ? 'You already have' : 'This number already has'} ${upcoming} upcoming booking${upcoming === 1 ? '' : 's'}. Cancel one to book another.`);
        if (s.maxPerDay && (await q("SELECT COUNT(DISTINCT COALESCE(visit, id::text)) AS n FROM bookings WHERE customer_id = ? AND shop_id = ? AND status = 'booked' AND date = ?").get(uid, s.id, date)).n >= s.maxPerDay) {
          throw conflict(`You can book ${s.maxPerDay} time${s.maxPerDay === 1 ? '' : 's'} a day here.`);
        }
        const price = await priceVisit(svcs, date, ps, uid, typeof b.promoCode === 'string' ? b.promoCode.trim().slice(0, 30) : '');
        if (price.codeError) throw bad(price.codeError);
        const out = [];
        for (const [i, p] of ps.entries()) {
          let ref;
          do { ref = shortCode(6); } while (await q('SELECT 1 FROM bookings WHERE ref = ?').get(ref));
          const pr = price.lines[i];
          const bid = Number((await q(`INSERT INTO bookings (ref, customer_id, barber_id, service_id, service, date, start_min, mins, price, points, note, list_price, discount,
              promo_id, promo_label, shop_id, source, payment_status, visit, manage_token, channel, campaign)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'online', 'unpaid', ?, ?, ?, ?)`)
            .run(ref, uid, barber.id, p.svc.id, p.svc.name, date, p.start, p.svc.mins, pr.price, p.svc.points, i ? '' : note, pr.list, pr.discount, pr.promoId, pr.label, s.id,
              visit, token, from.channel, from.campaign)).lastInsertRowid);
          // Back to back: only the last service keeps the business's gap after it.
          try { await claimSlots(i < ps.length - 1 ? { ...s, bufferMin: 0 } : s, barber.id, date, p.start, p.svc.mins, { booking: bid }); } catch (e) { e.slotTaken = true; throw e; }
          out.push(bid);
        }
        await knowCustomer(s.id, uid);
        await q('DELETE FROM waitlist WHERE customer_id = ? AND date = ? AND shop_id = ?').run(uid, date, s.id);
        await track(s.id, 'booking_confirmed', from);
        return out;
      });
    }
    slotsChanged(barber.id, date);
    const list = await visitRows(ids);
    await fire(() => notifier.bookingEvent('created', { ...list[0], service: list.map((x) => x.service).join(' + ') }));
    await fire(() => text('confirm', list));
    await audit(ctx, ctx.user ? 'booking.created' : 'booking.guest', `#${ids.join(',')} ${date} ${hm(start)} barber ${barber.id}`);
    return { booking: serialBooking(list[0]), bookings: list.map(serialBooking), manage: token, link: site(shop, `/m/${token}`) };
  });

  // ---------- a visit: its bookings, moving it, cancelling it ----------
  const ROWS = 'SELECT b.*, br.name AS barber_name FROM bookings b JOIN barbers br ON br.id = b.barber_id';
  const visitRows = (ids) => q(`${ROWS} WHERE b.id = ANY(?) ORDER BY b.date, b.start_min`).all(ids);
  async function visitOf(b) {
    return b.visit ? await q(`${ROWS} WHERE b.visit = ? ORDER BY b.start_min`).all(b.visit) : await visitRows([b.id]);
  }
  app.visitOf = visitOf;

  async function cancelVisit(list, by) {
    const live = list.filter((x) => x.status === 'booked');
    if (!live.length) throw conflict('This booking is no longer active.');
    await tx(db, async () => {
      for (const x of live) {
        await q("UPDATE bookings SET status = 'cancelled', updated_at = now(), cancelled_at = now() WHERE id = ?").run(x.id);
        await q('DELETE FROM busy WHERE booking_id = ?').run(x.id);
      }
    });
    for (const k of new Set(live.map((x) => `${x.barber_id}|${x.date}`))) { const [bid, day] = k.split('|'); await freed(Number(bid), day); }
    await fire(() => notifier.bookingEvent('cancelled', { ...live[0], service: live.map((x) => x.service).join(' + ') }, { by }));
    await fire(() => text('cancelled', live));
    return live;
  }
  app.cancelVisit = cancelVisit;

  // Moves the whole visit, keeping its services back to back. The new time is held before the old one is let go.
  async function moveVisit(list, date, start, who) {
    const live = list.filter((x) => x.status === 'booked');
    if (!live.length) throw conflict('This booking is no longer active.');
    const shop = await shopOf(live[0].shop_id);
    const svcs = live.map((x) => ({ id: x.service_id, mins: x.mins, name: x.service }));
    const span = spanOf(shop.step, svcs);
    let barber = await q('SELECT * FROM barbers WHERE id = ?').get(live[0].barber_id);
    if (who === 'any' || !barber.active || barber.removed) {
      const staff = await team(shop, live.filter((x) => x.service_id).map((x) => ({ id: x.service_id })), 'any');
      const taken = await takenBy(staff, date, date);
      const own = new Set(live.map((x) => x.id));
      barber = null;
      for (const x of staff) {
        const sx = forStaff(shop, x), t = taken(x, date).filter((y) => !own.has(y.booking_id));
        if ((await freeStarts(sx, x.id, date, span, t)).includes(int(start, 'Start time', { min: 0, max: 1439 }))) { barber = x; break; }
      }
      if (!barber) throw conflict('Nobody is free for that whole time. Please pick another.');
    }
    const s = forStaff(shop, barber);
    start = checkTime(s, date, start, span);
    const ps = pieces(s.step, svcs, start);
    await tx(db, async () => {
      for (const x of live) await q('DELETE FROM busy WHERE booking_id = ?').run(x.id);
      for (const [i, x] of live.entries()) {
        await q('UPDATE bookings SET barber_id = ?, date = ?, start_min = ?, updated_at = now() WHERE id = ?').run(barber.id, date, ps[i].start, x.id);
        await claimSlots(i < live.length - 1 ? { ...s, bufferMin: 0 } : s, barber.id, date, ps[i].start, x.mins, { booking: x.id });
      }
    });
    for (const k of new Set(live.map((x) => `${x.barber_id}|${x.date}`))) { const [bid, day] = k.split('|'); await freed(Number(bid), day); }
    slotsChanged(barber.id, date);
    const after = await visitRows(live.map((x) => x.id));
    await fire(() => notifier.bookingEvent('moved', { ...after[0], service: after.map((x) => x.service).join(' + ') }, { from: live[0] }));
    await fire(() => text('moved', after));
    return after;
  }
  app.moveVisit = moveVisit;

  // What a customer may still change online: upcoming, and outside the business's cancel notice.
  async function changeable(list) {
    const first = list.find((x) => x.status === 'booked');
    if (!first) throw conflict('This booking is no longer active.');
    const s = await shopOf(first.shop_id);
    if (minutesUntil(s, first.date, first.start_min) < s.cancelHours * 60) throw conflict(`Bookings can be changed online up to ${s.cancelHours} hour(s) before. Please call ${s.phone || 'the business'}.`);
    return s;
  }
  const visitOut = (s, list) => ({
    shop: { name: s.name, slug: s.slug, phone: s.phone, address: s.address, cancelHours: s.cancelHours, tz: s.tz, currency: s.currency },
    bookings: list.map(serialBooking),
    canChange: list.some((x) => x.status === 'booked') && minutesUntil(s, list[0].date, list[0].start_min) >= s.cancelHours * 60,
  });

  // The private link in a guest's texts. Long and random; looking one up is rate limited.
  async function byToken(ctx) {
    rate(ctx, 'manage', 60, 15 * 60_000);
    const t = String(ctx.params.token || '');
    if (!/^[\w-]{16,40}$/.test(t)) throw notFound('That link is not valid.');
    const list = await q(`${ROWS} WHERE b.manage_token = ? ORDER BY b.date, b.start_min`).all(t);
    if (!list.length) throw notFound('That link is not valid.');
    return list;
  }
  r.add('GET', '/api/manage/:token', async (ctx) => {
    const list = await byToken(ctx);
    return visitOut(await shopOf(list[0].shop_id), list);
  });
  r.add('POST', '/api/manage/:token/cancel', async (ctx) => {
    const list = await byToken(ctx);
    await changeable(list);
    await cancelVisit(list, list[0].customer_id);
    await audit(ctx, 'booking.cancelled.link', `#${list.map((x) => x.id).join(',')}`);
    return visitOut(await shopOf(list[0].shop_id), await visitRows(list.map((x) => x.id)));
  });
  r.add('POST', '/api/manage/:token/move', async (ctx) => {
    const list = await byToken(ctx);
    await changeable(list);
    const after = await moveVisit(list, ctx.body.date, ctx.body.start, ctx.body.staff === 'any' ? 'any' : null);
    await audit(ctx, 'booking.moved.link', `#${after.map((x) => x.id).join(',')} -> ${after[0].date} ${hm(after[0].start_min)}`);
    return visitOut(await shopOf(after[0].shop_id), after);
  });
  // Stars for the barber, once the visit is done. One rating per visit; rating again replaces it.
  async function rateVisit(ctx, list) {
    const done = list.find((x) => x.status === 'completed');
    if (!done) throw conflict('You can rate your barber once the visit is done.');
    const stars = int(ctx.body.stars, 'Rating', { min: 1, max: 5 });
    await q('UPDATE bookings SET rating = CASE WHEN id = ? THEN ?::smallint END WHERE id = ANY(?)').run(done.id, stars, list.map((x) => x.id));
    await audit(ctx, 'booking.rated', `#${done.id} barber ${done.barber_id} ${stars}`);
    return { ok: true };
  }
  r.add('POST', '/api/manage/:token/rate', async (ctx) => await rateVisit(ctx, await byToken(ctx)));
  r.add('POST', '/api/bookings/:id/rate', CUSTOMER, async (ctx) => {
    const b = await q(`${ROWS} WHERE b.id = ?`).get(int(ctx.params.id, 'Booking', { min: 1 }));
    if (!b || b.customer_id !== ctx.user.id) throw notFound('Booking not found.');
    return await rateVisit(ctx, await visitOf(b));
  });
  r.add('POST', '/api/bookings/:id/reschedule', CUSTOMER, async (ctx) => {
    const b = await q(`${ROWS} WHERE b.id = ?`).get(int(ctx.params.id, 'Booking', { min: 1 }));
    if (!b || b.customer_id !== ctx.user.id) throw notFound('Booking not found.');
    const list = await visitOf(b);
    await changeable(list);
    const after = await moveVisit(list, ctx.body.date, ctx.body.start, ctx.body.staff === 'any' ? 'any' : null);
    await audit(ctx, 'booking.moved.customer', `#${after.map((x) => x.id).join(',')} -> ${after[0].date} ${hm(after[0].start_min)}`);
    return { bookings: after.map(serialBooking) };
  });

  // ---------- texts about a visit ----------
  // One text per visit, to the number the business has for them, in their language.
  async function text(kind, list) {
    const b = list[0], s = await shopOf(b.shop_id);
    if (!s.smsOn) return null;
    const u = await q(`SELECT u.id, u.name, u.phone, u.lang, u.sms_opt_out, u.active, c.name AS cname, c.phone AS cphone
      FROM users u LEFT JOIN customers c ON c.user_id = u.id AND c.shop_id = ? WHERE u.id = ?`).get(s.id, b.customer_id);
    if (!u?.active || (OPTIONAL.has(kind) && u.sms_opt_out)) return null;
    let token = b.manage_token;
    if (!token && kind !== 'cancelled') {
      token = newToken().slice(0, 16);
      await q('UPDATE bookings SET manage_token = ? WHERE id = ANY(?) AND manage_token IS NULL').run(token, list.map((x) => x.id));
    }
    const vars = {
      name: (u.cname || u.name).split(' ')[0], business: s.name, service: list.map((x) => x.service).join(' + '),
      staff: [...new Set(list.map((x) => x.barber_name))].join(', '), date: niceDay(b.date), time: hm(b.start_min), ref: b.ref,
      link: kind === 'cancelled' || kind === 'birthday' ? site(s, `/${s.slug}`) : site(s, `/m/${token}`), review: s.reviewUrl, phone: s.phone,
    };
    return await sms.send({ shopId: s.id, to: u.cphone || u.phone, kind, vars, lang: u.lang, userId: u.id, bookingId: b.id });
  }
  app.textVisit = async (kind, ids) => { const list = await visitRows(ids); if (list.length) await fire(() => text(kind, list)); };

  // ---------- the customer's own settings and data ----------
  const me = async (uid) => {
    const u = await q('SELECT * FROM users WHERE id = ?').get(uid);
    return { ...(await publicUser(u)), lang: u.lang, birthday: u.birthday, smsOptOut: u.sms_opt_out, phoneVerified: u.phone_verified, hasPassword: u.password_hash !== 'disabled' };
  };
  r.add('GET', '/api/my/profile', CUSTOMER, async (ctx) => ({ user: await me(ctx.user.id) }));
  r.add('PATCH', '/api/my/profile', CUSTOMER, async (ctx) => {
    const b = ctx.body, u = await q('SELECT * FROM users WHERE id = ?').get(ctx.user.id);
    const lang = b.lang !== undefined ? (['en', 'ne'].includes(b.lang) ? b.lang : (() => { throw bad('Pick English or Nepali.'); })()) : u.lang;
    const birthday = b.birthday !== undefined ? (b.birthday ? (isDate(b.birthday) && b.birthday < shopNow('Asia/Kathmandu').date ? b.birthday : (() => { throw bad('Birthday must be a past date.'); })()) : null) : u.birthday;
    const optOut = b.smsOptOut !== undefined ? bool(b.smsOptOut) : u.sms_opt_out;
    await q('UPDATE users SET lang = ?, birthday = ?, sms_opt_out = ? WHERE id = ?').run(lang, birthday, optOut, u.id);
    await audit(ctx, 'profile.updated', 'texts/birthday/language');
    return { user: await me(u.id) };
  });
  // Everything kept about the person, as a file they can keep.
  r.add('GET', '/api/my/export', CUSTOMER, async (ctx) => {
    rate(ctx, 'export', 10, 60 * 60_000);
    const uid = ctx.user.id;
    const data = {
      exported: new Date().toISOString(), profile: await me(uid),
      businesses: await q('SELECT s.name AS business, c.name, c.phone, c.birthday, c.created_at AS since FROM customers c JOIN shops s ON s.id = c.shop_id WHERE c.user_id = ?').all(uid),
      bookings: await q('SELECT s.name AS business, b.ref, b.date, b.start_min, b.service, b.price, b.status, b.note, b.rating FROM bookings b JOIN shops s ON s.id = b.shop_id WHERE b.customer_id = ? ORDER BY b.date').all(uid),
      points: await q('SELECT s.name AS business, p.delta, p.label, p.created_at FROM points p JOIN shops s ON s.id = p.shop_id WHERE p.customer_id = ? ORDER BY p.id').all(uid),
      texts: await q('SELECT s.name AS business, l.kind, l.body, l.created_at FROM sms_log l JOIN shops s ON s.id = l.shop_id WHERE l.user_id = ? ORDER BY l.id').all(uid),
      notifications: await q('SELECT title, body, created_at FROM notifications WHERE user_id = ? ORDER BY id').all(uid),
    };
    await audit(ctx, 'account.exported');
    ctx.res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Disposition': 'attachment; filename="my-data.json"' });
    ctx.res.end(JSON.stringify(data, null, 2));
    return undefined;
  });

  // ---------- the business's texts: on or off, wording, usage ----------
  const usage = async (shopId, month) => await q(`SELECT kind, COUNT(*) AS texts, COALESCE(SUM(segments), 0) AS parts FROM sms_log
    WHERE shop_id = ? AND to_char(created_at AT TIME ZONE 'Asia/Kathmandu', 'YYYY-MM') = ? AND status <> 'failed' GROUP BY kind ORDER BY kind`).all(shopId, month);
  const included = async (shopId) => (await q('SELECT p.sms_included AS n FROM subscriptions s JOIN plans p ON p.id = s.plan_id WHERE s.shop_id = ?').get(shopId))?.n ?? null;
  r.add('GET', '/api/owner/texts', can('settings'), async (ctx) => {
    const s = await ctxShop(ctx), month = shopNow(s.tz).date.slice(0, 7);
    const own = await q('SELECT kind, lang, body FROM sms_templates WHERE shop_id = ?').all(s.id);
    const templates = [];
    for (const kind of SMS_KINDS) for (const lang of ['en', 'ne']) {
      templates.push({ kind, lang, body: await sms.wording(s.id, kind, lang), own: own.some((x) => x.kind === kind && x.lang === lang), builtIn: SMS_DEFAULTS[kind][lang] });
    }
    const used = await usage(s.id, month);
    return {
      on: s.smsOn, reviewUrl: s.reviewUrl, reminderHours: s.reminderHours, provider: sms.provider, fields: SMS_FIELDS, templates, month,
      usage: { byKind: used, texts: used.reduce((n, x) => n + x.texts, 0), parts: used.reduce((n, x) => n + Number(x.parts), 0), included: await included(s.id) },
      recent: await q("SELECT kind, phone, status, segments, created_at AS at FROM sms_log WHERE shop_id = ? ORDER BY id DESC LIMIT 30").all(s.id),
    };
  });
  r.add('PUT', '/api/owner/texts', can('settings'), async (ctx) => {
    const s = await ctxShop(ctx), b = ctx.body;
    const on = b.on !== undefined ? bool(b.on) : s.smsOn;
    let review = b.reviewUrl !== undefined ? str(b.reviewUrl, 'Review link', { max: 200, required: false }) : s.reviewUrl;
    if (review && !/^https:\/\/[^\s]+$/.test(review)) throw bad('The review link must start with https://');
    const hours = b.reminderHours !== undefined ? int(b.reminderHours, 'Reminder', { min: 0, max: 72 }) : s.reminderHours;
    const edits = [];
    for (const t of Array.isArray(b.templates) ? b.templates.slice(0, 30) : []) {
      if (!SMS_KINDS.includes(t.kind) || t.kind === 'otp' || !['en', 'ne'].includes(t.lang)) throw bad('Unknown message.');
      const body = t.body == null || t.body === '' ? null : str(t.body, 'Message', { max: 480 });
      if (body && /\{(?!(?:name|business|service|staff|date|time|ref|link|review|phone)\})\w*\}/.test(body)) throw bad('Use only the listed {fields} in messages.');
      edits.push([t.kind, t.lang, body]);
    }
    await tx(db, async () => {
      await q('UPDATE shops SET sms_on = ?, review_url = ?, reminder_hours = ? WHERE id = ?').run(on, review, hours, s.id);
      for (const [kind, lang, body] of edits) {
        if (body == null || body === SMS_DEFAULTS[kind][lang]) await q('DELETE FROM sms_templates WHERE shop_id = ? AND kind = ? AND lang = ?').run(s.id, kind, lang);
        else await q('INSERT INTO sms_templates (shop_id, kind, lang, body) VALUES (?, ?, ?, ?) ON CONFLICT (shop_id, kind, lang) DO UPDATE SET body = excluded.body').run(s.id, kind, lang, body);
      }
    });
    await audit(ctx, 'texts.updated', `shop ${s.id} on=${on} ${edits.length} message(s)`);
    return { ok: true };
  });
  r.add('POST', '/api/owner/texts/test', can('settings'), async (ctx) => {
    rate(ctx, 'smstest', 10, 60 * 60_000);
    const s = await ctxShop(ctx);
    if (!SMS_KINDS.includes(ctx.body.kind) || ctx.body.kind === 'otp') throw bad('Unknown message.');
    if (!mobile(ctx.body.phone)) throw bad('Enter a Nepali mobile number, like 98XXXXXXXX.');
    const out = await sms.send({
      shopId: s.id, to: ctx.body.phone, kind: ctx.body.kind, lang: ctx.body.lang === 'ne' ? 'ne' : 'en', userId: ctx.user.id,
      vars: { name: 'Sita', business: s.name, service: 'Haircut', staff: 'Raju Khan', date: niceDay(shopNow(s.tz).date), time: '10:30', ref: 'ABC123', link: site(s, `/${s.slug}`), review: s.reviewUrl, phone: s.phone },
    });
    await audit(ctx, 'texts.test', ctx.body.kind);
    return { status: out.status, body: out.body };
  });

  // ---------- platform: default wording and texts per client ----------
  r.add('GET', '/api/admin/sms', ADMIN, async (ctx) => {
    const month = /^\d{4}-\d{2}$/.test(ctx.query.get('month') || '') ? ctx.query.get('month') : shopNow('Asia/Kathmandu').date.slice(0, 7);
    const platform = JSON.parse((await q("SELECT v FROM kv WHERE k = 'sms_templates'").get())?.v || '{}');
    const clients = await q(`SELECT s.id, s.name, s.sms_on AS on, p.sms_included AS included, COUNT(l.id) AS texts, COALESCE(SUM(l.segments), 0) AS parts
      FROM shops s LEFT JOIN subscriptions sub ON sub.shop_id = s.id LEFT JOIN plans p ON p.id = sub.plan_id
      LEFT JOIN sms_log l ON l.shop_id = s.id AND l.status <> 'failed' AND to_char(l.created_at AT TIME ZONE 'Asia/Kathmandu', 'YYYY-MM') = ?
      GROUP BY s.id, s.name, s.sms_on, p.sms_included ORDER BY parts DESC, s.id`).all(month);
    return {
      month, provider: sms.provider, sender: process.env.SMS_FROM || 'SalonAdmin',
      templates: SMS_KINDS.flatMap((kind) => ['en', 'ne'].map((lang) => ({ kind, lang, body: platform[kind]?.[lang] || SMS_DEFAULTS[kind][lang], own: !!platform[kind]?.[lang] }))),
      clients: clients.map((c) => ({ ...c, parts: Number(c.parts), over: c.included != null && Number(c.parts) > c.included })),
    };
  });
  r.add('PUT', '/api/admin/sms', ADMIN, async (ctx) => {
    const platform = JSON.parse((await q("SELECT v FROM kv WHERE k = 'sms_templates'").get())?.v || '{}');
    for (const t of Array.isArray(ctx.body.templates) ? ctx.body.templates.slice(0, 30) : []) {
      if (!SMS_KINDS.includes(t.kind) || !['en', 'ne'].includes(t.lang)) throw bad('Unknown message.');
      const body = t.body ? str(t.body, 'Message', { max: 480 }) : '';
      if (t.kind === 'otp' && body && !body.includes('{code}')) throw bad('The sign-in message must include {code}.');
      platform[t.kind] ??= {};
      if (!body || body === SMS_DEFAULTS[t.kind][t.lang]) delete platform[t.kind][t.lang]; else platform[t.kind][t.lang] = body;
    }
    await q("INSERT INTO kv (k, v) VALUES ('sms_templates', ?) ON CONFLICT (k) DO UPDATE SET v = excluded.v").run(JSON.stringify(platform));
    await audit(ctx, 'sms.templates.updated');
    return { ok: true };
  });

  // ---------- the job: reminders, thank-yous, birthdays, the owner's day summary ----------
  // Run every minute or so; each text or summary goes once (notify_log).
  app.textJobs = async (at = new Date()) => {
    let sent = 0;
    for (const id of await jobShopIds()) {
      try {
        const s = await shopOf(id), now = shopNow(s.tz, at);
        const daytime = now.min >= 9 * 60 && now.min < 20 * 60;
        if (s.smsOn && s.reminderHours) {
          // The first service of each visit that starts within the reminder window and was booked before it opened.
          const end = now.min + s.reminderHours * 60, tomorrow = addDays(now.date, 1);
          const due = await q(`SELECT b.id FROM bookings b WHERE b.shop_id = ? AND b.status = 'booked'
            AND ((b.date = ? AND b.start_min > ? AND b.start_min <= ?) OR (b.date = ? AND b.start_min <= ?))
            AND b.created_at < (b.date + make_interval(mins => b.start_min - ?)) AT TIME ZONE ?
            AND NOT EXISTS (SELECT 1 FROM bookings o WHERE o.visit = b.visit AND o.start_min < b.start_min)`)
            .all(s.id, now.date, now.min, end, tomorrow, end - 1440, s.reminderHours * 60, s.tz);
          for (const b of due) if (await once(`sms:rem:${b.id}`)) { const list = await visitOf(await q(`${ROWS} WHERE b.id = ?`).get(b.id)); if ((await text('reminder', list))?.status) sent++; }
        }
        if (s.smsOn && s.reviewUrl && daytime) {
          // An hour after a visit is closed, within the same day.
          for (const b of await q(`SELECT b.id FROM bookings b WHERE b.shop_id = ? AND b.status = 'completed' AND b.completed_at <= ? AND b.completed_at > ?
            AND NOT EXISTS (SELECT 1 FROM bookings o WHERE o.visit = b.visit AND o.start_min < b.start_min)`).all(s.id, new Date(at - 3_600_000), new Date(at - 6 * 3_600_000))) {
            if (await once(`sms:thanks:${b.id}`)) { const list = await visitRows([b.id]); if ((await text('thanks', list))?.status) sent++; }
          }
        }
        if (s.smsOn && daytime && now.min >= 10 * 60) {
          // Customers seen in the last year whose birthday (the business's record, else their own) is today.
          const md = now.date.slice(5);
          for (const c of await q(`SELECT c.user_id FROM customers c JOIN users u ON u.id = c.user_id WHERE c.shop_id = ? AND u.active = 1
            AND to_char(COALESCE(c.birthday, u.birthday), 'MM-DD') = ? AND EXISTS (SELECT 1 FROM bookings b WHERE b.customer_id = c.user_id AND b.shop_id = c.shop_id
            AND b.status = 'completed' AND b.date > ?)`).all(s.id, md, addDays(now.date, -365))) {
            if (!await once(`sms:bday:${s.id}:${c.user_id}:${now.date.slice(0, 4)}`)) continue;
            const last = await q(`${ROWS} WHERE b.customer_id = ? AND b.shop_id = ? ORDER BY b.date DESC LIMIT 1`).get(c.user_id, s.id);
            if ((await text('birthday', [last]))?.status) sent++;
          }
        }
        // The day in numbers for owners and managers, at closing time (or as soon as the server is up after it).
        if (!s.closedDays.includes(dow(now.date)) && now.min >= s.close && now.min < s.close + 180 && await once(`summary:${s.id}:${now.date}`)) {
          const n = await q(`SELECT COUNT(*) FILTER (WHERE status <> 'cancelled') AS bookings, COUNT(*) FILTER (WHERE status = 'completed') AS done,
            COUNT(*) FILTER (WHERE status = 'noshow') AS noshows, COUNT(*) FILTER (WHERE status = 'cancelled') AS cancelled FROM bookings WHERE shop_id = ? AND date = ?`).get(s.id, now.date);
          const [a, z] = utcRange(now.date, now.date, s.tz);
          const money = (await q(`SELECT COALESCE(SUM(CASE kind WHEN 'payment' THEN amount ELSE -amount END), 0) AS n FROM payments
            WHERE shop_id = ? AND created_at >= ? AND created_at < ?`).get(s.id, a, z)).n;
          const next = (await q("SELECT COUNT(*) AS n FROM bookings WHERE shop_id = ? AND date = ? AND status = 'booked'").get(s.id, addDays(now.date, 1))).n;
          const to = await q("SELECT id, role FROM users WHERE shop_id = ? AND role IN ('owner','manager') AND active = 1").all(s.id);
          const perms = (await q('SELECT perms FROM shops WHERE id = ?').get(s.id))?.perms;
          const body = `${n.bookings} booked, ${n.done} done, ${n.noshows} no-show${n.noshows === 1 ? '' : 's'}, ${n.cancelled} cancelled. Taken: ${s.currency} ${(Number(money) / 100).toLocaleString('en-IN')}. Tomorrow: ${next} booked.`;
          for (const u of to) if (u.role === 'owner' || perms?.manager?.finance) await fire(() => notifier.notify(u.id, { title: `Today at ${s.name}`, body, url: '/app#money', shopId: s.id }));
        }
      } catch (e) { console.error('Text jobs, shop', id, e); }
    }
    return { sent };
  };
}
