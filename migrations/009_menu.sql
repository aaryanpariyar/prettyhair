-- The salon's printed menu, phone and hours, in place of the four placeholder services. Prices are from the boards on the
-- wall; the minutes are estimates (the boards have none) and points are 1 per Rs 10, like the presets.
-- Only the salon's own running database has this shop at this point: new and test databases still start from seedShop.
SELECT set_config('app.tenant', 'all', true);

CREATE TEMP TABLE menu_shop ON COMMIT DROP AS SELECT id FROM shops WHERE id = 1 AND slug = 'pretty-hair';

UPDATE shops SET phone = '+977 9843291762' WHERE id IN (SELECT id FROM menu_shop) AND phone IN ('', '+977 971-4093466');
-- The Google listing that carries this phone number: it sets the map, directions and review links.
UPDATE shops SET google_place_id = 'ChIJhx9RHisZ6zkRlXv_zxmtTY4' WHERE id IN (SELECT id FROM menu_shop) AND google_place_id IN ('', 'ChIJDyPKHR4Z6zkRysEOFjLm6IE');
UPDATE shops SET close_min = 1200, hours_set = true WHERE id IN (SELECT id FROM menu_shop) AND open_min = 480 AND close_min = 1140;

-- Placeholders nobody has priced are hidden, not deleted: old bookings point at them.
UPDATE services SET active = 0, category_id = NULL WHERE shop_id IN (SELECT id FROM menu_shop) AND NOT price_set
  AND name IN ('Haircut', 'Beard trim', 'Haircut and beard', 'Hot towel shave');
DELETE FROM service_categories c WHERE shop_id IN (SELECT id FROM menu_shop)
  AND name IN ('Hair', 'Beard', 'Colour', 'Skin and facial', 'Bridal') AND NOT EXISTS (SELECT 1 FROM services s WHERE s.category_id = c.id);

CREATE TEMP TABLE menu_cat ON COMMIT DROP AS SELECT * FROM (VALUES
  (1, 'Boys Hair Cut & Style', 'केटाको कपाल कटिङ र स्टाइल'),
  (2, 'Girls Hair Cut & Style', 'केटीको कपाल कटिङ र स्टाइल'),
  (3, 'Hair Colour & Highlight – Men', 'हेयर कलर र हाइलाइट – पुरुष'),
  (4, 'Hair Colour & Highlight – Women', 'हेयर कलर र हाइलाइट – महिला'),
  (5, 'Beauty Care – Women', 'सौन्दर्य हेरचाह – महिला'),
  (6, 'Hair Treatment – Women', 'हेयर ट्रिटमेन्ट – महिला'),
  (7, 'Mehendi', 'मेहन्दी'),
  (8, 'Cleansing', 'क्लिन्जिङ'),
  (9, 'Facial', 'फेसियल'),
  (10, 'Nail Cut', 'नङ काट्ने'),
  (11, 'Nail Art & Extension', 'नेल आर्ट र एक्सटेन्सन'),
  (12, 'Makeup & Hair Updo', 'मेकअप र हेयर अपडु'),
  (13, 'Bridal Package', 'दुलही प्याकेज'),
  (14, 'Waxing', 'वाक्सिङ')) v(n, name, name_ne);
INSERT INTO service_categories (shop_id, name, name_ne, sort) SELECT m.id, c.name, c.name_ne, c.n FROM menu_shop m, menu_cat c;

