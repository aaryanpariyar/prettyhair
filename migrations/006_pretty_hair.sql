-- Star ratings, product photos, the Google listing, and the first shop's new name, team and products.

-- One rating per visit, kept on its first finished service. The visit's barber is the one rated.
ALTER TABLE bookings ADD COLUMN rating smallint CHECK (rating BETWEEN 1 AND 5);
CREATE INDEX bookings_rating ON bookings(barber_id) WHERE rating IS NOT NULL;

-- The shop's place on Google Maps: its map and its reviews.
ALTER TABLE shops ADD COLUMN google_place_id text NOT NULL DEFAULT '';

-- Apart from products, so listing products never reads the images.
CREATE TABLE product_photos (
  product_id integer PRIMARY KEY REFERENCES products(id) ON DELETE CASCADE,
  shop_id    integer NOT NULL REFERENCES shops(id),
  jpeg       bytea NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE product_photos ENABLE ROW LEVEL SECURITY;
ALTER TABLE product_photos FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON product_photos USING (tenant_ok(shop_id)) WITH CHECK (tenant_ok(shop_id));

-- The first shop, where it already exists (a new database gets the same from seedShop in src/db.js).
-- Its web address (slug) stays, so printed QR codes and texted links keep working.
SELECT set_config('app.tenant', 'all', true);
UPDATE shops SET name = 'Pretty Hair Unisex Salon', google_place_id = 'ChIJDyPKHR4Z6zkRysEOFjLm6IE',
  address = CASE WHEN address IN ('', 'Kathmandu, Nepal') THEN 'Chakrapath, Kathmandu 44600' ELSE address END
WHERE id = 1 AND slug = 'iris-salon';

-- The original placeholder chairs are renamed in place, so their bookings and hours carry over.
UPDATE barbers SET name = 'Raju Khan', bio = '' WHERE shop_id = 1 AND name = 'Rajan';
UPDATE barbers SET name = 'Binod Thakur', bio = '' WHERE shop_id = 1 AND name = 'Suman';
-- The third is hidden, unless someone still has a booking with them.
UPDATE barbers b SET active = 0 WHERE shop_id = 1 AND name = 'Bikash'
  AND NOT EXISTS (SELECT 1 FROM bookings k WHERE k.barber_id = b.id AND k.status = 'booked');

-- Price 0 shows as "Ask at the counter" until the owner sets one.
INSERT INTO products (shop_id, name, price)
  SELECT s.id, p.name, 0 FROM shops s, (VALUES ('Shampoo'), ('Hair mask'), ('Hair serum')) p(name)
  WHERE s.id = 1 AND s.slug = 'iris-salon'
    AND NOT EXISTS (SELECT 1 FROM products x WHERE x.shop_id = s.id AND lower(x.name) = lower(p.name));
