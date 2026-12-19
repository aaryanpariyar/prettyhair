# Iris Salon: barbershop website, booking app and admin panel

One small Node.js server with **no third-party packages**: it uses Node's built-in SQLite, crypto and HTTP.

| Address | Who | What |
|---|---|---|
| `/` | Everyone | Interactive website: floating tools that scatter from the cursor, a 3D barber pole, live chair availability, a loyalty calculator |
| `/login`, `/register` | Customers, barbers, shop owner | One sign-in page for the shop site |
| `/app` | Customer | Book (barber → service → day → time), visits, loyalty card and rewards, profile |
| `/app` | Barber | Their own day: appointments, mark done or no-show, block times |
| `/app` | Owner | Desk for all chairs, customers and points, reward requests, Growth (money report, deals and promo codes, gift cards), barbers, menu, rewards, shop hours |
| `/admin`, or its own domain | Admin | A separate sign-in that runs the whole shop: today's desk for every chair (mark done or no-show, block times, cancel), all bookings, customers and points, reward requests, barbers (add, edit, remove, restore), menu and rewards, users and roles (add, edit, delete, reset passwords, sign out), shop settings, audit log, backups |

Taken slots show as **Booked** to everyone, live: other people's pages update within a second, with no reload. Nobody but staff ever sees who booked.

## Run it locally

Needs **Node.js 22.13 or newer** (the built-in `node:sqlite`).

```bash
SEED_DEMO=1 npm start            # http://127.0.0.1:3000
```

The first start creates an admin account and prints a **one-time password** for `/admin`. With `SEED_DEMO=1` it also prints demo logins for an owner, a barber (Rajan) and a customer. Run `npm test` for the end-to-end API tests.

## Go live

1. Get a small Linux server and point your domain at it.
2. Copy this folder to `/opt/iris-salon`, then `cp .env.example .env` and fill it in: `PUBLIC_ORIGIN`, `ADMIN_EMAIL`, and either `ADMIN_PASSWORD` or leave it empty to get a printed one-time password. **Do not set `SEED_DEMO`.**
3. Put HTTPS in front: `deploy/Caddyfile` (automatic certificates, easiest) or `deploy/nginx.conf`.
4. Start it: `deploy/iris-salon.service` (systemd) or Docker:
   ```bash
   docker build -t iris-salon .
   docker run -d --name iris -p 127.0.0.1:3000:3000 -v iris-data:/data \
     -e PUBLIC_ORIGIN=https://www.example.com -e TRUST_PROXY=1 -e ADMIN_EMAIL=you@example.com iris-salon
   docker logs iris     # shows the one-time admin password
   ```
5. Sign in at `/admin`, set your password, then create the **owner** account (Users → Add user). The owner adds barber logins under Shop → Barbers.
6. Schedule backups: `deploy/backup.cron`, or Admin → Security → Make a backup. Copy backups off the server too.

### Admin on its own domain

To keep the admin panel off the public website, give it its own address, such as `admin.yourshop.com`:

1. Add a DNS record for `admin.yourshop.com` pointing at the same server.
2. Set `ADMIN_HOST=admin.yourshop.com` in `.env`.
3. Edit the `admin.example.com` block in `deploy/Caddyfile` (or `deploy/nginx.conf`, and get a certificate for it), then reload the proxy and restart the app.

The panel then opens at `https://admin.yourshop.com/`. On the public site `/admin` and every `/api/admin/…` address return "not found", and the admin domain serves nothing but the panel. Changes on the admin domain are only accepted from the admin domain itself. For extra safety, the proxy configs show how to allow only your own IP or VPN.

Locked out of admin? On the server, run `npm run create-admin -- you@example.com`.

## Several shops

One install can run several barbershops. Each shop has its own barbers, menu, rewards, bookings, loyalty points, deals, gift cards and money report.

- **Admin → Shops** adds a shop, renames it, sets its web address (for example `lakeside`) or closes it. The picker at the top of the admin menu chooses which shop the other admin screens work on.
- **Owners and barbers** belong to one shop, chosen when the admin creates their login (Users → Add user). The server only ever shows them their own shop, whatever the page asks for.
- **Customers** have one account for every shop. They reach a shop through `https://yoursite/?shop=lakeside` (or the picker that appears on the site and in the app once there are two open shops). Points earned at a shop are spent at that shop.

Upgrading an existing single-shop install needs no steps. On first start the existing shop becomes shop 1 and every existing row is assigned to it. The old `shop` table is kept and stays in step with shop 1, so the previous release can still run against the same database if you roll back. That holds only while there is just one shop: the previous release knows nothing about shops and would show a second shop's barbers, menu and bookings as if they were shop 1's. Once you add a second shop, roll back by restoring a backup instead.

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
| **Billing (admin only)** | What each shop pays you for the app: charges, payments received, credits and what is owed. Kept in its own table and never counted in any shop's revenue; owners cannot see it. |
| **Money report** | Per month: money taken after refunds (only payments actually recorded count, on the day they were taken in the shop's time zone), finished visits with no payment recorded (shown apart, not counted), money expected from upcoming bookings, how people paid, money lost to no-shows, returning customers, new and invited sign-ups, takings by barber, service and day, deals used, best customers, six-month trend. |
| **Book again** | One tap on a past visit rebooks the same barber and service. |

## Security

- **Passwords**: scrypt (N=2^15) with a random salt per user. A login with an unknown email takes as long as a wrong password. At least 10 characters with letters and numbers.
- **Sessions**: random 256-bit tokens, stored only as SHA-256 hashes. Cookies are `HttpOnly`, `SameSite=Strict`, and `Secure` plus `__Host-` in production. Admin has a separate cookie and its sessions end after 8 hours, or 30 minutes idle. The session is rotated on login. A password change, role change or account disable signs the user out everywhere.
- **Brute force**: 5 wrong passwords lock the account for 15 minutes. Per-IP rate limits on login, sign-up, booking, redeeming and the API overall.
- **CSRF**: a per-session token header on every change, plus an Origin / Sec-Fetch-Site check.
- **Headers**: strict Content-Security-Policy (no inline scripts or styles), HSTS, `X-Frame-Options: DENY`, nosniff, Referrer-Policy, Permissions-Policy.
- **Access control is enforced on the server**: customers only see their own data, barbers only their own chair, owners can't touch admin functions, admin can't lock out the last admin.
- **Data integrity**: every query is parameterised. A booking claims each 30-minute slot through a database primary key, so two people can never book the same time, even at the same instant. Points come only from staff-confirmed visits and can't be granted twice. Reward redemptions reserve points.
- **Privacy**: customers can delete their account (personal data is erased and history anonymised). Every sign-in and admin or staff action goes to the audit log. See `public/privacy.html`.

## Layout

```
server.js            entry point (.env loading, admin bootstrap, graceful shutdown)
src/app.js           HTTP server, sessions, CSRF, origin checks, live event stream
src/routes.js        all API endpoints and business rules
src/db.js            schema and seed (Iris Salon, Rajan / Suman / Bikash, menu, rewards)
src/security.js      hashing, tokens, rate limiter, input validation
public/              website, app, admin panel (plain HTML/CSS/JS modules)
test/api.test.js     end-to-end tests: double booking, CSRF, roles, lockout, points
test/growth.test.js  deals, promo codes, referrals, waitlist, gift cards, money report
deploy/              Caddy, nginx, systemd and backup cron
```
