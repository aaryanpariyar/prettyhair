-- Milestone 3: the business app. Shop money in paisa, presets, team modes and roles, a richer menu, retail
-- products, a customer record per business, check-in stages, recurring bookings and checkout.

-- ---------- shop money is integer paisa (NPR x 100) from here on, like the platform's ----------
UPDATE services SET price = price * 100;
UPDATE bookings SET price = price * 100, list_price = list_price * 100, discount = discount * 100,
  paid_amount = paid_amount * 100, refunded_amount = refunded_amount * 100;
UPDATE payments SET amount = amount * 100;
UPDATE gift_cards SET amount = amount * 100, balance = balance * 100;
UPDATE gift_moves SET delta = delta * 100;
UPDATE promos SET value = value * 100 WHERE kind = 'amount';

-- ---------- presets: what a new business starts with, editable as data ----------
CREATE TABLE presets (
  code citext PRIMARY KEY,
  name text NOT NULL,
  sort integer NOT NULL DEFAULT 0,
  data jsonb NOT NULL
);
INSERT INTO presets (code, name, sort, data) VALUES
  ('barbershop', 'Barbershop', 1, '{"word": "customer", "teamMode": "team", "rules": {"step": 15, "buffer": 0, "cancelHours": 1}, "reminderHours": 2, "modules": ["walk_ins", "loyalty", "referrals"], "loyalty": {"on": true, "rewards": [{"name": "Free haircut", "cost": 300}]}, "referral": {"on": true, "points": 100}, "categories": [{"name": "Hair", "services": [{"name": "Haircut", "mins": 30, "price": 50000}, {"name": "Kids cut", "mins": 20, "price": 30000}, {"name": "Hair colour", "mins": 60, "price": 150000}]}, {"name": "Beard and shave", "services": [{"name": "Beard trim", "mins": 15, "price": 25000}, {"name": "Haircut + beard", "mins": 45, "price": 70000}, {"name": "Shave", "mins": 20, "price": 30000}]}], "goals": [{"metric": "revenue", "period": "month", "note": "Set after your first month"}, {"metric": "bookings", "period": "week"}]}'),
  ('salon', 'Unisex salon', 2, '{"word": "client", "teamMode": "team", "rules": {"step": 15, "buffer": 0, "cancelHours": 2}, "reminderHours": 2, "modules": ["walk_ins", "loyalty", "referrals", "packages", "retail", "staff_choice"], "loyalty": {"on": true, "rewards": [{"name": "Free haircut", "cost": 300}]}, "referral": {"on": true, "points": 100}, "categories": [{"name": "Hair", "services": [{"name": "Haircut", "mins": 30, "price": 60000}, {"name": "Blow-dry", "mins": 30, "price": 50000}, {"name": "Hair spa", "mins": 60, "price": 150000}, {"name": "Hair colour", "mins": 90, "price": 300000}, {"name": "Keratin", "mins": 150, "price": 800000}]}, {"name": "Face", "services": [{"name": "Threading", "mins": 15, "price": 15000}, {"name": "Facial", "mins": 60, "price": 200000}]}], "goals": [{"metric": "revenue", "period": "month", "note": "Set after your first month"}, {"metric": "bookings", "period": "week"}]}'),
  ('spa', 'Beauty parlour / spa', 3, '{"word": "client", "teamMode": "team", "rules": {"step": 30, "buffer": 15, "cancelHours": 24}, "reminderHours": 24, "modules": ["loyalty", "referrals", "gift_cards", "deposits", "packages"], "loyalty": {"on": true, "rewards": [{"name": "Free facial", "cost": 300}]}, "referral": {"on": true, "points": 100}, "categories": [{"name": "Face", "services": [{"name": "Facial", "mins": 60, "price": 200000}]}, {"name": "Body", "services": [{"name": "Waxing", "mins": 45, "price": 120000}, {"name": "Massage", "mins": 60, "price": 250000}]}, {"name": "Hands and feet", "services": [{"name": "Manicure", "mins": 45, "price": 80000}, {"name": "Pedicure", "mins": 60, "price": 100000}]}, {"name": "Bridal", "services": [{"name": "Bridal makeup trial", "mins": 90, "price": 500000}, {"name": "Bridal makeup (event)", "mins": 180, "price": 2500000}]}], "goals": [{"metric": "revenue", "period": "month", "note": "Set after your first month"}, {"metric": "bookings", "period": "week"}]}'),
  ('nails', 'Nail studio', 4, '{"word": "client", "teamMode": "reception", "rules": {"step": 15, "buffer": 0, "cancelHours": 4}, "reminderHours": 4, "modules": ["loyalty", "gallery", "deposits"], "loyalty": {"on": true, "rewards": [{"name": "Free gel polish", "cost": 300}]}, "referral": {"on": false, "points": 100}, "categories": [{"name": "Nails", "services": [{"name": "Gel polish", "mins": 45, "price": 120000}, {"name": "Extensions", "mins": 90, "price": 300000}, {"name": "Nail art", "mins": 30, "price": 80000}, {"name": "Removal", "mins": 20, "price": 40000}]}], "goals": [{"metric": "revenue", "period": "month", "note": "Set after your first month"}, {"metric": "bookings", "period": "week"}]}'),
  ('dental', 'Dental clinic', 5, '{"word": "patient", "teamMode": "team", "rules": {"step": 15, "buffer": 5, "cancelHours": 24}, "reminderHours": 24, "modules": ["patient_notes", "follow_ups"], "loyalty": {"on": false, "rewards": []}, "referral": {"on": false, "points": 100}, "categories": [{"name": "Dental", "services": [{"name": "Consultation", "mins": 15, "price": 50000}, {"name": "Cleaning", "mins": 30, "price": 150000}, {"name": "Filling", "mins": 45, "price": 250000}, {"name": "Root canal sitting", "mins": 60, "price": 500000}, {"name": "Follow-up", "mins": 15, "price": 30000}]}], "goals": [{"metric": "revenue", "period": "month", "note": "Set after your first month"}, {"metric": "bookings", "period": "week"}]}'),
  ('physio', 'Physiotherapy', 6, '{"word": "patient", "teamMode": "team", "rules": {"step": 15, "buffer": 0, "cancelHours": 12}, "reminderHours": 24, "modules": ["recurring", "session_packs"], "loyalty": {"on": false, "rewards": []}, "referral": {"on": false, "points": 100}, "categories": [{"name": "Physiotherapy", "services": [{"name": "Assessment", "mins": 45, "price": 150000}, {"name": "Session", "mins": 30, "price": 100000}, {"name": "Home visit", "mins": 60, "price": 250000}]}], "goals": [{"metric": "revenue", "period": "month", "note": "Set after your first month"}, {"metric": "bookings", "period": "week"}]}'),
  ('skin', 'Skin / aesthetics clinic', 7, '{"word": "patient", "teamMode": "team", "rules": {"step": 15, "buffer": 10, "cancelHours": 24}, "reminderHours": 24, "modules": ["photo_notes", "deposits", "packages"], "loyalty": {"on": false, "rewards": []}, "referral": {"on": false, "points": 100}, "categories": [{"name": "Skin", "services": [{"name": "Consultation", "mins": 20, "price": 80000}, {"name": "Peel", "mins": 45, "price": 400000}, {"name": "Laser session", "mins": 45, "price": 600000}, {"name": "Follow-up", "mins": 15, "price": 50000}]}], "goals": [{"metric": "revenue", "period": "month", "note": "Set after your first month"}, {"metric": "bookings", "period": "week"}]}'),
  ('gym', 'Gym / fitness', 8, '{"word": "member", "teamMode": "reception", "rules": {"step": 30, "buffer": 0, "cancelHours": 2}, "reminderHours": 24, "modules": ["memberships", "class_capacity", "check_in", "renewal_reminders"], "loyalty": {"on": false, "rewards": []}, "referral": {"on": false, "points": 100}, "categories": [{"name": "Membership", "services": [{"name": "Monthly membership", "mins": 60, "price": 300000}, {"name": "Trial day", "mins": 60, "price": 30000}]}, {"name": "Training", "services": [{"name": "Personal training session", "mins": 60, "price": 100000}]}], "goals": [{"metric": "revenue", "period": "month", "note": "Set after your first month"}, {"metric": "bookings", "period": "week"}]}'),
  ('studio', 'Yoga / dance studio', 9, '{"word": "member", "teamMode": "team", "rules": {"step": 30, "buffer": 0, "cancelHours": 2}, "reminderHours": 4, "modules": ["class_capacity", "passes"], "loyalty": {"on": false, "rewards": []}, "referral": {"on": false, "points": 100}, "categories": [{"name": "Classes", "services": [{"name": "Group class", "mins": 60, "price": 50000}, {"name": "Private class", "mins": 60, "price": 200000}, {"name": "Monthly pass", "mins": 60, "price": 500000}]}], "goals": [{"metric": "revenue", "period": "month", "note": "Set after your first month"}, {"metric": "bookings", "period": "week"}]}'),
  ('tutor', 'Tutor / coaching centre', 10, '{"word": "student", "teamMode": "solo", "rules": {"step": 30, "buffer": 0, "cancelHours": 12}, "reminderHours": 24, "modules": ["recurring", "parent_phone", "fee_reminders"], "loyalty": {"on": false, "rewards": []}, "referral": {"on": false, "points": 100}, "categories": [{"name": "Classes", "services": [{"name": "One-to-one class", "mins": 60, "price": 100000}, {"name": "Group batch", "mins": 90, "price": 60000}, {"name": "Mock test", "mins": 120, "price": 50000}]}], "goals": [{"metric": "revenue", "period": "month", "note": "Set after your first month"}, {"metric": "bookings", "period": "week"}]}'),
  ('custom', 'Custom', 11, '{"word": "customer", "teamMode": "solo", "rules": {"step": 30, "buffer": 0, "cancelHours": 1}, "reminderHours": 2, "modules": [], "loyalty": {"on": false, "rewards": []}, "referral": {"on": false, "points": 100}, "categories": [], "goals": [{"metric": "revenue", "period": "month", "note": "Set after your first month"}, {"metric": "bookings", "period": "week"}]}')
