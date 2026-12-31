# Pretty Hair Unisex Salon: barbershop website, booking app and admin panel

One small Node.js server on **PostgreSQL**. Its only package is the `pg` driver; everything else is Node's built-in crypto and HTTP.

| Address | Who | What |
|---|---|---|
| `/`, `/ne` | Everyone | The website in English and Nepali: live openings, menu, stylists, points calculator, offers, gift card check, map |
| `/login`, `/register` | Customers, barbers, shop owner | One sign-in page for the shop site |
| `/app` | Customer | Book (barber → service → day → time), visits, loyalty card and rewards, profile |
| `/app` | Barber | Their own day: appointments, mark done or no-show, block times |
| `/app` | Owner | Desk for all chairs, customers and points, reward requests, Growth (money report, deals and promo codes, gift cards), barbers, menu, rewards, shop hours |
| `/admin`, or its own domain | Admin | A separate sign-in that runs the whole shop: today's desk for every chair (mark done or no-show, block times, cancel), all bookings, customers and points, reward requests, barbers (add, edit, remove, restore), menu and rewards, users and roles (add, edit, delete, reset passwords, sign out), shop settings, audit log, backups |

Taken slots show as **Booked** to everyone, live: other people's pages update within a second, with no reload. Nobody but staff ever sees who booked.

## Set up Pretty Hair

This is a separate copy of BookFlow with its own database. Iris is not affected by anything here.

**In the app** (sign in as the owner): the menu, prices, hours, phone, stylists, products, rewards and deals. The website shows changes at once.

- A new shop starts with four example services whose prices are guesses. The website shows `TODO: price` until you save a price for each one, and it shows a TODO for each empty service group.
- In production, online booking therefore starts **paused**. Confirm the menu, then turn it on in the shop settings.
- Check the example rewards and points too.

**In `/admin`, under Website**: photos, social links and the wording, in English and Nepali. An empty box uses the standard wording from `src/site.json`, where `null` means still to do. The notes below are for changing those standards in the code.

**Search box** (Ctrl+K, `/` or the search button; `public/js/palette.js`): finds pages, services, stylists and visits, and answers plain questions ("mens haircut tomorrow after 4", "थ्रेडिङ कति हो") from the shop's own prices, hours and open times. No AI and no outside service; the wording it understands is in `public/js/ask.js`. The customer's home cards are in `public/js/me.js`.

**English or Nepali**: the button at the top of the website, sign-in page and customer app. The choice is kept on the device and carries across. Website wording is in `src/words.json` and `src/site.json`, app wording in `public/js/lang.js` (a line with no Nepali there shows in English). Staff screens are English only.

- Photos: put them in `public/images`, set `src` to `/images/name.webp`, and describe the photo in `alt` as `{ "en": "...", "ne": "..." }`. About 1000 px wide and under 250 KB each. Remove gallery entries you do not need.
- Social links stay hidden until filled in.
- `nameNe` and `addressNe` are the Nepali name and address. `{hours}` becomes the opening hours.

Labels such as "Book now" are in `src/words.json`, and the website's colours are at the top of `public/css/home.css`.

**To bring in later BookFlow updates:** `git fetch bookflow`, then `git merge bookflow/feature/revenue-analytics` (or `main`, once it is merged there), and run the tests.

## Run it locally

Needs **Node.js 22.13 or newer** and a **PostgreSQL 15+** server. The quickest PostgreSQL is Docker:

```bash
docker run -d --name pg -p 5432:5432 -e POSTGRES_HOST_AUTH_METHOD=trust postgres:17
docker exec pg createdb -U postgres bookflow
npm install
DATABASE_URL=postgres://postgres@127.0.0.1:5432/bookflow SEED_DEMO=1 npm start    # http://127.0.0.1:3000
```

The first start creates the tables (files in `migrations/`, each applied once), an admin account with a **one-time password** for `/admin`, and with `SEED_DEMO=1` demo logins for an owner, a barber (Raju Khan) and a customer.

**Tests** need a PostgreSQL server too; each test file makes its own throwaway database there and drops it afterwards:

```bash
TEST_DATABASE_URL=postgres://postgres@127.0.0.1:5432/postgres npm test
```

## Sharing the super admin's database

