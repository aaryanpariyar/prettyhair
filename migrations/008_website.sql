-- The website's own wording and photos, edited in the admin panel. What is not set here comes from src/site.json.
ALTER TABLE shops ADD COLUMN site jsonb NOT NULL DEFAULT '{}';

CREATE TABLE site_photos (
  shop_id    integer NOT NULL REFERENCES shops(id),
  slot       text NOT NULL,
  jpeg       bytea NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (shop_id, slot)
);
ALTER TABLE site_photos ENABLE ROW LEVEL SECURITY;
ALTER TABLE site_photos FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON site_photos USING (tenant_ok(shop_id)) WITH CHECK (tenant_ok(shop_id));