;

-- ---------- how each business runs ----------
ALTER TABLE shops
  ADD COLUMN preset      text,
  ADD COLUMN word        text NOT NULL DEFAULT 'customer' CHECK (word IN ('customer','client','patient','member','student')),
  ADD COLUMN team_mode   text NOT NULL DEFAULT 'team' CHECK (team_mode IN ('solo','reception','team')),
  -- What managers and receptionists may do. Owners may do everything; staff see their own day.
  ADD COLUMN perms       jsonb NOT NULL DEFAULT '{"manager": {"bookings": true, "customers": true, "checkout": true, "menu": true, "team": true, "settings": true, "finance": true, "marketing": true},
    "receptionist": {"bookings": true, "customers": true, "checkout": true, "menu": false, "team": false, "settings": false, "finance": false, "marketing": false}}',
  ADD COLUMN modules     text[] NOT NULL DEFAULT '{walk_ins,loyalty,referrals,retail}',
  ADD COLUMN buffer_min  integer NOT NULL DEFAULT 0 CHECK (buffer_min BETWEEN 0 AND 120),
  ADD COLUMN notice_min  integer NOT NULL DEFAULT 0 CHECK (notice_min BETWEEN 0 AND 10080),
  ADD COLUMN max_per_day integer NOT NULL DEFAULT 0 CHECK (max_per_day BETWEEN 0 AND 20),
  ADD COLUMN reminder_hours integer NOT NULL DEFAULT 2 CHECK (reminder_hours BETWEEN 0 AND 72);