Set `DATABASE_URL` to the super admin's database and `SITE_SHOP=iris-salon` (Pretty Hair's short name there). This site then shows only Pretty Hair, signs in only its own staff at `/login`, and has no `/admin`. Use the same SMS and email settings as the super admin. A wrong `SITE_SHOP` stops the start.

## Go live on Railway

1. In the Railway project, add a **PostgreSQL** service. Use one project environment for **staging** and one for **production**, each with its own database.
2. On the app service set `DATABASE_URL=${{Postgres.DATABASE_URL}}`, `PUBLIC_ORIGIN`, `TRUST_PROXY=1`, `ADMIN_EMAIL`, and either `ADMIN_PASSWORD` or nothing (the deploy log then shows a one-time password). **Do not set `SEED_DEMO`.**
3. Deploy. The Dockerfile installs the packages and `pg_dump`, and the health check is `/api/health`.
4. Sign in at `/admin`, set your password, then create the **owner** account (Users → Add user).
5. Backups: Railway backs up the PostgreSQL volume (turn on scheduled backups for the Postgres service). **Admin → Security → Make a backup** or `npm run backup` also writes a `pg_dump` file; restore one with `pg_restore --no-owner --dbname "$DATABASE_URL" <file>`. Copy backups off the server too.

On your own server instead: run PostgreSQL, `npm install --production`, put HTTPS in front with `deploy/Caddyfile` or `deploy/nginx.conf`, and start it with `deploy/iris-salon.service` (add `DATABASE_URL` to `.env`).

## Moving the live shop from SQLite to PostgreSQL (once)

Releases up to this one kept everything in one SQLite file (`/data/barber.db` on the Railway volume). This release copies it into PostgreSQL. The SQLite file is only ever read, so going back is always possible.

1. **Back up first.** On the running old release: Admin → Security → Make a backup. Also get a copy of `/data/barber.db` onto your computer (Railway has no download button for volumes; `railway ssh` into the app service is one way to reach the file).
2. **Rehearse on your computer** with that download (takes seconds):
   ```bash
   DATABASE_URL=postgres://postgres@127.0.0.1:5432/rehearsal node scripts/sqlite-to-pg.js ./barber.db
   ```
   It copies everything in one transaction, then compares every table's row count and, per shop, the money totals (bookings, payments, refunds, points, gift cards) and every held time. If anything differs, nothing is kept and it prints what differed. Start the app on the rehearsal database and look around.
