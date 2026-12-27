import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id            INTEGER PRIMARY KEY,
  role          TEXT NOT NULL CHECK (role IN ('admin','owner','barber','customer')),
  name          TEXT NOT NULL,
  email         TEXT NOT NULL UNIQUE COLLATE NOCASE,
  phone         TEXT NOT NULL DEFAULT '',
  password_hash TEXT NOT NULL,
  active        INTEGER NOT NULL DEFAULT 1,
  failed_logins INTEGER NOT NULL DEFAULT 0,
  locked_until  INTEGER NOT NULL DEFAULT 0,
  must_change_password INTEGER NOT NULL DEFAULT 0,
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  last_login_at TEXT
);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash  TEXT PRIMARY KEY,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  scope       TEXT NOT NULL CHECK (scope IN ('app','admin')),
  csrf        TEXT NOT NULL,
  created_at  INTEGER NOT NULL,
  last_seen   INTEGER NOT NULL,
  expires_at  INTEGER NOT NULL,
  ip          TEXT NOT NULL DEFAULT '',
  user_agent  TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user_id);

CREATE TABLE IF NOT EXISTS shop (
  id           INTEGER PRIMARY KEY CHECK (id = 1),
  name         TEXT NOT NULL,
  tagline      TEXT NOT NULL DEFAULT '',
  address      TEXT NOT NULL DEFAULT '',
  phone        TEXT NOT NULL DEFAULT '',
  email        TEXT NOT NULL DEFAULT '',
  open_min     INTEGER NOT NULL,
  close_min    INTEGER NOT NULL,
  closed_days  TEXT NOT NULL DEFAULT '[]',
  tz           TEXT NOT NULL,
  currency     TEXT NOT NULL DEFAULT 'Rs',
  step_min     INTEGER NOT NULL DEFAULT 30,
  booking_days INTEGER NOT NULL DEFAULT 21,
  cancel_hours INTEGER NOT NULL DEFAULT 1,
  max_upcoming INTEGER NOT NULL DEFAULT 3,
  notice       TEXT NOT NULL DEFAULT '',
  paused       INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS barbers (
  id      INTEGER PRIMARY KEY,
  user_id INTEGER UNIQUE REFERENCES users(id) ON DELETE SET NULL,
  name    TEXT NOT NULL,
  bio     TEXT NOT NULL DEFAULT '',
  active  INTEGER NOT NULL DEFAULT 1,
  sort    INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS services (
  id     INTEGER PRIMARY KEY,
  name   TEXT NOT NULL,
  blurb  TEXT NOT NULL DEFAULT '',
  mins   INTEGER NOT NULL,
  price  INTEGER NOT NULL,
  points INTEGER NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1,
  sort   INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS rewards (
  id     INTEGER PRIMARY KEY,
  name   TEXT NOT NULL,
  cost   INTEGER NOT NULL CHECK (cost > 0),
  active INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS bookings (
  id          INTEGER PRIMARY KEY,
  ref         TEXT NOT NULL UNIQUE,
  customer_id INTEGER NOT NULL REFERENCES users(id),
  barber_id   INTEGER NOT NULL REFERENCES barbers(id),
  service_id  INTEGER NOT NULL REFERENCES services(id),
  service     TEXT NOT NULL,
  date        TEXT NOT NULL,
  start_min   INTEGER NOT NULL,
  mins        INTEGER NOT NULL,
  price       INTEGER NOT NULL,
  points      INTEGER NOT NULL,
  note        TEXT NOT NULL DEFAULT '',
  status      TEXT NOT NULL DEFAULT 'booked' CHECK (status IN ('booked','completed','noshow','cancelled')),
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS bookings_day ON bookings(date, barber_id);
CREATE INDEX IF NOT EXISTS bookings_customer ON bookings(customer_id);

-- One row per barber per time step. The primary key is what makes double booking impossible.
CREATE TABLE IF NOT EXISTS slots (
  barber_id  INTEGER NOT NULL REFERENCES barbers(id),
  date       TEXT NOT NULL,
  minute     INTEGER NOT NULL,
  booking_id INTEGER REFERENCES bookings(id) ON DELETE CASCADE,
  block_id   INTEGER REFERENCES blocks(id) ON DELETE CASCADE,
  PRIMARY KEY (barber_id, date, minute)
);

CREATE TABLE IF NOT EXISTS blocks (
  id         INTEGER PRIMARY KEY,
  barber_id  INTEGER NOT NULL REFERENCES barbers(id),
  date       TEXT NOT NULL,
  start_min  INTEGER NOT NULL,
  mins       INTEGER NOT NULL,
  reason     TEXT NOT NULL DEFAULT '',
  created_by INTEGER REFERENCES users(id)
);

CREATE TABLE IF NOT EXISTS points (
  id            INTEGER PRIMARY KEY,
  customer_id   INTEGER NOT NULL REFERENCES users(id),
  delta         INTEGER NOT NULL,
  kind          TEXT NOT NULL CHECK (kind IN ('visit','redeem','adjust')),
  label         TEXT NOT NULL,
  booking_id    INTEGER UNIQUE REFERENCES bookings(id),
  redemption_id INTEGER UNIQUE REFERENCES redemptions(id),
  created_by    INTEGER REFERENCES users(id),
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS points_customer ON points(customer_id);

CREATE TABLE IF NOT EXISTS redemptions (
  id          INTEGER PRIMARY KEY,
  code        TEXT NOT NULL UNIQUE,
  customer_id INTEGER NOT NULL REFERENCES users(id),
  reward_id   INTEGER NOT NULL REFERENCES rewards(id),
  reward      TEXT NOT NULL,
  cost        INTEGER NOT NULL,
  status      TEXT NOT NULL DEFAULT 'asked' CHECK (status IN ('asked','granted','rejected','cancelled')),
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  decided_by  INTEGER REFERENCES users(id),
  decided_at  TEXT
);

CREATE TABLE IF NOT EXISTS audit (
  id         INTEGER PRIMARY KEY,
  user_id    INTEGER,
  action     TEXT NOT NULL,
  detail     TEXT NOT NULL DEFAULT '',
  ip         TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS audit_time ON audit(created_at);
`;

export function openDb(file) {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000; PRAGMA synchronous = NORMAL;');
  db.exec(SCHEMA);
  migrate(db);
  seedShop(db);
  migrateShops(db);
  migratePayments(db);
  migrateFunnel(db);
  if (file !== ':memory:') { try { fs.chmodSync(file, 0o600); } catch { /* not fatal */ } }
  return db;
}

// Additions after the first release. Safe to run on every start, including on a live database.
function migrate(db) {
  const cols = (t) => new Set(db.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name));
  const add = (t, col, def) => { if (!cols(t).has(col)) db.exec(`ALTER TABLE ${t} ADD COLUMN ${col} ${def}`); };
  add('users', 'reminders', 'INTEGER NOT NULL DEFAULT 1');
  add('users', 'email_notes', 'INTEGER NOT NULL DEFAULT 1');
  add('shop', 'remind_days', 'INTEGER NOT NULL DEFAULT 20');
  add('barbers', 'removed', 'INTEGER NOT NULL DEFAULT 0');
  // Deals and promo codes: price is what the customer pays, list_price the menu price before the discount.
  add('bookings', 'list_price', 'INTEGER');
  add('bookings', 'discount', 'INTEGER NOT NULL DEFAULT 0');
  add('bookings', 'promo_id', 'INTEGER');
  add('bookings', 'promo_label', "TEXT NOT NULL DEFAULT ''");
  // Referrals: each customer has an invite code; both sides get points after the friend's first finished visit.
  add('users', 'ref_code', 'TEXT');
  add('users', 'referred_by', 'INTEGER');
  add('users', 'ref_paid', 'INTEGER NOT NULL DEFAULT 0');
  add('shop', 'ref_points', 'INTEGER NOT NULL DEFAULT 100');
  db.exec(`
    CREATE UNIQUE INDEX IF NOT EXISTS users_ref ON users(ref_code);
    CREATE INDEX IF NOT EXISTS users_referred ON users(referred_by);
    CREATE INDEX IF NOT EXISTS bookings_promo ON bookings(promo_id);
    -- A promo with a code is typed in at booking; one without a code is an automatic deal (e.g. quiet-hours discount).
    CREATE TABLE IF NOT EXISTS promos (
      id          INTEGER PRIMARY KEY,
      code        TEXT UNIQUE COLLATE NOCASE,
      name        TEXT NOT NULL,
      kind        TEXT NOT NULL CHECK (kind IN ('percent','amount')),
      value       INTEGER NOT NULL CHECK (value > 0),
      service_id  INTEGER REFERENCES services(id),
      days        TEXT NOT NULL DEFAULT '[]',
      from_min    INTEGER,
      to_min      INTEGER,
      starts      TEXT,
      ends        TEXT,
      max_uses    INTEGER NOT NULL DEFAULT 0,
      first_visit INTEGER NOT NULL DEFAULT 0,
      active      INTEGER NOT NULL DEFAULT 1,
      created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
    );
    CREATE TABLE IF NOT EXISTS gift_cards (
      id         INTEGER PRIMARY KEY,
      code       TEXT NOT NULL UNIQUE,
      amount     INTEGER NOT NULL CHECK (amount > 0),
      balance    INTEGER NOT NULL CHECK (balance >= 0),
      buyer      TEXT NOT NULL DEFAULT '',
      recipient  TEXT NOT NULL DEFAULT '',
      note       TEXT NOT NULL DEFAULT '',
      expires    TEXT,
      active     INTEGER NOT NULL DEFAULT 1,
      created_by INTEGER REFERENCES users(id),
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
    );
    CREATE TABLE IF NOT EXISTS gift_moves (
      id         INTEGER PRIMARY KEY,
      card_id    INTEGER NOT NULL REFERENCES gift_cards(id),
      kind       TEXT NOT NULL CHECK (kind IN ('issue','use','void')),
      delta      INTEGER NOT NULL,
      booking_id INTEGER REFERENCES bookings(id),
      note       TEXT NOT NULL DEFAULT '',
      created_by INTEGER REFERENCES users(id),
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
    );
    CREATE INDEX IF NOT EXISTS gift_moves_card ON gift_moves(card_id);
    -- Customers waiting for a time to open up on a full day. barber_id NULL means any barber.
    CREATE TABLE IF NOT EXISTS waitlist (
      id          INTEGER PRIMARY KEY,
      customer_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      barber_id   INTEGER REFERENCES barbers(id),
      service_id  INTEGER NOT NULL REFERENCES services(id),
      date        TEXT NOT NULL,
      notified_at TEXT,
      created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
    );
    CREATE INDEX IF NOT EXISTS waitlist_day ON waitlist(date);
  `);
  db.exec(`
    CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS push_subs (
      id INTEGER PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      endpoint TEXT NOT NULL UNIQUE,
      p256dh TEXT NOT NULL,
      auth TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
    );
    CREATE INDEX IF NOT EXISTS push_subs_user ON push_subs(user_id);
    CREATE TABLE IF NOT EXISTS notifications (
      id INTEGER PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      body TEXT NOT NULL,
      url TEXT NOT NULL DEFAULT '/app',
      read_at TEXT,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
    );
    CREATE INDEX IF NOT EXISTS notifications_user ON notifications(user_id, id);
    -- One row per message already sent by the scheduler, so nothing is sent twice.
    CREATE TABLE IF NOT EXISTS notify_log (key TEXT PRIMARY KEY, at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')));
  `);
}

// ---------- many shops ----------
// The original `shop` table can only ever hold one row (id = 1), so shops live in a new `shops` table. Shop 1 is copied
// from the old row once, and the old row is kept and mirrored so an older release still starts against this database.
// Every shop-owned table gets shop_id NOT NULL DEFAULT 1: existing rows land in shop 1 with no rewrite, and a row
// written without a shop (only an older release would do that) also lands in shop 1. New code always sets it.
// SQLite refuses REFERENCES on an added column that has a non-NULL default, so the app checks the link itself.
export const SHOP_TABLES = ['barbers', 'services', 'rewards', 'bookings', 'blocks', 'points', 'redemptions', 'promos', 'gift_cards', 'waitlist'];

function migrateShops(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS shops (
      id           INTEGER PRIMARY KEY,
      slug         TEXT NOT NULL UNIQUE COLLATE NOCASE,
      active       INTEGER NOT NULL DEFAULT 1,
      name         TEXT NOT NULL,
      tagline      TEXT NOT NULL DEFAULT '',
      address      TEXT NOT NULL DEFAULT '',
      phone        TEXT NOT NULL DEFAULT '',
      email        TEXT NOT NULL DEFAULT '',
      open_min     INTEGER NOT NULL,
      close_min    INTEGER NOT NULL,
      closed_days  TEXT NOT NULL DEFAULT '[]',
      tz           TEXT NOT NULL DEFAULT 'Asia/Kathmandu',
      currency     TEXT NOT NULL DEFAULT 'Rs',
      step_min     INTEGER NOT NULL DEFAULT 30,
      booking_days INTEGER NOT NULL DEFAULT 21,
      cancel_hours INTEGER NOT NULL DEFAULT 1,
      max_upcoming INTEGER NOT NULL DEFAULT 3,
      notice       TEXT NOT NULL DEFAULT '',
      paused       INTEGER NOT NULL DEFAULT 0,
      remind_days  INTEGER NOT NULL DEFAULT 20,
      ref_points   INTEGER NOT NULL DEFAULT 100,
      created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
    );
  `);
  if (!db.prepare('SELECT 1 FROM shops').get()) {
    const s = db.prepare('SELECT * FROM shop WHERE id = 1').get();
    db.prepare(`INSERT INTO shops (id, slug, name, tagline, address, phone, email, open_min, close_min, closed_days, tz, currency,
        step_min, booking_days, cancel_hours, max_upcoming, notice, paused, remind_days, ref_points)
      VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(slugify(s.name) || 'main', s.name, s.tagline, s.address, s.phone, s.email,
      s.open_min, s.close_min, s.closed_days, s.tz, s.currency, s.step_min, s.booking_days, s.cancel_hours, s.max_upcoming, s.notice, s.paused, s.remind_days, s.ref_points);
  }
  const cols = (t) => new Set(db.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name));
  for (const t of SHOP_TABLES) if (!cols(t).has('shop_id')) db.exec(`ALTER TABLE ${t} ADD COLUMN shop_id INTEGER NOT NULL DEFAULT 1`);
  // users.shop_id: the shop an owner runs or a barber works at, or the shop a customer signed up through. Admins ignore it.
  if (!cols('users').has('shop_id')) db.exec('ALTER TABLE users ADD COLUMN shop_id INTEGER NOT NULL DEFAULT 1');
  db.exec(`
    CREATE INDEX IF NOT EXISTS users_shop ON users(shop_id, role);
    CREATE INDEX IF NOT EXISTS barbers_shop ON barbers(shop_id);
    CREATE INDEX IF NOT EXISTS services_shop ON services(shop_id);
    CREATE INDEX IF NOT EXISTS rewards_shop ON rewards(shop_id);
    CREATE INDEX IF NOT EXISTS bookings_shop_day ON bookings(shop_id, date);
    CREATE INDEX IF NOT EXISTS bookings_shop_status ON bookings(shop_id, status, date);
    CREATE INDEX IF NOT EXISTS points_shop_customer ON points(shop_id, customer_id);
    CREATE INDEX IF NOT EXISTS redemptions_shop ON redemptions(shop_id, status);
    CREATE INDEX IF NOT EXISTS promos_shop ON promos(shop_id);
    CREATE INDEX IF NOT EXISTS gift_cards_shop ON gift_cards(shop_id);
    CREATE INDEX IF NOT EXISTS waitlist_shop_day ON waitlist(shop_id, date);
  `);
}

// ---------- money ----------
// What each booking was charged and paid. Amounts are whole rupees in INTEGER columns, never floats.
// Every payment and refund is one row in `payments` (rows are only ever added); the booking keeps running totals
// and a status so lists stay fast. Bookings from before this existed keep payment_status 'unknown': nothing is guessed.
export const PAY_STATUSES = ['unknown', 'unpaid', 'partially_paid', 'paid', 'partially_refunded', 'refunded'];
export const PAY_METHODS = ['cash', 'card', 'esewa', 'khalti', 'fonepay', 'bank', 'gift_card', 'other'];
export const SOURCES = ['unknown', 'online', 'walk_in', 'phone', 'staff'];

// Phase 3: the booking funnel. Events hold no personal data: no user, IP, device or booking id, only the shop, the
// step, an anonymous per-tab visit id (made in the browser, forgotten when the tab closes) and where the visit came from.
export const EVENTS = ['shop_viewed', 'service_selected', 'time_selected', 'booking_confirmed', 'booking_completed'];
export const CHANNELS = ['direct', 'qr', 'campaign', 'social', 'search', 'referral'];
function migrateFunnel(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS events (
      id         INTEGER PRIMARY KEY,
      shop_id    INTEGER NOT NULL REFERENCES shops(id),
      name       TEXT NOT NULL CHECK (name IN (${EVENTS.map((e) => `'${e}'`).join(',')})),
      visit      TEXT,
      channel    TEXT NOT NULL DEFAULT 'direct' CHECK (channel IN (${CHANNELS.map((e) => `'${e}'`).join(',')})),
      source     TEXT,
      medium     TEXT,
      campaign   TEXT,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
    );
    CREATE UNIQUE INDEX IF NOT EXISTS events_once ON events(shop_id, visit, name);
    CREATE INDEX IF NOT EXISTS events_shop_time ON events(shop_id, name, created_at);
    CREATE INDEX IF NOT EXISTS events_time ON events(created_at);
    -- Named QR codes an owner prints (window poster, business card...). Scans arrive as ?qr=<code>.
    CREATE TABLE IF NOT EXISTS qr_links (
      id         INTEGER PRIMARY KEY,
      shop_id    INTEGER NOT NULL REFERENCES shops(id),
      label      TEXT NOT NULL,
      code       TEXT NOT NULL,
      active     INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
      UNIQUE (shop_id, code)
    );
  `);
  // Where each online booking came from. Older bookings stay NULL: not known.
  const have = new Set(db.prepare('PRAGMA table_info(bookings)').all().map((c) => c.name));
  for (const col of ['channel', 'campaign']) if (!have.has(col)) db.exec(`ALTER TABLE bookings ADD COLUMN ${col} TEXT`);
  db.exec('CREATE INDEX IF NOT EXISTS bookings_shop_created ON bookings(shop_id, created_at)');
  // Keep about 13 months of funnel events; reports never look further back than a year.
  db.prepare("DELETE FROM events WHERE created_at < strftime('%Y-%m-%dT%H:%M:%fZ','now','-400 days')").run();
}

function migratePayments(db) {
  const cols = new Set(db.prepare('PRAGMA table_info(bookings)').all().map((c) => c.name));
  const add = (col, def) => { if (!cols.has(col)) db.exec(`ALTER TABLE bookings ADD COLUMN ${col} ${def}`); };
  const list = (a) => a.map((x) => `'${x}'`).join(',');
  add('source', `TEXT NOT NULL DEFAULT 'unknown' CHECK (source IN (${list(SOURCES)}))`);
  add('payment_status', `TEXT NOT NULL DEFAULT 'unknown' CHECK (payment_status IN (${list(PAY_STATUSES)}))`);
  add('payment_method', 'TEXT');
  add('paid_amount', 'INTEGER NOT NULL DEFAULT 0');
  add('refunded_amount', 'INTEGER NOT NULL DEFAULT 0');
  // UTC times, like created_at. NULL means it has not happened, or happened before it was recorded.
  add('completed_at', 'TEXT');
  add('cancelled_at', 'TEXT');
  add('paid_at', 'TEXT');
  add('refunded_at', 'TEXT');
  db.exec(`
    CREATE TABLE IF NOT EXISTS payments (
      id         INTEGER PRIMARY KEY,
      shop_id    INTEGER NOT NULL REFERENCES shops(id),
      booking_id INTEGER NOT NULL REFERENCES bookings(id),
      kind       TEXT NOT NULL CHECK (kind IN ('payment','refund')),
      amount     INTEGER NOT NULL CHECK (amount > 0),
      method     TEXT NOT NULL CHECK (method IN (${list(PAY_METHODS)})),
      note       TEXT NOT NULL DEFAULT '',
      -- Sent by the page with each submission. A repeat of the same id (a double tap, a retry) records nothing new.
      request_id TEXT UNIQUE,
      created_by INTEGER REFERENCES users(id),
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
    );
    CREATE INDEX IF NOT EXISTS payments_shop_time ON payments(shop_id, created_at);
    CREATE INDEX IF NOT EXISTS payments_booking ON payments(booking_id);
    CREATE INDEX IF NOT EXISTS bookings_shop_pay ON bookings(shop_id, payment_status, date);
    -- What each shop owes the platform owner for using the app. Kept apart from the shops' own takings: no report of
    -- shop revenue reads this table, and only the admin can see it.
    CREATE TABLE IF NOT EXISTS platform_charges (
      id         INTEGER PRIMARY KEY,
      shop_id    INTEGER NOT NULL REFERENCES shops(id),
      kind       TEXT NOT NULL CHECK (kind IN ('charge','payment','credit')),
      amount     INTEGER NOT NULL CHECK (amount > 0),
      period     TEXT NOT NULL DEFAULT '',
      note       TEXT NOT NULL DEFAULT '',
      created_by INTEGER REFERENCES users(id),
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
    );
    CREATE INDEX IF NOT EXISTS platform_charges_shop ON platform_charges(shop_id, created_at);
    CREATE INDEX IF NOT EXISTS bookings_shop_customer ON bookings(shop_id, customer_id, status, date);
  `);
}

export function slugify(s) {
  return String(s || '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
}

// Runs fn inside one write transaction; any throw rolls everything back.
export function tx(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const out = fn();
    db.exec('COMMIT');
    return out;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

// The shop, menu and rewards from the original Iris Salon app. No people's accounts are seeded.
function seedShop(db) {
  if (db.prepare('SELECT 1 FROM shop WHERE id = 1').get()) return;
  tx(db, () => {
    db.prepare(`INSERT INTO shop (id, name, tagline, address, phone, email, open_min, close_min, closed_days, tz, currency)
      VALUES (1, 'Iris Salon', 'Sharp cuts. Clean fades. Proper shaves.', 'Kathmandu, Nepal', '', '', 540, 1140, '[]', 'Asia/Kathmandu', 'Rs')`).run();
    const b = db.prepare('INSERT INTO barbers (name, bio, sort) VALUES (?, ?, ?)');
    b.run('Rajan', 'Head barber. Skin fades and classic scissor cuts.', 1);
    b.run('Suman', 'Beard sculpting and hot-towel shaves.', 2);
    b.run('Bikash', 'Textured crops, kids cuts and modern styles.', 3);
    const s = db.prepare('INSERT INTO services (name, blurb, mins, price, points, sort) VALUES (?, ?, ?, ?, ?, ?)');
    s.run('Haircut', 'Consultation, wash, cut and style.', 30, 500, 40, 1);
    s.run('Beard trim', 'Shape, line-up and hot towel finish.', 30, 300, 25, 2);
    s.run('Haircut and beard', 'The full service, cut plus beard.', 60, 700, 65, 3);
    s.run('Hot towel shave', 'Straight razor shave with hot towels.', 30, 400, 30, 4);
    const r = db.prepare('INSERT INTO rewards (name, cost) VALUES (?, ?)');
    r.run('Free beard trim', 150);
    r.run('Free haircut', 300);
    r.run('Free haircut and beard', 500);
  });
}