UPDATE shops SET preset = 'barbershop';

ALTER TABLE users DROP CONSTRAINT users_role_check;
ALTER TABLE users ADD CONSTRAINT users_role_check CHECK (role IN ('admin','owner','manager','receptionist','barber','customer'));

-- A staff member's own working days and hours. NULL: the shop's.
ALTER TABLE barbers ADD COLUMN work jsonb;

-- ---------- menu ----------
CREATE TABLE service_categories (
  id      integer GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
  shop_id integer NOT NULL REFERENCES shops(id),
  name    text NOT NULL,
  name_ne text NOT NULL DEFAULT '',
  sort    integer NOT NULL DEFAULT 0
);
CREATE INDEX service_categories_shop ON service_categories(shop_id);
ALTER TABLE services
  ADD COLUMN category_id integer REFERENCES service_categories(id) ON DELETE SET NULL,
  ADD COLUMN name_ne     text NOT NULL DEFAULT '',
  ADD COLUMN price_max   integer,                        -- a price range: price is "from"
  ADD COLUMN online      boolean NOT NULL DEFAULT true,  -- bookable online, or at the counter only
  ADD COLUMN price_set   boolean NOT NULL DEFAULT true;  -- false: a preset's placeholder the owner has not confirmed
-- Who can do a service. No rows: everyone.
CREATE TABLE service_staff (
  service_id integer NOT NULL REFERENCES services(id) ON DELETE CASCADE,
  barber_id  integer NOT NULL REFERENCES barbers(id) ON DELETE CASCADE,
  shop_id    integer NOT NULL REFERENCES shops(id),
  PRIMARY KEY (service_id, barber_id)
);