3. **Staging:** deploy this release to the staging environment with its own PostgreSQL and `IMPORT_SQLITE=/data/barber.db` (with a copy of the file on staging's volume), and check the site.
4. **Production:** pause online booking (Shop settings → Pause), add the PostgreSQL service, set `DATABASE_URL` and `IMPORT_SQLITE=/data/barber.db` on the app, and deploy. On its first start the app copies and checks the data before serving anything; a failed copy keeps nothing and the app does not start. Check the deploy log for `Copied and checked`, look around, unpause booking.
5. Afterwards `IMPORT_SQLITE` does nothing (the database has data) and can be removed. Keep the volume and `barber.db` until you are sure.

To compare again at any time: `DATABASE_URL=... node scripts/sqlite-to-pg.js /data/barber.db --check`.

**Rolling back:** redeploy the previous release. It still reads `/data/barber.db`, which this release never changed. Anything booked on PostgreSQL in between is not in that file.

If the old file is on the volume and `IMPORT_SQLITE` is not set, the app refuses to start on an empty PostgreSQL database, so live data is never left behind by accident. `IMPORT_SQLITE=skip` starts empty on purpose.

### Admin on its own domain

To keep the admin panel off the public website, give it its own address, such as `admin.yourshop.com`:

1. Add a DNS record for `admin.yourshop.com` pointing at the same server.
2. Set `ADMIN_HOST=admin.yourshop.com` in `.env`.
3. Edit the `admin.example.com` block in `deploy/Caddyfile` (or `deploy/nginx.conf`, and get a certificate for it), then reload the proxy and restart the app.

The panel then opens at `https://admin.yourshop.com/`. On the public site `/admin` and every `/api/admin/…` address return "not found", and the admin domain serves nothing but the panel. Changes on the admin domain are only accepted from the admin domain itself. For extra safety, the proxy configs show how to allow only your own IP or VPN.

Locked out of admin? On the server, run `npm run create-admin -- you@example.com`.

## Several shops

One install can run several barbershops. Each shop has its own barbers, menu, rewards, bookings, loyalty points, deals, gift cards and money report.

- **Admin → Clients** adds a business, edits its profile and web address (for example `lakeside`), suspends, archives or restores it. The picker under "This shop" in the admin menu chooses which shop the other admin screens work on.
- **Owners and barbers** belong to one shop, chosen when the admin creates their login (Users → Add user). The server only ever shows them their own shop, whatever the page asks for.
- **Customers** have one account for every shop. They reach a shop through `https://yoursite/?shop=lakeside` (or the picker that appears on the site and in the app once there are two open shops). Points earned at a shop are spent at that shop.

**Isolation is enforced twice.** The app pins every request from an owner or barber to their own shop, and PostgreSQL row-level security refuses any row of another shop for those requests, even if a query forgot its shop filter. The app's database role cannot bypass it (`test/isolation.test.js` checks every shop-owned table).

## Platform admin: clients, plans, invoices and finance

The top of the admin menu runs the platform itself. All platform money is stored in paisa (NPR x 100).

- **Clients**: every business with its plan, status (trial, active, suspended, cancelled, archived), price per month, overdue amount, last owner sign-in and a 5-step getting-started checklist (menu, staff, hours, booking page visited, first booking). Search and filter by plan, status, city, type, price, overdue and inactivity; download any list as CSV. A client's page has its profile, subscription, invoices and payments.
  - **Suspend** stops online booking; data and owner sign-in stay, billing continues. **Archive** also stops billing; nothing is deleted, and it can be restored for 30 days (it comes back suspended).
  - **Log in as this business** opens the owner's app in a one-hour support session, with a banner on every screen. Every change made in it is written to the audit log under the admin's name, and the owner's password cannot be changed from it.
- **Plans** (Starter Rs 999, Growth Rs 1,699, Pro Rs 2,499 a month; yearly is 10 x monthly) with staff, branch and SMS limits and features are rows you edit, as are the add-ons (SMS pack, extra branch). Per client: custom price with an optional end date (a founding price lock), free months, extra branches and manual feature unlocks. `canUse(shop, feature)` in `src/billing.js` is the one check for features; the staff limit is enforced when adding staff.
- **Invoices** are made every hour by the server for each subscription period as it starts (numbered `BF-2026-0001`; a period is never invoiced twice, even if two runs overlap). One-off invoices cover SMS packs or anything else. VAT (13%, adjustable) is switched on under Plans once you are registered. Each invoice downloads as a PDF. Payments (cash, bank, eSewa, Khalti, Fonepay, with a reference number for the non-cash ones) are recorded by hand, can be pending, failed or refunded, and mark the invoice paid when they cover it.
- **Finance**: MRR, ARR, new, expansion, contraction and churned MRR by month, client counts, churn rate, average revenue per client, plan mix, invoiced vs collected, unpaid invoices by age, your costs and profit, and retention by month joined. MRR is taken from what was actually invoiced, without VAT, spread over yearly periods.

Shops that existed before this release are on Pro with every feature and are **not invoiced until you set a "Next invoice on" date** in their subscription.

## The business app (owner, managers, receptionists, staff)

Shop money is stored in paisa (NPR x 100) everywhere since migration 003; the screens show and accept rupees.

- **Business types (presets)**: picking one when adding a client sets the booking step, the gap after each appointment, cancel notice, reminder time, the word for their people (customer, client, patient, member, student), the team mode and a starting menu with suggested prices, which the owner confirms one by one ("Check price"). The admin edits presets under Plans → Business types (JSON, checked before saving); edits affect new clients only.
- **Team modes**: solo (one person; switching to it is refused while others are taking bookings), reception, team. Switching never deletes anything.
- **Roles**: owner, manager, receptionist (desk logins made by the owner), staff. What managers and receptionists may do (bookings, customers, checkout, menu, team, settings, money reports, deals) is ticked by the owner and checked by the server on every request; switching a login off signs it out everywhere.
- **Calendar**: tap a free time to book a walk-in or caller (optionally weekly for up to 12 more weeks: all are booked or none), or to block it. Arrived / Start, Move (the new time is held before the old one is let go), Checkout, Done, No-show. Each staff member can have their own days and hours. Double booking is still refused by the database itself, including the gap after each appointment.
- **Rules**: gap after appointments, minimum notice for online bookings, bookings per person per day, counter-only services, price ranges ("from"), and which staff do which service.
- **Checkout**: the booking plus extra services and products, a discount, a tip, and one or more payment methods that must add up to what is due (gift cards included). Product stock goes down with each sale and can never go below zero. A counter sale needs no booking. Sales count in revenue on the dashboard.
- **Customers**: one record per business (walk-ins get one too, without a login), with phone, birthday, gender, tags and private notes, visits and money spent, and groups: new, regulars, VIP (top tenth by spend), not seen in 60 days, birthday this week.

## Money: dashboard, expenses, staff pay, cash closing, goals

The owner's **Money** tab (and managers given "money reports"). Migration 004 adds the tables; it only adds, nothing existing changes.

- **Today**: bookings, completed, no-shows, money taken, cash against digital, and a month-end forecast (the daily average of the month's finished days carried to the end, plus what is already booked).
- **Dashboard**: the period against the one before and the same dates last year; by service, category, staff, payment method, new against returning, online against walk-in; average ticket, staff time booked (from each person's working hours), revenue per staff hour, repeat rate, lifetime value, no-shows and the money lost to them, a weekday-by-hour heatmap, top customers, profit after expenses. CSV downloads as before.
- **Profit and costs**: expenses in categories (rent, salaries, products, electricity, internet, marketing, other); monthly bills are entered on their day each month by the hourly job, once only. Profit by month for 12 months, as CSV or a one-page PDF. **VAT sales report**: money taken per day with VAT drawn out of VAT-inclusive prices at the rate set under Shop (0 means no VAT).
- **Staff pay**: commission as a percent or a fixed amount, for everyone, one person, one service, or one person on one service (the most specific wins); tips go to the person who did the booking. Recording a payment enters it as a salaries expense, so "still owed" and profit both follow. CSV payout report.
- **Cash closing**: opening cash + cash taken − cash refunded = expected; the counted amount and the difference are kept, one closing per day. The desk has a "Close the day" button for anyone allowed to take payments.
- **Goals** for a day, week (Sunday to Saturday), month or year on revenue, bookings, new customers, average ticket, retail, online share or one person's revenue: target, actual, %, the daily pace still needed, and on track / at risk / behind. Suggestions are the last 3 full months +10%. Owners are notified at 50%, 100%, and when behind past half way, once each. A goal can repeat. Staff see the month's ranking on their desk unless the owner hides it.

With 50,000 bookings on one shop, every Money screen answered in under 1 s on a laptop.

## Website: ratings, products, Google reviews and map

- After a visit is marked done, the customer rates their barber 1 to 5 stars, under Visits in the app or on their private link (`/m/<code>`). One rating per visit, and it can be changed. Averages show on the website and when picking a barber.
- Product photos: the owner's Shop tab (Products → Photo), or the admin panel's Menu and rewards page. The browser shrinks photos before sending. A product priced 0 shows "Ask at the counter".
- The map and review links come from the shop's Google place id (`shops.google_place_id`). For the sliding reviews, set `GOOGLE_PLACES_API_KEY` (a Google Cloud key with Places API (New) enabled). Google returns at most 5 reviews; they are asked for at most once an hour. Without a key the site only links to the reviews.

## Customer booking page and text messages (SMS)

- Each business has a public page at `/<slug>` (for example `/iris-salon`). Anyone can book there with just a name and mobile number. They pick up to three services, a person or "Anyone available", a day and a live time. Two people can't take the same time: the database refuses the second one.
- Every booking gets a private link `/m/<code>`. It is sent by text, and the customer uses it to move or cancel the visit within the business's cancel window. No account is needed.
- Customers can sign in with a texted 6-digit code (Login, then "Get a code by text"). The code works for 10 minutes and 5 tries. Sending is limited to once every 30 s, 3 per 15 minutes and 10 per day per number. Signing in this way picks up the bookings the shop already made under that number.
- Customers choose their language (English or नेपाली), birthday and whether to get reminder, thank-you and birthday texts. They can also download their data or delete their account.
- Texts are sent automatically:
  - when a visit is booked, moved or cancelled (online or at the desk);
  - a reminder N hours before (the setting is under How you work);
  - a thank-you with the review link a few hours after checkout;
  - a birthday wish.

  Owners get a push for new bookings and cancellations, plus a summary of the day after closing.
- Owners edit the wording, review link and on/off switch under Shop → Text messages. There they also see use this month against their plan and can send a test. Platform admin has a Texts page with the standard wording for all businesses and each client's use per month, flagged when over the plan; texts are not blocked.
- Sending: set `SPARROW_TOKEN` and `SMS_FROM` (the Sparrow sender id). Set `PUBLIC_ORIGIN` too, so links in texts point at the public address. Without a token, texts are only recorded. In development (not production) they are also printed to the server log, so sign-in codes can be used.

## Install on phones (iOS and Android)

The site is an installable web app (PWA), so no app store is needed. Visitors tap **Get the app** on the website, the login page or the app header.

- **Android (Chrome, Edge, Samsung Internet):** a real install prompt appears, and the app gets an icon, a splash screen and shortcuts (Book a chair, My visits).
- **iPhone and iPad:** Apple doesn't let websites trigger an install, so the button shows the steps: Share → **Add to Home Screen**. The app then opens full screen with the barber-pole icon.

Installing only works over **HTTPS** (or on `localhost`). Testing from a phone against `http://192.168.x.x` shows the steps but won't install. The service worker (`public/sw.js`) caches only the app shell for offline start-up. It never caches `/api` or `/admin`, so personal data and slot availability always come live from the server. After changing files in `public/`, bump `CACHE` in `sw.js`. Regenerate the PNG icons with `npm run icons`.

## Notifications

Every signed-in user has a **bell** in the app with their notifications. On top of that:

- **Phone notifications** (free, no setup): each person taps **Profile → Turn on notifications**, and barbers also see a prompt on their desk. This works on Android and desktop. On iPhone it works once the app is added to the Home Screen (iOS 16.4 or newer).
- **Email** (optional): set `RESEND_API_KEY` and `MAIL_FROM` (see `.env.example`). People can switch email off in their profile.

| Who | When |
|---|---|
| Barber (and owner) | A customer books or cancels with them |
| Barber | Morning summary of the day's cuts, an hour before opening |
| Barber | 15 minutes before each cut |
| Customer | The shop cancels their booking |
| Customer | A funny "time for a fresh cut" nudge 20 days after their last visit, sent once per visit, between 10:00 and 19:00, and only if nothing is booked. The day count is under Shop settings (0 turns it off). Customers can opt out in Profile or with the link in the email. |

Barbers only get notifications once their barber profile has a login (Shop → Barbers → Edit, or Admin → Users).

## Features that bring in money

All of these are run by the owner under **Growth** in the app (and by admin under **Growth** in the admin panel).

| Feature | What it does |
|---|---|
| **Automatic deals** | Discounts with no code for chosen days, hours, dates or services (e.g. 20% off Tue–Thu mornings). They show on the website under Offers, are tagged on matching times in the booking screen, and apply by themselves. Use them to fill quiet hours. |
| **Promo codes** | Codes typed in at booking (percent or amount off), for social media, flyers or a first-visit welcome offer. Each customer can use a code once, and a code can stop after a set number of uses. If an automatic deal is better, the customer gets that one instead. Bookings keep the menu price, the discount and the deal used. |
| **Referrals** | Every customer gets an invite link under Rewards (`/register?ref=CODE`). When the friend's first visit is marked done, both get bonus points (Shop settings → Referral bonus, 0 turns it off), and the inviter gets a notification. |
| **Gift cards** | Sold at the counter: the owner makes a card (code like `ABCD-EFGH`), takes payment from it on later visits, and can cancel it. Anyone can check a balance on the website. The report shows how much is sold and how much is still owed. |
| **Waitlist** | On a full day, customers can wait for one barber or any barber. When a time frees up (cancellation, no-show, unblock), everyone waiting for that day gets a notification that opens the booking screen on that day. Staff see how many are waiting on the desk. |
| **Payments** | On the desk, **Take payment** records what the customer paid and how (cash, eSewa, Khalti, Fonepay, card, bank transfer, gift card or other); part payments are fine. The owner can **Refund** part or all of it. Every payment and refund is kept as its own record with who took it and when. Barbers can take payment for their own chair but cannot refund. |
| **Dashboard** | Growth → Dashboard. Pick today, 7 days, 30 days, this month or your own dates, and see it against the period before: revenue (paid minus refunds), completed bookings, average per paid booking, repeat customers, cancellation and no-show rates. Breakdowns by service, barber, payment method and where the booking came from; busiest days and hours; expected money from upcoming bookings and finished visits with no payment recorded, both kept out of revenue. Download payments or bookings as CSV (no emails or phone numbers). Admin also sees every shop side by side. |
| **Booking funnel** | On the dashboard: how many visits saw the shop, picked a service, picked a time, booked online and were completed, with the share that stopped at each step, split by where the visit came from (QR code, campaign link, social media, search, other sites, direct) and by campaign. Links tagged `utm_source` / `utm_medium` / `utm_campaign` are recognised; the tags are removed from the address bar after the first page. Nothing personal is stored: no account, IP address or device, only an anonymous id for the browser tab, and browsers that send Global Privacy Control or Do Not Track are not counted. Events older than about 13 months are deleted on start-up. |
| **QR codes** | Dashboard → QR codes for posters: make one code per place (window poster, business card…), download it as PNG or SVG, and see its visits, bookings and revenue under Campaigns and QR codes. Set `PUBLIC_ORIGIN` so codes point at the public site even when made from the admin domain. |
| **Money report** | Per month: money taken after refunds (only payments actually recorded count, on the day they were taken in the shop's time zone), finished visits with no payment recorded (shown apart, not counted), money expected from upcoming bookings, how people paid, money lost to no-shows, returning customers, new and invited sign-ups, takings by barber, service and day, deals used, best customers, six-month trend. |
| **Book again** | One tap on a past visit rebooks the same barber and service. |

## Security

- **Passwords**: scrypt (N=2^15) with a random salt per user. A login with an unknown email takes as long as a wrong password. At least 10 characters with letters and numbers.
- **Sessions**: random 256-bit tokens, stored only as SHA-256 hashes. Cookies are `HttpOnly`, `SameSite=Strict`, and `Secure` plus `__Host-` in production. Admin has a separate cookie and its sessions end after 8 hours, or 30 minutes idle. The session is rotated on login. A password change, role change or account disable signs the user out everywhere.
- **Brute force**: 5 wrong passwords lock the account for 15 minutes. Per-IP rate limits on login, sign-up, booking, redeeming and the API overall.
- **CSRF**: a per-session token header on every change, plus an Origin / Sec-Fetch-Site check.
- **Headers**: strict Content-Security-Policy (no inline scripts or styles), HSTS, `X-Frame-Options: DENY`, nosniff, Referrer-Policy, Permissions-Policy.
- **Access control is enforced on the server**: customers only see their own data, barbers only their own chair, owners can't touch admin functions, admin can't lock out the last admin.
- **Data integrity**: every query is parameterised. Each booking or block holds its time as a range in the `busy` table, and a PostgreSQL exclusion constraint refuses any overlap for the same barber, so two people can never book the same time, even at the same instant. Multi-step changes run in serializable transactions. Points come only from staff-confirmed visits and can't be granted twice. Reward redemptions reserve points.
- **Privacy**: customers can delete their account (personal data is erased and history anonymised). Every sign-in and admin or staff action goes to the audit log. See `public/privacy.html`.

## Layout

```
server.js              entry point (.env loading, one-time SQLite import, admin bootstrap, graceful shutdown)
src/app.js             HTTP server, sessions, CSRF, origin checks, per-shop request scope, live event stream
src/routes.js          all API endpoints and business rules
src/platform.js        platform admin API: clients, plans, invoices, payments, finance
src/billing.js         plan prices, invoice maths, billing run, MRR, canUse
src/presets.js         business presets: checking and applying them
src/pdf.js             invoice PDFs (no dependencies)
src/db.js              PostgreSQL pool, migrations runner, row-level-security scope, seed shop
migrations/            SQL schema changes, applied once each in order
src/security.js        hashing, tokens, rate limiter, input validation
public/                website, app, admin panel (plain HTML/CSS/JS modules)
scripts/sqlite-to-pg.js  one-time copy from the old SQLite file, with a full comparison
test/                  end-to-end tests; isolation.test.js (row-level security, booking race), migrate.test.js (the copy), platform.test.js (billing and finance)
deploy/                Caddy, nginx, systemd and backup cron
```
