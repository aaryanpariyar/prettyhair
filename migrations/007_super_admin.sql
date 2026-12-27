-- Sign in with a username instead of an email, and each salon's own website.
-- People with a username and no email keep "<username>@invalid" as their address, which is never mailed.
ALTER TABLE users ADD COLUMN username citext UNIQUE;

-- "https://host" of the salon's own site when it has one. Its links, QR codes and reminders come from there.
ALTER TABLE shops ADD COLUMN website text NOT NULL DEFAULT '';

ALTER TABLE platform ALTER COLUMN seller_name SET DEFAULT 'Salon Admin';
UPDATE platform SET seller_name = 'Salon Admin' WHERE seller_name = 'BookFlow';