CREATE TABLE products (
  id        integer GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
  shop_id   integer NOT NULL REFERENCES shops(id),
  name      text NOT NULL,
  price     integer NOT NULL CHECK (price >= 0),
  stock     integer NOT NULL DEFAULT 0,
  low_stock integer NOT NULL DEFAULT 3 CHECK (low_stock >= 0),
  active    boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX products_shop ON products(shop_id);

-- ---------- customers: one record per person per business ----------
-- Every person is a users row (walk-ins get one that cannot sign in), so bookings keep a single customer link.
-- What a business knows about them (its own copy of name and phone, birthday, notes, tags) lives here.
CREATE TABLE customers (
  id         integer GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
  shop_id    integer NOT NULL REFERENCES shops(id),
  user_id    integer NOT NULL REFERENCES users(id),
  name       text NOT NULL,
  phone      text NOT NULL DEFAULT '',
  birthday   date,
  gender     text NOT NULL DEFAULT '' CHECK (gender IN ('','female','male','other')),
  notes      text NOT NULL DEFAULT '',
  tags       text[] NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (shop_id, user_id)
);
CREATE UNIQUE INDEX customers_phone ON customers(shop_id, phone) WHERE phone <> '';
-- Everyone a shop already knows: signed up through it, booked there, or holds its points. A phone number that
-- several of them share stays with the first; the others keep it on their account but not on this record.
INSERT INTO customers (shop_id, user_id, name, phone, created_at)
SELECT shop_id, id, name, CASE WHEN rn = 1 THEN phone ELSE '' END, created_at FROM (
  SELECT k.shop_id, u.id, u.name, u.phone, u.created_at,
    row_number() OVER (PARTITION BY k.shop_id, NULLIF(u.phone, '') ORDER BY u.id) AS rn
  FROM users u JOIN (
    SELECT id AS uid, shop_id FROM users WHERE role = 'customer'
    UNION SELECT customer_id, shop_id FROM bookings
    UNION SELECT customer_id, shop_id FROM points
  ) k ON k.uid = u.id WHERE u.role = 'customer'
) x;

-- ---------- bookings: arrival and service stages, and repeating bookings ----------
ALTER TABLE bookings
  ADD COLUMN arrived_at timestamptz,
  ADD COLUMN started_at timestamptz,
  ADD COLUMN series     text;  -- bookings made together as "every week" share this
CREATE INDEX bookings_series ON bookings(series) WHERE series IS NOT NULL;

-- ---------- checkout ----------
CREATE TABLE sales (
  id          integer GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
  shop_id     integer NOT NULL REFERENCES shops(id),
  booking_id  integer UNIQUE REFERENCES bookings(id),
  customer_id integer REFERENCES users(id),
  subtotal    integer NOT NULL CHECK (subtotal >= 0),
  discount    integer NOT NULL DEFAULT 0 CHECK (discount BETWEEN 0 AND subtotal),
  tip         integer NOT NULL DEFAULT 0 CHECK (tip >= 0),
  total       integer NOT NULL,
  note        text NOT NULL DEFAULT '',
  request_id  text UNIQUE,
  created_by  integer REFERENCES users(id),
  created_at  timestamptz NOT NULL DEFAULT now(),
  CHECK (total = subtotal - discount + tip)
);
CREATE INDEX sales_shop_time ON sales(shop_id, created_at);
CREATE TABLE sale_items (
  id         integer GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
  sale_id    integer NOT NULL REFERENCES sales(id),
  shop_id    integer NOT NULL REFERENCES shops(id),
  kind       text NOT NULL CHECK (kind IN ('service','product')),
  service_id integer REFERENCES services(id),
  product_id integer REFERENCES products(id),
  barber_id  integer REFERENCES barbers(id),   -- who did it or sold it
  name       text NOT NULL,
  qty        integer NOT NULL CHECK (qty >= 1),
  unit       integer NOT NULL CHECK (unit >= 0),
  amount     integer NOT NULL,
  CHECK (amount = qty * unit),
  CHECK ((kind = 'service' AND product_id IS NULL) OR (kind = 'product' AND product_id IS NOT NULL))
);
CREATE INDEX sale_items_sale ON sale_items(sale_id);
CREATE TABLE stock_moves (
  id         integer GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
  shop_id    integer NOT NULL REFERENCES shops(id),
  product_id integer NOT NULL REFERENCES products(id),
  delta      integer NOT NULL,
  reason     text NOT NULL CHECK (reason IN ('sale','restock','adjust')),
  sale_id    integer REFERENCES sales(id),
  created_by integer REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX stock_moves_product ON stock_moves(product_id);
-- A payment belongs to a booking, a sale, or both.
ALTER TABLE payments ALTER COLUMN booking_id DROP NOT NULL,
  ADD COLUMN sale_id integer REFERENCES sales(id),
  ADD CONSTRAINT payments_for CHECK (booking_id IS NOT NULL OR sale_id IS NOT NULL);
CREATE INDEX payments_sale ON payments(sale_id);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['service_categories','service_staff','products','customers','sales','sale_items','stock_moves']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant ON %I USING (tenant_ok(shop_id)) WITH CHECK (tenant_ok(shop_id))', t);
  END LOOP;
END $$;
