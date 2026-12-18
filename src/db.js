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