INSERT INTO services (shop_id, category_id, name, name_ne, blurb, mins, price, price_max, points, sort, price_set)
SELECT m.id, k.id, v.name, v.name_ne, v.blurb, v.mins, v.rs * 100, v.rs_max * 100, v.rs / 10, 100 + v.sort, true
FROM (VALUES
  (1, 1, 'Hair Cut Only', 'कपाल काट्ने मात्र', '', 30, 250, NULL::int),
  (2, 1, 'Hair Wash', 'कपाल धुने', '', 15, 100, NULL),
  (3, 1, 'Hair Set', 'हेयर सेट', '', 15, 100, NULL),
  (4, 1, 'Beard Shaving', 'दाह्री काट्ने', '', 30, 200, NULL),
  (5, 2, 'Hair Cutting', 'कपाल कटिङ', 'Price depends on the cutting style.', 45, 250, 500),
  (6, 2, 'Hair Wash & Blow Dry', 'कपाल धुने र ब्लो ड्राई', '', 30, 250, NULL),
  (7, 2, 'Hair Setting', 'हेयर सेटिङ', '', 45, 250, 500),
  (8, 3, 'Normal Black Colour', 'साधारण कालो रङ', '', 45, 500, NULL),
  (9, 3, 'Cap Highlight', 'क्याप हाइलाइट', 'Price depends on the hair.', 90, 1500, 2500),
  (10, 3, 'Full Highlight (Men)', 'फुल हाइलाइट (पुरुष)', 'Price depends on the hair.', 120, 1500, 3000),
  (11, 3, 'Cap Highlight & Colour', 'क्याप हाइलाइट र कलर', 'Price depends on the hair.', 120, 2000, 4000),
  (12, 3, 'Full Highlight & Colour', 'फुल हाइलाइट र कलर', 'Price depends on the hair.', 150, 3500, 6000),
  (13, 3, 'Colour Touch Up', 'कलर टच अप', '', 60, 1500, NULL),
  (14, 4, 'Piece Highlight', 'पिस हाइलाइट', '', 90, 2500, 4000),
  (15, 4, 'Full Highlight (Women)', 'फुल हाइलाइट (महिला)', '', 180, 3000, 5000),
  (16, 4, 'Highlight – Balayage / Amber Technique', 'हाइलाइट – बालायाज / एम्बर', '', 180, 3500, 5000),
  (17, 4, 'Highlight – Money Pieces / Global Technique', 'हाइलाइट – मनी पिस / ग्लोबल', '', 180, 3500, 5000),
  (18, 4, 'Colour – Balayage / Amber Technique', 'कलर – बालायाज / एम्बर', '', 240, 5000, 12000),
  (19, 4, 'Colour – Money Pieces / Global Technique', 'कलर – मनी पिस / ग्लोबल', '', 240, 5000, 12000),
  (20, 4, 'Faction Hair Colour Piece', 'फ्याक्सन हेयर कलर पिस', '', 120, 3000, 5000),
  (21, 4, 'Faction Hair Colour Full', 'फ्याक्सन हेयर कलर फुल', '', 180, 4000, 7000),
  (22, 4, 'Root''s Touch Up', 'रुट टच अप', '', 75, 1700, NULL),
  (23, 5, 'Threading', 'थ्रेडिङ', '', 15, 100, NULL),
  (24, 5, 'Forehead Threading', 'निधार थ्रेडिङ', '', 10, 50, NULL),
  (25, 5, 'Upper Lips Threading', 'माथिल्लो ओठ थ्रेडिङ', '', 10, 50, NULL),
  (26, 5, 'Full Face Threading', 'पुरै अनुहार थ्रेडिङ', '', 30, 250, NULL),
  (27, 5, 'Manicure', 'म्यानिक्योर', '', 45, 1000, NULL),
  (28, 5, 'Pedicure', 'पेडिक्योर', '', 60, 1500, NULL),
  (29, 6, 'Keratin Smoothing Straightening', 'केराटिन स्मुदनिङ स्ट्रेटनिङ', '', 180, 2500, 6000),
  (30, 6, 'Keratin Treatment', 'केराटिन ट्रिटमेन्ट', '', 120, 2000, NULL),
  (31, 6, 'Advance Hair Treatment', 'एड्भान्स हेयर ट्रिटमेन्ट', '', 90, 3000, NULL),
  (32, 6, 'Normal Treatment', 'साधारण ट्रिटमेन्ट', '', 60, 1500, NULL),
  (33, 6, 'Oil Massage with Steam', 'स्टिमसहित तेल मसाज', '', 60, 1500, NULL),
  (34, 7, 'One Side Both Hand Mehendi', 'दुवै हात एकतर्फ मेहन्दी', '', 60, 1000, NULL),
  (35, 7, 'Both Side Hand Mehendi', 'दुवैतर्फ हात मेहन्दी', '', 90, 1800, NULL),
  (36, 7, 'Bridal Mehendi', 'दुलही मेहन्दी', '', 180, 3500, 5000),
  (37, 8, 'Normal Cleansing (Men)', 'साधारण क्लिन्जिङ (पुरुष)', '', 45, 350, 750),
  (38, 8, 'Normal Cleansing (Women)', 'साधारण क्लिन्जिङ (महिला)', '', 45, 350, 700),
  (39, 8, 'Back Cleansing Scrub & Massage', 'ढाड क्लिन्जिङ, स्क्रब र मसाज', '', 60, 1000, NULL),
  (40, 8, 'Lotus Cleansing', 'लोटस क्लिन्जिङ', '', 45, 1200, NULL),
  (41, 9, 'Normal Facial', 'साधारण फेसियल', '', 60, 1500, NULL),
  (42, 9, 'Vitamin Facial', 'भिटामिन फेसियल', '', 60, 1750, NULL),
  (43, 9, 'Sehenaz Gold Facial', 'सेहनाज गोल्ड फेसियल', '', 75, 2000, NULL),
  (44, 9, 'D-Tan Lotus Facial', 'डी-ट्यान लोटस फेसियल', '', 75, 2600, NULL),
  (45, 9, 'Lotus Facial 4 Layer', 'लोटस फेसियल ४ लेयर', '', 90, 3500, NULL),
  (46, 10, 'Both Hand Nail Cut', 'दुवै हातको नङ काट्ने', '', 15, 350, NULL),
  (47, 11, 'Simple Nail Art', 'साधारण नेल आर्ट', '', 45, 500, NULL),
  (48, 11, 'Fake Nail Extension', 'फेक नेल एक्सटेन्सन', '', 60, 1000, NULL),
  (49, 11, 'Gel Nail Extension', 'जेल नेल एक्सटेन्सन', '', 120, 1700, 3500),
  (50, 11, 'Refilling Gel Nail Extension', 'जेल नेल रिफिलिङ', '', 90, 1500, NULL),
  (51, 11, 'Gel Nail Polish Change', 'जेल नेल पोलिस फेर्ने', '', 45, 900, NULL),
  (52, 12, 'Simple Makeup', 'साधारण मेकअप', '', 60, 1500, NULL),
  (53, 12, 'Simple Makeup with Hair', 'साधारण मेकअप र कपाल', '', 90, 2300, NULL),
  (54, 12, 'Party Makeup', 'पार्टी मेकअप', '', 75, 2500, NULL),
  (55, 12, 'Party Makeup with Hair', 'पार्टी मेकअप र कपाल', '', 105, 3300, NULL),
  (56, 12, 'Bridal Makeup with Simple Hair', 'दुलही मेकअप र साधारण कपाल', '', 150, 5000, NULL),
  (57, 12, 'Bridal Makeup with Stylish Hair', 'दुलही मेकअप र स्टाइलिस कपाल', '', 180, 7000, NULL),
  (58, 13, 'Bridal Package', 'दुलही प्याकेज', 'Hair with facial, makeup, hair styling and dress up.', 240, 7000, NULL),
  (59, 14, 'Full Hand Waxing', 'पुरै हात वाक्सिङ', '', 45, 1000, NULL),
  (60, 14, 'Full Leg Waxing (Women)', 'पुरै खुट्टा वाक्सिङ (महिला)', '', 60, 2000, NULL),
  (61, 14, 'Full Leg Waxing (Men)', 'पुरै खुट्टा वाक्सिङ (पुरुष)', '', 60, 1500, NULL),
  (62, 14, 'Under Arms Waxing', 'काखी वाक्सिङ', '', 20, 600, NULL)
) v(sort, cat, name, name_ne, blurb, mins, rs, rs_max)
JOIN menu_cat c ON c.n = v.cat CROSS JOIN menu_shop m
JOIN service_categories k ON k.shop_id = m.id AND k.name = c.name;
