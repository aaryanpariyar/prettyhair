import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { tx } from './db.js';
import { createNotifier } from './notify.js';
import { shopNow, isDate, addDays, dow, hm, toMin } from './time.js';
import {
  HttpError, bad, str, int, bool, email, phone, password,
  hashPassword, verifyPassword, burnPasswordCheck, shortCode,
} from './security.js';

const LOCK_AFTER = 5, LOCK_MS = 15 * 60_000;
const STAFF = ['owner', 'barber'];
const conflict = (m) => new HttpError(409, m);
const notFound = (m = 'Not found.') => new HttpError(404, m);

export function registerRoutes(app) {
  const { db, router: r, limiter, events, sessions } = app;
  const q = (sql) => db.prepare(sql);

  // ---------- shared helpers ----------
  const audit = (ctx, action, detail = '') =>
    q('INSERT INTO audit (user_id, action, detail, ip) VALUES (?, ?, ?, ?)').run(ctx.user?.id ?? null, action, String(detail).slice(0, 500), ctx.ip);

  function rate(ctx, bucket, limit, windowMs) {
    const x = limiter.take(bucket + ':' + ctx.ip, limit * (app.config.rateFactor || 1), windowMs);
    if (!x.ok) throw new HttpError(429, `Too many attempts. Try again in ${Math.ceil(x.retryAfter / 60)} minute(s).`, { retryAfter: x.retryAfter });
  }

  function shop() {
    const s = q('SELECT * FROM shop WHERE id = 1').get();
    return {
      name: s.name, tagline: s.tagline, address: s.address, phone: s.phone, email: s.email,
      open: s.open_min, close: s.close_min, closedDays: JSON.parse(s.closed_days), tz: s.tz, currency: s.currency,
      step: s.step_min, bookingDays: s.booking_days, cancelHours: s.cancel_hours, maxUpcoming: s.max_upcoming,
      notice: s.notice, paused: !!s.paused, remindDays: s.remind_days,
    };
  }

  const notifier = createNotifier({ db, config: app.config, shop });
  app.notifier = notifier;
  const fire = (fn) => { try { fn(); } catch (e) { console.error('Notify', e); } };

  const balance = (uid) => q('SELECT COALESCE(SUM(delta), 0) AS n FROM points WHERE customer_id = ?').get(uid).n;
  const reserved = (uid) => q("SELECT COALESCE(SUM(cost), 0) AS n FROM redemptions WHERE customer_id = ? AND status = 'asked'").get(uid).n;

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
    if (date > last) throw bad(`Bookings open ${s.bookingDays} days ahead.`);
    if (s.closedDays.includes(dow(date))) throw conflict('The shop is closed that day.');
    if ((start - s.open) % s.step !== 0) throw bad('Pick one of the listed times.');
    if (start < s.open || start + mins > s.close) throw conflict('That time is outside opening hours.');
    return start;
  }
  const stepsOf = (s, start, mins) => Array.from({ length: Math.ceil(mins / s.step) }, (_, i) => start + i * s.step);

  function claimSlots(barberId, date, minutes, ref) {
    const ins = q('INSERT INTO slots (barber_id, date, minute, booking_id, block_id) VALUES (?, ?, ?, ?, ?)');
    try {
      for (const m of minutes) ins.run(barberId, date, m, ref.booking ?? null, ref.block ?? null);
    } catch (e) {
      if (String(e.message).includes('UNIQUE')) throw conflict('Someone just booked that time. Please pick another.');
      throw e;
    }
  }
  const slotsChanged = (barberId, date) => events.emit('slots', { barberId, date });

  function grid(s, barberId, date, staffView) {
    const now = shopNow(s.tz);
    const taken = new Map(q('SELECT minute, booking_id, block_id FROM slots WHERE barber_id = ? AND date = ?').all(barberId, date).map((x) => [x.minute, x]));
    const out = [];
    for (let m = s.open; m + s.step <= s.close; m += s.step) {
      const t = taken.get(m);
      let st = 'free';
      if (t) st = staffView ? (t.block_id ? 'blocked' : 'booked') : 'booked';
      else if (date < now.date || (date === now.date && m <= now.min + 10)) st = 'past';
      const cell = { m, s: st };
      if (staffView && t?.block_id) cell.block = t.block_id;
      out.push(cell);
    }
    return out;
  }

  function activeBarber(id) {
    const b = q('SELECT * FROM barbers WHERE id = ?').get(int(id, 'Barber', { min: 1 }));
    if (!b || !b.active) throw notFound('That barber is not taking bookings.');
    return b;
  }

  function serialBooking(b) {
    return {
      id: b.id, ref: b.ref, date: b.date, start: b.start_min, time: hm(b.start_min), mins: b.mins, end: hm(b.start_min + b.mins),
      service: b.service, serviceId: b.service_id, barberId: b.barber_id, barber: b.barber_name, price: b.price, points: b.points,
      status: b.status, note: b.note, createdAt: b.created_at,
      ...(b.customer_name !== undefined ? { customer: { id: b.customer_id, name: b.customer_name, phone: b.customer_phone, email: b.customer_email } } : {}),
    };
  }
  const BOOKING_SELECT = `SELECT b.*, br.name AS barber_name FROM bookings b JOIN barbers br ON br.id = b.barber_id`;
  const BOOKING_STAFF_SELECT = `SELECT b.*, br.name AS barber_name, u.name AS customer_name, u.phone AS customer_phone, u.email AS customer_email
    FROM bookings b JOIN barbers br ON br.id = b.barber_id JOIN users u ON u.id = b.customer_id`;

  function getBooking(id) {
    const b = q(BOOKING_STAFF_SELECT + ' WHERE b.id = ?').get(int(id, 'Booking', { min: 1 }));
    if (!b) throw notFound('Booking not found.');
    return b;
  }
  function canStaffTouch(user, b) {
    if (user.role === 'owner' || user.role === 'admin') return true;
    if (user.role === 'barber' && user.barberId === b.barber_id) return true;
    throw new HttpError(403, 'That booking belongs to another barber.');
  }

  function cancelBooking(b) {
    tx(db, () => {
      q("UPDATE bookings SET status = 'cancelled', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?").run(b.id);
      q('DELETE FROM slots WHERE booking_id = ?').run(b.id);
    });
    slotsChanged(b.barber_id, b.date);
  }

  function publicUser(u) {
    const barber = u.role === 'barber' ? q('SELECT id FROM barbers WHERE user_id = ?').get(u.id) : null;
    return { id: u.id, role: u.role, name: u.name, email: u.email, phone: u.phone, mustChange: !!(u.must_change_password ?? u.mustChange), barberId: barber?.id ?? null,
      reminders: !!(u.reminders ?? 1), emailNotes: !!(u.email_notes ?? 1) };
  }

  async function login(ctx, scope) {
    rate(ctx, 'login', 10, 15 * 60_000);
    const e = email(ctx.body.email);
    const pw = typeof ctx.body.password === 'string' ? ctx.body.password.slice(0, 200) : '';
    const u = q('SELECT * FROM users WHERE email = ?').get(e);
    const fail = () => new HttpError(401, 'Email or password is incorrect.');
    if (!u) { await burnPasswordCheck(pw); audit(ctx, `${scope}.login.unknown`, e); throw fail(); }
    if (u.locked_until > Date.now()) {
      await burnPasswordCheck(pw);
      throw new HttpError(423, 'Too many wrong passwords. This account is locked for a few minutes.');
    }
    const ok = await verifyPassword(pw, u.password_hash);
    const allowed = scope === 'admin' ? u.role === 'admin' : u.role !== 'admin';
    if (!ok || !u.active || !allowed) {
      if (!ok) {
        const n = u.failed_logins + 1;
        q('UPDATE users SET failed_logins = ?, locked_until = ? WHERE id = ?').run(n >= LOCK_AFTER ? 0 : n, n >= LOCK_AFTER ? Date.now() + LOCK_MS : 0, u.id);
        if (n >= LOCK_AFTER) audit({ ...ctx, user: u }, `${scope}.login.locked`, e);
      }
      audit({ ...ctx, user: u }, `${scope}.login.failed`, !ok ? 'bad password' : !u.active ? 'disabled' : 'wrong portal');
      throw fail();
    }
    q("UPDATE users SET failed_logins = 0, locked_until = 0, last_login_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?").run(u.id);
    sessions.destroy(ctx.res, ctx, scope);
    sessions.create(ctx.res, u, scope, ctx.req, ctx.ip);
    audit({ ...ctx, user: u }, `${scope}.login`, '');
    return { user: publicUser(u) };
  }

  async function changePassword(ctx) {
    rate(ctx, 'pw', 10, 15 * 60_000);
    const u = q('SELECT * FROM users WHERE id = ?').get(ctx.user.id);
    if (!(await verifyPassword(String(ctx.body.current ?? '').slice(0, 200), u.password_hash))) throw bad('Your current password is not right.');
    const next = password(ctx.body.next);
    if (next === ctx.body.current) throw bad('Choose a password different from the current one.');
    q('UPDATE users SET password_hash = ?, must_change_password = 0 WHERE id = ?').run(await hashPassword(next), u.id);
    q('DELETE FROM sessions WHERE user_id = ? AND token_hash != ?').run(u.id, ctx.session.hash);
    audit(ctx, 'password.changed');
    return { ok: true };
  }

  // Remove personal data but keep the booking history consistent.
  function anonymize(uid) {
    const s = shop(), now = shopNow(s.tz);
    const future = q("SELECT * FROM bookings WHERE customer_id = ? AND status = 'booked' AND (date > ? OR (date = ? AND start_min > ?))").all(uid, now.date, now.date, now.min);
    tx(db, () => {
      for (const b of future) {
        q("UPDATE bookings SET status = 'cancelled' WHERE id = ?").run(b.id);
        q('DELETE FROM slots WHERE booking_id = ?').run(b.id);
      }
      q("UPDATE redemptions SET status = 'cancelled' WHERE customer_id = ? AND status = 'asked'").run(uid);
      q('UPDATE barbers SET user_id = NULL WHERE user_id = ?').run(uid);
      q(`UPDATE users SET name = 'Deleted user', email = ?, phone = '', active = 0, password_hash = ?, must_change_password = 0 WHERE id = ?`)
        .run(`deleted-${uid}-${crypto.randomBytes(4).toString('hex')}@invalid`, 'disabled', uid);
      q('DELETE FROM sessions WHERE user_id = ?').run(uid);
    });
    for (const b of future) slotsChanged(b.barber_id, b.date);
  }

  function updateShop(ctx) {
    const b = ctx.body, cur = shop();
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
      paused: b.paused !== undefined ? bool(b.paused) : cur.paused,
    };
    q(`UPDATE shop SET name=?, tagline=?, address=?, phone=?, email=?, open_min=?, close_min=?, closed_days=?, tz=?, currency=?,
       booking_days=?, cancel_hours=?, max_upcoming=?, notice=?, paused=?, remind_days=? WHERE id = 1`)
      .run(next.name, next.tagline, next.address, next.phone, next.email, open, close, JSON.stringify(closed), tz, next.currency,
        next.bookingDays, next.cancelHours, next.maxUpcoming, next.notice, next.paused ? 1 : 0, next.remindDays);
    audit(ctx, 'shop.updated', JSON.stringify({ ...next, open, close, closed, tz }));
    events.emit('shop', {});
    return { shop: shop() };
  }

  // ======================= public =======================
  r.add('GET', '/api/health', () => { q('SELECT 1').get(); return { ok: true }; });

  r.add('GET', '/api/public/shop', () => {
    const s = shop();
    return {
      shop: { ...s, today: shopNow(s.tz) },
      barbers: q('SELECT id, name, bio FROM barbers WHERE active = 1 ORDER BY sort, id').all(),
      services: q('SELECT id, name, blurb, mins, price, points FROM services WHERE active = 1 ORDER BY sort, id').all(),
      rewards: q('SELECT id, name, cost FROM rewards WHERE active = 1 ORDER BY cost').all(),
    };
  });

  // Day strip: how many start times still fit the chosen service, per day.
  r.add('GET', '/api/public/days', (ctx) => {
    const s = shop(), b = activeBarber(ctx.query.get('barber'));
    const mins = int(ctx.query.get('mins') || s.step, 'Length', { min: s.step, max: 480 });
    const now = shopNow(s.tz), from = now.date, to = addDays(from, s.bookingDays - 1);
    const taken = new Set(q('SELECT date, minute FROM slots WHERE barber_id = ? AND date BETWEEN ? AND ?').all(b.id, from, to).map((x) => x.date + '|' + x.minute));
    const days = [];
    for (let i = 0; i < s.bookingDays; i++) {
      const d = addDays(from, i), closed = s.closedDays.includes(dow(d));
      let free = 0;
      if (!closed) {
        for (let m = s.open; m + mins <= s.close; m += s.step) {
          if (d === now.date && m <= now.min + 10) continue;
          if (stepsOf(s, m, mins).every((x) => !taken.has(d + '|' + x))) free++;
        }
      }
      days.push({ date: d, closed, free });
    }
    return { days };
  });

  r.add('GET', '/api/public/slots', (ctx) => {
    const s = shop(), b = activeBarber(ctx.query.get('barber')), date = ctx.query.get('date');
    if (!isDate(date)) throw bad('Pick a valid day.');
    return { date, closed: s.closedDays.includes(dow(date)), step: s.step, slots: grid(s, b.id, date, false) };
  });

  // ======================= auth (shop site) =======================
  r.add('POST', '/api/auth/register', async (ctx) => {
    rate(ctx, 'register', 5, 60 * 60_000);
    const b = ctx.body;
    const name = str(b.name, 'Name', { min: 2, max: 60 }), e = email(b.email), ph = phone(b.phone), pw = password(b.password);
    if (q('SELECT 1 FROM users WHERE email = ?').get(e)) throw conflict('An account with this email already exists. Try signing in.');
    const hash = await hashPassword(pw);
    const id = Number(q("INSERT INTO users (role, name, email, phone, password_hash) VALUES ('customer', ?, ?, ?, ?)").run(name, e, ph, hash).lastInsertRowid);
    const u = q('SELECT * FROM users WHERE id = ?').get(id);
    sessions.create(ctx.res, u, 'app', ctx.req, ctx.ip);
    audit({ ...ctx, user: u }, 'register');
    return { user: publicUser(u) };
  });
  r.add('POST', '/api/auth/login', (ctx) => login(ctx, 'app'));
  r.add('POST', '/api/auth/logout', { auth: 'app' }, (ctx) => { sessions.destroy(ctx.res, ctx, 'app'); audit(ctx, 'logout'); });
  r.add('GET', '/api/auth/me', (ctx) => {
    const s = sessions.load(ctx.req, 'app');
    return s ? { user: s.user, csrf: s.csrf } : { user: null };
  });
  r.add('POST', '/api/auth/password', { auth: 'app' }, changePassword);
  r.add('PATCH', '/api/auth/profile', { auth: 'app' }, (ctx) => {
    const name = str(ctx.body.name, 'Name', { min: 2, max: 60 }), ph = phone(ctx.body.phone, ctx.user.role === 'customer');
    q('UPDATE users SET name = ?, phone = ? WHERE id = ?').run(name, ph, ctx.user.id);
    if (ctx.user.role === 'barber') q('UPDATE barbers SET name = ? WHERE user_id = ?').run(name, ctx.user.id);
    audit(ctx, 'profile.updated');
    return { user: publicUser(q('SELECT * FROM users WHERE id = ?').get(ctx.user.id)) };
  });

  // ======================= notifications =======================
  r.add('GET', '/api/push/key', () => ({ key: notifier.vapidPublicKey, email: notifier.mailReady() }));

  r.add('POST', '/api/push/subscribe', { auth: 'app' }, (ctx) => {
    rate(ctx, 'push', 30, 60 * 60_000);
    const endpoint = str(ctx.body.endpoint, 'Endpoint', { max: 1000 });
    const p256dh = str(ctx.body.keys?.p256dh, 'Key', { max: 120 }), auth = str(ctx.body.keys?.auth, 'Key', { max: 60 });
    if (!notifier.validPushEndpoint(endpoint)) throw bad('This browser\'s push service is not supported.');
    if (Buffer.from(p256dh, 'base64url').length !== 65 || Buffer.from(auth, 'base64url').length !== 16) throw bad('Invalid push keys.');
    q(`INSERT INTO push_subs (user_id, endpoint, p256dh, auth) VALUES (?, ?, ?, ?)
       ON CONFLICT(endpoint) DO UPDATE SET user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth`).run(ctx.user.id, endpoint, p256dh, auth);
    if (q('SELECT COUNT(*) AS n FROM push_subs WHERE user_id = ?').get(ctx.user.id).n > 10)
      q('DELETE FROM push_subs WHERE user_id = ? AND id NOT IN (SELECT id FROM push_subs WHERE user_id = ? ORDER BY id DESC LIMIT 10)').run(ctx.user.id, ctx.user.id);
    audit(ctx, 'push.subscribed', new URL(endpoint).host);
    return { ok: true };
  });

  r.add('POST', '/api/push/unsubscribe', { auth: 'app' }, (ctx) => {
    q('DELETE FROM push_subs WHERE user_id = ? AND endpoint = ?').run(ctx.user.id, str(ctx.body.endpoint, 'Endpoint', { max: 1000 }));
    return { ok: true };
  });

  r.add('POST', '/api/push/test', { auth: 'app' }, async (ctx) => {
    rate(ctx, 'pushtest', 10, 60 * 60_000);
    const devices = q('SELECT COUNT(*) AS n FROM push_subs WHERE user_id = ?').get(ctx.user.id).n;
    await notifier.notify(ctx.user.id, { title: 'Notifications are on ✂️', body: `This is how ${shop().name} will reach you.`, url: '/app#profile', email: false });
    return { devices };
  });

  r.add('GET', '/api/notes', { auth: 'app' }, (ctx) => ({
    unread: q('SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND read_at IS NULL').get(ctx.user.id).n,
    items: q('SELECT id, title, body, url, read_at AS readAt, created_at AS at FROM notifications WHERE user_id = ? ORDER BY id DESC LIMIT 40').all(ctx.user.id),
  }));
  r.add('POST', '/api/notes/read', { auth: 'app' }, (ctx) => {
    q("UPDATE notifications SET read_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE user_id = ? AND read_at IS NULL").run(ctx.user.id);
    return { ok: true };
  });

  r.add('PATCH', '/api/auth/prefs', { auth: 'app' }, (ctx) => {
    const u = q('SELECT * FROM users WHERE id = ?').get(ctx.user.id);
    const reminders = ctx.body.reminders !== undefined ? (bool(ctx.body.reminders) ? 1 : 0) : u.reminders;
    const emailNotes = ctx.body.emailNotes !== undefined ? (bool(ctx.body.emailNotes) ? 1 : 0) : u.email_notes;
    q('UPDATE users SET reminders = ?, email_notes = ? WHERE id = ?').run(reminders, emailNotes, u.id);
    return { user: publicUser(q('SELECT * FROM users WHERE id = ?').get(u.id)) };
  });

  // One-click "stop haircut reminders" link from emails. Signed, so it only works for that person.
  r.add('GET', '/api/unsubscribe', (ctx) => {
    const uid = Number(ctx.query.get('u')), t = String(ctx.query.get('t') || '');
    const ok = Number.isInteger(uid) && uid > 0 && t.length === 32 && crypto.timingSafeEqual(Buffer.from(t), Buffer.from(notifier.unsubToken(uid)));
    if (ok) q('UPDATE users SET reminders = 0 WHERE id = ?').run(uid);
    const msg = ok ? 'Done. You will not get haircut reminders any more. You can turn them back on in the app under Profile.' : 'This link is not valid.';
    ctx.res.writeHead(ok ? 200 : 400, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    ctx.res.end(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Reminders</title><link rel="stylesheet" href="/css/base.css"><link rel="stylesheet" href="/css/app.css"><body class="doc"><div class="pole-strip"></div><main class="wrap doc-body"><h1>${ok ? 'Unsubscribed' : 'Oops'}</h1><p>${msg}</p><p><a href="/">Back to the site</a></p></main>`);
  });

  // ======================= customers =======================
  const CUSTOMER = { auth: 'app', roles: ['customer'] };

  r.add('GET', '/api/my/summary', CUSTOMER, (ctx) => {
    const uid = ctx.user.id;
    return {
      bookings: q(BOOKING_SELECT + ' WHERE b.customer_id = ? ORDER BY b.date DESC, b.start_min DESC LIMIT 200').all(uid).map(serialBooking),
      points: { balance: balance(uid), reserved: reserved(uid) },
      ledger: q('SELECT delta, kind, label, created_at AS at FROM points WHERE customer_id = ? ORDER BY id DESC LIMIT 100').all(uid),
      redemptions: q("SELECT id, code, reward, cost, status, created_at AS at FROM redemptions WHERE customer_id = ? ORDER BY id DESC LIMIT 50").all(uid),
    };
  });

  r.add('POST', '/api/bookings', CUSTOMER, (ctx) => {
    rate(ctx, 'book', 20, 60 * 60_000);
    const s = shop();
    if (s.paused) throw conflict('Online booking is paused right now. Please call the shop.');
    const barber = activeBarber(ctx.body.barberId);
    const svc = q('SELECT * FROM services WHERE id = ? AND active = 1').get(int(ctx.body.serviceId, 'Service', { min: 1 }));
    if (!svc) throw notFound('That service is not on the menu any more.');
    const date = ctx.body.date;
    const start = checkTime(s, date, ctx.body.start, svc.mins);
    const note = str(ctx.body.note, 'Note', { max: 200, required: false });
    const now = shopNow(s.tz);
    const upcoming = q("SELECT COUNT(*) AS n FROM bookings WHERE customer_id = ? AND status = 'booked' AND (date > ? OR (date = ? AND start_min > ?))")
      .get(ctx.user.id, now.date, now.date, now.min).n;
    if (upcoming >= s.maxUpcoming) throw conflict(`You already have ${upcoming} upcoming bookings. Cancel one to book another.`);
    const id = tx(db, () => {
      let ref;
      do { ref = shortCode(6); } while (q('SELECT 1 FROM bookings WHERE ref = ?').get(ref));
      const bid = Number(q(`INSERT INTO bookings (ref, customer_id, barber_id, service_id, service, date, start_min, mins, price, points, note)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(ref, ctx.user.id, barber.id, svc.id, svc.name, date, start, svc.mins, svc.price, svc.points, note).lastInsertRowid);
      claimSlots(barber.id, date, stepsOf(s, start, svc.mins), { booking: bid });
      return bid;
    });
    slotsChanged(barber.id, date);
    fire(() => notifier.bookingEvent('created', q('SELECT * FROM bookings WHERE id = ?').get(id)));
    audit(ctx, 'booking.created', `#${id} ${date} ${hm(start)} barber ${barber.id}`);
    return { booking: serialBooking(q(BOOKING_SELECT + ' WHERE b.id = ?').get(id)) };
  });

  r.add('POST', '/api/bookings/:id/cancel', { auth: 'app' }, (ctx) => {
    const b = getBooking(ctx.params.id), s = shop();
    if (ctx.user.role === 'customer') {
      if (b.customer_id !== ctx.user.id) throw notFound('Booking not found.');
      if (minutesUntil(s, b.date, b.start_min) < s.cancelHours * 60) throw conflict(`Bookings can be cancelled online up to ${s.cancelHours} hour(s) before. Please call the shop.`);
    } else canStaffTouch(ctx.user, b);
    if (b.status !== 'booked') throw conflict('This booking is no longer active.');
    cancelBooking(b);
    fire(() => notifier.bookingEvent('cancelled', b, { by: ctx.user.id }));
    audit(ctx, 'booking.cancelled', `#${b.id}`);
    return { ok: true };
  });

  r.add('POST', '/api/redemptions', CUSTOMER, (ctx) => {
    rate(ctx, 'redeem', 20, 60 * 60_000);
    const rw = q('SELECT * FROM rewards WHERE id = ? AND active = 1').get(int(ctx.body.rewardId, 'Reward', { min: 1 }));
    if (!rw) throw notFound('That reward is not available.');
    const out = tx(db, () => {
      if (balance(ctx.user.id) - reserved(ctx.user.id) < rw.cost) throw conflict('You do not have enough points for that yet.');
      let code;
      do { code = shortCode(5); } while (q('SELECT 1 FROM redemptions WHERE code = ?').get(code));
      q('INSERT INTO redemptions (code, customer_id, reward_id, reward, cost) VALUES (?, ?, ?, ?, ?)').run(code, ctx.user.id, rw.id, rw.name, rw.cost);
      return code;
    });
    audit(ctx, 'reward.requested', `${rw.name} ${out}`);
    return { code: out };
  });

  r.add('POST', '/api/redemptions/:id/cancel', CUSTOMER, (ctx) => {
    const x = q("UPDATE redemptions SET status = 'cancelled' WHERE id = ? AND customer_id = ? AND status = 'asked'")
      .run(int(ctx.params.id, 'Request', { min: 1 }), ctx.user.id);
    if (!x.changes) throw notFound('Request not found.');
    return { ok: true };
  });

  r.add('POST', '/api/my/delete', CUSTOMER, async (ctx) => {
    rate(ctx, 'pw', 10, 15 * 60_000);
    const u = q('SELECT * FROM users WHERE id = ?').get(ctx.user.id);
    if (!(await verifyPassword(String(ctx.body.password ?? '').slice(0, 200), u.password_hash))) throw bad('Your password is not right.');
    audit(ctx, 'account.deleted.self');
    anonymize(u.id);
    sessions.destroy(ctx.res, ctx, 'app');
    return { ok: true };
  });

  // ======================= staff (owner + barbers) =======================
  const STAFF_AUTH = { auth: 'app', roles: STAFF };
  const OWNER = { auth: 'app', roles: ['owner'] };
  const ADMIN = { auth: 'admin' };
  // The admin panel runs the whole shop too: each owner or staff route is also served under /api/admin on the admin sign-in.
  const shared = (method, appPath, guard, adminPath, handler) => { r.add(method, appPath, guard, handler); r.add(method, adminPath, ADMIN, handler); };

  shared('GET', '/api/staff/day', STAFF_AUTH, '/api/admin/day', (ctx) => {
    const s = shop(), date = ctx.query.get('date') || shopNow(s.tz).date;
    if (!isDate(date)) throw bad('Pick a valid day.');
    const own = ctx.user.role === 'barber';
    if (own && !ctx.user.barberId) throw new HttpError(403, 'Your login is not linked to a barber yet. Ask the owner.');
    const barbers = own ? q('SELECT id, name, bio, active FROM barbers WHERE id = ?').all(ctx.user.barberId)
      : q('SELECT id, name, bio, active FROM barbers WHERE active = 1 ORDER BY sort, id').all();
    const ids = barbers.map((b) => b.id);
    const bookings = q(BOOKING_STAFF_SELECT + ' WHERE b.date = ? ORDER BY b.start_min').all(date).filter((b) => ids.includes(b.barber_id)).map(serialBooking);
    const blocks = q('SELECT * FROM blocks WHERE date = ?').all(date).filter((b) => ids.includes(b.barber_id))
      .map((b) => ({ id: b.id, barberId: b.barber_id, start: b.start_min, time: hm(b.start_min), mins: b.mins, reason: b.reason }));
    return {
      date, today: shopNow(s.tz), closed: s.closedDays.includes(dow(date)),
      barbers: barbers.map((b) => ({ ...b, slots: grid(s, b.id, date, true) })), bookings, blocks,
    };
  });

  shared('POST', '/api/bookings/:id/status', STAFF_AUTH, '/api/admin/bookings/:id/status', (ctx) => {
    const b = getBooking(ctx.params.id), s = shop();
    canStaffTouch(ctx.user, b);
    const status = ctx.body.status;
    if (!['completed', 'noshow'].includes(status)) throw bad('Unknown status.');
    if (b.status !== 'booked') throw conflict('This booking has already been closed.');
    if (b.date > shopNow(s.tz).date) throw conflict('You can only close a booking on or after its day.');
    tx(db, () => {
      q("UPDATE bookings SET status = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ? AND status = 'booked'").run(status, b.id);
      if (status === 'completed' && b.points > 0) {
        q("INSERT INTO points (customer_id, delta, kind, label, booking_id, created_by) VALUES (?, ?, 'visit', ?, ?, ?)")
          .run(b.customer_id, b.points, b.service, b.id, ctx.user.id);
      }
      if (status === 'noshow') q('DELETE FROM slots WHERE booking_id = ?').run(b.id);
    });
    if (status === 'noshow') slotsChanged(b.barber_id, b.date);
    audit(ctx, `booking.${status}`, `#${b.id}`);
    return { ok: true, points: status === 'completed' ? b.points : 0 };
  });

  shared('POST', '/api/blocks', STAFF_AUTH, '/api/admin/blocks', (ctx) => {
    const s = shop();
    const barberId = int(ctx.body.barberId, 'Barber', { min: 1 });
    if (ctx.user.role === 'barber' && barberId !== ctx.user.barberId) throw new HttpError(403, 'You can only block your own times.');
    activeBarber(barberId);
    const mins = int(ctx.body.mins ?? s.step, 'Length', { min: s.step, max: 720 });
    const date = ctx.body.date;
    const start = checkTime(s, date, ctx.body.start, mins);
    const reason = str(ctx.body.reason, 'Reason', { max: 80, required: false });
    const id = tx(db, () => {
      const bid = Number(q('INSERT INTO blocks (barber_id, date, start_min, mins, reason, created_by) VALUES (?, ?, ?, ?, ?, ?)').run(barberId, date, start, mins, reason, ctx.user.id).lastInsertRowid);
      claimSlots(barberId, date, stepsOf(s, start, mins), { block: bid });
      return bid;
    });
    slotsChanged(barberId, date);
    audit(ctx, 'block.created', `#${id}`);
    return { id };
  });

  shared('DELETE', '/api/blocks/:id', STAFF_AUTH, '/api/admin/blocks/:id', (ctx) => {
    const b = q('SELECT * FROM blocks WHERE id = ?').get(int(ctx.params.id, 'Block', { min: 1 }));
    if (!b) throw notFound();
    if (ctx.user.role === 'barber' && b.barber_id !== ctx.user.barberId) throw new HttpError(403, 'You can only free your own times.');
    tx(db, () => { q('DELETE FROM slots WHERE block_id = ?').run(b.id); q('DELETE FROM blocks WHERE id = ?').run(b.id); });
    slotsChanged(b.barber_id, b.date);
    audit(ctx, 'block.removed', `#${b.id}`);
    return { ok: true };
  });

  // ======================= owner =======================
  shared('GET', '/api/owner/overview', OWNER, '/api/admin/today', () => {
    const s = shop(), now = shopNow(s.tz), month = now.date.slice(0, 7);
    const one = (sql, ...a) => q(sql).get(...a).n;
    return {
      today: one("SELECT COUNT(*) AS n FROM bookings WHERE status = 'booked' AND date = ? AND start_min > ?", now.date, now.min),
      upcoming: one("SELECT COUNT(*) AS n FROM bookings WHERE status = 'booked' AND (date > ? OR (date = ? AND start_min > ?))", now.date, now.date, now.min),
      customers: one("SELECT COUNT(*) AS n FROM users WHERE role = 'customer' AND active = 1"),
      points: one('SELECT COALESCE(SUM(delta), 0) AS n FROM points'),
      revenue: one("SELECT COALESCE(SUM(price), 0) AS n FROM bookings WHERE status = 'completed' AND substr(date, 1, 7) = ?", month),
      awaiting: one("SELECT COUNT(*) AS n FROM bookings WHERE status = 'booked' AND (date < ? OR (date = ? AND start_min + mins <= ?))", now.date, now.date, now.min),
      requests: one("SELECT COUNT(*) AS n FROM redemptions WHERE status = 'asked'"),
    };
  });

  shared('GET', '/api/owner/catalog', OWNER, '/api/admin/catalog', () => ({
    shop: shop(),
    barbers: q(`SELECT b.*, u.email AS login FROM barbers b LEFT JOIN users u ON u.id = b.user_id WHERE b.removed = 0 ORDER BY b.active DESC, b.sort, b.id`).all(),
    services: q('SELECT * FROM services ORDER BY active DESC, sort, id').all(),
    rewards: q('SELECT * FROM rewards ORDER BY active DESC, cost').all(),
  }));

  r.add('PUT', '/api/owner/shop', OWNER, updateShop);

  async function makeLogin(ctx, role, name, rawEmail, rawPw, ph = '') {
    const e = email(rawEmail), pw = password(rawPw);
    if (q('SELECT 1 FROM users WHERE email = ?').get(e)) throw conflict('That email already has an account.');
    const id = Number(q('INSERT INTO users (role, name, email, phone, password_hash, must_change_password) VALUES (?, ?, ?, ?, ?, 1)')
      .run(role, name, e, ph, await hashPassword(pw)).lastInsertRowid);
    audit(ctx, 'user.created', `${role} ${e}`);
    return id;
  }

  // ---------- barber profiles: shared by the owner's Shop tab and the admin panel ----------
  const upcomingFor = (barberId) => {
    const now = shopNow(shop().tz);
    return q("SELECT * FROM bookings WHERE barber_id = ? AND status = 'booked' AND (date > ? OR (date = ? AND start_min > ?)) ORDER BY date, start_min").all(barberId, now.date, now.date, now.min);
  };
  const barberRow = (id) => {
    const b = q('SELECT * FROM barbers WHERE id = ?').get(int(id, 'Barber', { min: 1 }));
    if (!b) throw notFound('Barber not found.');
    return b;
  };

  async function createBarber(ctx) {
    const name = str(ctx.body.name, 'Name', { max: 40 }), bio = str(ctx.body.bio, 'Bio', { max: 160, required: false });
    const active = ctx.body.active !== undefined ? (bool(ctx.body.active) ? 1 : 0) : 1;
    const uid = ctx.body.email ? await makeLogin(ctx, 'barber', name, ctx.body.email, ctx.body.password) : null;
    const sort = q('SELECT COALESCE(MAX(sort), 0) + 1 AS n FROM barbers').get().n;
    const id = Number(q('INSERT INTO barbers (user_id, name, bio, active, sort) VALUES (?, ?, ?, ?, ?)').run(uid, name, bio, active, sort).lastInsertRowid);
    audit(ctx, 'barber.created', `#${id} ${name}${uid ? ' with login' : ''}`);
    events.emit('shop', {});
    return { id };
  }

  async function updateBarber(ctx) {
    const b = barberRow(ctx.params.id);
    if (b.removed) throw conflict('This barber was removed. Restore them first.');
    const name = ctx.body.name !== undefined ? str(ctx.body.name, 'Name', { max: 40 }) : b.name;
    const bio = ctx.body.bio !== undefined ? str(ctx.body.bio, 'Bio', { max: 160, required: false }) : b.bio;
    const active = ctx.body.active !== undefined ? (bool(ctx.body.active) ? 1 : 0) : b.active;
    const sort = ctx.body.sort !== undefined && ctx.body.sort !== '' ? int(ctx.body.sort, 'Order', { min: 0, max: 999 }) : b.sort;
    let uid = b.user_id;
    if (ctx.body.email && !uid) uid = await makeLogin(ctx, 'barber', name, ctx.body.email, ctx.body.password);
    q('UPDATE barbers SET name = ?, bio = ?, active = ?, sort = ?, user_id = ? WHERE id = ?').run(name, bio, active, sort, uid, b.id);
    if (uid) q('UPDATE users SET name = ? WHERE id = ?').run(name, uid);
    audit(ctx, 'barber.updated', `#${b.id} ${name} active=${active}`);
    events.emit('shop', {});
    return { ok: true, upcoming: upcomingFor(b.id).length };
  }

  // Removing keeps history: a barber with past bookings is archived, one with none is deleted outright.
  function removeBarber(ctx) {
    const b = barberRow(ctx.params.id);
    if (b.removed) return { ok: true };
    const upcoming = upcomingFor(b.id);
    if (upcoming.length && !bool(ctx.body.cancelUpcoming)) throw conflict(`${b.name} has ${upcoming.length} upcoming booking(s). Cancel them first, or confirm that they should be cancelled.`);
    const disableLogin = ctx.body.disableLogin === undefined ? true : bool(ctx.body.disableLogin);
    const history = q('SELECT COUNT(*) AS n FROM bookings WHERE barber_id = ?').get(b.id).n;
    let deleted = false;
    tx(db, () => {
      for (const x of upcoming) { q("UPDATE bookings SET status = 'cancelled', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?").run(x.id); q('DELETE FROM slots WHERE booking_id = ?').run(x.id); }
      q('DELETE FROM slots WHERE barber_id = ?').run(b.id);
      q('DELETE FROM blocks WHERE barber_id = ?').run(b.id);
      if (b.user_id && disableLogin) { q('UPDATE users SET active = 0 WHERE id = ?').run(b.user_id); q('DELETE FROM sessions WHERE user_id = ?').run(b.user_id); }
      if (!history) { q('DELETE FROM barbers WHERE id = ?').run(b.id); deleted = true; }
      else q('UPDATE barbers SET removed = 1, active = 0, user_id = CASE WHEN ? THEN NULL ELSE user_id END WHERE id = ?').run(disableLogin ? 1 : 0, b.id);
    });
    for (const x of upcoming) { slotsChanged(b.id, x.date); fire(() => notifier.bookingEvent('cancelled', x, { by: ctx.user.id })); }
    audit(ctx, 'barber.removed', `#${b.id} ${b.name} cancelled=${upcoming.length}${deleted ? ' deleted' : ' archived'}${b.user_id && disableLogin ? ' login disabled' : ''}`);
    events.emit('shop', {});
    return { ok: true, cancelled: upcoming.length, deleted };
  }

  function restoreBarber(ctx) {
    const b = barberRow(ctx.params.id);
    q('UPDATE barbers SET removed = 0, active = 0 WHERE id = ?').run(b.id);
    audit(ctx, 'barber.restored', `#${b.id} ${b.name}`);
    events.emit('shop', {});
    return { ok: true };
  }

  r.add('POST', '/api/owner/barbers', OWNER, createBarber);
  r.add('PATCH', '/api/owner/barbers/:id', OWNER, updateBarber);

  const svcFields = (body, cur = {}) => ({
    name: body.name !== undefined ? str(body.name, 'Service name', { max: 60 }) : cur.name,
    blurb: body.blurb !== undefined ? str(body.blurb, 'Description', { max: 160, required: false }) : cur.blurb ?? '',
    mins: body.mins !== undefined ? int(body.mins, 'Minutes', { min: 30, max: 240 }) : cur.mins,
    price: body.price !== undefined ? int(body.price, 'Price', { min: 0, max: 1_000_000 }) : cur.price,
    points: body.points !== undefined ? int(body.points, 'Points', { min: 0, max: 10_000 }) : cur.points,
    active: body.active !== undefined ? (bool(body.active) ? 1 : 0) : cur.active ?? 1,
  });
  shared('POST', '/api/owner/services', OWNER, '/api/admin/services', (ctx) => {
    const f = svcFields(ctx.body);
    if (f.mins % 30) throw bad('Minutes must be a multiple of 30.');
    if ([f.mins, f.price, f.points].some((x) => x === undefined)) throw bad('Fill in minutes, price and points.');
    const sort = q('SELECT COALESCE(MAX(sort), 0) + 1 AS n FROM services').get().n;
    const id = Number(q('INSERT INTO services (name, blurb, mins, price, points, active, sort) VALUES (?, ?, ?, ?, ?, ?, ?)').run(f.name, f.blurb, f.mins, f.price, f.points, f.active, sort).lastInsertRowid);
    audit(ctx, 'service.created', `#${id} ${f.name}`);
    events.emit('shop', {});
    return { id };
  });
  shared('PATCH', '/api/owner/services/:id', OWNER, '/api/admin/services/:id', (ctx) => {
    const cur = q('SELECT * FROM services WHERE id = ?').get(int(ctx.params.id, 'Service', { min: 1 }));
    if (!cur) throw notFound();
    const f = svcFields(ctx.body, cur);
    if (f.mins % 30) throw bad('Minutes must be a multiple of 30.');
    q('UPDATE services SET name = ?, blurb = ?, mins = ?, price = ?, points = ?, active = ? WHERE id = ?').run(f.name, f.blurb, f.mins, f.price, f.points, f.active, cur.id);
    audit(ctx, 'service.updated', `#${cur.id} ${f.name}`);
    events.emit('shop', {});
    return { ok: true };
  });

  shared('POST', '/api/owner/rewards', OWNER, '/api/admin/rewards', (ctx) => {
    const name = str(ctx.body.name, 'Reward', { max: 60 }), cost = int(ctx.body.cost, 'Points needed', { min: 1, max: 100_000 });
    const id = Number(q('INSERT INTO rewards (name, cost) VALUES (?, ?)').run(name, cost).lastInsertRowid);
    audit(ctx, 'reward.created', `#${id} ${name}`);
    return { id };
  });
  shared('PATCH', '/api/owner/rewards/:id', OWNER, '/api/admin/rewards/:id', (ctx) => {
    const cur = q('SELECT * FROM rewards WHERE id = ?').get(int(ctx.params.id, 'Reward', { min: 1 }));
    if (!cur) throw notFound();
    const name = ctx.body.name !== undefined ? str(ctx.body.name, 'Reward', { max: 60 }) : cur.name;
    const cost = ctx.body.cost !== undefined ? int(ctx.body.cost, 'Points needed', { min: 1, max: 100_000 }) : cur.cost;
    const active = ctx.body.active !== undefined ? (bool(ctx.body.active) ? 1 : 0) : cur.active;
    q('UPDATE rewards SET name = ?, cost = ?, active = ? WHERE id = ?').run(name, cost, active, cur.id);
    audit(ctx, 'reward.updated', `#${cur.id} ${name}`);
    return { ok: true };
  });

  shared('GET', '/api/owner/customers', OWNER, '/api/admin/customers', (ctx) => {
    const term = str(ctx.query.get('q') || '', 'Search', { max: 60, required: false });
    const like = '%' + term.replace(/[\\%_]/g, (c) => '\\' + c) + '%';
    const rows = q(`SELECT u.id, u.name, u.email, u.phone, u.created_at,
        (SELECT COALESCE(SUM(delta), 0) FROM points p WHERE p.customer_id = u.id) AS balance,
        (SELECT COUNT(*) FROM bookings b WHERE b.customer_id = u.id AND b.status = 'completed') AS visits
      FROM users u WHERE u.role = 'customer' AND u.active = 1
        AND (u.name LIKE ? ESCAPE '\\' OR u.email LIKE ? ESCAPE '\\' OR u.phone LIKE ? ESCAPE '\\')
      ORDER BY u.name LIMIT 50`).all(like, like, like);
    return { customers: rows };
  });

  shared('GET', '/api/owner/customers/:id', OWNER, '/api/admin/customers/:id', (ctx) => {
    const u = q("SELECT id, name, email, phone, created_at FROM users WHERE id = ? AND role = 'customer'").get(int(ctx.params.id, 'Customer', { min: 1 }));
    if (!u) throw notFound();
    return {
      customer: { ...u, balance: balance(u.id) },
      bookings: q(BOOKING_SELECT + ' WHERE b.customer_id = ? ORDER BY b.date DESC, b.start_min DESC LIMIT 50').all(u.id).map(serialBooking),
      ledger: q('SELECT delta, kind, label, created_at AS at FROM points WHERE customer_id = ? ORDER BY id DESC LIMIT 50').all(u.id),
    };
  });

  shared('POST', '/api/owner/customers/:id/points', OWNER, '/api/admin/customers/:id/points', (ctx) => {
    const u = q("SELECT id, name FROM users WHERE id = ? AND role = 'customer'").get(int(ctx.params.id, 'Customer', { min: 1 }));
    if (!u) throw notFound();
    const delta = int(ctx.body.delta, 'Points', { min: -100_000, max: 100_000 });
    if (!delta) throw bad('Enter a number of points other than zero.');
    const label = str(ctx.body.reason, 'Reason', { max: 80, required: false }) || 'Adjusted by the shop';
    if (balance(u.id) + delta < 0) throw conflict('That would take the balance below zero.');
    q("INSERT INTO points (customer_id, delta, kind, label, created_by) VALUES (?, ?, 'adjust', ?, ?)").run(u.id, delta, label, ctx.user.id);
    audit(ctx, 'points.adjusted', `${u.id} ${delta} ${label}`);
    return { balance: balance(u.id) };
  });

  shared('GET', '/api/owner/redemptions', OWNER, '/api/admin/redemptions', () => ({
    redemptions: q(`SELECT r.id, r.code, r.reward, r.cost, r.status, r.created_at AS at, u.id AS customerId, u.name, u.phone,
      (SELECT COALESCE(SUM(delta), 0) FROM points p WHERE p.customer_id = u.id) AS balance
      FROM redemptions r JOIN users u ON u.id = r.customer_id ORDER BY (r.status = 'asked') DESC, r.id DESC LIMIT 100`).all(),
  }));

  shared('POST', '/api/owner/redemptions/:id/:decision', OWNER, '/api/admin/redemptions/:id/:decision', (ctx) => {
    const decision = ctx.params.decision;
    if (!['grant', 'reject'].includes(decision)) throw notFound();
    const x = q("SELECT * FROM redemptions WHERE id = ?").get(int(ctx.params.id, 'Request', { min: 1 }));
    if (!x || x.status !== 'asked') throw conflict('This request has already been handled.');
    tx(db, () => {
      if (decision === 'grant') {
        if (balance(x.customer_id) < x.cost) throw conflict('The customer no longer has enough points.');
        q("INSERT INTO points (customer_id, delta, kind, label, redemption_id, created_by) VALUES (?, ?, 'redeem', ?, ?, ?)").run(x.customer_id, -x.cost, x.reward, x.id, ctx.user.id);
      }
      q("UPDATE redemptions SET status = ?, decided_by = ?, decided_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?")
        .run(decision === 'grant' ? 'granted' : 'rejected', ctx.user.id, x.id);
    });
    audit(ctx, `reward.${decision}`, `${x.code}`);
    return { ok: true };
  });

  // ======================= admin panel =======================

  r.add('POST', '/api/admin/login', (ctx) => login(ctx, 'admin'));
  r.add('POST', '/api/admin/logout', ADMIN, (ctx) => { sessions.destroy(ctx.res, ctx, 'admin'); audit(ctx, 'admin.logout'); });
  r.add('GET', '/api/admin/me', (ctx) => {
    const s = sessions.load(ctx.req, 'admin');
    return s ? { user: s.user, csrf: s.csrf } : { user: null };
  });
  r.add('POST', '/api/admin/password', ADMIN, changePassword);

  r.add('GET', '/api/admin/stats', ADMIN, () => {
    const s = shop(), now = shopNow(s.tz);
    const byRole = Object.fromEntries(q('SELECT role, COUNT(*) AS n FROM users WHERE active = 1 GROUP BY role').all().map((x) => [x.role, x.n]));
    const byStatus = Object.fromEntries(q('SELECT status, COUNT(*) AS n FROM bookings GROUP BY status').all().map((x) => [x.status, x.n]));
    const from = addDays(now.date, -13);
    const daily = q("SELECT date, COUNT(*) AS n FROM bookings WHERE date BETWEEN ? AND ? AND status != 'cancelled' GROUP BY date").all(from, addDays(now.date, 7));
    const map = Object.fromEntries(daily.map((d) => [d.date, d.n]));
    const days = Array.from({ length: 21 }, (_, i) => { const d = addDays(from, i); return { date: d, n: map[d] || 0 }; });
    return {
      today: now, byRole, byStatus, days,
      sessions: q('SELECT COUNT(*) AS n FROM sessions WHERE expires_at > ?').get(Date.now()).n,
      locked: q('SELECT COUNT(*) AS n FROM users WHERE locked_until > ?').get(Date.now()).n,
      failed24h: q("SELECT COUNT(*) AS n FROM audit WHERE action LIKE '%login.failed' AND created_at > strftime('%Y-%m-%dT%H:%M:%fZ','now','-1 day')").get().n,
      revenue: q("SELECT COALESCE(SUM(price), 0) AS n FROM bookings WHERE status = 'completed'").get().n,
      shop: s,
    };
  });

  r.add('GET', '/api/admin/users', ADMIN, (ctx) => {
    const term = str(ctx.query.get('q') || '', 'Search', { max: 60, required: false });
    const role = ctx.query.get('role') || '';
    if (role && !['admin', 'owner', 'barber', 'customer'].includes(role)) throw bad('Unknown role.');
    const like = '%' + term.replace(/[\\%_]/g, (c) => '\\' + c) + '%';
    const users = q(`SELECT u.id, u.role, u.name, u.email, u.phone, u.active, u.locked_until > ? AS locked, u.must_change_password AS mustChange,
        u.created_at, u.last_login_at, b.id AS barberId,
        (SELECT COUNT(*) FROM sessions s WHERE s.user_id = u.id AND s.expires_at > ?) AS sessions
      FROM users u LEFT JOIN barbers b ON b.user_id = u.id
      WHERE (? = '' OR u.role = ?) AND (u.name LIKE ? ESCAPE '\\' OR u.email LIKE ? ESCAPE '\\' OR u.phone LIKE ? ESCAPE '\\')
      ORDER BY u.id DESC LIMIT 200`).all(Date.now(), Date.now(), role, role, like, like, like);
    return { users };
  });

  r.add('POST', '/api/admin/users', ADMIN, async (ctx) => {
    const role = ctx.body.role;
    if (!['admin', 'owner', 'barber', 'customer'].includes(role)) throw bad('Pick a role.');
    const name = str(ctx.body.name, 'Name', { min: 2, max: 60 }), ph = phone(ctx.body.phone, false);
    const id = await makeLogin(ctx, role, name, ctx.body.email, ctx.body.password, ph);
    if (role === 'barber') linkBarber(id, name, ctx.body.barberId);
    return { id };
  });

  function linkBarber(uid, name, barberId) {
    if (q('SELECT 1 FROM barbers WHERE user_id = ?').get(uid)) return;
    if (barberId) {
      const b = q('SELECT * FROM barbers WHERE id = ?').get(int(barberId, 'Barber', { min: 1 }));
      if (!b) throw notFound('Barber not found.');
      if (b.user_id) throw conflict('That barber already has a login.');
      if (b.removed) throw conflict('That barber was removed. Restore them first.');
      q('UPDATE barbers SET user_id = ? WHERE id = ?').run(uid, b.id);
    } else {
      const sort = q('SELECT COALESCE(MAX(sort), 0) + 1 AS n FROM barbers').get().n;
      q('INSERT INTO barbers (user_id, name, sort) VALUES (?, ?, ?)').run(uid, name, sort);
    }
    events.emit('shop', {});
  }

  r.add('GET', '/api/admin/barbers', ADMIN, () => {
    const now = shopNow(shop().tz);
    return {
      barbers: q(`SELECT b.id, b.name, b.bio, b.active, b.removed, b.sort, b.user_id AS userId, u.email AS login, u.active AS loginActive,
          (SELECT COUNT(*) FROM bookings x WHERE x.barber_id = b.id AND x.status = 'booked' AND (x.date > ? OR (x.date = ? AND x.start_min > ?))) AS upcoming,
          (SELECT COUNT(*) FROM bookings x WHERE x.barber_id = b.id AND x.status = 'completed') AS done
        FROM barbers b LEFT JOIN users u ON u.id = b.user_id ORDER BY b.removed, b.sort, b.id`).all(now.date, now.date, now.min),
    };
  });
  r.add('POST', '/api/admin/barbers', ADMIN, createBarber);
  r.add('PATCH', '/api/admin/barbers/:id', ADMIN, updateBarber);
  r.add('POST', '/api/admin/barbers/:id/remove', ADMIN, removeBarber);
  r.add('POST', '/api/admin/barbers/:id/restore', ADMIN, restoreBarber);

  r.add('PATCH', '/api/admin/users/:id', ADMIN, (ctx) => {
    const u = q('SELECT * FROM users WHERE id = ?').get(int(ctx.params.id, 'User', { min: 1 }));
    if (!u) throw notFound();
    const self = u.id === ctx.user.id, b = ctx.body;
    const role = b.role !== undefined ? b.role : u.role;
    if (!['admin', 'owner', 'barber', 'customer'].includes(role)) throw bad('Unknown role.');
    const active = b.active !== undefined ? (bool(b.active) ? 1 : 0) : u.active;
    if (self && (role !== 'admin' || !active)) throw conflict('You cannot remove your own admin access.');
    if (u.role === 'admin' && (role !== 'admin' || !active)) {
      const admins = q("SELECT COUNT(*) AS n FROM users WHERE role = 'admin' AND active = 1").get().n;
      if (admins <= 1) throw conflict('Keep at least one active admin.');
    }
    const name = b.name !== undefined ? str(b.name, 'Name', { min: 2, max: 60 }) : u.name;
    const ph = b.phone !== undefined ? phone(b.phone, false) : u.phone;
    const em = b.email !== undefined ? email(b.email) : u.email;
    if (em !== u.email && q('SELECT 1 FROM users WHERE email = ? AND id != ?').get(em, u.id)) throw conflict('That email already has an account.');
    tx(db, () => {
      q('UPDATE users SET role = ?, active = ?, name = ?, phone = ?, email = ? WHERE id = ?').run(role, active, name, ph, em, u.id);
      if (b.unlock) q('UPDATE users SET failed_logins = 0, locked_until = 0 WHERE id = ?').run(u.id);
      if (role !== u.role || !active) q('DELETE FROM sessions WHERE user_id = ?').run(u.id);
      if (u.role === 'barber' && role !== 'barber') q('UPDATE barbers SET user_id = NULL WHERE user_id = ?').run(u.id);
      if (role === 'barber') { linkBarber(u.id, name, b.barberId); q('UPDATE barbers SET name = ? WHERE user_id = ?').run(name, u.id); }
    });
    audit(ctx, 'user.updated', `#${u.id} role=${role} active=${active}${b.unlock ? ' unlocked' : ''}`);
    return { ok: true };
  });

  r.add('POST', '/api/admin/users/:id/password', ADMIN, async (ctx) => {
    const u = q('SELECT * FROM users WHERE id = ?').get(int(ctx.params.id, 'User', { min: 1 }));
    if (!u || !u.active) throw notFound();
    const pw = password(ctx.body.password);
    q('UPDATE users SET password_hash = ?, must_change_password = ?, failed_logins = 0, locked_until = 0 WHERE id = ?')
      .run(await hashPassword(pw), u.id === ctx.user.id ? 0 : 1, u.id);
    q('DELETE FROM sessions WHERE user_id = ? AND token_hash != ?').run(u.id, ctx.session.hash);
    audit(ctx, 'user.password.reset', `#${u.id}`);
    return { ok: true };
  });

  r.add('POST', '/api/admin/users/:id/signout', ADMIN, (ctx) => {
    const id = int(ctx.params.id, 'User', { min: 1 });
    const n = q('DELETE FROM sessions WHERE user_id = ? AND token_hash != ?').run(id, ctx.session.hash).changes;
    audit(ctx, 'user.signed.out', `#${id} ${n}`);
    return { ended: Number(n) };
  });

  r.add('POST', '/api/admin/users/:id/delete', ADMIN, (ctx) => {
    const u = q('SELECT * FROM users WHERE id = ?').get(int(ctx.params.id, 'User', { min: 1 }));
    if (!u) throw notFound();
    if (u.id === ctx.user.id) throw conflict('You cannot delete your own account here.');
    if (u.role === 'admin' && q("SELECT COUNT(*) AS n FROM users WHERE role = 'admin' AND active = 1").get().n <= 1) throw conflict('Keep at least one active admin.');
    audit(ctx, 'user.deleted', `#${u.id} ${u.role}`);
    anonymize(u.id);
    return { ok: true };
  });

  r.add('GET', '/api/admin/bookings', ADMIN, (ctx) => {
    const s = shop(), now = shopNow(s.tz);
    const from = ctx.query.get('from') || addDays(now.date, -7), to = ctx.query.get('to') || addDays(now.date, 14);
    if (!isDate(from) || !isDate(to)) throw bad('Dates must look like 2026-01-31.');
    return { bookings: q(BOOKING_STAFF_SELECT + ' WHERE b.date BETWEEN ? AND ? ORDER BY b.date, b.start_min LIMIT 1000').all(from, to).map(serialBooking) };
  });

  r.add('POST', '/api/admin/bookings/:id/cancel', ADMIN, (ctx) => {
    const b = getBooking(ctx.params.id);
    if (b.status !== 'booked') throw conflict('This booking is no longer active.');
    cancelBooking(b);
    fire(() => notifier.bookingEvent('cancelled', b, { by: ctx.user.id }));
    audit(ctx, 'booking.cancelled', `#${b.id} by admin`);
    return { ok: true };
  });

  r.add('GET', '/api/admin/audit', ADMIN, (ctx) => {
    const term = str(ctx.query.get('q') || '', 'Search', { max: 60, required: false });
    const like = '%' + term.replace(/[\\%_]/g, (c) => '\\' + c) + '%';
    return {
      audit: q(`SELECT a.id, a.action, a.detail, a.ip, a.created_at AS at, u.email
        FROM audit a LEFT JOIN users u ON u.id = a.user_id
        WHERE a.action LIKE ? ESCAPE '\\' OR a.detail LIKE ? ESCAPE '\\' OR COALESCE(u.email, '') LIKE ? ESCAPE '\\'
        ORDER BY a.id DESC LIMIT 300`).all(like, like, like),
    };
  });

  r.add('GET', '/api/admin/shop', ADMIN, () => ({ shop: shop() }));
  r.add('PUT', '/api/admin/shop', ADMIN, updateShop);

  r.add('POST', '/api/admin/backup', ADMIN, (ctx) => {
    rate(ctx, 'backup', 5, 60 * 60_000);
    const file = app.config.dbFile;
    if (file === ':memory:') throw conflict('No database file to back up.');
    const dir = path.join(path.dirname(file), 'backups');
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const name = `barber-${new Date().toISOString().replace(/[:.]/g, '-')}.db`;
    db.prepare('VACUUM INTO ?').run(path.join(dir, name));
    audit(ctx, 'backup.created', name);
    return { file: name };
  });
}
