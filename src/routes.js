import crypto from 'node:crypto';
import { dumpDb } from './backup.js';
import { tx, slugify, PAY_METHODS } from './db.js';
import { createNotifier } from './notify.js';
import { registerPlatform } from './platform.js';
import { planOf } from './billing.js';
import { WORDS, TEAM_MODES } from './presets.js';
import { registerMoney } from './money.js';
import { registerCustomer } from './customer.js';
import { mapEmbed, googleReviews } from './google.js';
import { SITE_FIELDS, PHOTO_SLOTS, siteDefault } from './home.js';
import { shopNow, isDate, addDays, dow, hm, toMin, utcRange } from './time.js';
import {
  HttpError, bad, str, int, bool, email, loginId, phone, password,
  hashPassword, verifyPassword, burnPasswordCheck, shortCode, newToken,
} from './security.js';

const LOCK_AFTER = 5, LOCK_MS = 15 * 60_000;
// Who works at a shop. DESK: those who run the front desk (what managers and receptionists may do is set per shop).
const DESK = ['owner', 'manager', 'receptionist'];
const ROLES = ['admin', 'owner', 'manager', 'receptionist', 'barber', 'customer'];
const PERM_KEYS = ['bookings', 'customers', 'checkout', 'menu', 'team', 'settings', 'finance', 'marketing'];
const STAFF = [...DESK, 'barber'];
const conflict = (m) => new HttpError(409, m);
// Shop money is integer paisa (NPR x 100); this is how it reads in messages and files.
const rs = (p, cur = 'Rs') => `${cur} ${(p / 100).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
const MAX_MONEY = 100_000_000; // Rs 10 lakh
const notFound = (m = 'Not found.') => new HttpError(404, m);
// When a product's photo last changed, or null without one. Goes in its address, so a new photo shows at once.
const PHOTO_V = '(SELECT floor(extract(epoch FROM f.updated_at) * 1000) FROM product_photos f WHERE f.product_id = p.id)';

export async function registerRoutes(app) {
  const { db, router: r, limiter, events, sessions } = app;
  const q = (sql) => db.prepare(sql);

  // ---------- shared helpers ----------
  const audit = async (ctx, action, detail = '') =>
    await q('INSERT INTO audit (user_id, action, detail, ip) VALUES (?, ?, ?, ?)').run(ctx.user?.id ?? null, action, String(detail).slice(0, 500), ctx.ip);

  function rate(ctx, bucket, limit, windowMs) {
    const x = limiter.take(bucket + ':' + ctx.ip, limit * (app.config.rateFactor || 1), windowMs);
    if (!x.ok) throw new HttpError(429, `Too many attempts. Try again in ${Math.ceil(x.retryAfter / 60)} minute(s).`, { retryAfter: x.retryAfter });
  }

  // ---------- shops ----------
  const serialShop = (s) => ({
    id: s.id, slug: s.slug, active: !!s.active,
    name: s.name, tagline: s.tagline, address: s.address, phone: s.phone, email: s.email,
    open: s.open_min, close: s.close_min, closedDays: JSON.parse(s.closed_days), tz: s.tz, currency: s.currency,
    step: s.step_min, bookingDays: s.booking_days, cancelHours: s.cancel_hours, maxUpcoming: s.max_upcoming,
    notice: s.notice, paused: !!s.paused, remindDays: s.remind_days, refPoints: s.ref_points,
    preset: s.preset, word: s.word, teamMode: s.team_mode, modules: s.modules, bufferMin: s.buffer_min, noticeMin: s.notice_min,
    maxPerDay: s.max_per_day, reminderHours: s.reminder_hours, leaderboard: s.leaderboard, vatBp: s.vat_bp, smsOn: s.sms_on, reviewUrl: s.review_url,
    placeId: s.google_place_id, mapEmbed: mapEmbed(s.google_place_id), website: s.website,
  });
  // The shop as one staff member sees it: their own working days and hours, if they have them.
  const forStaff = (s, b) => (b?.work ? {
    ...s, open: b.work.open ?? s.open, close: b.work.close ?? s.close,
    closedDays: [...new Set([...s.closedDays, ...[0, 1, 2, 3, 4, 5, 6].filter((d) => !b.work.days.includes(d))])],
  } : s);
  async function shopOf(id) {
    const s = await q('SELECT * FROM shops WHERE id = ?').get(id);
    if (!s) throw notFound('Shop not found.');
    return serialShop(s);
  }
  // SITE_SHOP pins this server to one salon. A wrong name stops the start, rather than showing someone else's salon.
  const pinned = app.config.siteShop ? (await q('SELECT id FROM shops WHERE slug = ?').get(app.config.siteShop))?.id : null;
  if (app.config.siteShop && !pinned) throw new Error(`SITE_SHOP=${app.config.siteShop}: no salon has that short name.`);
  const activeShopIds = async () => (await q('SELECT id FROM shops WHERE active = 1 ORDER BY id').all()).map((x) => x.id).filter((id) => !pinned || id === pinned);
  // Whose reminders and alerts this server sends. The super admin leaves salons with their own site to that site.
  const jobShopIds = async () => (app.config.adminOnly ? (await q("SELECT id FROM shops WHERE active = 1 AND website = '' ORDER BY id").all()).map((x) => x.id) : await activeShopIds());
  const defaultShopId = async () => pinned ?? (await q('SELECT id FROM shops WHERE active = 1 ORDER BY id LIMIT 1').get())?.id ?? 1;
  // A shop named by slug or id, from ?shop= or the X-Shop header the pages send.
  async function namedShop(ctx) {
    const ref = String(ctx.query.get('shop') || ctx.req.headers['x-shop'] || '').trim().slice(0, 40);
    if (!ref) return { ref, row: null };
    return { ref, row: /^\d+$/.test(ref) ? await q('SELECT * FROM shops WHERE id = ?').get(Number(ref)) : await q('SELECT * FROM shops WHERE slug = ?').get(ref) };
  }
  // The shop this request acts on. This is the one place that decides it:
  // - owners and barbers are pinned to their own shop, whatever the request names;
  // - admins pick any shop (unknown names are refused), defaulting to the first one;
  // - visitors and customers see the named shop if it is open, else the first open shop.
  async function ctxShop(ctx) {
    const u = ctx.user;
    if (u && STAFF.includes(u.role)) return await shopOf(u.shopId);
    const { ref, row } = await namedShop(ctx);
    if (u?.role === 'admin') { if (ref && !row) throw notFound('Shop not found.'); return await shopOf(row?.id ?? await defaultShopId()); }
    return await shopOf(row?.active && !pinned ? row.id : await defaultShopId());
  }
  // A row from a shop-owned table, refused unless the signed-in owner or barber works at that shop. Admins may touch any shop.
  // Refusals look like "not found" so nobody can probe another shop's ids.
  function mine(ctx, row, what = 'Not found.') {
    if (!row) throw notFound(what);
    if (ctx.user?.role !== 'admin' && row.shop_id !== ctx.user?.shopId) throw notFound(what);
    return row;
  }

  const notifier = await createNotifier({ db, config: app.config, shopOf, shopIds: jobShopIds });
  app.notifier = notifier;
  // Notifications never fail the request that caused them. The inbox row is written before the response; push and
  // email go out in the background.
  const fire = async (fn) => { try { await fn(); } catch (e) { console.error('Notify', e); } };

  // Loyalty points belong to one shop: points earned at one shop are spent there.
  const balance = async (uid, shopId) => (await q('SELECT COALESCE(SUM(delta), 0) AS n FROM points WHERE customer_id = ? AND shop_id = ?').get(uid, shopId)).n;
  const reserved = async (uid, shopId) => (await q("SELECT COALESCE(SUM(cost), 0) AS n FROM redemptions WHERE customer_id = ? AND shop_id = ? AND status = 'asked'").get(uid, shopId)).n;

  // Minutes from now until a booking's start, in shop time.
  function minutesUntil(s, date, start) {
    const now = shopNow(s.tz);
    const days = Math.round((Date.parse(date) - Date.parse(now.date)) / 86_400_000);
    return days * 1440 + start - now.min;
  }

  function checkTime(s, date, start, mins, { allowPast = false } = {}) {
    if (!isDate(date)) throw bad('Pick a valid day.');
    start = int(start, 'Start time', { min: 0, max: 1439 });
    const now = shopNow(s.tz);
    const last = addDays(now.date, s.bookingDays - 1);
    if (!allowPast && (date < now.date || (date === now.date && start <= now.min + 10))) throw conflict('That time has already passed.');
    if (!allowPast && s.noticeMin && minutesUntil(s, date, start) < s.noticeMin) throw conflict(`Please book at least ${s.noticeMin >= 120 ? `${Math.round(s.noticeMin / 60)} hours` : `${s.noticeMin} minutes`} ahead.`);
    if (date > last) throw bad(`Bookings open ${s.bookingDays} days ahead.`);
    if (s.closedDays.includes(dow(date))) throw conflict('The shop is closed that day.');
    if ((start - s.open) % s.step !== 0) throw bad('Pick one of the listed times.');
    if (start < s.open || start + mins > s.close) throw conflict('That time is outside opening hours.');
    return start;
  }
  // A booking or block holds whole time steps: 45 minutes on a 30-minute grid holds an hour.
  // The buffer after each appointment (cleaning, notes) is held too.
  const endOf = (s, start, mins) => start + Math.ceil(mins / s.step) * s.step + (s.bufferMin || 0);
  const overlaps = (taken, a, z) => taken.some((t) => t.start_min < z && a < t.end_min);
  const takenOn = (barberId, date) => q('SELECT start_min, end_min, booking_id, block_id FROM busy WHERE barber_id = ? AND date = ?').all(barberId, date);

  // Holds the time for a booking or block. The database refuses an overlap (busy_no_overlap), so of two people
  // racing for one time exactly one gets it, however the requests interleave.
  async function claimSlots(s, barberId, date, start, mins, ref) {
    const end = endOf(s, start, mins);
    try {
      await q(`INSERT INTO busy (shop_id, barber_id, date, start_min, end_min, during, booking_id, block_id)
        VALUES (?, ?, ?, ?, ?, tstzrange((?::date + make_interval(mins => ?)) AT TIME ZONE ?, (?::date + make_interval(mins => ?)) AT TIME ZONE ?), ?, ?)`)
        .run(s.id, barberId, date, start, end, date, start, s.tz, date, end, s.tz, ref.booking ?? null, ref.block ?? null);
    } catch (e) {
      if (e.code === '23P01') throw conflict('Someone just booked that time. Please pick another.');
      throw e;
    }
  }
  const slotsChanged = (barberId, date) => events.emit('slots', { barberId, date });

  // Start times on one day where a service of this length still fits in a row of free slots.
  async function freeStarts(s, barberId, date, mins, taken = null) {
    if (s.closedDays.includes(dow(date))) return [];
    const now = shopNow(s.tz);
    taken ??= await takenOn(barberId, date);
    const out = [];
    for (let m = s.open; m + mins <= s.close; m += s.step) {
      if (date < now.date || (date === now.date && m <= now.min + 10)) continue;
      if (s.noticeMin && minutesUntil(s, date, m) < s.noticeMin) continue;
      if (!overlaps(taken, m, endOf(s, m, mins))) out.push(m);
    }
    return out;
  }

  // ---------- waitlist: a time opened up, so tell the people waiting for that day ----------
  const niceDay = (d) => new Date(d + 'T00:00:00Z').toLocaleDateString('en-GB', { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short' });
  async function waitlistCheck(barberId, date) {
    const barber = await q('SELECT * FROM barbers WHERE id = ?').get(barberId);
    if (!barber || !barber.active || barber.removed) return;
    const s = forStaff(await shopOf(barber.shop_id), barber);
    if (date < shopNow(s.tz).date) return;
    const rows = await q(`SELECT w.*, sv.mins, sv.name AS svc FROM waitlist w JOIN services sv ON sv.id = w.service_id
      WHERE w.shop_id = ? AND w.date = ? AND w.notified_at IS NULL AND (w.barber_id IS NULL OR w.barber_id = ?) ORDER BY w.id`).all(s.id, date, barberId);
    for (const w of rows) {
      const starts = await freeStarts(s, barberId, date, w.mins);
      if (!starts.length) continue;
      if (!(await q("UPDATE waitlist SET notified_at = now() WHERE id = ? AND notified_at IS NULL").run(w.id)).changes) continue;
      const times = starts.slice(0, 3).map(hm).join(', ') + (starts.length > 3 ? ' and more' : '');
      await notifier.notify(w.customer_id, {
        title: 'A chair just opened ✂️',
        body: `${barber.name} is free on ${niceDay(date)} at ${times} for your ${w.svc}. First to book gets it.`,
        url: `/app${s.id === 1 ? '' : `?shop=${encodeURIComponent(s.slug)}`}#book?b=${barberId}&s=${w.service_id}&d=${date}`, shopId: s.id,
      });
    }
  }
  // Slots were given back (cancel, no-show, unblock): update live pages and ping the waitlist.
  const freed = async (barberId, date) => { slotsChanged(barberId, date); await fire(() => waitlistCheck(barberId, date)); };

  // A service on the menu of an open shop, and of shopId when one is given.
  async function openService(id, shopId = null) {
    const svc = await q('SELECT sv.*, s.active AS shop_active FROM services sv JOIN shops s ON s.id = sv.shop_id WHERE sv.id = ? AND sv.active = 1').get(int(id, 'Service', { min: 1 }));
    if (!svc || !svc.shop_active || (shopId != null && svc.shop_id !== shopId)) throw notFound('That service is not on the menu any more.');
    return svc;
  }

  // ---------- deals and promo codes ----------
  const DOW_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const promoUses = async (id) => (await q("SELECT COUNT(*) AS n FROM bookings WHERE promo_id = ? AND status != 'cancelled'").get(id)).n;
  const discountOf = (p, price) => Math.max(0, Math.min(price, p.kind === 'percent' ? Math.round((price * p.value) / 100) : p.value));
  // "New" means new to this shop.
  const isNewCustomer = async (uid, shopId) => !await q("SELECT 1 FROM bookings WHERE customer_id = ? AND shop_id = ? AND status IN ('booked','completed')").get(uid, shopId);

  // Why a promo does not apply, or '' when it does. date/start may be missing while the customer is still choosing.
  async function promoProblem(p, { svc, date, start, uid }) {
    if (!p.active) return 'That code is not active.';
    if (svc && p.shop_id !== svc.shop_id) return 'That code is not valid.';
    const s = await shopOf(p.shop_id), today = shopNow(s.tz).date;
    if (p.ends && (date || today) > p.ends) return 'That code has expired.';
    if (p.starts && date && date < p.starts) return `That code starts on ${niceDay(p.starts)}.`;
    if (p.service_id && svc && p.service_id !== svc.id) return `That code is only for ${(await q('SELECT name FROM services WHERE id = ?').get(p.service_id))?.name || 'another service'}.`;
    const days = JSON.parse(p.days || '[]');
    if (date && days.length && !days.includes(dow(date))) return `That code works on ${days.map((d) => DOW_NAMES[d]).join(', ')} only.`;
    if (start != null && p.from_min != null && start < p.from_min) return `That code works from ${hm(p.from_min)}${p.to_min != null ? ` to ${hm(p.to_min)}` : ''}.`;
    if (start != null && p.to_min != null && start >= p.to_min) return `That code works ${p.from_min != null ? `from ${hm(p.from_min)} ` : ''}until ${hm(p.to_min)}.`;
    if (p.max_uses && await promoUses(p.id) >= p.max_uses) return 'That code has been fully used.';
    if (uid && p.code && await q("SELECT 1 FROM bookings WHERE promo_id = ? AND customer_id = ? AND status != 'cancelled'").get(p.id, uid)) return 'You have already used that code.';
    if (uid && p.first_visit && !await isNewCustomer(uid, p.shop_id)) return 'That one is for first visits only.';
    return '';
  }

  // The best price for this booking: the larger of any automatic deal and the typed code.
  async function pricing(svc, date, start, uid, rawCode) {
    let best = null;
    for (const p of await q('SELECT * FROM promos WHERE active = 1 AND code IS NULL AND shop_id = ?').all(svc.shop_id)) {
      if (await promoProblem(p, { svc, date, start, uid })) continue;
      const d = discountOf(p, svc.price);
      if (d > 0 && (!best || d > best.discount)) best = { promo: p, discount: d };
    }
    let codeError = '';
    const code = typeof rawCode === 'string' ? rawCode.trim().slice(0, 30) : '';
    if (code) {
      const p = await q('SELECT * FROM promos WHERE code = ? AND shop_id = ?').get(code, svc.shop_id);
      codeError = !p ? 'That code is not valid.' : await promoProblem(p, { svc, date, start, uid });
      if (!codeError) {
        const d = discountOf(p, svc.price);
        if (!best || d > best.discount) best = { promo: p, discount: d };
        else codeError = `A better deal (${best.promo.name}) is already applied.`;
      }
    }
    return {
      list: svc.price, discount: best?.discount || 0, price: svc.price - (best?.discount || 0),
      promoId: best?.promo.id ?? null, label: best ? (best.promo.code ? `${best.promo.name} (${best.promo.code.toUpperCase()})` : best.promo.name) : '', codeError,
    };
  }

  const publicDeal = (p) => ({ id: p.id, name: p.name, kind: p.kind, value: p.value, serviceId: p.service_id, days: JSON.parse(p.days || '[]'),
    from: p.from_min, to: p.to_min, starts: p.starts, ends: p.ends, firstVisit: !!p.first_visit });

  // ---------- referrals ----------
  async function refCode(uid) {
    const u = await q('SELECT ref_code FROM users WHERE id = ?').get(uid);
    if (u?.ref_code) return u.ref_code;
    let code;
    do { code = shortCode(7); } while (await q('SELECT 1 FROM users WHERE ref_code = ?').get(code));
    await q('UPDATE users SET ref_code = ? WHERE id = ?').run(code, uid);
    return code;
  }
  // Runs inside the "visit completed" transaction. The shop where the first visit happened pays the bonus, in its own points.
  async function payReferral(customerId, staffId, shopId) {
    const pts = (await shopOf(shopId)).refPoints;
    const u = await q('SELECT id, name, referred_by, ref_paid FROM users WHERE id = ?').get(customerId);
    if (!pts || !u?.referred_by || u.ref_paid) return null;
    const friend = await q("SELECT id, name FROM users WHERE id = ? AND role = 'customer' AND active = 1").get(u.referred_by);
    await q('UPDATE users SET ref_paid = 1 WHERE id = ?').run(u.id);
    if (!friend) return null;
    const ins = q("INSERT INTO points (customer_id, delta, kind, label, created_by, shop_id) VALUES (?, ?, 'adjust', ?, ?, ?)");
    await ins.run(u.id, pts, `Welcome bonus: invited by ${friend.name.split(' ')[0]}`, staffId, shopId);
    await ins.run(friend.id, pts, `Referral bonus: ${u.name.split(' ')[0]} had their first cut`, staffId, shopId);
    return { friendId: friend.id, newName: u.name.split(' ')[0], pts };
  }

  async function grid(s, barberId, date, staffView) {
    const now = shopNow(s.tz);
    const taken = await takenOn(barberId, date);
    const out = [];
    for (let m = s.open; m + s.step <= s.close; m += s.step) {
      const t = taken.find((x) => x.start_min <= m && m < x.end_min);
      let st = 'free';
      if (t) st = staffView ? (t.block_id ? 'blocked' : 'booked') : 'booked';
      else if (date < now.date || (date === now.date && m <= now.min + 10)) st = 'past';
      const cell = { m, s: st };
      if (staffView && t?.block_id) cell.block = t.block_id;
      out.push(cell);
    }
    return out;
  }

  // A barber who can be booked: active, in an open shop, and in shopId when one is given.
  async function activeBarber(id, shopId = null) {
    const b = await q('SELECT b.*, s.active AS shop_active FROM barbers b JOIN shops s ON s.id = b.shop_id WHERE b.id = ?').get(int(id, 'Barber', { min: 1 }));
    if (!b || !b.active || !b.shop_active || (shopId != null && b.shop_id !== shopId)) throw notFound('That barber is not taking bookings.');
    return b;
  }

  function serialBooking(b) {
    return {
      id: b.id, ref: b.ref, date: b.date, start: b.start_min, time: hm(b.start_min), mins: b.mins, end: hm(b.start_min + b.mins),
      service: b.service, serviceId: b.service_id, barberId: b.barber_id, barber: b.barber_name, price: b.price, points: b.points,
      listPrice: b.list_price ?? b.price, discount: b.discount || 0, promo: b.promo_label || '',
      status: b.status, note: b.note, createdAt: b.created_at, shopId: b.shop_id,
      source: b.source, completedAt: b.completed_at, cancelledAt: b.cancelled_at,
      arrivedAt: b.arrived_at ?? null, startedAt: b.started_at ?? null, rating: b.rating ?? null, series: b.series ?? null, visit: b.visit ?? null,
      payment: { status: b.payment_status, method: b.payment_method, paid: b.paid_amount, refunded: b.refunded_amount,
        due: b.status === 'cancelled' ? 0 : Math.max(0, b.price - (b.paid_amount - b.refunded_amount)), paidAt: b.paid_at, refundedAt: b.refunded_at },
      ...(b.shop_name !== undefined ? { shop: b.shop_name, shopSlug: b.shop_slug } : {}),
      ...(b.customer_name !== undefined ? { customer: { id: b.customer_id, name: b.customer_name, phone: b.customer_phone, email: b.customer_email } } : {}),
    };
  }
  const BOOKING_SELECT = `SELECT b.*, br.name AS barber_name FROM bookings b JOIN barbers br ON br.id = b.barber_id`;
  const BOOKING_STAFF_SELECT = `SELECT b.*, br.name AS barber_name, u.name AS customer_name, u.phone AS customer_phone, u.email AS customer_email
    FROM bookings b JOIN barbers br ON br.id = b.barber_id JOIN users u ON u.id = b.customer_id`;

  async function getBooking(id) {
    const b = await q(BOOKING_STAFF_SELECT + ' WHERE b.id = ?').get(int(id, 'Booking', { min: 1 }));
    if (!b) throw notFound('Booking not found.');
    return b;
  }
  function canStaffTouch(user, b) {
    if (user.role === 'admin') return true;
    if (b.shop_id !== user.shopId) throw notFound('Booking not found.');
    if (DESK.includes(user.role)) return true;
    if (user.role === 'barber' && user.barberId === b.barber_id) return true;
    throw new HttpError(403, 'That booking belongs to another barber.');
  }

  async function cancelBooking(b) {
    await tx(db, async () => {
      await q("UPDATE bookings SET status = 'cancelled', updated_at = now(), cancelled_at = now() WHERE id = ?").run(b.id);
      await q('DELETE FROM busy WHERE booking_id = ?').run(b.id);
    });
    await freed(b.barber_id, b.date);
  }

  async function publicUser(u) {
    const barber = u.role === 'barber' ? await q('SELECT id FROM barbers WHERE user_id = ?').get(u.id) : null;
    return { id: u.id, role: u.role, name: u.name, email: u.email, phone: u.phone, mustChange: !!(u.must_change_password ?? u.mustChange), barberId: barber?.id ?? null,
      reminders: !!(u.reminders ?? 1), emailNotes: !!(u.email_notes ?? 1), shopId: u.shop_id ?? u.shopId ?? null };
  }

  async function login(ctx, scope) {
    rate(ctx, 'login', 10, 15 * 60_000);
    const { email: e, username } = loginId(ctx.body.email);
    const pw = typeof ctx.body.password === 'string' ? ctx.body.password.slice(0, 200) : '';
    const u = username ? await q('SELECT * FROM users WHERE username = ?').get(username) : await q('SELECT * FROM users WHERE email = ?').get(e);
    const fail = () => new HttpError(401, 'Username or password is incorrect.');
    if (!u) { await burnPasswordCheck(pw); await audit(ctx, `${scope}.login.unknown`, e); throw fail(); }
    if (u.locked_until > Date.now()) {
      await burnPasswordCheck(pw);
      throw new HttpError(423, 'Too many wrong passwords. This account is locked for a few minutes.');
    }
    const ok = await verifyPassword(pw, u.password_hash);
    const allowed = scope === 'admin' ? u.role === 'admin'
      : u.role === 'customer' ? !app.config.adminOnly : u.role !== 'admin' && (!pinned || u.shop_id === pinned);
    if (!ok || !u.active || !allowed) {
      if (!ok) {
        const n = u.failed_logins + 1;
        await q('UPDATE users SET failed_logins = ?, locked_until = ? WHERE id = ?').run(n >= LOCK_AFTER ? 0 : n, n >= LOCK_AFTER ? Date.now() + LOCK_MS : 0, u.id);
        if (n >= LOCK_AFTER) await audit({ ...ctx, user: u }, `${scope}.login.locked`, e);
      }
      await audit({ ...ctx, user: u }, `${scope}.login.failed`, !ok ? 'bad password' : !u.active ? 'disabled' : 'wrong portal');
      throw fail();
    }
    await q("UPDATE users SET failed_logins = 0, locked_until = 0, last_login_at = now() WHERE id = ?").run(u.id);
    await sessions.destroy(ctx.res, ctx, scope);
    await sessions.create(ctx.res, u, scope, ctx.req, ctx.ip);
    await audit({ ...ctx, user: u }, `${scope}.login`, '');
    return { user: await publicUser(u) };
  }

  async function changePassword(ctx) {
    rate(ctx, 'pw', 10, 15 * 60_000);
    const u = await q('SELECT * FROM users WHERE id = ?').get(ctx.user.id);
    if (!(await verifyPassword(String(ctx.body.current ?? '').slice(0, 200), u.password_hash))) throw bad('Your current password is not right.');
    const next = password(ctx.body.next);
    if (next === ctx.body.current) throw bad('Choose a password different from the current one.');
    await q('UPDATE users SET password_hash = ?, must_change_password = 0 WHERE id = ?').run(await hashPassword(next), u.id);
    await q('DELETE FROM sessions WHERE user_id = ? AND token_hash != ?').run(u.id, ctx.session.hash);
    await audit(ctx, 'password.changed');
    return { ok: true };
  }

  // Remove personal data but keep the booking history consistent.
  async function anonymize(uid) {
    // Each booking is "in the future" by its own shop's clock.
    const future = [];
    for (const b of await q("SELECT * FROM bookings WHERE customer_id = ? AND status = 'booked'").all(uid)) if (minutesUntil(await shopOf(b.shop_id), b.date, b.start_min) > 0) future.push(b);
    await tx(db, async () => {
      for (const b of future) {
        await q("UPDATE bookings SET status = 'cancelled', cancelled_at = now() WHERE id = ?").run(b.id);
        await q('DELETE FROM busy WHERE booking_id = ?').run(b.id);
      }
      await q("UPDATE redemptions SET status = 'cancelled' WHERE customer_id = ? AND status = 'asked'").run(uid);
      await q('DELETE FROM waitlist WHERE customer_id = ?').run(uid);
      await q('UPDATE barbers SET user_id = NULL WHERE user_id = ?').run(uid);
      await q(`UPDATE users SET name = 'Deleted user', email = ?, username = NULL, phone = '', active = 0, password_hash = ?, must_change_password = 0,
          phone_verified = false, birthday = NULL WHERE id = ?`).run(`deleted-${uid}-${crypto.randomBytes(4).toString('hex')}@invalid`, 'disabled', uid);
      // Each business's own record of them, and the texts sent to them, keep no name, number or notes.
      await q("UPDATE customers SET name = 'Deleted customer', phone = '', birthday = NULL, notes = '', tags = '{}' WHERE user_id = ?").run(uid);
      await q("UPDATE sms_log SET phone = '', body = '(deleted)' WHERE user_id = ?").run(uid);
      await q('DELETE FROM sessions WHERE user_id = ?').run(uid);
    });
    for (const b of future) await freed(b.barber_id, b.date);
  }

  async function updateShop(ctx, shopId) {
    const b = ctx.body, cur = await shopOf(shopId);
    const open = b.open !== undefined ? toMin(b.open) : cur.open, close = b.close !== undefined ? toMin(b.close) : cur.close;
    if (Number.isNaN(open) || Number.isNaN(close)) throw bad('Opening hours must look like 09:00.');
    if (open % 30 || close % 30) throw bad('Opening hours must be on the hour or half hour.');
    if (close <= open) throw bad('Closing time must be after opening time.');
    let closed = cur.closedDays;
    if (b.closedDays !== undefined) {
      if (!Array.isArray(b.closedDays) || b.closedDays.length > 6) throw bad('Closed days must be a list, with at least one open day.');
      closed = [...new Set(b.closedDays.map((d) => int(d, 'Closed day', { min: 0, max: 6 })))].sort();
    }
    let tz = cur.tz;
    if (b.tz !== undefined) {
      tz = str(b.tz, 'Time zone', { max: 60 });
      try { new Intl.DateTimeFormat('en', { timeZone: tz }); } catch { throw bad('Unknown time zone.'); }
    }
    const v = (k, fn) => (b[k] !== undefined ? fn(b[k]) : cur[k]);
    const next = {
      name: v('name', (x) => str(x, 'Shop name', { max: 60 })),
      tagline: v('tagline', (x) => str(x, 'Tagline', { max: 120, required: false })),
      address: v('address', (x) => str(x, 'Address', { max: 160, required: false })),
      phone: v('phone', (x) => phone(x, false)),
      email: v('email', (x) => (x ? email(x) : '')),
      currency: v('currency', (x) => str(x, 'Currency', { max: 8 })),
      bookingDays: v('bookingDays', (x) => int(x, 'Days bookable ahead', { min: 1, max: 90 })),
      cancelHours: v('cancelHours', (x) => int(x, 'Cancel notice', { min: 0, max: 72 })),
      maxUpcoming: v('maxUpcoming', (x) => int(x, 'Bookings per customer', { min: 1, max: 20 })),
      notice: v('notice', (x) => str(x, 'Notice', { max: 200, required: false })),
      remindDays: v('remindDays', (x) => int(x, 'Reminder days', { min: 0, max: 120 })),
      refPoints: v('refPoints', (x) => int(x, 'Referral points', { min: 0, max: 10_000 })),
      paused: b.paused !== undefined ? bool(b.paused) : cur.paused,
    };
    const args = [next.name, next.tagline, next.address, next.phone, next.email, open, close, JSON.stringify(closed), tz, next.currency,
      next.bookingDays, next.cancelHours, next.maxUpcoming, next.notice, next.paused ? 1 : 0, next.remindDays, next.refPoints];
    const set = `name=?, tagline=?, address=?, phone=?, email=?, open_min=?, close_min=?, closed_days=?, tz=?, currency=?,
       booking_days=?, cancel_hours=?, max_upcoming=?, notice=?, paused=?, remind_days=?, ref_points=?`;
    await q(`UPDATE shops SET ${set} WHERE id = ?`).run(...args, cur.id);
    if (b.open !== undefined || b.close !== undefined || b.closedDays !== undefined) await q('UPDATE shops SET hours_set = true WHERE id = ?').run(cur.id);
    await audit(ctx, 'shop.updated', `#${cur.id} ` + JSON.stringify({ ...next, open, close, closed, tz }));
    events.emit('shop', { shopId: cur.id });
    return { shop: await shopOf(cur.id) };
  }

  // ======================= public =======================
  r.add('GET', '/api/health', async () => { await q('SELECT 1').get(); return { ok: true }; });

  // Also what the front page (src/home.js) is made from.
  app.publicShop = async (ctx) => {
    const s = await ctxShop(ctx);
    return {
      shop: { ...s, today: shopNow(s.tz) },
      barbers: await q(`SELECT b.id, b.name, b.bio, ROUND(AVG(k.rating), 1) AS rating, COUNT(k.rating) AS ratings
        FROM barbers b LEFT JOIN bookings k ON k.barber_id = b.id AND k.rating IS NOT NULL
        WHERE b.active = 1 AND b.shop_id = ? GROUP BY b.id ORDER BY b.sort, b.id`).all(s.id),
      services: await q(`SELECT sv.id, sv.name, sv.name_ne AS "nameNe", sv.blurb, sv.mins, sv.price, sv.price_max AS "priceMax", sv.price_set AS "priceSet", sv.points, sv.category_id AS "categoryId",
          COALESCE((SELECT array_agg(ss.barber_id) FROM service_staff ss WHERE ss.service_id = sv.id), '{}') AS "staffIds"
        FROM services sv WHERE sv.active = 1 AND sv.online AND sv.shop_id = ? ORDER BY sv.sort, sv.id`).all(s.id),
      categories: await q('SELECT id, name, name_ne AS "nameNe" FROM service_categories WHERE shop_id = ? ORDER BY sort, id').all(s.id),
      products: await q(`SELECT p.id, p.name, p.price, ${PHOTO_V} AS photo FROM products p WHERE p.shop_id = ? AND p.active ORDER BY p.name`).all(s.id),
      rewards: await q('SELECT id, name, cost FROM rewards WHERE active = 1 AND shop_id = ? ORDER BY cost').all(s.id),
      deals: (await q(`SELECT p.*, (SELECT COUNT(*) FROM bookings b WHERE b.promo_id = p.id AND b.status != 'cancelled') AS uses FROM promos p
        WHERE p.active = 1 AND p.code IS NULL AND p.shop_id = ? AND (p.ends IS NULL OR p.ends >= ?) ORDER BY p.id`).all(s.id, shopNow(s.tz).date))
        .filter((p) => !p.max_uses || p.uses < p.max_uses).map(publicDeal),
      shopCount: (await activeShopIds()).length,
    };
  };
  r.add('GET', '/api/public/shop', app.publicShop);

  r.add('GET', '/api/public/reviews', async (ctx) => await googleReviews((await ctxShop(ctx)).placeId, app.config.placesKey));

  // The address carries ?v=<when it changed>, so browsers may keep it.
  const sendPhoto = (ctx, f) => {
    if (!f) throw notFound('No photo.');
    ctx.res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Content-Length': f.jpeg.length, 'Cache-Control': 'public, max-age=31536000, immutable' });
    ctx.res.end(f.jpeg);
  };
  // A JPEG as a data: URL (the page shrinks it first).
  const jpegOf = (photo) => {
    const jpeg = Buffer.from(/^data:image\/jpeg;base64,([A-Za-z0-9+/]+=*)$/.exec(photo)?.[1] || '', 'base64');
    if (jpeg.subarray(0, 3).toString('hex') !== 'ffd8ff') throw bad('Send the photo as a JPEG.');
    return jpeg;
  };
  const productPhoto = async (ctx) => {
    sendPhoto(ctx, await q('SELECT jpeg FROM product_photos WHERE product_id = ?').get(int(ctx.params.id, 'Product', { min: 1 })));
  };
  r.add('GET', '/api/public/products/:id/photo', productPhoto);
  r.add('GET', '/api/admin/products/:id/photo', { auth: 'admin' }, productPhoto); // the admin domain does not serve /api/public

  // Open shops, for the shop picker.
  r.add('GET', '/api/public/shops', async () => ({
    shops: await q('SELECT id, slug, name, tagline, address FROM shops WHERE id = ANY(?) ORDER BY id').all(await activeShopIds()),
  }));

  // Anyone holding a gift card can check what is left on it. Rate limited, and the code is long enough not to guess.
  r.add('GET', '/api/public/giftcard', async (ctx) => {
    rate(ctx, 'giftcheck', 20, 15 * 60_000);
    const g = await q('SELECT * FROM gift_cards WHERE code = ?').get(giftCode(ctx.query.get('code')));
    if (!g) throw notFound('No gift card with that code. Check the letters and try again.');
    const s = await shopOf(g.shop_id), today = shopNow(s.tz).date;
    return { balance: g.balance, amount: g.amount, expires: g.expires, valid: !!g.active && (!g.expires || g.expires >= today), shop: s.name };
  });

  // Day strip: how many start times still fit the chosen service, per day.
  r.add('GET', '/api/public/days', async (ctx) => {
    const b = await activeBarber(ctx.query.get('barber')), s = forStaff(await shopOf(b.shop_id), b);
    const mins = int(ctx.query.get('mins') || s.step, 'Length', { min: s.step, max: 480 });
    const now = shopNow(s.tz), from = now.date, to = addDays(from, s.bookingDays - 1);
    const byDay = new Map();
    for (const x of await q('SELECT date, start_min, end_min FROM busy WHERE barber_id = ? AND date BETWEEN ? AND ?').all(b.id, from, to)) {
      if (!byDay.has(x.date)) byDay.set(x.date, []);
      byDay.get(x.date).push(x);
    }
    const days = [];
    for (let i = 0; i < s.bookingDays; i++) {
      const d = addDays(from, i), closed = s.closedDays.includes(dow(d));
      days.push({ date: d, closed, free: closed ? 0 : (await freeStarts(s, b.id, d, mins, byDay.get(d) || [])).length });
    }
    return { days };
  });

  r.add('GET', '/api/public/slots', async (ctx) => {
    const b = await activeBarber(ctx.query.get('barber')), s = forStaff(await shopOf(b.shop_id), b), date = ctx.query.get('date');
    if (!isDate(date)) throw bad('Pick a valid day.');
    return { date, closed: s.closedDays.includes(dow(date)), step: s.step, slots: await grid(s, b.id, date, false) };
  });

  // ======================= auth (shop site) =======================
  r.add('POST', '/api/auth/register', async (ctx) => {
    rate(ctx, 'register', 5, 60 * 60_000);
    const b = ctx.body;
    const name = str(b.name, 'Name', { min: 2, max: 60 }), e = email(b.email), ph = phone(b.phone), pw = password(b.password);
    if (await q('SELECT 1 FROM users WHERE email = ?').get(e)) throw conflict('An account with this email already exists. Try signing in.');
    const hash = await hashPassword(pw);
    const ref = typeof b.ref === 'string' && /^[A-Za-z0-9]{4,12}$/.test(b.ref.trim()) ? b.ref.trim().toUpperCase() : '';
    const friend = ref ? await q("SELECT id FROM users WHERE ref_code = ? AND role = 'customer' AND active = 1").get(ref) : null;
    // The shop whose page they signed up on becomes their home shop, so its owner sees them before their first booking.
    const home = (await ctxShop(ctx)).id;
    const id = Number((await q("INSERT INTO users (role, name, email, phone, password_hash, referred_by, shop_id) VALUES ('customer', ?, ?, ?, ?, ?, ?)").run(name, e, ph, hash, friend?.id ?? null, home)).lastInsertRowid);
    await refCode(id);
    await knowCustomer(home, id);
    const u = await q('SELECT * FROM users WHERE id = ?').get(id);
    await sessions.create(ctx.res, u, 'app', ctx.req, ctx.ip);
    await audit({ ...ctx, user: u }, 'register', friend ? `invited by #${friend.id}` : '');
    return { user: await publicUser(u) };
  });
  r.add('POST', '/api/auth/login', async (ctx) => await login(ctx, 'app'));
  r.add('POST', '/api/auth/logout', { auth: 'app' }, async (ctx) => { await sessions.destroy(ctx.res, ctx, 'app'); await audit(ctx, 'logout'); });
  r.add('GET', '/api/auth/me', async (ctx) => {
    const s = await sessions.load(ctx.req, 'app');
    if (!s) return { user: null };
    // What the app should offer: owners everything, managers and receptionists what the owner ticked.
    let can = null;
    if (DESK.includes(s.user.role)) {
      const perms = (await q('SELECT perms FROM shops WHERE id = ?').get(s.user.shopId))?.perms;
      can = Object.fromEntries(PERM_KEYS.map((k) => [k, s.user.role === 'owner' || !!perms?.[s.user.role]?.[k]]));
    }
    return { user: { ...s.user, can }, csrf: s.csrf };
  });
  r.add('POST', '/api/auth/password', { auth: 'app' }, changePassword);
  r.add('PATCH', '/api/auth/profile', { auth: 'app' }, async (ctx) => {
    const name = str(ctx.body.name, 'Name', { min: 2, max: 60 });
    // A number confirmed by a code stays as it is: it is how that person signs in.
    const cur = await q('SELECT phone, phone_verified FROM users WHERE id = ?').get(ctx.user.id);
    const ph = cur.phone_verified ? cur.phone : phone(ctx.body.phone, ctx.user.role === 'customer');
    await q('UPDATE users SET name = ?, phone = ? WHERE id = ?').run(name, ph, ctx.user.id);
    if (ctx.user.role === 'barber') await q('UPDATE barbers SET name = ? WHERE user_id = ?').run(name, ctx.user.id);
    await audit(ctx, 'profile.updated');
    return { user: await publicUser(await q('SELECT * FROM users WHERE id = ?').get(ctx.user.id)) };
  });

  // ======================= notifications =======================
  r.add('GET', '/api/push/key', () => ({ key: notifier.vapidPublicKey, email: notifier.mailReady() }));

  r.add('POST', '/api/push/subscribe', { auth: 'app' }, async (ctx) => {
    rate(ctx, 'push', 30, 60 * 60_000);
    const endpoint = str(ctx.body.endpoint, 'Endpoint', { max: 1000 });
    const p256dh = str(ctx.body.keys?.p256dh, 'Key', { max: 120 }), auth = str(ctx.body.keys?.auth, 'Key', { max: 60 });
    if (!notifier.validPushEndpoint(endpoint)) throw bad('This browser\'s push service is not supported.');
    if (Buffer.from(p256dh, 'base64url').length !== 65 || Buffer.from(auth, 'base64url').length !== 16) throw bad('Invalid push keys.');
    await q(`INSERT INTO push_subs (user_id, endpoint, p256dh, auth) VALUES (?, ?, ?, ?)
       ON CONFLICT(endpoint) DO UPDATE SET user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth`).run(ctx.user.id, endpoint, p256dh, auth);
    if ((await q('SELECT COUNT(*) AS n FROM push_subs WHERE user_id = ?').get(ctx.user.id)).n > 10)
      await q('DELETE FROM push_subs WHERE user_id = ? AND id NOT IN (SELECT id FROM push_subs WHERE user_id = ? ORDER BY id DESC LIMIT 10)').run(ctx.user.id, ctx.user.id);
    await audit(ctx, 'push.subscribed', new URL(endpoint).host);
    return { ok: true };
  });

  r.add('POST', '/api/push/unsubscribe', { auth: 'app' }, async (ctx) => {
    await q('DELETE FROM push_subs WHERE user_id = ? AND endpoint = ?').run(ctx.user.id, str(ctx.body.endpoint, 'Endpoint', { max: 1000 }));
    return { ok: true };
  });

  r.add('POST', '/api/push/test', { auth: 'app' }, async (ctx) => {
    rate(ctx, 'pushtest', 10, 60 * 60_000);
    const devices = (await q('SELECT COUNT(*) AS n FROM push_subs WHERE user_id = ?').get(ctx.user.id)).n;
    await (await notifier.notify(ctx.user.id, { title: 'Notifications are on ✂️', body: `This is how ${(await ctxShop(ctx)).name} will reach you.`, url: '/app#profile', email: false }))?.sent;
    return { devices };
  });

  r.add('GET', '/api/notes', { auth: 'app' }, async (ctx) => ({
    unread: (await q('SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND read_at IS NULL').get(ctx.user.id)).n,
    items: await q('SELECT id, title, body, url, read_at AS "readAt", created_at AS at FROM notifications WHERE user_id = ? ORDER BY id DESC LIMIT 40').all(ctx.user.id),
  }));
  r.add('POST', '/api/notes/read', { auth: 'app' }, async (ctx) => {
    await q("UPDATE notifications SET read_at = now() WHERE user_id = ? AND read_at IS NULL").run(ctx.user.id);
    return { ok: true };
  });

  r.add('PATCH', '/api/auth/prefs', { auth: 'app' }, async (ctx) => {
    const u = await q('SELECT * FROM users WHERE id = ?').get(ctx.user.id);
    const reminders = ctx.body.reminders !== undefined ? (bool(ctx.body.reminders) ? 1 : 0) : u.reminders;
    const emailNotes = ctx.body.emailNotes !== undefined ? (bool(ctx.body.emailNotes) ? 1 : 0) : u.email_notes;
    await q('UPDATE users SET reminders = ?, email_notes = ? WHERE id = ?').run(reminders, emailNotes, u.id);
    return { user: await publicUser(await q('SELECT * FROM users WHERE id = ?').get(u.id)) };
  });

  // One-click "stop haircut reminders" link from emails. Signed, so it only works for that person.
  r.add('GET', '/api/unsubscribe', async (ctx) => {
    const uid = Number(ctx.query.get('u')), t = String(ctx.query.get('t') || '');
    const ok = Number.isInteger(uid) && uid > 0 && t.length === 32 && crypto.timingSafeEqual(Buffer.from(t), Buffer.from(notifier.unsubToken(uid)));
    if (ok) await q('UPDATE users SET reminders = 0 WHERE id = ?').run(uid);
    const msg = ok ? 'Done. You will not get haircut reminders any more. You can turn them back on in the app under Profile.' : 'This link is not valid.';
    ctx.res.writeHead(ok ? 200 : 400, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    ctx.res.end(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Reminders</title><link rel="stylesheet" href="/css/base.css"><link rel="stylesheet" href="/css/app.css"><body class="doc"><div class="pole-strip"></div><main class="wrap doc-body"><h1>${ok ? 'Unsubscribed' : 'Oops'}</h1><p>${msg}</p><p><a href="/">Back to the site</a></p></main>`);
  });

  // ======================= customers =======================
  const CUSTOMER = { auth: 'app', roles: ['customer'] };

  // Visits from every shop; points, rewards and the referral bonus for the shop being looked at.
  r.add('GET', '/api/my/summary', CUSTOMER, async (ctx) => {
    const uid = ctx.user.id, s = await ctxShop(ctx);
    return {
      bookings: (await q(`SELECT b.*, br.name AS barber_name, sh.name AS shop_name, sh.slug AS shop_slug FROM bookings b
 JOIN barbers br ON br.id = b.barber_id JOIN shops sh ON sh.id = b.shop_id
        WHERE b.customer_id = ? ORDER BY b.date DESC, b.start_min DESC LIMIT 200`).all(uid)).map(serialBooking),
      points: { balance: await balance(uid, s.id), reserved: await reserved(uid, s.id) },
      pointsByShop: await q(`SELECT sh.id AS "shopId", sh.name AS shop, SUM(p.delta) AS balance FROM points p JOIN shops sh ON sh.id = p.shop_id
        WHERE p.customer_id = ? GROUP BY sh.id, sh.name ORDER BY sh.id`).all(uid),
      ledger: await q('SELECT delta, kind, label, created_at AS at FROM points WHERE customer_id = ? AND shop_id = ? ORDER BY id DESC LIMIT 100').all(uid, s.id),
      redemptions: await q("SELECT id, code, reward, cost, status, created_at AS at FROM redemptions WHERE customer_id = ? AND shop_id = ? ORDER BY id DESC LIMIT 50").all(uid, s.id),
      referral: {
        code: await refCode(uid), points: s.refPoints,
        joined: (await q('SELECT COUNT(*) AS n FROM users WHERE referred_by = ?').get(uid)).n,
        rewarded: (await q('SELECT COUNT(*) AS n FROM users WHERE referred_by = ? AND ref_paid = 1').get(uid)).n,
      },
      waitlist: await q(`SELECT w.id, w.date, w.barber_id AS "barberId", w.service_id AS "serviceId", w.notified_at AS "notifiedAt", br.name AS barber, sv.name AS service
        FROM waitlist w LEFT JOIN barbers br ON br.id = w.barber_id JOIN services sv ON sv.id = w.service_id
        WHERE w.customer_id = ? AND w.date >= ? ORDER BY w.date, w.id`).all(uid, addDays(shopNow(s.tz).date, -1)),
    };
  });

  // Price check while booking: automatic deals plus an optional code. Nothing is reserved.
  r.add('GET', '/api/promos/quote', CUSTOMER, async (ctx) => {
    rate(ctx, 'quote', 300, 15 * 60_000);
    const svc = await openService(ctx.query.get('service'));
    const date = ctx.query.get('date'), startRaw = ctx.query.get('start');
    if (date && !isDate(date)) throw bad('Pick a valid day.');
    const start = startRaw ? int(startRaw, 'Start time', { min: 0, max: 1439 }) : null;
    const pr = await pricing(svc, date || null, start, ctx.user.id, ctx.query.get('code') || '');
    return { list: pr.list, discount: pr.discount, price: pr.price, label: pr.label, codeError: pr.codeError };
  });

  r.add('POST', '/api/waitlist', CUSTOMER, async (ctx) => {
    rate(ctx, 'waitlist', 30, 60 * 60_000);
    // The service decides the shop; a chosen barber must work there.
    const svc = await openService(ctx.body.serviceId);
    const s = await shopOf(svc.shop_id), now = shopNow(s.tz), date = ctx.body.date;
    if (!isDate(date) || date < now.date || date > addDays(now.date, s.bookingDays - 1)) throw bad('Pick a day you can book.');
    if (s.closedDays.includes(dow(date))) throw conflict('The shop is closed that day.');
    const barberId = ctx.body.barberId ? (await activeBarber(ctx.body.barberId, s.id)).id : null;
    const waiting = await q('SELECT * FROM waitlist WHERE customer_id = ? AND date >= ?').all(ctx.user.id, now.date);
    const same = waiting.find((w) => w.date === date && w.service_id === svc.id && (w.barber_id ?? null) === barberId);
    if (same) { await q('UPDATE waitlist SET notified_at = NULL WHERE id = ?').run(same.id); return { id: same.id }; }
    if (waiting.length >= 3) throw conflict('You are already waiting on 3 days. Remove one first.');
    const id = Number((await q('INSERT INTO waitlist (customer_id, barber_id, service_id, date, shop_id) VALUES (?, ?, ?, ?, ?)').run(ctx.user.id, barberId, svc.id, date, s.id)).lastInsertRowid);
    await audit(ctx, 'waitlist.joined', `${date} barber ${barberId ?? 'any'} service ${svc.id}`);
    return { id };
  });

  r.add('DELETE', '/api/waitlist/:id', CUSTOMER, async (ctx) => {
    const x = await q('DELETE FROM waitlist WHERE id = ? AND customer_id = ?').run(int(ctx.params.id, 'Entry', { min: 1 }), ctx.user.id);
    if (!x.changes) throw notFound();
    return { ok: true };
  });

  // ---------- the booking funnel: where visits come from and where they stop ----------
  // A tag from a link (utm_source=Instagram, ?qr=window) becomes a short, safe lowercase word, or nothing.
  const tag = (v) => { const t = String(v ?? '').toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40); return t || null; };
  const SOCIAL = /(^|\.)(facebook|fb|instagram|ig|tiktok|whatsapp|wa|twitter|x|t|youtube|linkedin|snapchat|messenger|viber)(\.|$)/;
  const SEARCH = /(^|\.)(google|bing|duckduckgo|yahoo|baidu|yandex|ecosia)\./;
  // Where a visit came from, from the link it arrived on: ?qr=..., utm_* tags, or the site that sent it.
  function via(v = {}) {
    if (typeof v !== 'object' || !v) v = {};
    const source = tag(v.source), medium = tag(v.medium), campaign = tag(v.campaign);
    const ref = tag(String(v.ref ?? '').replace(/^www\./, ''));
    let channel = 'direct';
    if (medium === 'qr' || source === 'qr') channel = 'qr';
    else if (source) channel = SOCIAL.test(source) || ['social', 'paid_social', 'paid-social'].includes(medium) ? 'social' : 'campaign';
    else if (ref) channel = SEARCH.test(ref + '.') ? 'search' : SOCIAL.test(ref) ? 'social' : 'referral';
    return { channel, source: source || ref, medium, campaign };
  }
  const track = async (shopId, name, v, visit = null) =>
    await q('INSERT INTO events (shop_id, name, visit, channel, source, medium, campaign) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING')
      .run(shopId, name, visit, v.channel, v.source, v.medium, v.campaign);
  const BROWSER_EVENTS = ['shop_viewed', 'service_selected', 'time_selected'];

  // Steps the browser reports. Confirmed and completed bookings are recorded by the server itself.
  r.add('POST', '/api/public/events', async (ctx) => {
    rate(ctx, 'event', 300, 60 * 60_000);
    const name = ctx.body.name;
    if (!BROWSER_EVENTS.includes(name)) throw bad('Unknown event.');
    const visit = String(ctx.body.visit ?? '');
    if (!/^[A-Za-z0-9-]{16,40}$/.test(visit)) throw bad('Bad visit id.');
    await track((await ctxShop(ctx)).id, name, via(ctx.body.via), visit);
    return { ok: true };
  });

  // Booking online (signed in or as a guest) is in customer.js.

  r.add('POST', '/api/bookings/:id/cancel', { auth: 'app' }, async (ctx) => {
    const b = await getBooking(ctx.params.id), s = await shopOf(b.shop_id);
    if (ctx.user.role === 'customer') {
      if (b.customer_id !== ctx.user.id) throw notFound('Booking not found.');
      if (minutesUntil(s, b.date, b.start_min) < s.cancelHours * 60) throw conflict(`Bookings can be cancelled online up to ${s.cancelHours} hour(s) before. Please call the shop.`);
    } else canStaffTouch(ctx.user, b);
    if (b.status !== 'booked') throw conflict('This booking is no longer active.');
    // A customer cancels their whole visit; staff cancel the one booking.
    const gone = await app.cancelVisit(ctx.user.role === 'customer' ? await app.visitOf(b) : [{ ...b, barber_name: b.barber_name }], ctx.user.id);
    await audit(ctx, 'booking.cancelled', `#${gone.map((x) => x.id).join(',')}`);
    return { ok: true };
  });

  r.add('POST', '/api/redemptions', CUSTOMER, async (ctx) => {
    rate(ctx, 'redeem', 20, 60 * 60_000);
    const rw = await q('SELECT * FROM rewards WHERE id = ? AND active = 1').get(int(ctx.body.rewardId, 'Reward', { min: 1 }));
    if (!rw) throw notFound('That reward is not available.');
    // Paid for with points from the reward's own shop.
    const out = await tx(db, async () => {
      if (await balance(ctx.user.id, rw.shop_id) - await reserved(ctx.user.id, rw.shop_id) < rw.cost) throw conflict('You do not have enough points for that yet.');
      let code;
      do { code = shortCode(5); } while (await q('SELECT 1 FROM redemptions WHERE code = ?').get(code));
      await q('INSERT INTO redemptions (code, customer_id, reward_id, reward, cost, shop_id) VALUES (?, ?, ?, ?, ?, ?)').run(code, ctx.user.id, rw.id, rw.name, rw.cost, rw.shop_id);
      return code;
    });
    await audit(ctx, 'reward.requested', `${rw.name} ${out}`);
    return { code: out };
  });

  r.add('POST', '/api/redemptions/:id/cancel', CUSTOMER, async (ctx) => {
    const x = await q("UPDATE redemptions SET status = 'cancelled' WHERE id = ? AND customer_id = ? AND status = 'asked'")
      .run(int(ctx.params.id, 'Request', { min: 1 }), ctx.user.id);
    if (!x.changes) throw notFound('Request not found.');
    return { ok: true };
  });

  r.add('POST', '/api/my/delete', CUSTOMER, async (ctx) => {
    rate(ctx, 'pw', 10, 15 * 60_000);
    const u = await q('SELECT * FROM users WHERE id = ?').get(ctx.user.id);
    // People who sign in by phone confirm with a fresh code instead of a password.
    if (u.password_hash === 'disabled') await app.checkCode(u.phone, ctx.body.code);
    else if (!(await verifyPassword(String(ctx.body.password ?? '').slice(0, 200), u.password_hash))) throw bad('Your password is not right.');
    await audit(ctx, 'account.deleted.self');
    await anonymize(u.id);
    await sessions.destroy(ctx.res, ctx, 'app');
    return { ok: true };
  });

  // ======================= staff (owner + barbers) =======================
  // perm: what a manager or receptionist needs ticked in the shop's permissions. Owners may do everything; barbers are
  // limited to their own chair by the handlers.
  const STAFF_AUTH = { auth: 'app', roles: STAFF, perm: 'bookings' };
  const can = (perm) => ({ auth: 'app', roles: DESK, perm });
  const OWNER = { auth: 'app', roles: ['owner'] };
  const ADMIN = { auth: 'admin' };
  // The admin panel runs the whole shop too: each owner or staff route is also served under /api/admin on the admin sign-in.
  const shared = (method, appPath, guard, adminPath, handler) => { r.add(method, appPath, guard, handler); r.add(method, adminPath, { ...ADMIN, maxBody: guard.maxBody }, handler); };

  shared('GET', '/api/staff/day', STAFF_AUTH, '/api/admin/day', async (ctx) => {
    const s = await ctxShop(ctx), date = ctx.query.get('date') || shopNow(s.tz).date;
    if (!isDate(date)) throw bad('Pick a valid day.');
    const own = ctx.user.role === 'barber';
    if (own && !ctx.user.barberId) throw new HttpError(403, 'Your login is not linked to a barber yet. Ask the owner.');
    const barbers = own ? await q('SELECT id, name, bio, active, work FROM barbers WHERE id = ? AND shop_id = ?').all(ctx.user.barberId, s.id)
      : await q('SELECT id, name, bio, active, work FROM barbers WHERE active = 1 AND shop_id = ? ORDER BY sort, id').all(s.id);
    const ids = barbers.map((b) => b.id);
    const bookings = (await q(BOOKING_STAFF_SELECT + ' WHERE b.shop_id = ? AND b.date = ? ORDER BY b.start_min').all(s.id, date)).filter((b) => ids.includes(b.barber_id)).map(serialBooking);
    const blocks = (await q('SELECT * FROM blocks WHERE shop_id = ? AND date = ?').all(s.id, date)).filter((b) => ids.includes(b.barber_id))
      .map((b) => ({ id: b.id, barberId: b.barber_id, start: b.start_min, time: hm(b.start_min), mins: b.mins, reason: b.reason }));
    const waiting = (await q(`SELECT COUNT(*) AS n FROM waitlist WHERE shop_id = ? AND date = ? AND notified_at IS NULL AND (barber_id IS NULL${own ? ' OR barber_id = ?' : ' OR true'})`)
      .get(...(own ? [s.id, date, ctx.user.barberId] : [s.id, date]))).n;
    return {
      date, today: shopNow(s.tz), closed: s.closedDays.includes(dow(date)),
      barbers: await Promise.all(barbers.map(async (b) => { const bs = forStaff(s, b); return { ...b, off: bs.closedDays.includes(dow(date)), slots: await grid(bs, b.id, date, true) }; })), bookings, blocks, waiting,
    };
  });

  // Closes a booking as done, inside the caller's transaction: visit points, and the referral bonus on a first visit.
  async function completeInTx(ctx, b) {
    if (!(await q("UPDATE bookings SET status = 'completed', updated_at = now(), completed_at = now() WHERE id = ? AND status = 'booked'").run(b.id)).changes) return null;
    if (b.points > 0) {
      await q("INSERT INTO points (customer_id, delta, kind, label, booking_id, created_by, shop_id) VALUES (?, ?, 'visit', ?, ?, ?, ?)")
        .run(b.customer_id, b.points, b.service, b.id, ctx.user.id, b.shop_id);
    }
    if (b.source === 'online') await track(b.shop_id, 'booking_completed', { channel: b.channel || 'direct', source: null, medium: null, campaign: b.campaign });
    return await payReferral(b.customer_id, ctx.user.id, b.shop_id);
  }
  async function referralPaid(ctx, b, referral) {
    if (!referral) return;
    await audit(ctx, 'referral.paid', `customer ${b.customer_id} friend ${referral.friendId} ${referral.pts}`);
    await fire(() => notifier.notify(referral.friendId, { title: `+${referral.pts} points: thanks for the invite! 🎉`, body: `${referral.newName} just had their first visit. Your bonus points are on your card.`, url: '/app#rewards', shopId: b.shop_id }));
  }

  shared('POST', '/api/bookings/:id/status', STAFF_AUTH, '/api/admin/bookings/:id/status', async (ctx) => {
    const b = await getBooking(ctx.params.id);
    canStaffTouch(ctx.user, b);
    const s = await shopOf(b.shop_id);
    const status = ctx.body.status;
    if (!['completed', 'noshow'].includes(status)) throw bad('Unknown status.');
    if (b.status !== 'booked') throw conflict('This booking has already been closed.');
    if (b.date > shopNow(s.tz).date) throw conflict('You can only close a booking on or after its day.');
    const referral = await tx(db, async () => {
      if (status === 'completed') return await completeInTx(ctx, b);
      await q("UPDATE bookings SET status = 'noshow', updated_at = now() WHERE id = ? AND status = 'booked'").run(b.id);
      await q('DELETE FROM busy WHERE booking_id = ?').run(b.id);
      return null;
    });
    if (status === 'noshow') await freed(b.barber_id, b.date);
    await referralPaid(ctx, b, referral);
    await audit(ctx, `booking.${status}`, `#${b.id}`);
    return { ok: true, points: status === 'completed' ? b.points + (referral?.pts || 0) : 0, referral: referral?.pts || 0 };
  });

  shared('POST', '/api/blocks', STAFF_AUTH, '/api/admin/blocks', async (ctx) => {
    const s = await ctxShop(ctx);
    const barberId = int(ctx.body.barberId, 'Barber', { min: 1 });
    if (ctx.user.role === 'barber' && barberId !== ctx.user.barberId) throw new HttpError(403, 'You can only block your own times.');
    const bs = forStaff(s, await activeBarber(barberId, s.id));
    const mins = int(ctx.body.mins ?? s.step, 'Length', { min: s.step, max: 720 });
    const date = ctx.body.date;
    const start = checkTime(bs, date, ctx.body.start, mins);
    const reason = str(ctx.body.reason, 'Reason', { max: 80, required: false });
    const id = await tx(db, async () => {
      const bid = Number((await q('INSERT INTO blocks (barber_id, date, start_min, mins, reason, created_by, shop_id) VALUES (?, ?, ?, ?, ?, ?, ?)').run(barberId, date, start, mins, reason, ctx.user.id, s.id)).lastInsertRowid);
      await claimSlots(s, barberId, date, start, mins, { block: bid });
      return bid;
    });
    slotsChanged(barberId, date);
    await audit(ctx, 'block.created', `#${id}`);
    return { id };
  });

  shared('DELETE', '/api/blocks/:id', STAFF_AUTH, '/api/admin/blocks/:id', async (ctx) => {
    const b = mine(ctx, await q('SELECT * FROM blocks WHERE id = ?').get(int(ctx.params.id, 'Block', { min: 1 })));
    if (ctx.user.role === 'barber'
 && b.barber_id !== ctx.user.barberId) throw new HttpError(403, 'You can only free your own times.');
    await tx(db, async () => { await q('DELETE FROM busy WHERE block_id = ?').run(b.id); await q('DELETE FROM blocks WHERE id = ?').run(b.id); });
    await freed(b.barber_id, b.date);
    await audit(ctx, 'block.removed', `#${b.id}`);
    return { ok: true };
  });

  // ======================= payments: what the customer actually paid =======================
  // A booking's payment status follows from what was paid and refunded against its price.
  function payStatus(price, paid, refunded) {
    if (!paid) return 'unpaid';
    if (refunded) return refunded >= paid ? 'refunded' : 'partially_refunded';
    return paid >= price ? 'paid' : 'partially_paid';
  }
  const PAYMENTS_SELECT = `SELECT p.id, p.kind, p.amount, p.method, p.note, p.created_at AS at, u.name AS by
    FROM payments p LEFT JOIN users u ON u.id = p.created_by WHERE p.booking_id = $1 OR p.sale_id = (SELECT id FROM sales WHERE booking_id = $1) ORDER BY p.id`;
  const staffBooking = async (id) => serialBooking(await q(BOOKING_STAFF_SELECT + ' WHERE b.id = ?').get(id));

  // Paying with a gift card takes the money off the card in the same step, so the card and the booking always agree.
  async function spendGiftCard(ctx, b, amount, code = ctx.body.giftCode) {
    const g = await q('SELECT * FROM gift_cards WHERE code = ? AND shop_id = ?').get(giftCode(code), b.shop_id);
    if (!g) throw notFound('No gift card with that code at this shop.');
    if (!g.active) throw conflict('This gift card was cancelled.');
    if (g.expires && g.expires < shopNow((await shopOf(b.shop_id)).tz).date) throw conflict(`This gift card expired on ${niceDay(g.expires)}.`);
    if (!(await q('UPDATE gift_cards SET balance = balance - ? WHERE id = ? AND balance >= ?').run(amount, g.id, amount)).changes) throw conflict(`Only ${rs(g.balance)} left on this card.`);
    await q("INSERT INTO gift_moves (card_id, kind, delta, booking_id, note, created_by, shop_id) VALUES (?, 'use', ?, ?, ?, ?, ?)").run(g.id, -amount, b.id ?? null, b.ref ? `Paid booking ${b.ref}` : 'Paid at checkout', ctx.user.id, g.shop_id);
  }

  shared('GET', '/api/bookings/:id/payments', STAFF_AUTH, '/api/admin/bookings/:id/payments', async (ctx) => {
    const b = await getBooking(ctx.params.id);
    canStaffTouch(ctx.user, b);
    return { booking: await staffBooking(b.id), payments: await q(PAYMENTS_SELECT).all(b.id) };
  });

  // Record money taken (cash included) or given back. Barbers may take payment for their own chair; refunds are for the owner.
  shared('POST', '/api/bookings/:id/payments', STAFF_AUTH, '/api/admin/bookings/:id/payments', async (ctx) => {
    rate(ctx, 'pay', 120, 60 * 60_000);
    const b = await getBooking(ctx.params.id);
    canStaffTouch(ctx.user, b);
    const kind = ctx.body.kind === 'refund' ? 'refund' : 'payment';
    if (kind === 'refund' && !['owner', 'manager', 'admin'].includes(ctx.user.role)) throw new HttpError(403, 'Only the owner or a manager can give refunds.');
    const requestId = ctx.body.requestId ? str(ctx.body.requestId, 'Request id', { max: 64 }) : null;
    if (requestId) {
      const dup = await q('SELECT booking_id FROM payments WHERE request_id = ?').get(requestId);
      if (dup && dup.booking_id !== b.id) throw conflict('That request was already used for another booking.');
      if (dup) return { duplicate: true, booking: await staffBooking(b.id), payments: await q(PAYMENTS_SELECT).all(b.id) };
    }
    const amount = int(ctx.body.amount, 'Amount', { min: 1, max: MAX_MONEY });
    const method = ctx.body.method;
    if (!PAY_METHODS.includes(method)) throw bad('Pick how the money was paid.');
    const note = str(ctx.body.note, 'Note', { max: 160, required: false });
    const cur = (await shopOf(b.shop_id)).currency;
    await tx(db, async () => {
      const x = await q('SELECT * FROM bookings WHERE id = ?').get(b.id);
      const net = x.paid_amount - x.refunded_amount;
      if (kind === 'payment') {
        if (x.status === 'cancelled') throw conflict('This booking was cancelled, so nothing is owed.');
        const due = x.price - net;
        if (amount > due) throw conflict(due > 0 ? `Only ${rs(due, cur)} is owed on this booking. Record tips at checkout.` : 'This booking is already paid in full.');
        if (method === 'gift_card') await spendGiftCard(ctx, x, amount);
      } else {
        if (method === 'gift_card') throw bad('Refunds go back as cash or the way they paid, not onto a gift card.');
        if (amount > net) throw conflict(net > 0 ? `Only ${rs(net, cur)} has been paid, so that is the most you can refund.` : 'Nothing has been paid on this booking yet.');
      }
      await q('INSERT INTO payments (shop_id, booking_id, kind, amount, method, note, request_id, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
        .run(x.shop_id, x.id, kind, amount, method, note, requestId, ctx.user.id);
      const paid = x.paid_amount + (kind === 'payment' ? amount : 0), refunded = x.refunded_amount + (kind === 'refund' ? amount : 0);
      const methods = (await q("SELECT DISTINCT method FROM payments WHERE booking_id = ? AND kind = 'payment'").all(x.id)).map((m) => m.method);
      await q(`UPDATE bookings SET paid_amount = ?, refunded_amount = ?, payment_status = ?, payment_method = ?,
          paid_at = CASE WHEN ? = 'payment' THEN now() ELSE paid_at END,
          refunded_at = CASE WHEN ? = 'refund' THEN now() ELSE refunded_at END,
          updated_at = now() WHERE id = ?`)
        .run(paid, refunded, payStatus(x.price, paid, refunded), methods.length > 1 ? 'mixed' : methods[0] ?? null, kind, kind, x.id);
    });
    await audit(ctx, `booking.${kind}`, `#${b.id} ${amount} ${method}`);
    return { booking: await staffBooking(b.id), payments: await q(PAYMENTS_SELECT).all(b.id) };
  });

  // ---------- money taken, by the shop's own calendar ----------
  const monthEnd = (month) => `${month}-${String(new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)), 0)).getUTCDate()).padStart(2, '0')}`;
  // Every payment and refund at a shop between two local days (inclusive). Times are stored in UTC and placed on the
  // shop's calendar here, so a payment at 00:05 Kathmandu time on the 1st counts on the 1st.
  async function ledger(s, from, to) {
    const [a, z] = utcRange(from, to, s.tz);
    return (await q(`SELECT p.kind, p.amount, p.method, p.note, p.created_at, b.id AS booking_id, COALESCE(b.ref, 'SALE-' || sa.id) AS ref, COALESCE(b.source, 'walk_in') AS source,
          b.channel, b.campaign, b.barber_id, br.name AS barber, COALESCE(b.service, 'Shop sale') AS service, b.service_id, COALESCE(b.customer_id, sa.customer_id) AS customer_id,
          u.name AS customer, b.promo_id, pu.name AS taken_by
        FROM payments p LEFT JOIN sales sa ON sa.id = p.sale_id LEFT JOIN bookings b ON b.id = COALESCE(p.booking_id, sa.booking_id)
        LEFT JOIN barbers br ON br.id = b.barber_id LEFT JOIN users u ON u.id = COALESCE(b.customer_id, sa.customer_id)
        LEFT JOIN users pu ON pu.id = p.created_by
        WHERE p.shop_id = ? AND p.created_at >= ? AND p.created_at < ? ORDER BY p.id`).all(s.id, a, z))
      .map((p) => { const t = shopNow(s.tz, new Date(p.created_at)); return { ...p, net: p.kind === 'payment' ? p.amount : -p.amount, day: t.date, min: t.min }; });
  }
  const sumNet = (rows) => rows.reduce((n, p) => n + p.net, 0);
  // Still to come in: open bookings from now on (up to a last day, if given), less anything already paid on them.
  const expectedIn = async (s, until = '9999-12-31') => {
    const now = shopNow(s.tz);
    return (await q(`SELECT COALESCE(SUM(GREATEST(price - (paid_amount - refunded_amount), 0)), 0) AS n FROM bookings
      WHERE shop_id = ? AND status = 'booked' AND (date > ? OR (date = ? AND start_min > ?)) AND date <= ?`).get(s.id, now.date, now.date, now.min, until)).n;
  };

  // ---------- dashboard: any period, side by side with the period before ----------
  const daysBetween = (a, b) => Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 86_400_000);
  const share = (a, b) => (b ? Math.round((a / b) * 1000) / 10 : null);
  // The period asked for, on the shop's own calendar, and the one just before it to compare against.
  function periodOf(ctx, s) {
    const today = shopNow(s.tz).date, range = ctx.query.get('range') || '30d';
    let from, to = today, prevFrom, prevTo;
    if (range === 'today') from = today;
    else if (range === '7d') from = addDays(today, -6);
    else if (range === '30d') from = addDays(today, -29);
    else if (range === 'month') {
      // This month so far, against the same days of last month.
      from = today.slice(0, 8) + '01';
      const last = addDays(from, -1);
      prevFrom = last.slice(0, 8) + '01';
      prevTo = [last, last.slice(0, 8) + today.slice(8)].sort()[0];
    } else if (range === 'custom') {
      from = ctx.query.get('from'); to = ctx.query.get('to');
      if (!isDate(from) || !isDate(to)) throw bad('Dates must look like 2026-01-31.');
      if (from > to) throw bad('The start date must be on or before the end date.');
      if (daysBetween(from, to) > 366) throw bad('Pick at most a year at a time.');
    } else throw bad('Pick today, 7 days, 30 days, this month or your own dates.');
    const days = daysBetween(from, to) + 1;
    if (!prevFrom) { prevTo = addDays(from, -1); prevFrom = addDays(from, -days); }
    return { range, from, to, days, prevFrom, prevTo };
  }
  // The headline numbers for one shop and period. Revenue counts by the day money was taken; visits, cancellations
  // and no-shows by the appointment day.
  async function metrics(s, from, to) {
    const money = await ledger(s, from, to);
    const revenue = sumNet(money);
    const gross = money.filter((p) => p.kind === 'payment').reduce((n, p) => n + p.amount, 0);
    const paidBookings = new Set(money.filter((p) => p.kind === 'payment').map((p) => p.booking_id)).size;
    const b = await q(`SELECT COUNT(*) AS total, COUNT(*) FILTER (WHERE status = 'completed') AS completed, COUNT(*) FILTER (WHERE status = 'cancelled') AS cancelled,
      COUNT(*) FILTER (WHERE status = 'noshow') AS noshows FROM bookings WHERE shop_id = ? AND date BETWEEN ? AND ?`).get(s.id, from, to);
    const c = await q(`SELECT COUNT(*) AS customers, COUNT(*) FILTER (WHERE EXISTS (SELECT 1 FROM bookings o WHERE o.shop_id = ? AND o.customer_id = c.customer_id
        AND o.status = 'completed' AND o.date < ?)) AS back
      FROM (SELECT DISTINCT customer_id FROM bookings WHERE shop_id = ? AND status = 'completed' AND date BETWEEN ? AND ?) c`).get(s.id, from, s.id, from, to);
    return {
      revenue, gross, refunds: gross - revenue, paidBookings, avg: paidBookings ? Math.round(revenue / paidBookings) : 0,
      bookings: b.total, completed: b.completed, cancelled: b.cancelled, noshows: b.noshows,
      customers: c.customers, returning: c.back, repeatRate: share(c.back, c.customers),
      cancelRate: share(b.cancelled, b.total), noshowRate: share(b.noshows, b.completed + b.noshows),
    };
  }

  shared('GET', '/api/owner/analytics', can('finance'), '/api/admin/analytics', async (ctx) => {
    const s = await ctxShop(ctx), p = periodOf(ctx, s), sid = s.id;
    const money = await ledger(s, p.from, p.to);
    const inPeriod = 'shop_id = ? AND date BETWEEN ? AND ?';
    const byKey = (rows, key) => rows.reduce((m, x) => m.set(x[key], (m.get(x[key]) || 0) + x.net), new Map());
    const breakdown = (rev, counts, name = (k) => k) => [...new Set([...rev.keys(), ...counts.keys()])]
      .map((k) => ({ key: k, name: name(k), revenue: rev.get(k) || 0, completed: counts.get(k) || 0 }))
      .sort((a, b) => b.revenue - a.revenue || b.completed - a.completed);
    const counts = async (col) => new Map((await q(`SELECT ${col} AS k, COUNT(*) AS n FROM bookings WHERE ${inPeriod} AND status = 'completed' GROUP BY ${col}`).all(sid, p.from, p.to)).map((x) => [x.k, x.n]));
    const barberNames = new Map((await q('SELECT id, name FROM barbers WHERE shop_id = ?').all(sid)).map((b) => [b.id, b.name]));
    const unrecorded = await q(`SELECT COUNT(*) AS n, COALESCE(SUM(price - (paid_amount - refunded_amount)), 0) AS due FROM bookings
      WHERE ${inPeriod} AND status = 'completed' AND payment_status IN ('unknown','unpaid','partially_paid') AND price > paid_amount - refunded_amount`).get(sid, p.from, p.to);
    const daily = byKey(money, 'day');
    return {
      shop: { id: s.id, name: s.name }, currency: s.currency, tz: s.tz, period: p,
      now: await metrics(s, p.from, p.to), before: await metrics(s, p.prevFrom, p.prevTo),
      expected: await expectedIn(s, p.to), expectedAll: await expectedIn(s), unrecorded: { visits: unrecorded.n, due: unrecorded.due },
      days: Array.from({ length: p.days }, (_, i) => { const d = addDays(p.from, i); return { date: d, revenue: daily.get(d) || 0 }; }),
      services: breakdown(byKey(money, 'service'), await counts('service')),
      barbers: breakdown(byKey(money, 'barber_id'), await counts('barber_id'), (k) => barberNames.get(k) || 'Removed barber'),
      methods: [...byKey(money, 'method')].map(([k, v]) => ({ key: k, revenue: v })).sort((a, b) => b.revenue - a.revenue),
      sources: breakdown(byKey(money, 'source'), await counts('source')),
      // When people come in: every booking that was not cancelled, by appointment day and hour.
      weekdays: await q(`SELECT EXTRACT(DOW FROM date)::int AS dow, COUNT(*) AS n FROM bookings WHERE ${inPeriod} AND status != 'cancelled' GROUP BY 1`).all(sid, p.from, p.to),
      hours: await q(`SELECT start_min / 60 AS hour, COUNT(*) AS n FROM bookings WHERE ${inPeriod} AND status != 'cancelled' GROUP BY 1 ORDER BY 1`).all(sid, p.from, p.to),
    };
  });

  // All shops side by side, each on its own calendar. Admin only.
  r.add('GET', '/api/admin/analytics/shops', ADMIN, async (ctx) => {
    const rows = [];
    for (const { id } of await q('SELECT id FROM shops ORDER BY id').all()) rows.push(await (async () => {
      const s = await shopOf(id), p = periodOf(ctx, s), m = await metrics(s, p.from, p.to);
      return { id, name: s.name, slug: s.slug, active: s.active, currency: s.currency, from: p.from, to: p.to, ...m, before: (await metrics(s, p.prevFrom, p.prevTo)).revenue, expected: await expectedIn(s, p.to) };
    })());
    return { shops: rows };
  });

  // Spreadsheet download of the same period: every payment and refund, or every booking. No phone numbers or emails.
  const csvCell = (v) => {
    if (v == null) return '';
    let t = String(v);
    if (typeof v === 'string' && /^[=+\-@\t\r]/.test(t)) t = "'" + t; // stop spreadsheet apps running it as a formula
    return /[",\r\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
  };
  const toCsv = (head, rows) => '\ufeff' + [head, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
  shared('GET', '/api/owner/analytics/export', can('finance'), '/api/admin/analytics/export', async (ctx) => {
    const s = await ctxShop(ctx), p = periodOf(ctx, s), type = ctx.query.get('type') === 'bookings' ? 'bookings' : 'payments';
    const local = (iso) => { if (!iso) return ''; const t = shopNow(s.tz, new Date(iso)); return `${t.date} ${hm(t.min)}`; };
    let csv;
    if (type === 'payments') {
      csv = toCsv(['Date', 'Time', 'Type', `Amount (${s.currency})`, 'Method', 'Booking', 'Service', 'Barber', 'Source', 'Taken by', 'Note'],
        (await ledger(s, p.from, p.to)).map((x) => [x.day, hm(x.min), x.kind, x.net / 100, x.method, x.ref, x.service, x.barber, x.source, x.taken_by, x.note]));
    } else {
      csv = toCsv(['Booking', 'Date', 'Time', 'Service', 'Barber', 'Status', 'Source', 'Menu price', 'Discount', 'Price', 'Paid', 'Refunded', 'Payment status', 'Payment method', 'Booked at', 'Completed at'],
        (await q(`SELECT b.*, br.name AS barber FROM bookings b JOIN barbers br ON br.id = b.barber_id WHERE b.shop_id = ? AND b.date BETWEEN ? AND ? ORDER BY b.date, b.start_min`).all(s.id, p.from, p.to))
          .map((b) => [b.ref, b.date, hm(b.start_min), b.service, b.barber, b.status, b.source, b.list_price == null ? '' : b.list_price / 100, b.discount / 100, b.price / 100, b.paid_amount / 100, b.refunded_amount / 100, b.payment_status, b.payment_method, local(b.created_at), local(b.completed_at)]));
    }
    await audit(ctx, 'analytics.export', `${type} ${s.slug} ${p.from}..${p.to}`);
    ctx.res.writeHead(200, {
      'Content-Type': 'text/csv; charset=utf-8', 'Cache-Control': 'no-store',
      'Content-Disposition': `attachment; filename="${s.slug}-${type}-${p.from}-to-${p.to}.csv"`,
    });
    ctx.res.end(csv);
  });

  // ---------- booking funnel ----------
  // Visits are counted once per step (a visit is one browser tab session). Bookings and completions come from the
  // bookings themselves: online bookings made in the period, and how many of those have been completed so far.
  async function funnel(s, from, to) {
    const [a, z] = utcRange(from, to, s.tz);
    const visits = async (name) => (await q('SELECT COUNT(DISTINCT visit) AS n FROM events WHERE shop_id = ? AND name = ? AND created_at >= ? AND created_at < ?').get(s.id, name, a, z)).n;
    const b = await q(`SELECT COUNT(*) AS booked, COUNT(*) FILTER (WHERE status = 'completed') AS completed FROM bookings
      WHERE shop_id = ? AND source = 'online' AND created_at >= ? AND created_at < ?`).get(s.id, a, z);
    return { viewed: await visits('shop_viewed'), service: await visits('service_selected'), time: await visits('time_selected'), booked: b.booked, completed: b.completed };
  }
  shared('GET', '/api/owner/funnel', can('finance'), '/api/admin/funnel', async (ctx) => {
    const s = await ctxShop(ctx), p = periodOf(ctx, s), [a, z] = utcRange(p.from, p.to, s.tz);
    // Per channel and per campaign: visits in, bookings made, completed, and money taken in the period for those bookings.
    const rows = new Map();
    const row = (channel, campaign) => {
      const k = `${channel}|${campaign ?? ''}`;
      if (!rows.has(k)) rows.set(k, { channel, campaign: campaign ?? null, visits: 0, booked: 0, completed: 0, revenue: 0 });
      return rows.get(k);
    };
    for (const x of await q(`SELECT channel, campaign, COUNT(DISTINCT visit) AS n FROM events WHERE shop_id = ? AND name = 'shop_viewed' AND created_at >= ? AND created_at < ? GROUP BY 1, 2`).all(s.id, a, z))
      (await row(x.channel, x.campaign)).visits = x.n;
    for (const x of await q(`SELECT COALESCE(channel, 'unknown') AS channel, campaign, COUNT(*) AS n, COUNT(*) FILTER (WHERE status = 'completed') AS done FROM bookings
        WHERE shop_id = ? AND source = 'online' AND created_at >= ? AND created_at < ? GROUP BY 1, 2`).all(s.id, a, z)) { const r0 = await row(x.channel, x.campaign); r0.booked = x.n; r0.completed = x.done; }
    for (const p0 of await ledger(s, p.from, p.to)) if (p0.source === 'online') (await row(p0.channel || 'unknown', p0.campaign)).revenue += p0.net;
    const labels = new Map((await q('SELECT code, label FROM qr_links WHERE shop_id = ?').all(s.id)).map((x) => [x.code, x.label]));
    const all = [...rows.values()].map((x) => ({ ...x, label: x.channel === 'qr' ? labels.get(x.campaign) || x.campaign : x.campaign }));
    const byChannel = new Map();
    for (const x of all) {
      const c = byChannel.get(x.channel) || { channel: x.channel, visits: 0, booked: 0, completed: 0, revenue: 0 };
      for (const k of ['visits', 'booked', 'completed', 'revenue']) c[k] += x[k];
      byChannel.set(x.channel, c);
    }
    return {
      period: p, currency: s.currency, now: await funnel(s, p.from, p.to), before: await funnel(s, p.prevFrom, p.prevTo),
      channels: [...byChannel.values()].sort((x, y) => y.visits - x.visits || y.booked - x.booked),
      campaigns: all.filter((x) => x.campaign).sort((x, y) => y.visits - x.visits || y.booked - x.booked),
    };
  });

  // Named QR codes for posters, cards and flyers. The page draws the code; scans show up as their own row in the funnel.
  const publicBase = (s) => s.website || (app.config.origin ? `https://${app.config.origin}` : null);
  const qrRow = (x, s) => ({ id: x.id, label: x.label, code: x.code, active: !!x.active, createdAt: x.created_at, path: `/?shop=${encodeURIComponent(s.slug)}&qr=${encodeURIComponent(x.code)}` });
  shared('GET', '/api/owner/qr', can('marketing'), '/api/admin/qr', async (ctx) => {
    const s = await ctxShop(ctx);
    return { base: publicBase(s), links: (await q('SELECT * FROM qr_links WHERE shop_id = ? ORDER BY active DESC, id DESC').all(s.id)).map((x) => qrRow(x, s)) };
  });
  shared('POST', '/api/owner/qr', can('marketing'), '/api/admin/qr', async (ctx) => {
    const s = await ctxShop(ctx);
    const label = str(ctx.body.label, 'Name', { max: 60 });
    if ((await q('SELECT COUNT(*) AS n FROM qr_links WHERE shop_id = ?').get(s.id)).n >= 100) throw conflict('You already have 100 QR codes. Turn some off or reuse one.');
    const base = tag(ctx.body.code) || tag(slugify(label)) || 'qr';
    let code = base.slice(0, 30);
    for (let i = 2; await q('SELECT 1 FROM qr_links WHERE shop_id = ? AND code = ?').get(s.id, code); i++) code = `${base.slice(0, 26)}-${i}`;
    const id = Number((await q('INSERT INTO qr_links (shop_id, label, code) VALUES (?, ?, ?)').run(s.id, label, code)).lastInsertRowid);
    await audit(ctx, 'qr.created', `${s.slug} ${code}`);
    return { link: qrRow(await q('SELECT * FROM qr_links WHERE id = ?').get(id), s), base: publicBase(s) };
  });
  shared('PATCH', '/api/owner/qr/:id', can('marketing'), '/api/admin/qr/:id', async (ctx) => {
    const s = await ctxShop(ctx);
    const x = await q('SELECT * FROM qr_links WHERE id = ? AND shop_id = ?').get(int(ctx.params.id, 'QR code', { min: 1 }), s.id);
    if (!x) throw notFound('QR code not found.');
    const label = ctx.body.label !== undefined ? str(ctx.body.label, 'Name', { max: 60 }) : x.label;
    const active = ctx.body.active !== undefined ? (bool(ctx.body.active) ? 1 : 0) : x.active;
    await q('UPDATE qr_links SET label = ?, active = ? WHERE id = ?').run(label, active, x.id);
    return { link: qrRow(await q('SELECT * FROM qr_links WHERE id = ?').get(x.id), s) };
  });

  // ======================= owner =======================
  shared('GET', '/api/owner/overview', can('bookings'), '/api/admin/today', async (ctx) => {
    const s = await ctxShop(ctx), now = shopNow(s.tz), month = now.date.slice(0, 7);
    const one = async (sql, ...a) => (await q(sql).get(...a)).n;
    return {
      today: await one("SELECT COUNT(*) AS n FROM bookings WHERE shop_id = ? AND status = 'booked' AND date = ? AND start_min > ?", s.id, now.date, now.min),
      upcoming: await one("SELECT COUNT(*) AS n FROM bookings WHERE shop_id = ? AND status = 'booked' AND (date > ? OR (date = ? AND start_min > ?))", s.id, now.date, now.date, now.min),
      customers: await one(`SELECT COUNT(*) AS n FROM users u WHERE u.role = 'customer' AND u.active = 1 AND ${KNOWS}`, s.id),
      points: await one('SELECT COALESCE(SUM(delta), 0) AS n FROM points WHERE shop_id = ?', s.id),
      revenue: sumNet(await ledger(s, month + '-01', monthEnd(month))),
      expected: await expectedIn(s),
      awaiting: await one("SELECT COUNT(*) AS n FROM bookings WHERE shop_id = ? AND status = 'booked' AND (date < ? OR (date = ? AND start_min + mins <= ?))", s.id, now.date, now.date, now.min),
      requests: await one("SELECT COUNT(*) AS n FROM redemptions WHERE shop_id = ? AND status = 'asked'", s.id),
    };
  });

  shared('GET', '/api/owner/catalog', { auth: 'app', roles: DESK }, '/api/admin/catalog', async (ctx) => {
    const s = await ctxShop(ctx);
    return {
      shop: s,
      barbers: await q(`SELECT b.*, COALESCE(u.username, u.email) AS login FROM barbers b LEFT JOIN users u ON u.id = b.user_id WHERE b.shop_id = ? AND b.removed = 0 ORDER BY b.active DESC, b.sort, b.id`).all(s.id),
      services: await q(`SELECT sv.*, COALESCE((SELECT array_agg(ss.barber_id) FROM service_staff ss WHERE ss.service_id = sv.id), '{}') AS staff_ids
        FROM services sv WHERE sv.shop_id = ? ORDER BY sv.active DESC, sv.sort, sv.id`).all(s.id),
      rewards: await q('SELECT * FROM rewards WHERE shop_id = ? ORDER BY active DESC, cost').all(s.id),
      categories: await q('SELECT * FROM service_categories WHERE shop_id = ? ORDER BY sort, id').all(s.id),
      products: await q(`SELECT p.*, ${PHOTO_V} AS photo FROM products p WHERE p.shop_id = ? ORDER BY p.active DESC, p.name`).all(s.id),
    };
  });

  r.add('PUT', '/api/owner/shop', can('settings'), async (ctx) => await updateShop(ctx, ctx.user.shopId));

  async function makeLogin(ctx, role, name, rawEmail, rawPw, ph = '', shopId = 1) {
    const { email: e, username } = loginId(rawEmail), pw = password(rawPw);
    if (await q('SELECT 1 FROM users WHERE email = ? OR username = ?').get(e, username)) throw conflict(username ? 'That username is taken.' : 'That email already has an account.');
    const id = Number((await q('INSERT INTO users (role, name, email, username, phone, password_hash, must_change_password, shop_id) VALUES (?, ?, ?, ?, ?, ?, 1, ?)')
      .run(role, name, e, username, ph, await hashPassword(pw), shopId)).lastInsertRowid);
    await audit(ctx, 'user.created', `${role} ${username ?? e} shop ${shopId}`);
    return id;
  }

  // ---------- barber profiles: shared by the owner's Shop tab and the admin panel ----------
  const upcomingFor = async (b) => {
    const now = shopNow((await shopOf(b.shop_id)).tz);
    return await q("SELECT * FROM bookings WHERE barber_id = ? AND status = 'booked' AND (date > ? OR (date = ? AND start_min > ?)) ORDER BY date, start_min").all(b.id, now.date, now.date, now.min);
  };
  const barberRow = async (ctx, id) => mine(ctx, await q('SELECT * FROM barbers WHERE id = ?').get(int(id, 'Barber', { min: 1 })), 'Barber not found.');

  // The plan's staff limit, counting everyone on the team (on leave included). Shops with no plan have no limit.
  async function roomForStaff(shopId) {
    const plan = await planOf(db, shopId);
    if (plan && (await q('SELECT COUNT(*) AS n FROM barbers WHERE shop_id = ? AND removed = 0').get(shopId)).n >= plan.max_staff) {
      throw conflict(`The ${plan.name} plan allows ${plan.max_staff} staff. Remove someone or move to a bigger plan.`);
    }
  }

  async function createBarber(ctx) {
    const s = await ctxShop(ctx);
    await roomForStaff(s.id);
    const name = str(ctx.body.name, 'Name', { max: 40 }), bio = str(ctx.body.bio, 'Bio', { max: 160, required: false });
    const active = ctx.body.active !== undefined ? (bool(ctx.body.active) ? 1 : 0) : 1;
    const uid = ctx.body.email ? await makeLogin(ctx, 'barber', name, ctx.body.email, ctx.body.password, '', s.id) : null;
    const sort = (await q('SELECT COALESCE(MAX(sort), 0) + 1 AS n FROM barbers WHERE shop_id = ?').get(s.id)).n;
    const id = Number((await q('INSERT INTO barbers (user_id, name, bio, active, sort, shop_id) VALUES (?, ?, ?, ?, ?, ?)').run(uid, name, bio, active, sort, s.id)).lastInsertRowid);
    await audit(ctx, 'barber.created', `#${id} ${name}${uid ? ' with login' : ''} shop ${s.id}`);
    events.emit('shop', { shopId: s.id });
    return { id };
  }

  async function updateBarber(ctx) {
    const b = await barberRow(ctx, ctx.params.id);
    if (b.removed) throw conflict('This barber was removed. Restore them first.');
    const name = ctx.body.name !== undefined ? str(ctx.body.name, 'Name', { max: 40 }) : b.name;
    const bio = ctx.body.bio !== undefined ? str(ctx.body.bio, 'Bio', { max: 160, required: false }) : b.bio;
    const active = ctx.body.active !== undefined ? (bool(ctx.body.active) ? 1 : 0) : b.active;
    const sort = ctx.body.sort !== undefined && ctx.body.sort !== '' ? int(ctx.body.sort, 'Order', { min: 0, max: 999 }) : b.sort;
    let uid = b.user_id;
    if (ctx.body.email && !uid) uid = await makeLogin(ctx, 'barber', name, ctx.body.email, ctx.body.password, '', b.shop_id);
    await q('UPDATE barbers SET name = ?, bio = ?, active = ?, sort = ?, user_id = ? WHERE id = ?').run(name, bio, active, sort, uid, b.id);
    if (uid) await q('UPDATE users SET name = ? WHERE id = ?').run(name, uid);
    await audit(ctx, 'barber.updated', `#${b.id} ${name} active=${active}`);
    events.emit('shop', { shopId: b.shop_id });
    return { ok: true, upcoming: (await upcomingFor(b)).length };
  }

  // Removing keeps history: a barber with past bookings is archived, one with none is deleted outright.
  async function removeBarber(ctx) {
    const b = await barberRow(ctx, ctx.params.id);
    if (b.removed) return { ok: true };
    const upcoming = await upcomingFor(b);
    if (upcoming.length && !bool(ctx.body.cancelUpcoming)) throw conflict(`${b.name} has ${upcoming.length} upcoming booking(s). Cancel them first, or confirm that they should be cancelled.`);
    const disableLogin = ctx.body.disableLogin === undefined ? true : bool(ctx.body.disableLogin);
    const history = (await q('SELECT COUNT(*) AS n FROM bookings WHERE barber_id = ?').get(b.id)).n;
    let deleted = false;
    await tx(db, async () => {
      for (const x of upcoming) { await q("UPDATE bookings SET status = 'cancelled', updated_at = now(), cancelled_at = now() WHERE id = ?").run(x.id); await q('DELETE FROM busy WHERE booking_id = ?').run(x.id); }
      await q('DELETE FROM busy WHERE barber_id = ?').run(b.id);
      await q('DELETE FROM blocks WHERE barber_id = ?').run(b.id);
      if (b.user_id && disableLogin) { await q('UPDATE users SET active = 0 WHERE id = ?').run(b.user_id); await q('DELETE FROM sessions WHERE user_id = ?').run(b.user_id); }
      if (!history) { await q('DELETE FROM barbers WHERE id = ?').run(b.id); deleted = true; }
      else await q('UPDATE barbers SET removed = 1, active = 0, user_id = CASE WHEN ? THEN NULL ELSE user_id END WHERE id = ?').run(disableLogin ? 1 : 0, b.id);
    });
    for (const x of upcoming) { slotsChanged(b.id, x.date); await fire(() => notifier.bookingEvent('cancelled', x, { by: ctx.user.id })); }
    await audit(ctx, 'barber.removed', `#${b.id} ${b.name} cancelled=${upcoming.length}${deleted ? ' deleted' : ' archived'}${b.user_id && disableLogin ? ' login disabled' : ''}`);
    events.emit('shop', { shopId: b.shop_id });
    return { ok: true, cancelled: upcoming.length, deleted };
  }

  async function restoreBarber(ctx) {
    const b = await barberRow(ctx, ctx.params.id);
    if (b.removed) await roomForStaff(b.shop_id);
    await q('UPDATE barbers SET removed = 0, active = 0 WHERE id = ?').run(b.id);
    await audit(ctx, 'barber.restored', `#${b.id} ${b.name}`);
    events.emit('shop', { shopId: b.shop_id });
    return { ok: true };
  }

  r.add('POST', '/api/owner/barbers', can('team'), createBarber);
  r.add('PATCH', '/api/owner/barbers/:id', can('team'), updateBarber);

  const svcFields = (body, cur = {}) => ({
    name: body.name !== undefined ? str(body.name, 'Service name', { max: 60 }) : cur.name,
    blurb: body.blurb !== undefined ? str(body.blurb, 'Description', { max: 160, required: false }) : cur.blurb ?? '',
    mins: body.mins !== undefined ? int(body.mins, 'Minutes', { min: 5, max: 480 }) : cur.mins,
    price: body.price !== undefined ? int(body.price, 'Price', { min: 0, max: MAX_MONEY }) : cur.price,
    points: body.points !== undefined ? int(body.points, 'Points', { min: 0, max: 10_000 }) : cur.points,
    active: body.active !== undefined ? (bool(body.active) ? 1 : 0) : cur.active ?? 1,
    categoryId: body.categoryId !== undefined ? (body.categoryId ? int(body.categoryId, 'Category', { min: 1 }) : null) : cur.category_id ?? null,
    nameNe: body.nameNe !== undefined ? str(body.nameNe, 'Nepali name', { max: 60, required: false }) : cur.name_ne ?? '',
    priceMax: body.priceMax !== undefined ? (body.priceMax === null || body.priceMax === '' ? null : int(body.priceMax, 'Highest price', { min: 0, max: MAX_MONEY })) : cur.price_max ?? null,
    online: body.online !== undefined ? bool(body.online) : cur.online ?? true,
    // A preset's guessed price counts as set once the owner saves a price.
    priceSet: body.price !== undefined ? true : cur.price_set ?? true,
  });
  // The service's category and who may do it must belong to the same shop.
  async function svcLinks(shopId, f, body, serviceId) {
    if (f.priceMax != null && f.priceMax < f.price) throw bad('The highest price must be at least the price.');
    if (f.categoryId && !await q('SELECT 1 FROM service_categories WHERE id = ? AND shop_id = ?').get(f.categoryId, shopId)) throw notFound('Category not found.');
    if (body.staffIds === undefined) return;
    if (!Array.isArray(body.staffIds)) throw bad('Staff must be a list.');
    const ids = [...new Set(body.staffIds.map((x) => int(x, 'Staff', { min: 1 })))];
    for (const id of ids) if (!await q('SELECT 1 FROM barbers WHERE id = ? AND shop_id = ?').get(id, shopId)) throw notFound('Staff member not found.');
    await q('DELETE FROM service_staff WHERE service_id = ?').run(serviceId);
    for (const id of ids) await q('INSERT INTO service_staff (service_id, barber_id, shop_id) VALUES (?, ?, ?)').run(serviceId, id, shopId);
  }
  shared('POST', '/api/owner/services', can('menu'), '/api/admin/services', async (ctx) => {
    const s = await ctxShop(ctx);
    const f = svcFields(ctx.body);
    if ([f.mins, f.price, f.points].some((x) => x === undefined)) throw bad('Fill in minutes, price and points.');
    if (f.mins % 5) throw bad('Minutes must be in fives.');
    const sort = (await q('SELECT COALESCE(MAX(sort), 0) + 1 AS n FROM services WHERE shop_id = ?').get(s.id)).n;
    const id = await tx(db, async () => {
      const sid = Number((await q(`INSERT INTO services (name, blurb, mins, price, points, active, sort, shop_id, category_id, name_ne, price_max, online, price_set)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, true)`).run(f.name, f.blurb, f.mins, f.price, f.points, f.active, sort, s.id, f.categoryId, f.nameNe, f.priceMax, f.online)).lastInsertRowid);
      await svcLinks(s.id, f, ctx.body, sid);
      return sid;
    });
    await audit(ctx, 'service.created', `#${id} ${f.name} shop ${s.id}`);
    events.emit('shop', { shopId: s.id });
    return { id };
  });
  shared('PATCH', '/api/owner/services/:id', can('menu'), '/api/admin/services/:id', async (ctx) => {
    const cur = mine(ctx, await q('SELECT * FROM services WHERE id = ?').get(int(ctx.params.id, 'Service', { min: 1 })));
    const f = svcFields(ctx.body, cur);
    if (f.mins % 5) throw bad('Minutes must be in fives.');
    await tx(db, async () => {
      await q(`UPDATE services SET name = ?, blurb = ?, mins = ?, price = ?, points = ?, active = ?, category_id = ?, name_ne = ?, price_max = ?, online = ?, price_set = ?
        WHERE id = ?`).run(f.name, f.blurb, f.mins, f.price, f.points, f.active, f.categoryId, f.nameNe, f.priceMax, f.online, f.priceSet, cur.id);
      await svcLinks(cur.shop_id, f, ctx.body, cur.id);
    });
    await audit(ctx, 'service.updated', `#${cur.id} ${f.name}`);
    events.emit('shop', { shopId: cur.shop_id });
    return { ok: true };
  });

  shared('POST', '/api/owner/rewards', can('marketing'), '/api/admin/rewards', async (ctx) => {
    const s = await ctxShop(ctx);
    const name = str(ctx.body.name, 'Reward', { max: 60 }), cost = int(ctx.body.cost, 'Points needed', { min: 1, max: 100_000 });
    const id = Number((await q('INSERT INTO rewards (name, cost, shop_id) VALUES (?, ?, ?)').run(name, cost, s.id)).lastInsertRowid);
    await audit(ctx, 'reward.created', `#${id} ${name} shop ${s.id}`);
    return { id };
  });
  shared('PATCH', '/api/owner/rewards/:id', can('marketing'), '/api/admin/rewards/:id', async (ctx) => {
    const cur = mine(ctx, await q('SELECT * FROM rewards WHERE id = ?').get(int(ctx.params.id, 'Reward', { min: 1 })));
    const name = ctx.body.name !== undefined ? str(ctx.body.name, 'Reward', { max: 60 }) : cur.name;
    const cost = ctx.body.cost !== undefined ? int(ctx.body.cost, 'Points needed', { min: 1, max: 100_000 }) : cur.cost;
    const active = ctx.body.active !== undefined ? (bool(ctx.body.active) ? 1 : 0) : cur.active;
    await q('UPDATE rewards SET name = ?, cost = ?, active = ? WHERE id = ?').run(name, cost, active, cur.id);
    await audit(ctx, 'reward.updated', `#${cur.id} ${name}`);
    return { ok: true };
  });

  // ---------- customers: a shop sees the people who signed up through it, booked there or hold its points ----------
  const KNOWS = 'EXISTS (SELECT 1 FROM customers kc WHERE kc.user_id = u.id AND kc.shop_id = ?)';
  async function shopCustomer(ctx, s, id, cols = 'u.id, u.name') {
    const u = await q(`SELECT ${cols} FROM users u WHERE u.id = ? AND u.role = 'customer' AND ${KNOWS}`).get(int(id, 'Customer', { min: 1 }), s.id);
    if (!u) throw notFound('Customer not found.');
    return u;
  }

  // Each customer's record and visit history, with the groups they fall in. VIP: the top tenth by money spent.
  const SEGMENTS = ['new', 'regular', 'vip', 'lapsed', 'birthday'];
  async function customerStats(s, where, args) {
    const today = shopNow(s.tz).date;
    const rows = await q(`SELECT u.id, c.name, u.email, c.phone, c.birthday, c.gender, c.notes, c.tags, c.created_at, u.password_hash = 'disabled' AS walk_in,
        (SELECT COALESCE(SUM(delta), 0) FROM points p WHERE p.customer_id = u.id AND p.shop_id = c.shop_id) AS balance,
        (SELECT COUNT(*) FROM bookings b WHERE b.customer_id = u.id AND b.shop_id = c.shop_id AND b.status = 'completed') AS visits,
        (SELECT MAX(date) FROM bookings b WHERE b.customer_id = u.id AND b.shop_id = c.shop_id AND b.status = 'completed') AS last_visit,
        (SELECT MIN(date) FROM bookings b WHERE b.customer_id = u.id AND b.shop_id = c.shop_id AND b.status = 'completed') AS first_visit,
        (SELECT COALESCE(SUM(CASE p.kind WHEN 'payment' THEN p.amount ELSE -p.amount END), 0) FROM payments p
          LEFT JOIN bookings pb ON pb.id = p.booking_id LEFT JOIN sales ps ON ps.id = p.sale_id
          WHERE p.shop_id = c.shop_id AND COALESCE(pb.customer_id, ps.customer_id) = u.id) AS spent
      FROM customers c JOIN users u ON u.id = c.user_id
      WHERE c.shop_id = ? AND u.active = 1 ${where} ORDER BY c.name`).all(s.id, ...args);
    const spent = (await q(`SELECT COALESCE(SUM(CASE p.kind WHEN 'payment' THEN p.amount ELSE -p.amount END), 0) AS n FROM payments p
      LEFT JOIN bookings pb ON pb.id = p.booking_id LEFT JOIN sales ps ON ps.id = p.sale_id WHERE p.shop_id = ? GROUP BY COALESCE(pb.customer_id, ps.customer_id)
      HAVING SUM(CASE p.kind WHEN 'payment' THEN p.amount ELSE -p.amount END) > 0 ORDER BY n DESC`).all(s.id)).map((x) => Number(x.n));
    const vipFloor = spent.length ? spent[Math.max(0, Math.ceil(spent.length / 10) - 1)] : Infinity;
    const soon = [0, 1, 2, 3, 4, 5, 6, 7].map((i) => addDays(today, i).slice(5));
    return rows.map((c) => {
      const segments = [];
      if (c.first_visit ? c.first_visit >= addDays(today, -30) : String(c.created_at.toISOString?.() ?? c.created_at).slice(0, 10) >= addDays(today, -30)) segments.push('new');
      if (c.visits >= 3) segments.push('regular');
      if (c.spent > 0 && c.spent >= vipFloor) segments.push('vip');
      if (c.last_visit && c.last_visit < addDays(today, -60)) segments.push('lapsed');
      if (c.birthday && soon.includes(String(c.birthday).slice(5, 10))) segments.push('birthday');
      return { ...c, walkIn: c.walk_in, lastVisit: c.last_visit, segments };
    });
  }

  shared('GET', '/api/owner/customers', can('customers'), '/api/admin/customers', async (ctx) => {
    const s = await ctxShop(ctx);
    const term = str(ctx.query.get('q') || '', 'Search', { max: 60, required: false });
    const seg = ctx.query.get('seg') || '';
    if (seg && !SEGMENTS.includes(seg)) throw bad('Unknown group.');
    const like = '%' + term.replace(/[\\%_]/g, (c) => '\\' + c) + '%';
    const all = await customerStats(s, `AND (c.name ILIKE ? ESCAPE '\\' OR u.email ILIKE ? ESCAPE '\\' OR c.phone ILIKE ? ESCAPE '\\')`, [like, like, like]);
    const counts = Object.fromEntries(SEGMENTS.map((k) => [k, all.filter((c) => c.segments.includes(k)).length]));
    return { customers: all.filter((c) => !seg || c.segments.includes(seg)).slice(0, 50), counts, total: all.length };
  });

  shared('GET', '/api/owner/customers/:id', can('customers'), '/api/admin/customers/:id', async (ctx) => {
    const s = await ctxShop(ctx);
    const u = await shopCustomer(ctx, s, ctx.params.id, 'u.id, u.name, u.email, u.phone, u.created_at');
    return {
      customer: { ...u, balance: await balance(u.id, s.id), ...(await customerStats(s, 'AND u.id = ?', [u.id]))[0] },
      bookings: (await q(BOOKING_SELECT + ' WHERE b.customer_id = ? AND b.shop_id = ? ORDER BY b.date DESC, b.start_min DESC LIMIT 50').all(u.id, s.id)).map(serialBooking),
      ledger: await q('SELECT delta, kind, label, created_at AS at FROM points WHERE customer_id = ? AND shop_id = ? ORDER BY id DESC LIMIT 50').all(u.id, s.id),
    };
  });

  shared('POST', '/api/owner/customers/:id/points', can('customers'), '/api/admin/customers/:id/points', async (ctx) => {
    const s = await ctxShop(ctx);
    const u = await shopCustomer(ctx, s, ctx.params.id);
    const delta = int(ctx.body.delta, 'Points', { min: -100_000, max: 100_000 });
    if (!delta) throw bad('Enter a number of points other than zero.');
    const label = str(ctx.body.reason, 'Reason', { max: 80, required: false }) || 'Adjusted by the shop';
    await tx(db, async () => {
      if (await balance(u.id, s.id) + delta < 0) throw conflict('That would take the balance below zero.');
      await q("INSERT INTO points (customer_id, delta, kind, label, created_by, shop_id) VALUES (?, ?, 'adjust', ?, ?, ?)").run(u.id, delta, label, ctx.user.id, s.id);
    });
    await audit(ctx, 'points.adjusted', `${u.id} ${delta} ${label} shop ${s.id}`);
    return { balance: await balance(u.id, s.id) };
  });

  shared('GET', '/api/owner/redemptions', can('checkout'), '/api/admin/redemptions', async (ctx) => {
    const s = await ctxShop(ctx);
    return {
      redemptions: await q(`SELECT r.id, r.code, r.reward, r.cost, r.status, r.created_at AS at, u.id AS "customerId", u.name, u.phone,
        (SELECT COALESCE(SUM(delta), 0) FROM points p WHERE p.customer_id = u.id AND p.shop_id = r.shop_id) AS balance
        FROM redemptions r JOIN users u ON u.id = r.customer_id WHERE r.shop_id = ? ORDER BY (r.status = 'asked') DESC, r.id DESC LIMIT 100`).all(s.id),
    };
  });

  shared('POST', '/api/owner/redemptions/:id/:decision', can('checkout'), '/api/admin/redemptions/:id/:decision', async (ctx) => {
    const decision = ctx.params.decision;
    if (!['grant', 'reject'].includes(decision)) throw notFound();
    const x = mine(ctx, await q('SELECT * FROM redemptions WHERE id = ?').get(int(ctx.params.id, 'Request', { min: 1 })), 'Request not found.');
    if (x.status !== 'asked') throw conflict('This request has already been handled.');
    await tx(db, async () => {
      if (decision === 'grant') {
        if (await balance(x.customer_id, x.shop_id) < x.cost) throw conflict('The customer no longer has enough points.');
        await q("INSERT INTO points (customer_id, delta, kind, label, redemption_id, created_by, shop_id) VALUES (?, ?, 'redeem', ?, ?, ?, ?)").run(x.customer_id, -x.cost, x.reward, x.id, ctx.user.id, x.shop_id);
      }
      await q("UPDATE redemptions SET status = ?, decided_by = ?, decided_at = now() WHERE id = ?")
        .run(decision === 'grant' ? 'granted' : 'rejected', ctx.user.id, x.id);
    });
    await audit(ctx, `reward.${decision}`, `${x.code}`);
    return { ok: true };
  });

  // ======================= growth: deals, gift cards, money report =======================
  async function promoFields(body, cur = {}, shopId = cur.shop_id) {
    const has = (k) => body[k] !== undefined;
    const optDate = (v, name) => { if (v === '' || v === null) return null; if (!isDate(v)) throw bad(`${name} must be a date.`); return v; };
    const optTime = (v, name) => { if (v === '' || v === null) return null; const m = toMin(v); if (Number.isNaN(m)) throw bad(`${name} must look like 10:00.`); return m; };
    let code = has('code') ? str(body.code, 'Code', { max: 20, required: false }).toUpperCase() : cur.code ?? '';
    if (code && !/^[A-Z0-9-]{3,20}$/.test(code)) throw bad('Codes use letters, numbers and dashes, 3 to 20 characters.');
    const kind = has('kind') ? body.kind : cur.kind;
    if (!['percent', 'amount'].includes(kind)) throw bad('Pick percent or amount off.');
    const value = has('value') ? int(body.value, 'Discount', { min: 1, max: kind === 'percent' ? 100 : MAX_MONEY }) : cur.value;
    if (value === undefined) throw bad('Enter the discount.');
    let days = cur.days ? JSON.parse(cur.days) : [];
    if (has('days')) {
      if (!Array.isArray(body.days)) throw bad('Days must be a list.');
      days = [...new Set(body.days.map((d) => int(d, 'Day', { min: 0, max: 6 })))].sort();
      if (days.length === 7) days = [];
    }
    let serviceId = has('serviceId') ? (body.serviceId ? int(body.serviceId, 'Service', { min: 1 }) : null) : cur.service_id ?? null;
    if (serviceId && !await q('SELECT 1 FROM services WHERE id = ? AND shop_id = ?').get(serviceId, shopId)) throw notFound('Service not found.');
    const f = {
      code: code || null, kind, value, serviceId, days: JSON.stringify(days),
      name: has('name') ? str(body.name, 'Name', { max: 60 }) : cur.name,
      from: has('from') ? optTime(body.from, 'From') : cur.from_min ?? null,
      to: has('to') ? optTime(body.to, 'Until') : cur.to_min ?? null,
      starts: has('starts') ? optDate(body.starts, 'Start date') : cur.starts ?? null,
      ends: has('ends') ? optDate(body.ends, 'End date') : cur.ends ?? null,
      maxUses: has('maxUses') ? (body.maxUses === '' ? 0 : int(body.maxUses, 'Max uses', { min: 0, max: 1_000_000 })) : cur.max_uses ?? 0,
      firstVisit: has('firstVisit') ? (bool(body.firstVisit) ? 1 : 0) : cur.first_visit ?? 0,
      active: has('active') ? (bool(body.active) ? 1 : 0) : cur.active ?? 1,
    };
    if (!f.name) throw bad('Give it a name customers will see, like “Quiet hours 20% off”.');
    if (f.from != null && f.to != null && f.to <= f.from) throw bad('“Until” must be after “From”.');
    if (f.starts && f.ends && f.ends < f.starts) throw bad('The end date must be after the start date.');
    if (f.code && await q('SELECT 1 FROM promos WHERE code = ? AND id != ?').get(f.code, cur.id ?? 0)) throw conflict('Another promo already uses that code.');
    return f;
  }
  const promoOut = async (p) => ({ ...publicDeal(p), code: p.code, maxUses: p.max_uses, active: !!p.active, createdAt: p.created_at,
    uses: await promoUses(p.id), given: (await q("SELECT COALESCE(SUM(discount), 0) AS n FROM bookings WHERE promo_id = ? AND status != 'cancelled'").get(p.id)).n });

  shared('GET', '/api/owner/promos', can('marketing'), '/api/admin/promos', async (ctx) => ({ promos: await Promise.all((await q('SELECT * FROM promos WHERE shop_id = ? ORDER BY active DESC, id DESC').all((await ctxShop(ctx)).id)).map(promoOut)) }));
  shared('POST', '/api/owner/promos', can('marketing'), '/api/admin/promos', async (ctx) => {
    const s = await ctxShop(ctx);
    const f = await promoFields(ctx.body, {}, s.id);
    const id = Number((await q(`INSERT INTO promos (code, name, kind, value, service_id, days, from_min, to_min, starts, ends, max_uses, first_visit, active, shop_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(f.code, f.name, f.kind, f.value, f.serviceId, f.days, f.from, f.to, f.starts, f.ends, f.maxUses, f.firstVisit, f.active, s.id)).lastInsertRowid);
    await audit(ctx, 'promo.created', `#${id} ${f.code || 'auto'} ${f.value}${f.kind === 'percent' ? '%' : ''} shop ${s.id}`);
    events.emit('shop', { shopId: s.id });
    return { id };
  });
  shared('PATCH', '/api/owner/promos/:id', can('marketing'), '/api/admin/promos/:id', async (ctx) => {
    const cur = mine(ctx, await q('SELECT * FROM promos WHERE id = ?').get(int(ctx.params.id, 'Promo', { min: 1 })));
    const f = await promoFields(ctx.body, cur);
    await q(`UPDATE promos SET code = ?, name = ?, kind = ?, value = ?, service_id = ?, days = ?, from_min = ?, to_min = ?, starts = ?, ends = ?, max_uses = ?, first_visit = ?, active = ? WHERE id = ?`)
      .run(f.code, f.name, f.kind, f.value, f.serviceId, f.days, f.from, f.to, f.starts, f.ends, f.maxUses, f.firstVisit, f.active, cur.id);
    await audit(ctx, 'promo.updated', `#${cur.id} active=${f.active}`);
    events.emit('shop', { shopId: cur.shop_id });
    return { ok: true };
  });

  // ---------- gift cards: sold at the counter, spent on visits ----------
  function giftCode(raw) {
    const c = String(raw || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 16);
    return c.length === 8 ? `${c.slice(0, 4)}-${c.slice(4)}` : c;
  }
  const giftOut = (g, today) => ({ id: g.id, code: g.code, amount: g.amount, balance: g.balance, buyer: g.buyer, recipient: g.recipient, note: g.note,
    expires: g.expires, active: !!g.active, expired: !!(g.expires && g.expires < today), createdAt: g.created_at });
  const giftRow = async (ctx, id) => mine(ctx, await q('SELECT * FROM gift_cards WHERE id = ?').get(int(id, 'Gift card', { min: 1 })), 'Gift card not found.');

  shared('GET', '/api/owner/giftcards', can('checkout'), '/api/admin/giftcards', async (ctx) => {
    const s = await ctxShop(ctx), today = shopNow(s.tz).date;
    const term = str(ctx.query.get('q') || '', 'Search', { max: 60, required: false });
    const like = '%' + term.replace(/[\\%_]/g, (c) => '\\' + c) + '%', code = giftCode(term);
    const cards = await q(`SELECT * FROM gift_cards WHERE shop_id = ? AND (? = '' OR code = ? OR buyer ILIKE ? ESCAPE '\\' OR recipient ILIKE ? ESCAPE '\\') ORDER BY id DESC LIMIT 100`).all(s.id, term, code, like, like);
    return {
      cards: cards.map((g) => giftOut(g, today)),
      totals: {
        sold: (await q('SELECT COALESCE(SUM(amount), 0) AS n FROM gift_cards WHERE shop_id = ?').get(s.id)).n,
        outstanding: (await q('SELECT COALESCE(SUM(balance), 0) AS n FROM gift_cards WHERE shop_id = ? AND active = 1 AND (expires IS NULL OR expires >= ?)').get(s.id, today)).n,
        count: (await q('SELECT COUNT(*) AS n FROM gift_cards WHERE shop_id = ?').get(s.id)).n,
      },
    };
  });
  shared('GET', '/api/owner/giftcards/:id', can('checkout'), '/api/admin/giftcards/:id', async (ctx) => {
    const g = await giftRow(ctx, ctx.params.id);
    return {
      card: giftOut(g, shopNow((await shopOf(g.shop_id)).tz).date),
      moves: await q(`SELECT m.kind, m.delta, m.note, m.created_at AS at, b.ref, u.name AS by FROM gift_moves m LEFT JOIN bookings b ON b.id = m.booking_id
        LEFT JOIN users u ON u.id = m.created_by WHERE m.card_id = ? ORDER BY m.id DESC`).all(g.id),
    };
  });
  shared('POST', '/api/owner/giftcards', can('checkout'), '/api/admin/giftcards', async (ctx) => {
    const s = await ctxShop(ctx), b = ctx.body, today = shopNow(s.tz).date;
    const amount = int(b.amount, 'Amount', { min: 1, max: MAX_MONEY });
    const buyer = str(b.buyer, 'Bought by', { max: 60, required: false }), recipient = str(b.recipient, 'For', { max: 60, required: false });
    const note = str(b.note, 'Note', { max: 160, required: false });
    const expires = b.expires ? (isDate(b.expires) && b.expires > today ? b.expires : (() => { throw bad('The expiry date must be in the future.'); })()) : null;
    const card = await tx(db, async () => {
      let code;
      do { code = `${shortCode(4)}-${shortCode(4)}`; } while (await q('SELECT 1 FROM gift_cards WHERE code = ?').get(code));
      const id = Number((await q('INSERT INTO gift_cards (code, amount, balance, buyer, recipient, note, expires, created_by, shop_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run(code, amount, amount, buyer, recipient, note, expires, ctx.user.id, s.id)).lastInsertRowid);
      await q("INSERT INTO gift_moves (card_id, kind, delta, note, created_by, shop_id) VALUES (?, 'issue', ?, ?, ?, ?)").run(id, amount, buyer ? `Sold to ${buyer}` : 'Sold', ctx.user.id, s.id);
      return await q('SELECT * FROM gift_cards WHERE id = ?').get(id);
    });
    await audit(ctx, 'giftcard.issued', `${card.code} ${amount}`);
    return { card: giftOut(card, today) };
  });
  shared('POST', '/api/owner/giftcards/:id/use', can('checkout'), '/api/admin/giftcards/:id/use', async (ctx) => {
    const g = await giftRow(ctx, ctx.params.id), today = shopNow((await shopOf(g.shop_id)).tz).date;
    if (!g.active) throw conflict('This gift card was cancelled.');
    if (g.expires && g.expires < today) throw conflict(`This gift card expired on ${niceDay(g.expires)}.`);
    const amount = int(ctx.body.amount, 'Amount', { min: 1, max: MAX_MONEY });
    const ref = str(ctx.body.ref, 'Booking ref', { max: 12, required: false }).toUpperCase();
    const booking = ref ? await q('SELECT id FROM bookings WHERE ref = ? AND shop_id = ?').get(ref, g.shop_id) : null;
    if (ref && !booking) throw notFound('No booking with that ref.');
    const note = str(ctx.body.note, 'Note', { max: 160, required: false });
    await tx(db, async () => {
      if (!(await q('UPDATE gift_cards SET balance = balance - ? WHERE id = ? AND balance >= ?').run(amount, g.id, amount)).changes) throw conflict(`Only ${rs(g.balance)} left on this card.`);
      await q("INSERT INTO gift_moves (card_id, kind, delta, booking_id, note, created_by, shop_id) VALUES (?, 'use', ?, ?, ?, ?, ?)").run(g.id, -amount, booking?.id ?? null, note, ctx.user.id, g.shop_id);
    });
    await audit(ctx, 'giftcard.used', `${g.code} ${amount}${ref ? ' ' + ref : ''}`);
    return { balance: (await q('SELECT balance FROM gift_cards WHERE id = ?').get(g.id)).balance };
  });
  shared('POST', '/api/owner/giftcards/:id/void', can('marketing'), '/api/admin/giftcards/:id/void', async (ctx) => {
    const g = await giftRow(ctx, ctx.params.id);
    if (!g.active) return { ok: true };
    const note = str(ctx.body.reason, 'Reason', { max: 160, required: false });
    await tx(db, async () => {
      await q('UPDATE gift_cards SET active = 0, balance = 0 WHERE id = ?').run(g.id);
      await q("INSERT INTO gift_moves (card_id, kind, delta, note, created_by, shop_id) VALUES (?, 'void', ?, ?, ?, ?)").run(g.id, -g.balance, note || 'Cancelled', ctx.user.id, g.shop_id);
    });
    await audit(ctx, 'giftcard.voided', `${g.code} ${g.balance}`);
    return { ok: true };
  });

  // ---------- money report for one month ----------
  // Revenue is money actually taken minus refunds, on the day it was taken (shop time). Visits and no-shows go by the
  // appointment day. Finished visits with no payment recorded are shown apart, never counted as revenue.
  shared('GET', '/api/owner/report', can('finance'), '/api/admin/report', async (ctx) => {
    const s = await ctxShop(ctx), now = shopNow(s.tz), sid = s.id;
    const month = ctx.query.get('month') || now.date.slice(0, 7);
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw bad('Month must look like 2026-01.');
    const from = month + '-01', to = monthEnd(month);
    const one = async (sql, ...a) => (await q(sql).get(...a)).n;
    const done = "shop_id = ? AND status = 'completed' AND date BETWEEN ? AND ?";
    const money = await ledger(s, from, to);
    const revenue = sumNet(money);
    const visits = await one(`SELECT COUNT(*) AS n FROM bookings WHERE ${done}`, sid, from, to);
    const paidBookings = new Set(money.filter((p) => p.kind === 'payment').map((p) => p.booking_id)).size;
    const customersSeen = await q(`SELECT DISTINCT customer_id AS id FROM bookings WHERE ${done}`).all(sid, from, to);
    let returning = 0;
    for (const c of customersSeen) if (await q("SELECT 1 FROM bookings WHERE customer_id = ? AND shop_id = ? AND status = 'completed' AND date < ?").get(c.id, sid, from)) returning++;
    const unrecorded = await q(`SELECT COUNT(*) AS n, COALESCE(SUM(price - (paid_amount - refunded_amount)), 0) AS due FROM bookings
      WHERE ${done} AND payment_status IN ('unknown','unpaid','partially_paid') AND price > paid_amount - refunded_amount`).get(sid, from, to);
    const group = (rows, key, label) => {
      const m = new Map();
      for (const p of rows) { const k = p[key]; const g = m.get(k) || { key: k, name: p[label], revenue: 0 }; g.revenue += p.net; m.set(k, g); }
      return m;
    };
    // Six months of money in, oldest first.
    const months = [];
    for (let i = 5, [y, mo] = month.split('-').map(Number); i >= 0; i--) {
      const key = new Date(Date.UTC(y, mo - 1 - i, 1)).toISOString().slice(0, 7);
      months.push({ month: key, revenue: key === month ? revenue : sumNet(await ledger(s, key + '-01', monthEnd(key))), visits: await one(`SELECT COUNT(*) AS n FROM bookings WHERE ${done}`, sid, key + '-01', monthEnd(key)) });
    }
    const daily = group(money, 'day', 'day');
    const lastDay = Number(to.slice(8));
    const byBarber = group(money, 'barber_id', 'barber'), byService = group(money, 'service', 'service'), byCustomer = group(money, 'customer_id', 'customer'), byPromo = group(money, 'promo_id', 'promo_id');
    const visitsBy = async (col) => new Map((await q(`SELECT ${col} AS k, COUNT(*) AS n, SUM(discount) AS d FROM bookings WHERE ${done} GROUP BY ${col}`).all(sid, from, to)).map((x) => [x.k, x]));
    const barberVisits = await visitsBy('barber_id'), serviceVisits = await visitsBy('service');
    const barberNames = new Map((await q('SELECT id, name FROM barbers WHERE shop_id = ?').all(sid)).map((b) => [b.id, b.name]));
    const merge = (money, visits, name) => [...new Set([...money.keys(), ...visits.keys()])]
      .map((k) => ({ name: money.get(k)?.name ?? name(k), visits: visits.get(k)?.n || 0, revenue: money.get(k)?.revenue || 0, discounts: visits.get(k)?.d || 0 }))
      .sort((a, b) => b.revenue - a.revenue || b.visits - a.visits);
    return {
      month, currency: s.currency, tz: s.tz,
      totals: {
        revenue, visits, avg: paidBookings ? Math.round(revenue / paidBookings) : 0,
        gross: money.filter((p) => p.kind === 'payment').reduce((n, p) => n + p.amount, 0),
        refunds: money.filter((p) => p.kind === 'refund').reduce((n, p) => n + p.amount, 0),
        unrecorded: unrecorded.due, unrecordedVisits: unrecorded.n,
        discounts: await one(`SELECT COALESCE(SUM(discount), 0) AS n FROM bookings WHERE ${done}`, sid, from, to),
        noshows: await one("SELECT COUNT(*) AS n FROM bookings WHERE shop_id = ? AND status = 'noshow' AND date BETWEEN ? AND ?", sid, from, to),
        noshowLost: await one("SELECT COALESCE(SUM(price), 0) AS n FROM bookings WHERE shop_id = ? AND status = 'noshow' AND date BETWEEN ? AND ?", sid, from, to),
        cancelled: await one("SELECT COUNT(*) AS n FROM bookings WHERE shop_id = ? AND status = 'cancelled' AND date BETWEEN ? AND ?", sid, from, to),
        customers: customersSeen.length, returning,
        newCustomers: await one("SELECT COUNT(*) AS n FROM users WHERE role = 'customer' AND shop_id = ? AND to_char(created_at, 'YYYY-MM') = ?", sid, month),
        referred: await one("SELECT COUNT(*) AS n FROM users WHERE role = 'customer' AND shop_id = ? AND referred_by IS NOT NULL AND to_char(created_at, 'YYYY-MM') = ?", sid, month),
        booked: await expectedIn(s),
        giftSold: await one("SELECT COALESCE(SUM(amount), 0) AS n FROM gift_cards WHERE shop_id = ? AND to_char(created_at, 'YYYY-MM') = ?", sid, month),
        giftUsed: await one("SELECT COALESCE(-SUM(m.delta), 0) AS n FROM gift_moves m JOIN gift_cards g ON g.id = m.card_id WHERE g.shop_id = ? AND m.kind = 'use' AND to_char(m.created_at, 'YYYY-MM') = ?", sid, month),
        giftOutstanding: await one('SELECT COALESCE(SUM(balance), 0) AS n FROM gift_cards WHERE shop_id = ? AND active = 1 AND (expires IS NULL OR expires >= ?)', sid, now.date),
        waitlist: await one('SELECT COUNT(*) AS n FROM waitlist WHERE shop_id = ? AND date BETWEEN ? AND ?', sid, from, to),
      },
      months,
      days: Array.from({ length: lastDay }, (_, i) => { const d = `${month}-${String(i + 1).padStart(2, '0')}`; return { date: d, revenue: daily.get(d)?.revenue || 0 }; }),
      methods: [...group(money, 'method', 'method').values()].map((g) => ({ method: g.key, revenue: g.revenue })).sort((a, b) => b.revenue - a.revenue),
      barbers: merge(byBarber, barberVisits, (k) => barberNames.get(k) || 'Removed barber'),
      services: merge(byService, serviceVisits, (k) => k).map(({ discounts, ...x }) => x),
      promos: (await q(`SELECT promo_id AS id, MAX(promo_label) AS name, COUNT(*) AS uses, SUM(discount) AS given FROM bookings
        WHERE shop_id = ? AND promo_id IS NOT NULL AND status != 'cancelled' AND date BETWEEN ? AND ? GROUP BY promo_id ORDER BY uses DESC`).all(sid, from, to))
        .map(({ id, ...x }) => ({ ...x, revenue: byPromo.get(id)?.revenue || 0 })),
      top: await Promise.all([...byCustomer.values()].sort((a, b) => b.revenue - a.revenue).slice(0, 5)
        .map(async (c) => ({ name: c.name, visits: (await q(`SELECT COUNT(*) AS n FROM bookings WHERE ${done} AND customer_id = ?`).get(sid, from, to, c.key)).n, spent: c.revenue }))),
    };
  });

  // ======================= admin panel =======================

  r.add('POST', '/api/admin/login', async (ctx) => await login(ctx, 'admin'));
  r.add('POST', '/api/admin/logout', ADMIN, async (ctx) => { await sessions.destroy(ctx.res, ctx, 'admin'); await audit(ctx, 'admin.logout'); });
  r.add('GET', '/api/admin/me', async (ctx) => {
    const s = await sessions.load(ctx.req, 'admin');
    // staffOrigin: where salon staff sign in, when the panel has its own domain.
    return s ? { user: s.user, csrf: s.csrf, staffOrigin: app.config.adminHost && app.config.origin ? `https://${app.config.origin}` : '' } : { user: null };
  });
  r.add('POST', '/api/admin/password', ADMIN, changePassword);

  // Accounts and security are for the whole app; bookings and money are for the shop picked in the panel.
  r.add('GET', '/api/admin/stats', ADMIN, async (ctx) => {
    const s = await ctxShop(ctx), now = shopNow(s.tz);
    const byRole = Object.fromEntries((await q('SELECT role, COUNT(*) AS n FROM users WHERE active = 1 GROUP BY role').all()).map((x) => [x.role, x.n]));
    const byStatus = Object.fromEntries((await q('SELECT status, COUNT(*) AS n FROM bookings WHERE shop_id = ? GROUP BY status').all(s.id)).map((x) => [x.status, x.n]));
    const from = addDays(now.date, -13);
    const daily = await q("SELECT date, COUNT(*) AS n FROM bookings WHERE shop_id = ? AND date BETWEEN ? AND ? AND status != 'cancelled' GROUP BY date").all(s.id, from, addDays(now.date, 7));
    const map = Object.fromEntries(daily.map((d) => [d.date, d.n]));
    const days = Array.from({ length: 21 }, (_, i) => { const d = addDays(from, i); return { date: d, n: map[d] || 0 }; });
    return {
      today: now, byRole, byStatus, days,
      sessions: (await q('SELECT COUNT(*) AS n FROM sessions WHERE expires_at > ?').get(Date.now())).n,
      locked: (await q('SELECT COUNT(*) AS n FROM users WHERE locked_until > ?').get(Date.now())).n,
      failed24h: (await q("SELECT COUNT(*) AS n FROM audit WHERE action LIKE '%login.failed' AND created_at > now() - interval '1 day'").get()).n,
      revenue: (await q("SELECT COALESCE(SUM(CASE kind WHEN 'payment' THEN amount ELSE -amount END), 0) AS n FROM payments WHERE shop_id = ?").get(s.id)).n,
      shop: s,
      shops: (await q('SELECT COUNT(*) AS n FROM shops WHERE active = 1').get()).n,
    };
  });

  r.add('GET', '/api/admin/users', ADMIN, async (ctx) => {
    const term = str(ctx.query.get('q') || '', 'Search', { max: 60, required: false });
    const role = ctx.query.get('role') || '';
    if (role && !ROLES.includes(role)) throw bad('Unknown role.');
    const like = '%' + term.replace(/[\\%_]/g, (c) => '\\' + c) + '%';
    const users = await q(`SELECT u.id, u.role, u.name, COALESCE(u.username, u.email) AS email, u.phone, u.active, u.locked_until > ? AS locked, u.must_change_password AS "mustChange",
        u.created_at, u.last_login_at, b.id AS "barberId", COALESCE(b.shop_id, u.shop_id) AS "shopId", sh.name AS shop,
        (SELECT COUNT(*) FROM sessions s WHERE s.user_id = u.id AND s.expires_at > ?) AS sessions
      FROM users u LEFT JOIN barbers b ON b.user_id = u.id LEFT JOIN shops sh ON sh.id = COALESCE(b.shop_id, u.shop_id)
      WHERE (? = '' OR u.role = ?) AND (u.name ILIKE ? ESCAPE '\\' OR u.email ILIKE ? ESCAPE '\\' OR u.phone ILIKE ? ESCAPE '\\')
      ORDER BY u.id DESC LIMIT 200`).all(Date.now(), Date.now(), role, role, like, like, like);
    return { users };
  });

  r.add('POST', '/api/admin/users', ADMIN, async (ctx) => {
    const role = ctx.body.role;
    if (!ROLES.includes(role)) throw bad('Pick a role.');
    const name = str(ctx.body.name, 'Name', { min: 2, max: 60 }), ph = phone(ctx.body.phone, false);
    // Owners and barbers work at one shop: the one named, or the one picked in the panel.
    const shopId = ctx.body.shopId ? (await shopOf(int(ctx.body.shopId, 'Shop', { min: 1 }))).id : (await ctxShop(ctx)).id;
    const id = await makeLogin(ctx, role, name, ctx.body.email, ctx.body.password, ph, shopId);
    if (role === 'barber') await linkBarber(id, name, ctx.body.barberId, shopId);
    return { id };
  });

  // Gives a barber login a chair at shopId: an existing barber profile there, or a new one.
  async function linkBarber(uid, name, barberId, shopId) {
    await q('UPDATE users SET shop_id = ? WHERE id = ?').run(shopId, uid);
    if (await q('SELECT 1 FROM barbers WHERE user_id = ? AND shop_id = ?').get(uid, shopId)) return;
    await q('UPDATE barbers SET user_id = NULL WHERE user_id = ?').run(uid);
    if (barberId) {
      const b = await q('SELECT * FROM barbers WHERE id = ? AND shop_id = ?').get(int(barberId, 'Barber', { min: 1 }), shopId);
      if (!b) throw notFound('Barber not found in that shop.');
      if (b.user_id) throw conflict('That barber already has a login.');
      if (b.removed) throw conflict('That barber was removed. Restore them first.');
      await q('UPDATE barbers SET user_id = ? WHERE id = ?').run(uid, b.id);
    } else {
      const sort = (await q('SELECT COALESCE(MAX(sort), 0) + 1 AS n FROM barbers WHERE shop_id = ?').get(shopId)).n;
      await q('INSERT INTO barbers (user_id, name, sort, shop_id) VALUES (?, ?, ?, ?)').run(uid, name, sort, shopId);
    }
    events.emit('shop', { shopId });
  }

  r.add('GET', '/api/admin/barbers', ADMIN, async (ctx) => {
    const s = await ctxShop(ctx), now = shopNow(s.tz);
    return {
      barbers: await q(`SELECT b.id, b.name, b.bio, b.active, b.removed, b.sort, b.user_id AS "userId", COALESCE(u.username, u.email) AS login, u.active AS "loginActive",
          (SELECT COUNT(*) FROM bookings x WHERE x.barber_id = b.id AND x.status = 'booked' AND (x.date > ? OR (x.date = ? AND x.start_min > ?))) AS upcoming,
          (SELECT COUNT(*) FROM bookings x WHERE x.barber_id = b.id AND x.status = 'completed') AS done
        FROM barbers b LEFT JOIN users u ON u.id = b.user_id WHERE b.shop_id = ? ORDER BY b.removed, b.sort, b.id`).all(now.date, now.date, now.min, s.id),
    };
  });
  r.add('POST', '/api/admin/barbers', ADMIN, createBarber);
  r.add('PATCH', '/api/admin/barbers/:id', ADMIN, updateBarber);
  r.add('POST', '/api/admin/barbers/:id/remove', ADMIN, removeBarber);
  r.add('POST', '/api/admin/barbers/:id/restore', ADMIN, restoreBarber);

  r.add('PATCH', '/api/admin/users/:id', ADMIN, async (ctx) => {
    const u = await q('SELECT * FROM users WHERE id = ?').get(int(ctx.params.id, 'User', { min: 1 }));
    if (!u) throw notFound();
    const self = u.id === ctx.user.id, b = ctx.body;
    const role = b.role !== undefined ? b.role : u.role;
    if (!ROLES.includes(role)) throw bad('Unknown role.');
    const active = b.active !== undefined ? (bool(b.active) ? 1 : 0) : u.active;
    if (self && (role !== 'admin' || !active)) throw conflict('You cannot remove your own admin access.');
    if (u.role === 'admin' && (role !== 'admin' || !active)) {
      const admins = (await q("SELECT COUNT(*) AS n FROM users WHERE role = 'admin' AND active = 1").get()).n;
      if (admins <= 1) throw conflict('Keep at least one active admin.');
    }
    const name = b.name !== undefined ? str(b.name, 'Name', { min: 2, max: 60 }) : u.name;
    const ph = b.phone !== undefined ? phone(b.phone, false) : u.phone;
    const { email: em, username } = b.email !== undefined ? loginId(b.email) : u;
    if (await q('SELECT 1 FROM users WHERE (email = ? OR username = ?) AND id != ?').get(em, username, u.id)) throw conflict(username ? 'That username is taken.' : 'That email already has an account.');
    // Staff work at one shop. A barber's current shop is their chair's shop.
    const curShop = (await q('SELECT shop_id FROM barbers WHERE user_id = ?').get(u.id))?.shop_id ?? u.shop_id;
    const shopId = b.shopId ? (await shopOf(int(b.shopId, 'Shop', { min: 1 }))).id : curShop;
    await tx(db, async () => {
      await q('UPDATE users SET role = ?, active = ?, name = ?, phone = ?, email = ?, username = ?, shop_id = ? WHERE id = ?').run(role, active, name, ph, em, username, shopId, u.id);
      if (b.unlock) await q('UPDATE users SET failed_logins = 0, locked_until = 0 WHERE id = ?').run(u.id);
      // A new role or shop means new permissions, so they sign in again.
      if (role !== u.role || !active || shopId !== curShop) await q('DELETE FROM sessions WHERE user_id = ?').run(u.id);
      if (u.role === 'barber' && role !== 'barber') await q('UPDATE barbers SET user_id = NULL WHERE user_id = ?').run(u.id);
      if (role === 'barber') { await linkBarber(u.id, name, b.barberId, shopId); await q('UPDATE barbers SET name = ? WHERE user_id = ?').run(name, u.id); }
    });
    await audit(ctx, 'user.updated', `#${u.id} role=${role} active=${active} shop=${shopId}${b.unlock ? ' unlocked' : ''}`);
    return { ok: true };
  });

  r.add('POST', '/api/admin/users/:id/password', ADMIN, async (ctx) => {
    const u = await q('SELECT * FROM users WHERE id = ?').get(int(ctx.params.id, 'User', { min: 1 }));
    if (!u || !u.active) throw notFound();
    const pw = password(ctx.body.password);
    await q('UPDATE users SET password_hash = ?, must_change_password = ?, failed_logins = 0, locked_until = 0 WHERE id = ?')
      .run(await hashPassword(pw), u.id === ctx.user.id ? 0 : 1, u.id);
    await q('DELETE FROM sessions WHERE user_id = ? AND token_hash != ?').run(u.id, ctx.session.hash);
    await audit(ctx, 'user.password.reset', `#${u.id}`);
    return { ok: true };
  });

  r.add('POST', '/api/admin/users/:id/signout', ADMIN, async (ctx) => {
    const id = int(ctx.params.id, 'User', { min: 1 });
    const n = (await q('DELETE FROM sessions WHERE user_id = ? AND token_hash != ?').run(id, ctx.session.hash)).changes;
    await audit(ctx, 'user.signed.out', `#${id} ${n}`);
    return { ended: Number(n) };
  });

  r.add('POST', '/api/admin/users/:id/delete', ADMIN, async (ctx) => {
    const u = await q('SELECT * FROM users WHERE id = ?').get(int(ctx.params.id, 'User', { min: 1 }));
    if (!u) throw notFound();
    if (u.id === ctx.user.id) throw conflict('You cannot delete your own account here.');
    if (u.role === 'admin' && (await q("SELECT COUNT(*) AS n FROM users WHERE role = 'admin' AND active = 1").get()).n <= 1) throw conflict('Keep at least one active admin.');
    await audit(ctx, 'user.deleted', `#${u.id} ${u.role}`);
    await anonymize(u.id);
    return { ok: true };
  });

  r.add('GET', '/api/admin/bookings', ADMIN, async (ctx) => {
    const s = await ctxShop(ctx), now = shopNow(s.tz);
    const from = ctx.query.get('from') || addDays(now.date, -7), to = ctx.query.get('to') || addDays(now.date, 14);
    if (!isDate(from) || !isDate(to)) throw bad('Dates must look like 2026-01-31.');
    return { bookings: (await q(BOOKING_STAFF_SELECT + ' WHERE b.shop_id = ? AND b.date BETWEEN ? AND ? ORDER BY b.date, b.start_min LIMIT 1000').all(s.id, from, to)).map(serialBooking) };
  });

  r.add('POST', '/api/admin/bookings/:id/cancel', ADMIN, async (ctx) => {
    const b = await getBooking(ctx.params.id);
    if (b.status !== 'booked') throw conflict('This booking is no longer active.');
    await cancelBooking(b);
    await fire(() => notifier.bookingEvent('cancelled', b, { by: ctx.user.id }));
    await audit(ctx, 'booking.cancelled', `#${b.id} by admin`);
    return { ok: true };
  });

  r.add('GET', '/api/admin/audit', ADMIN, async (ctx) => {
    const term = str(ctx.query.get('q') || '', 'Search', { max: 60, required: false });
    const like = '%' + term.replace(/[\\%_]/g, (c) => '\\' + c) + '%';
    return {
      audit: await q(`SELECT a.id, a.action, a.detail, a.ip, a.created_at AS at, COALESCE(u.username, u.email) AS email
        FROM audit a LEFT JOIN users u ON u.id = a.user_id
        WHERE a.action ILIKE ? ESCAPE '\\' OR a.detail ILIKE ? ESCAPE '\\' OR COALESCE(u.email, '') ILIKE ? ESCAPE '\\'
        ORDER BY a.id DESC LIMIT 300`).all(like, like, like),
    };
  });

  r.add('GET', '/api/admin/shop', ADMIN, async (ctx) => ({ shop: await ctxShop(ctx) }));
  r.add('PUT', '/api/admin/shop', ADMIN, async (ctx) => await updateShop(ctx, (await ctxShop(ctx)).id));

  // ---------- the website's wording and photos (src/home.js) ----------
  app.siteOf = async (shop, api) => ({
    text: (await q('SELECT site FROM shops WHERE id = ?').get(shop.id)).site,
    photos: Object.fromEntries((await q('SELECT slot, floor(extract(epoch FROM updated_at) * 1000) AS v FROM site_photos WHERE shop_id = ?').all(shop.id))
      .map((p) => [p.slot, `${api}/site/photos/${p.slot}?shop=${encodeURIComponent(shop.slug)}&v=${p.v}`])),
  });
  const slotOf = (ctx) => { if (!PHOTO_SLOTS.includes(ctx.params.slot)) throw notFound('No photo.'); return ctx.params.slot; };
  const sitePhoto = async (ctx) => sendPhoto(ctx, await q('SELECT jpeg FROM site_photos WHERE shop_id = ? AND slot = ?').get((await ctxShop(ctx)).id, slotOf(ctx)));
  r.add('GET', '/api/public/site/photos/:slot', sitePhoto);
  r.add('GET', '/api/admin/site/photos/:slot', ADMIN, sitePhoto); // the admin domain does not serve /api/public
  r.add('GET', '/api/admin/site', ADMIN, async (ctx) => {
    const shop = await ctxShop(ctx), { text, photos } = await app.siteOf(shop, '/api/admin');
    return { shop: shop.name, slots: PHOTO_SLOTS.map((slot) => ({ slot, src: photos[slot] || siteDefault(`${slot}.src`) || null, own: !!photos[slot] })),
      fields: SITE_FIELDS.map((path) => ({ path, value: text[path] || '', standard: siteDefault(path) })) };
  });
  // An empty field goes back to the standard wording.
  r.add('PUT', '/api/admin/site', ADMIN, async (ctx) => {
    const shop = await ctxShop(ctx), text = {};
    for (const path of SITE_FIELDS) {
      const v = str(ctx.body[path], path, { max: 300, required: false });
      if (v && path.startsWith('social.') && !/^https:\/\/[^\s/]+\.[^\s]+$/.test(v)) throw bad('Social links must be full addresses, like https://www.instagram.com/yourname.');
      if (v) text[path] = v;
    }
    await q('UPDATE shops SET site = ? WHERE id = ?').run(JSON.stringify(text), shop.id);
    await audit(ctx, 'site.updated', `#${shop.id}`);
    return { ok: true };
  });
  r.add('PUT', '/api/admin/site/photos/:slot', { ...ADMIN, maxBody: 700 * 1024 }, async (ctx) => {
    const shop = await ctxShop(ctx), slot = slotOf(ctx), { photo } = ctx.body;
    if (photo === '') await q('DELETE FROM site_photos WHERE shop_id = ? AND slot = ?').run(shop.id, slot);
    else await q(`INSERT INTO site_photos (shop_id, slot, jpeg) VALUES (?, ?, ?)
      ON CONFLICT (shop_id, slot) DO UPDATE SET jpeg = excluded.jpeg, updated_at = now()`).run(shop.id, slot, jpegOf(photo));
    await audit(ctx, 'site.photo', `#${shop.id} ${slot} ${photo === '' ? 'removed' : 'set'}`);
    return { ok: true };
  });

  // ---------- shops: only the admin adds, renames, opens and closes them ----------
  r.add('GET', '/api/admin/shops', ADMIN, async () => ({
    shops: (await q(`SELECT s.id, s.slug, s.name, s.active, s.address, s.website, s.created_at AS "createdAt",
        (SELECT COUNT(*) FROM barbers b WHERE b.shop_id = s.id AND b.removed = 0) AS barbers,
        (SELECT COUNT(*) FROM users u WHERE u.shop_id = s.id AND u.role = 'owner' AND u.active = 1) AS owners,
        (SELECT COUNT(*) FROM bookings b WHERE b.shop_id = s.id AND b.status = 'booked') AS open
      FROM shops s ORDER BY s.id`).all()).map((s) => ({ ...s, active: !!s.active })),
  }));

  async function shopSlug(raw, name, selfId = 0) {
    const slug = slugify(raw === undefined || raw === '' ? name : raw);
    if (!/^[a-z0-9][a-z0-9-]{1,39}$/.test(slug)) throw bad('The web address needs 2 to 40 letters, numbers or dashes.');
    if (/^\d+$/.test(slug)) throw bad('The web address needs at least one letter.');
    if (await q('SELECT 1 FROM shops WHERE slug = ? AND id != ?').get(slug, selfId)) throw conflict('Another shop already uses that web address.');
    return slug;
  }



  r.add('POST', '/api/admin/backup', ADMIN, async (ctx) => {
    rate(ctx, 'backup', 5, 60 * 60_000);
    let name;
    try { ({ name } = await dumpDb(app.config.databaseUrl, app.config.backupDir)); } catch (e) { throw conflict(e.message); }
    await audit(ctx, 'backup.created', name);
    return { file: name };
  });

  // ======================= business app: how the business runs, its team, menu, customers and checkout =======================
  const oneOf = (v, list, name) => { if (!list.includes(v)) throw bad(`Pick a valid ${name}.`); return v; };

  // Every person a business deals with has a customers row there: the business's own record of them. A phone number
  // another of its customers already has stays off the new record (it remains on the person's account).
  async function knowCustomer(shopId, userId) {
    await q(`INSERT INTO customers (shop_id, user_id, name, phone)
      SELECT ?, u.id, u.name, CASE WHEN u.phone <> '' AND NOT EXISTS (SELECT 1 FROM customers c WHERE c.shop_id = ? AND c.phone = u.phone) THEN u.phone ELSE '' END
      FROM users u WHERE u.id = ? ON CONFLICT DO NOTHING`).run(shopId, shopId, userId);
  }

  // Who may do a service: everyone, unless the menu names people.
  async function canDo(serviceId, barber) {
    const named = await q('SELECT barber_id FROM service_staff WHERE service_id = ?').all(serviceId);
    if (named.length && !named.some((x) => x.barber_id === barber.id)) throw conflict(`${barber.name} does not do this service.`);
  }

  // ---------- settings ----------
  r.add('GET', '/api/owner/business', can('settings'), async (ctx) => {
    const s = await ctxShop(ctx);
    return {
      shop: s, perms: (await q('SELECT perms FROM shops WHERE id = ?').get(s.id)).perms,
      logins: await q("SELECT id, role, name, COALESCE(username, email) AS email, active FROM users WHERE shop_id = ? AND role IN ('manager', 'receptionist') ORDER BY active DESC, name").all(s.id),
    };
  });

  r.add('PUT', '/api/owner/business', can('settings'), async (ctx) => {
    const s = await ctxShop(ctx), b = ctx.body;
    const v = (k, fn) => (b[k] !== undefined ? fn(b[k]) : s[k]);
    const next = {
      word: v('word', (x) => oneOf(x, WORDS, 'word for the people you serve')),
      teamMode: v('teamMode', (x) => oneOf(x, TEAM_MODES, 'team mode')),
      modules: v('modules', (x) => {
        if (!Array.isArray(x)) throw bad('Modules must be a list.');
        return [...new Set(x.map((m) => str(m, 'Module', { max: 30 })))].slice(0, 30);
      }),
      bufferMin: v('bufferMin', (x) => int(x, 'Gap after each appointment', { min: 0, max: 120 })),
      noticeMin: v('noticeMin', (x) => int(x, 'Booking notice', { min: 0, max: 10_080 })),
      maxPerDay: v('maxPerDay', (x) => int(x, 'Bookings per person per day', { min: 0, max: 20 })),
      reminderHours: v('reminderHours', (x) => int(x, 'Reminder', { min: 0, max: 72 })),
      leaderboard: v('leaderboard', (x) => bool(x)),
      vatBp: v('vatBp', (x) => int(x, 'VAT rate', { min: 0, max: 5000 })),
    };
    let perms = null;
    if (b.perms !== undefined) {
      if (!['owner', 'admin'].includes(ctx.user.role)) throw new HttpError(403, 'Only the owner can change what each role may do.');
      perms = Object.fromEntries(['manager', 'receptionist'].map((role) => [role, Object.fromEntries(PERM_KEYS.map((k) => [k, !!b.perms?.[role]?.[k]]))]));
    }
    await tx(db, async () => {
      if (next.teamMode === 'solo' && s.teamMode !== 'solo') {
        // One person does everything. Nothing is deleted: others are only taken off the calendar first, by the owner.
        const n = (await q('SELECT COUNT(*) AS n FROM barbers WHERE shop_id = ? AND active = 1 AND removed = 0').get(s.id)).n;
        if (n > 1) throw conflict(`Solo mode is for one person, and ${n} staff are taking bookings. Turn the others off first: their history stays.`);
        if (!n && ctx.user.role === 'owner') await q('INSERT INTO barbers (shop_id, name, user_id, active) VALUES (?, ?, ?, 1)').run(s.id, ctx.user.name, ctx.user.id);
      }
      await q(`UPDATE shops SET word = ?, team_mode = ?, modules = ?, buffer_min = ?, notice_min = ?, max_per_day = ?, reminder_hours = ?,
          leaderboard = ?, vat_bp = ?, perms = COALESCE(?::jsonb, perms) WHERE id = ?`)
        .run(next.word, next.teamMode, next.modules, next.bufferMin, next.noticeMin, next.maxPerDay, next.reminderHours, next.leaderboard, next.vatBp, perms && JSON.stringify(perms), s.id);
    });
    await audit(ctx, 'business.updated', `#${s.id} ${JSON.stringify({ ...next, perms: !!perms })}`);
    events.emit('shop', { shopId: s.id });
    return { shop: await shopOf(s.id) };
  });

  // ---------- desk logins: managers and receptionists ----------
  r.add('POST', '/api/owner/logins', OWNER, async (ctx) => {
    const s = await ctxShop(ctx);
    const role = oneOf(ctx.body.role, ['manager', 'receptionist'], 'role');
    const id = await makeLogin(ctx, role, str(ctx.body.name, 'Name', { min: 2, max: 60 }), ctx.body.email, ctx.body.password, '', s.id);
    return { id };
  });
  r.add('PATCH', '/api/owner/logins/:id', OWNER, async (ctx) => {
    const u = await q("SELECT * FROM users WHERE id = ? AND shop_id = ? AND role IN ('manager', 'receptionist')").get(int(ctx.params.id, 'Login', { min: 1 }), ctx.user.shopId);
    if (!u) throw notFound('Login not found.');
    const role = ctx.body.role !== undefined ? oneOf(ctx.body.role, ['manager', 'receptionist'], 'role') : u.role;
    const active = ctx.body.active !== undefined ? bool(ctx.body.active) : !!u.active;
    await q('UPDATE users SET role = ?, active = ? WHERE id = ?').run(role, active ? 1 : 0, u.id);
    // A changed or switched-off login signs out everywhere, so it cannot keep doing what it no longer may.
    if (role !== u.role || !active) await q('DELETE FROM sessions WHERE user_id = ?').run(u.id);
    await audit(ctx, 'login.updated', `#${u.id} ${role} ${active ? 'on' : 'off'}`);
    return { ok: true };
  });

  // ---------- each staff member's own days and hours ----------
  r.add('PUT', '/api/owner/barbers/:id/work', can('team'), async (ctx) => {
    const b = await barberRow(ctx, ctx.params.id), w = ctx.body.work;
    let work = null;
    if (w) {
      if (!Array.isArray(w.days) || !w.days.length) throw bad('Pick at least one working day.');
      const days = [...new Set(w.days.map((d) => int(d, 'Day', { min: 0, max: 6 })))].sort();
      const open = toMin(w.open), close = toMin(w.close);
      if (Number.isNaN(open) || Number.isNaN(close)) throw bad('Hours must look like 09:00.');
      if (open % 15 || close % 15) throw bad('Hours must be on the quarter hour.');
      if (close <= open) throw bad('The end must be after the start.');
      work = { days, open, close };
    }
    await q('UPDATE barbers SET work = ? WHERE id = ?').run(work && JSON.stringify(work), b.id);
    await audit(ctx, 'barber.work', `#${b.id} ${JSON.stringify(work)}`);
    events.emit('shop', { shopId: b.shop_id });
    return { ok: true };
  });

  // ---------- menu categories ----------
  r.add('POST', '/api/owner/categories', can('menu'), async (ctx) => {
    const s = await ctxShop(ctx);
    const sort = (await q('SELECT COALESCE(MAX(sort), 0) + 1 AS n FROM service_categories WHERE shop_id = ?').get(s.id)).n;
    const id = (await q('INSERT INTO service_categories (shop_id, name, name_ne, sort) VALUES (?, ?, ?, ?)')
      .run(s.id, str(ctx.body.name, 'Category', { max: 40 }), str(ctx.body.nameNe, 'Nepali name', { max: 40, required: false }), sort)).lastInsertRowid;
    events.emit('shop', { shopId: s.id });
    return { id };
  });
  r.add('PATCH', '/api/owner/categories/:id', can('menu'), async (ctx) => {
    const c = mine(ctx, await q('SELECT * FROM service_categories WHERE id = ?').get(int(ctx.params.id, 'Category', { min: 1 })), 'Category not found.');
    const b = ctx.body;
    await q('UPDATE service_categories SET name = ?, name_ne = ?, sort = ? WHERE id = ?').run(
      b.name !== undefined ? str(b.name, 'Category', { max: 40 }) : c.name,
      b.nameNe !== undefined ? str(b.nameNe, 'Nepali name', { max: 40, required: false }) : c.name_ne,
      b.sort !== undefined ? int(b.sort, 'Order', { min: 0, max: 1000 }) : c.sort, c.id);
    events.emit('shop', { shopId: c.shop_id });
    return { ok: true };
  });
  // Its services stay on the menu, uncategorised.
  r.add('DELETE', '/api/owner/categories/:id', can('menu'), async (ctx) => {
    const c = mine(ctx, await q('SELECT * FROM service_categories WHERE id = ?').get(int(ctx.params.id, 'Category', { min: 1 })), 'Category not found.');
    await q('DELETE FROM service_categories WHERE id = ?').run(c.id);
    events.emit('shop', { shopId: c.shop_id });
    return { ok: true };
  });

  // ---------- retail products and stock ----------
  r.add('POST', '/api/owner/products', can('menu'), async (ctx) => {
    const s = await ctxShop(ctx), b = ctx.body;
    const id = await tx(db, async () => {
      const pid = (await q('INSERT INTO products (shop_id, name, price, low_stock) VALUES (?, ?, ?, ?)').run(s.id, str(b.name, 'Product', { max: 60 }),
        int(b.price, 'Price', { min: 0, max: MAX_MONEY }), b.lowStock !== undefined ? int(b.lowStock, 'Low stock alert', { min: 0, max: 10_000 }) : 3)).lastInsertRowid;
      const stock = b.stock !== undefined ? int(b.stock, 'Stock', { min: 0, max: 100_000 }) : 0;
      if (stock) await moveStock(ctx, s.id, pid, stock, 'restock');
      return pid;
    });
    await audit(ctx, 'product.created', `#${id} shop ${s.id}`);
    return { id };
  });
  r.add('PATCH', '/api/owner/products/:id', can('menu'), async (ctx) => {
    const p = mine(ctx, await q('SELECT * FROM products WHERE id = ?').get(int(ctx.params.id, 'Product', { min: 1 })), 'Product not found.');
    const b = ctx.body;
    await q('UPDATE products SET name = ?, price = ?, low_stock = ?, active = ? WHERE id = ?').run(
      b.name !== undefined ? str(b.name, 'Product', { max: 60 }) : p.name,
      b.price !== undefined ? int(b.price, 'Price', { min: 0, max: MAX_MONEY }) : p.price,
      b.lowStock !== undefined ? int(b.lowStock, 'Low stock alert', { min: 0, max: 10_000 }) : p.low_stock,
      b.active !== undefined ? bool(b.active) : p.active, p.id);
    return { ok: true };
  });
  // Empty takes the photo off.
  shared('PUT', '/api/owner/products/:id/photo', { ...can('menu'), maxBody: 700 * 1024 }, '/api/admin/products/:id/photo', async (ctx) => {
    const p = mine(ctx, await q('SELECT * FROM products WHERE id = ?').get(int(ctx.params.id, 'Product', { min: 1 })), 'Product not found.');
    const { photo } = ctx.body;
    if (photo === '') await q('DELETE FROM product_photos WHERE product_id = ?').run(p.id);
    else {
      const jpeg = jpegOf(photo);
      await q(`INSERT INTO product_photos (product_id, shop_id, jpeg) VALUES (?, ?, ?)
        ON CONFLICT (product_id) DO UPDATE SET jpeg = excluded.jpeg, updated_at = now()`).run(p.id, p.shop_id, jpeg);
    }
    await audit(ctx, 'product.photo', `#${p.id} ${photo === '' ? 'removed' : 'set'}`);
    events.emit('shop', { shopId: p.shop_id });
    return { ok: true };
  });
  // Stock comes in (restock) or is counted again (adjust); sales take it out at checkout.
  r.add('POST', '/api/owner/products/:id/stock', can('menu'), async (ctx) => {
    const p = mine(ctx, await q('SELECT * FROM products WHERE id = ?').get(int(ctx.params.id, 'Product', { min: 1 })), 'Product not found.');
    const reason = oneOf(ctx.body.reason, ['restock', 'adjust'], 'reason');
    const delta = int(ctx.body.delta, 'Quantity', { min: -100_000, max: 100_000 });
    if (!delta) throw bad('Enter a quantity other than zero.');
    if (reason === 'restock' && delta < 0) throw bad('A delivery adds stock. Use a count correction to take it off.');
    const stock = await tx(db, () => moveStock(ctx, p.shop_id, p.id, delta, reason));
    await audit(ctx, 'product.stock', `#${p.id} ${delta} ${reason}`);
    return { stock };
  });
  async function moveStock(ctx, shopId, productId, delta, reason, saleId = null) {
    const row = await q('UPDATE products SET stock = stock + ? WHERE id = ? AND stock + ? >= 0 RETURNING name, stock').get(delta, productId, delta);
    if (!row) {
      const p = await q('SELECT name, stock FROM products WHERE id = ?').get(productId);
      throw conflict(`Only ${p.stock} ${p.name} in stock.`);
    }
    await q('INSERT INTO stock_moves (shop_id, product_id, delta, reason, sale_id, created_by) VALUES (?, ?, ?, ?, ?, ?)').run(shopId, productId, delta, reason, saleId, ctx.user.id);
    return row.stock;
  }

  // ---------- customers: the business's own record ----------
  // Somebody new at the desk: a walk-in or a caller. They get an account that cannot sign in, so their bookings and
  // points work like anyone's; if they sign up later with the same phone, the owner sees both under one phone.
  async function deskCustomer(ctx, s, body) {
    if (body.customerId) return (await shopCustomer(ctx, s, body.customerId)).id;
    const name = str(body.name, 'Name', { min: 2, max: 60 }), ph = phone(body.phone, false);
    if (ph) {
      const known = await q('SELECT user_id FROM customers WHERE shop_id = ? AND phone = ?').get(s.id, ph);
      if (known) return known.user_id;
    }
    const uid = Number((await q("INSERT INTO users (role, name, email, phone, password_hash, shop_id, email_notes, reminders) VALUES ('customer', ?, ?, ?, 'disabled', ?, 0, 0)")
      .run(name, `walkin-${newToken().slice(0, 20).toLowerCase()}@invalid`, ph, s.id)).lastInsertRowid);
    await q('INSERT INTO customers (shop_id, user_id, name, phone) VALUES (?, ?, ?, ?)').run(s.id, uid, name, ph);
    return uid;
  }
  r.add('POST', '/api/owner/customers', can('customers'), async (ctx) => {
    const s = await ctxShop(ctx);
    const id = await tx(db, () => deskCustomer(ctx, s, { name: ctx.body.name, phone: ctx.body.phone }));
    await audit(ctx, 'customer.created', `#${id} shop ${s.id}`);
    return { id };
  });
  r.add('PATCH', '/api/owner/customers/:id', can('customers'), async (ctx) => {
    const s = await ctxShop(ctx), u = await shopCustomer(ctx, s, ctx.params.id), b = ctx.body;
    const c = await q('SELECT * FROM customers WHERE shop_id = ? AND user_id = ?').get(s.id, u.id);
    const v = (k, col, fn) => (b[k] !== undefined ? fn(b[k]) : c[col]);
    const f = {
      name: v('name', 'name', (x) => str(x, 'Name', { min: 2, max: 60 })),
      phone: v('phone', 'phone', (x) => phone(x, false)),
      birthday: v('birthday', 'birthday', (x) => { if (!x) return null; if (!isDate(x) || x > shopNow(s.tz).date) throw bad('Birthday must be a past date.'); return x; }),
      gender: v('gender', 'gender', (x) => oneOf(x, ['', 'female', 'male', 'other'], 'gender')),
      notes: v('notes', 'notes', (x) => str(x, 'Notes', { max: 2000, required: false })),
      tags: v('tags', 'tags', (x) => [...new Set((Array.isArray(x) ? x : String(x).split(',')).map((t) => str(String(t), 'Tag', { max: 30, required: false }).trim()).filter(Boolean))].slice(0, 10)),
    };
    try {
      await q('UPDATE customers SET name = ?, phone = ?, birthday = ?, gender = ?, notes = ?, tags = ? WHERE id = ?').run(f.name, f.phone, f.birthday, f.gender, f.notes, f.tags, c.id);
    } catch (e) {
      if (e.code === '23505') throw conflict('Another customer here already has that phone number.');
      throw e;
    }
    await audit(ctx, 'customer.updated', `#${u.id} shop ${s.id}`);
    return { ok: true };
  });

  // ---------- bookings made at the desk: walk-ins, phone calls, repeating appointments ----------
  // Staff may book any open time on the calendar (not only what customers see online), from now on.
  function deskTime(s, date, start, mins) {
    const t = checkTime({ ...s, bookingDays: 400 }, date, start, mins, { allowPast: true });
    // A walk-in can start in the current time step.
    if (minutesUntil(s, date, t) < -s.step) throw conflict('That time has already passed.');
    return t;
  }
  r.add('POST', '/api/desk/bookings', STAFF_AUTH, async (ctx) => {
    rate(ctx, 'deskbook', 300, 60 * 60_000);
    const s0 = await ctxShop(ctx), b = ctx.body;
    const barber = await activeBarber(b.barberId, s0.id);
    if (ctx.user.role === 'barber' && barber.id !== ctx.user.barberId) throw new HttpError(403, 'You can only book into your own calendar.');
    const s = forStaff(s0, barber);
    const svc = await openService(b.serviceId, s.id);
    await canDo(svc.id, barber);
    const source = oneOf(b.source ?? 'walk_in', ['walk_in', 'phone', 'staff'], 'how they booked');
    const weeks = b.repeatWeeks !== undefined ? int(b.repeatWeeks, 'Repeat', { min: 0, max: 12 }) : 0;
    const start = int(b.start, 'Start time', { min: 0, max: 1439 });
    if (!isDate(b.date)) throw bad('Pick a valid day.');
    const dates = Array.from({ length: weeks + 1 }, (_, i) => addDays(b.date, 7 * i));
    for (const d of dates) deskTime(s, d, start, svc.mins);
    const note = str(b.note, 'Note', { max: 200, required: false });
    const series = weeks ? newToken().slice(0, 12) : null;
    const ids = await tx(db, async () => {
      const uid = await deskCustomer(ctx, s, b);
      const out = [];
      for (const d of dates) {
        const pr = await pricing(svc, d, start, uid, '');
        let ref;
        do { ref = shortCode(6); } while (await q('SELECT 1 FROM bookings WHERE ref = ?').get(ref));
        const bid = Number((await q(`INSERT INTO bookings (ref, customer_id, barber_id, service_id, service, date, start_min, mins, price, points, note, list_price, discount,
            promo_id, promo_label, shop_id, source, payment_status, series, arrived_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'unpaid', ?, ${b.arrived && d === dates[0] ? 'now()' : 'NULL'})`)
          .run(ref, uid, barber.id, svc.id, svc.name, d, start, svc.mins, pr.price, svc.points, note, pr.list, pr.discount, pr.promoId, pr.label, s.id, source, series)).lastInsertRowid);
        try { await claimSlots(s, barber.id, d, start, svc.mins, { booking: bid }); } catch (e) {
          if (e.status === 409 && dates.length > 1) throw conflict(`${niceDay(d)} at ${hm(start)} is already taken, so none of the repeats were booked.`);
          throw e;
        }
        out.push(bid);
      }
      return out;
    });
    for (const d of dates) slotsChanged(barber.id, d);
    await fire(async () => notifier.bookingEvent('created', await q('SELECT * FROM bookings WHERE id = ?').get(ids[0]), { by: ctx.user.id }));
    // Someone booked ahead (by phone, or a walk-in coming back later) gets a text; someone already here does not.
    if (!b.arrived) await app.textVisit('confirm', [ids[0]]);
    await audit(ctx, 'booking.desk', `#${ids.join(',')} ${source} ${b.date} ${hm(start)} barber ${barber.id}`);
    return { bookings: await Promise.all(ids.map(staffBooking)) };
  });

  // Arrived, then in the chair. Status stays "booked" until checkout or "done".
  r.add('POST', '/api/bookings/:id/stage', STAFF_AUTH, async (ctx) => {
    const b = await getBooking(ctx.params.id);
    canStaffTouch(ctx.user, b);
    if (b.status !== 'booked') throw conflict('This booking has already been closed.');
    const stage = oneOf(ctx.body.stage, ['arrived', 'started', 'waiting'], 'stage');
    if (stage === 'arrived') await q('UPDATE bookings SET arrived_at = COALESCE(arrived_at, now()), started_at = NULL, updated_at = now() WHERE id = ?').run(b.id);
    if (stage === 'started') await q('UPDATE bookings SET arrived_at = COALESCE(arrived_at, now()), started_at = COALESCE(started_at, now()), updated_at = now() WHERE id = ?').run(b.id);
    if (stage === 'waiting') await q('UPDATE bookings SET arrived_at = NULL, started_at = NULL, updated_at = now() WHERE id = ?').run(b.id);
    events.emit('slots', { barberId: b.barber_id, date: b.date });
    return { booking: await staffBooking(b.id) };
  });

  // Moving a booking (dragging it on the calendar) holds the new time before the old one is let go, all at once:
  // if the new time is taken nothing changes.
  r.add('POST', '/api/bookings/:id/move', STAFF_AUTH, async (ctx) => {
    const b = await getBooking(ctx.params.id);
    canStaffTouch(ctx.user, b);
    if (b.status !== 'booked') throw conflict('Only upcoming bookings can be moved.');
    const barber = await activeBarber(ctx.body.barberId ?? b.barber_id, b.shop_id);
    if (ctx.user.role === 'barber' && barber.id !== ctx.user.barberId) throw new HttpError(403, 'You can only move bookings within your own calendar.');
    if (b.service_id) await canDo(b.service_id, barber);
    const s = forStaff(await shopOf(b.shop_id), barber);
    const date = ctx.body.date ?? b.date, start = deskTime(s, date, ctx.body.start ?? b.start_min, b.mins);
    await tx(db, async () => {
      await q('DELETE FROM busy WHERE booking_id = ?').run(b.id);
      await q('UPDATE bookings SET barber_id = ?, date = ?, start_min = ?, updated_at = now() WHERE id = ?').run(barber.id, date, start, b.id);
      await claimSlots(s, barber.id, date, start, b.mins, { booking: b.id });
    });
    await freed(b.barber_id, b.date);
    slotsChanged(barber.id, date);
    if (date !== b.date || start !== b.start_min) await app.textVisit('moved', [b.id]);
    await audit(ctx, 'booking.moved', `#${b.id} ${b.date} ${hm(b.start_min)} -> ${date} ${hm(start)} barber ${barber.id}`);
    return { booking: await staffBooking(b.id) };
  });

  // ---------- checkout: the service, anything else done or sold, a discount, a tip, paid in one or more ways ----------
  // The money is checked here and again by the database (sales and sale_items checks), and every payment row is kept,
  // so the day's takings always add up to the sales.
  r.add('POST', '/api/checkout', { auth: 'app', roles: STAFF, perm: 'checkout' }, async (ctx) => {
    rate(ctx, 'checkout', 300, 60 * 60_000);
    const s = await ctxShop(ctx), b = ctx.body;
    const requestId = b.requestId ? str(b.requestId, 'Request id', { max: 64 }) : null;
    if (requestId) {
      const dup = await q('SELECT id FROM sales WHERE request_id = ?').get(requestId);
      if (dup) return { duplicate: true, sale: await saleOut(dup.id) };
    }
    let booking = null;
    if (b.bookingId) {
      booking = await getBooking(b.bookingId);
      canStaffTouch(ctx.user, booking);
      if (booking.shop_id !== s.id) throw notFound('Booking not found.');
      if (!['booked', 'completed'].includes(booking.status)) throw conflict('This booking was cancelled or missed.');
      if (booking.date > shopNow(s.tz).date) throw conflict('You can only check out on or after the booking day.');
    } else if (ctx.user.role === 'barber') throw new HttpError(403, 'Barbers check out their own bookings. Ask the desk for a sale on its own.');
    const customerId = booking ? booking.customer_id : b.customerId ? (await shopCustomer(ctx, s, b.customerId)).id : null;
    if (!Array.isArray(b.items) || b.items.length > 30) throw bad('Items must be a list.');
    if (!Array.isArray(b.payments) || b.payments.length > 5) throw bad('Payments must be a list.');
    const tip = b.tip ? int(b.tip, 'Tip', { min: 0, max: MAX_MONEY }) : 0;
    const note = str(b.note, 'Note', { max: 160, required: false });
    const payments = b.payments.map((p) => ({
      method: oneOf(p.method, PAY_METHODS, 'payment method'), amount: int(p.amount, 'Amount', { min: 1, max: MAX_MONEY }), giftCode: p.giftCode,
    }));
    const saleId = await tx(db, async () => {
      // The booking's own line, at its booked price; then what was added at the counter, at menu prices.
      const lines = [];
      if (booking) {
        if (await q('SELECT 1 FROM sales WHERE booking_id = ?').get(booking.id)) throw conflict('This booking has already been checked out.');
        const x = await q('SELECT * FROM bookings WHERE id = ? FOR UPDATE').get(booking.id);
        lines.push({ kind: 'service', serviceId: x.service_id, barberId: x.barber_id, name: x.service, qty: 1, unit: x.price, forBooking: true });
        booking = { ...booking, ...x };
      }
      for (const it of b.items) {
        const qty = it.qty !== undefined ? int(it.qty, 'Quantity', { min: 1, max: 100 }) : 1;
        const barberId = it.barberId ? (await activeBarber(it.barberId, s.id)).id : booking?.barber_id ?? null;
        if (it.kind === 'service') {
          const sv = await openService(it.serviceId, s.id);
          lines.push({ kind: 'service', serviceId: sv.id, barberId, name: sv.name, qty, unit: sv.price });
        } else if (it.kind === 'product') {
          const p = await q('SELECT * FROM products WHERE id = ? AND shop_id = ? AND active').get(int(it.productId, 'Product', { min: 1 }), s.id);
          if (!p) throw notFound('That product is not for sale.');
          lines.push({ kind: 'product', productId: p.id, barberId, name: p.name, qty, unit: p.price });
        } else throw bad('Each item is a service or a product.');
      }
      if (!lines.length) throw bad('Add something to check out.');
      const subtotal = lines.reduce((n, l) => n + l.qty * l.unit, 0);
      const discount = b.discount ? int(b.discount, 'Discount', { min: 0, max: subtotal }) : 0;
      const total = subtotal - discount + tip;
      const prepaid = booking ? booking.paid_amount - booking.refunded_amount : 0;
      const due = total - prepaid;
      const paying = payments.reduce((n, p) => n + p.amount, 0);
      if (paying !== due) throw bad(`The payments add up to ${rs(paying, s.currency)}, but ${rs(Math.max(due, 0), s.currency)} is due${prepaid ? ` (${rs(prepaid, s.currency)} was paid before)` : ''}.`);
      const id = Number((await q('INSERT INTO sales (shop_id, booking_id, customer_id, subtotal, discount, tip, total, note, request_id, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run(s.id, booking?.id ?? null, customerId, subtotal, discount, tip, total, note, requestId, ctx.user.id)).lastInsertRowid);
      for (const l of lines) {
        await q('INSERT INTO sale_items (sale_id, shop_id, kind, service_id, product_id, barber_id, name, qty, unit, amount, for_booking) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
          .run(id, s.id, l.kind, l.serviceId ?? null, l.productId ?? null, l.barberId, l.name, l.qty, l.unit, l.qty * l.unit, !!l.forBooking);
        if (l.kind === 'product') await moveStock(ctx, s.id, l.productId, -l.qty, 'sale', id);
      }
      for (const p of payments) {
        if (p.method === 'gift_card') await spendGiftCard(ctx, booking ?? { shop_id: s.id }, p.amount, p.giftCode);
        await q('INSERT INTO payments (shop_id, booking_id, sale_id, kind, amount, method, note, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
          .run(s.id, booking?.id ?? null, id, 'payment', p.amount, p.method, note, ctx.user.id);
      }
      let referral = null;
      if (booking) {
        // The booking is settled: the discount comes off its service first, and it counts as paid in full.
        const off = Math.min(discount, booking.price), price = booking.price - off;
        const paid = booking.paid_amount + Math.max(0, price - prepaid);
        const methods = [...new Set([...(await q("SELECT DISTINCT method FROM payments WHERE booking_id = ? AND kind = 'payment'").all(booking.id)).map((m) => m.method)])];
        await q(`UPDATE bookings SET price = ?, discount = discount + ?, paid_amount = ?, payment_status = ?, payment_method = ?, paid_at = now(), updated_at = now() WHERE id = ?`)
          .run(price, off, paid, payStatus(price, paid, booking.refunded_amount), methods.length > 1 ? 'mixed' : methods[0] ?? null, booking.id);
        if (booking.status === 'booked') referral = await completeInTx(ctx, booking);
      }
      return { id, referral };
    });
    if (booking) {
      await referralPaid(ctx, booking, saleId.referral);
      events.emit('slots', { barberId: booking.barber_id, date: booking.date });
    }
    await audit(ctx, 'sale.created', `#${saleId.id} ${booking ? `booking #${booking.id}` : 'counter'} shop ${s.id}`);
    return { sale: await saleOut(saleId.id) };
  });
  async function saleOut(id) {
    const x = await q('SELECT * FROM sales WHERE id = ?').get(id);
    return {
      id: x.id, bookingId: x.booking_id, customerId: x.customer_id, subtotal: x.subtotal, discount: x.discount, tip: x.tip, total: x.total, note: x.note, at: x.created_at,
      items: await q('SELECT kind, name, qty, unit, amount, barber_id AS "barberId" FROM sale_items WHERE sale_id = ? ORDER BY id').all(id),
      payments: await q('SELECT method, amount FROM payments WHERE sale_id = ? ORDER BY id').all(id),
    };
  }

  await registerPlatform(app, { q, audit, makeLogin, shopSlug, shopOf, activeShopIds, events, rate });
  registerCustomer(app, {
    q, db, tx, rate, audit, ctxShop, shopOf, jobShopIds, forStaff, activeBarber, openService, checkTime, claimSlots, freeStarts, minutesUntil,
    pricing, knowCustomer, slotsChanged, freed, track, via, notifier, fire, serialBooking, publicUser, refCode, can, CUSTOMER, ADMIN,
  });
  registerMoney(app, { q, db, tx, shared, can, OWNER, STAFF_AUTH, ctxShop, shopOf, jobShopIds, ledger, metrics, periodOf, audit, toCsv, mine, notifier, fire, MAX_MONEY });
}
