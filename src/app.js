import http from 'node:http';
import path from 'node:path';
import { openDb } from './db.js';
import { Router, readJson, sendJson, parseCookies, cookie, securityHeaders, serveStatic } from './http.js';
import { HttpError, RateLimiter, newToken, sha256, safeEqual } from './security.js';
import { registerRoutes } from './routes.js';
import { renderHome } from './home.js';

const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
export const SESSION = {
  app: { cookie: 'sid', absolute: 30 * DAY, idle: 14 * DAY, roles: ['owner', 'manager', 'receptionist', 'barber', 'customer'] },
  admin: { cookie: 'asid', absolute: 8 * HOUR, idle: 30 * MIN, roles: ['admin'] },
};

// Accepts "example.com", "https://example.com/" or a full URL, and returns its host ("example.com").
function normalOrigin(v) {
  v = String(v || '').trim();
  if (!v || v.includes('<')) return '';
  try { return new URL(/^https?:\/\//i.test(v) ? v : 'https://' + v).host.toLowerCase(); } catch { return ''; }
}

export function loadConfig(env = process.env) {
  const production = env.NODE_ENV === 'production';
  return {
    port: Number(env.PORT || 3000),
    host: env.HOST || '127.0.0.1',
    databaseUrl: env.DATABASE_URL || '',
    // Where admin-made backups are written (pg_dump files).
    backupDir: env.BACKUP_DIR || path.resolve('data', 'backups'),
    publicDir: path.resolve(env.PUBLIC_DIR || 'public'),
    secure: env.COOKIE_SECURE ? env.COOKIE_SECURE === '1' || env.COOKIE_SECURE === 'true' : production,
    trustProxy: env.TRUST_PROXY === '1' || env.TRUST_PROXY === 'true',
    origin: normalOrigin(env.PUBLIC_ORIGIN),
    // Optional separate address for the admin panel, e.g. admin.example.com. When set, the panel lives only there.
    adminHost: normalOrigin(env.ADMIN_HOST),
    // Optional: shows the shop's Google reviews on the website.
    placesKey: env.GOOGLE_PLACES_API_KEY || '',
    production,
    // The super admin: no public pages, booking or customer accounts. Staff still sign in at /login.
    adminOnly: env.ADMIN_ONLY === '1',
    // A salon's own site on the shared database: the short name (slug) of the one salon it shows and signs staff in for.
    siteShop: String(env.SITE_SHOP || '').trim(),
  };
}

// Live "this slot just went" pushes. Carries only barber id and date, never who booked.
class Events {
  constructor() { this.clients = new Set(); this.perIp = new Map(); setInterval(() => this.send(':ping\n\n'), 25_000).unref(); }
  add(req, res, ip) {
    const n = this.perIp.get(ip) || 0;
    if (n >= 8 || this.clients.size >= 1000) return false;
    this.perIp.set(ip, n + 1);
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no', Connection: 'keep-alive' });
    res.write('retry: 4000\n\n');
    const c = { res };
    this.clients.add(c);
    req.on('close', () => { this.clients.delete(c); const m = (this.perIp.get(ip) || 1) - 1; m ? this.perIp.set(ip, m) : this.perIp.delete(ip); });
    return true;
  }
  send(raw) { for (const c of this.clients) c.res.write(raw); }
  emit(type, data) { this.send(`event: ${type}\ndata: ${JSON.stringify(data)}\n\n`); }
}

// With a separate admin domain, the public site hides the admin panel and the admin domain serves nothing else.
const HOME = { '/': 'en', '/ne': 'ne', '/ne/': 'ne' };
const isAdminPath = (p) => p === '/admin' || p === '/admin.html' || p === '/js/admin.js' || p.startsWith('/api/admin/');
const adminHostAllows = (p) => isAdminPath(p) || p === '/' || p === '/robots.txt' || p === '/api/health'
  || /^\/(css|js|img)\//.test(p) || /^\/[\w-]+\.(png|svg|ico)$/.test(p);

// What only customers and visitors use. Off on the super admin; routes for signed-in customers need no entry, as nobody can be one there.
const isCustomerPath = (method, p) => /^\/api\/(auth\/(register|otp)|manage)(\/|$)/.test(p) || (method === 'POST' && p === '/api/bookings');

function notFound(res, pathname) {
  if (pathname.startsWith('/api/')) return sendJson(res, 404, { error: 'Not found.' });
  res.writeHead(404, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end('<!doctype html><meta charset="utf-8"><title>Not found</title><p>Page not found. <a href="/">Go home</a></p>');
}

export async function createApp(config = loadConfig()) {
  const db = await openDb(config.databaseUrl);
  const router = new Router();
  const limiter = new RateLimiter();
  const events = new Events();
  const cookieName = (scope) => (config.secure ? '__Host-' : '') + SESSION[scope].cookie;

  const sessions = {
    // impersonator: the admin behind a support session ("log in as this business"), which also ends sooner.
    async create(res, user, scope, req, ip, { impersonator = null, ttl = SESSION[scope].absolute } = {}) {
      const token = newToken(), now = Date.now();
      await db.prepare(`INSERT INTO sessions (token_hash, user_id, scope, csrf, created_at, last_seen, expires_at, ip, user_agent, impersonator)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(sha256(token), user.id, scope, newToken(), now, now, now + ttl,
        ip, String(req.headers['user-agent'] || '').slice(0, 200), impersonator);
      res.setHeader('Set-Cookie', cookie(cookieName(scope), token, { maxAge: ttl / 1000, secure: config.secure }));
    },
    async destroy(res, ctx, scope) {
      const token = parseCookies(ctx.req)[cookieName(scope)];
      if (token) await db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(sha256(token));
      res.setHeader('Set-Cookie', cookie(cookieName(scope), '', { maxAge: 0, secure: config.secure }));
    },
    async load(req, scope) {
      const token = parseCookies(req)[cookieName(scope)];
      if (!token || token.length > 100) return null;
      const h = sha256(token), now = Date.now(), s = SESSION[scope];
      const row = await db.prepare(`SELECT s.*, u.id AS uid, u.role, u.name, u.email, u.phone, u.active, u.must_change_password, u.username, u.reminders, u.email_notes, u.shop_id
        FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ? AND s.scope = ?`).get(h, scope);
      if (!row) return null;
      if (row.expires_at < now || row.last_seen + s.idle < now || !row.active || !s.roles.includes(row.role) || (config.adminOnly && row.role === 'customer')) {
        await db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(h);
        return null;
      }
      if (now - row.last_seen > MIN) await db.prepare('UPDATE sessions SET last_seen = ? WHERE token_hash = ?').run(now, h);
      const barber = row.role === 'barber' ? await db.prepare('SELECT id, shop_id FROM barbers WHERE user_id = ?').get(row.uid) : null;
      return {
        csrf: row.csrf, hash: h, impersonator: row.impersonator,
        user: { id: row.uid, role: row.role, name: row.name, email: row.email, username: row.username, phone: row.phone,
          mustChange: !!row.must_change_password, barberId: barber?.id ?? null,
          // The one shop an owner or barber may act on. A barber's shop is their chair's shop.
          shopId: barber?.shop_id ?? row.shop_id,
          reminders: !!row.reminders, emailNotes: !!row.email_notes, support: !!row.impersonator },
      };
    },
  };

  setInterval(() => db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(Date.now()).catch((e) => console.error('Session cleanup', e.message)), HOUR).unref();

  const clientIp = (req) => {
    if (config.trustProxy) {
      // The proxy appends the real client IP last; earlier entries can be forged by the client.
      const xf = String(req.headers['x-forwarded-for'] || '').split(',').pop().trim();
      if (xf) return xf.slice(0, 64);
    }
    return req.socket.remoteAddress || '';
  };

  // The address the visitor typed, as "host" or "host:port". Behind a proxy (TRUST_PROXY) the proxy's own X-Forwarded-Host
  // wins, because hosts like Railway may rewrite Host. Only its last entry is used: a proxy appends or overwrites it, so
  // earlier entries could come from the visitor. Caddy, Railway and deploy/nginx.conf all set it themselves.
  const requestHost = (req) => {
    if (config.trustProxy && req.headers['x-forwarded-host']) return String(req.headers['x-forwarded-host']).split(',').pop().trim().toLowerCase();
    return String(req.headers.host || '').trim().toLowerCase();
  };

  // Cross-site requests are refused for anything that changes data.
  function sameOrigin(req, onAdminHost) {
    const origin = req.headers.origin;
    if (origin && origin !== 'null') {
      let host;
      try { host = new URL(origin).host.toLowerCase(); } catch { return false; }
      // A browser cannot fake Origin or Host, so a match on any of these means the request came from this site.
      // The admin domain only trusts itself: the public site sits on the same registrable domain, so SameSite cookies alone would not separate them.
      const ok = onAdminHost ? new Set([config.adminHost]) : new Set([config.origin, String(req.headers.host || '').toLowerCase()]);
      if (config.trustProxy && !onAdminHost) for (const h of String(req.headers['x-forwarded-host'] || '').split(',')) ok.add(h.trim().toLowerCase());
      ok.delete('');
      if (ok.has(host)) return true;
      console.warn(`Refused cross-site request from ${origin} (site address: ${[...ok].join(', ') || 'unknown'}). If this is your own site, set PUBLIC_ORIGIN=https://${host}`);
      return false;
    }
    const site = req.headers['sec-fetch-site'];
    return !site || site === 'same-origin' || site === 'none';
  }

  const app = { db, router, limiter, events, sessions, config };
  await registerRoutes(app);

  async function handle(req, res) {
    securityHeaders(res, config);
    const url = new URL(req.url, 'http://x');
    const pathname = url.pathname;
    const ip = clientIp(req);
    const onAdminHost = !!config.adminHost && requestHost(req) === config.adminHost;

    // The super admin runs elsewhere, so a salon's own site has no panel at all.
    if (config.siteShop && isAdminPath(pathname)) return notFound(res, pathname);
    if (config.adminHost) {
      const blocked = onAdminHost ? !adminHostAllows(pathname) : isAdminPath(pathname);
      if (blocked) return notFound(res, pathname);
      if (onAdminHost) {
        if (pathname === '/admin' || pathname === '/admin.html') { res.writeHead(301, { Location: '/' }); return res.end(); }
        if (pathname === '/robots.txt') { res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('User-agent: *\nDisallow: /\n'); }
        if (pathname === '/' && serveStatic(req, res, config.publicDir, '/admin')) return;
      }
    }

    if (HOME[pathname] && (req.method === 'GET' || req.method === 'HEAD')) {
      if (!limiter.take('home:' + ip, 120, MIN).ok) { res.writeHead(429, { 'Retry-After': 60 }); return res.end('Too many requests.'); }
      const data = await db.scope(null, async () => {
        const d = await app.publicShop({ req, query: url.searchParams, user: null });
        return { ...d, site: await app.siteOf(d.shop, '/api/public') };
      });
      const html = renderHome(data, HOME[pathname], config.origin && `http${config.secure ? 's' : ''}://${config.origin}`);
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Length': Buffer.byteLength(html), 'Cache-Control': 'no-cache' });
      return res.end(req.method === 'HEAD' ? undefined : html);
    }

    if (!pathname.startsWith('/api/')) {
      if (serveStatic(req, res, config.publicDir, pathname)) return;
      // Short links: a business's booking page (/its-name) and the link in a customer's texts (/m/<token>).
      if (req.method === 'GET' && !onAdminHost && !config.adminOnly) {
        const m = /^\/m\/([\w-]{16,40})$/.exec(pathname);
        if (m) { res.writeHead(302, { Location: `/app#manage?t=${m[1]}`, 'Cache-Control': 'no-store' }); return res.end(); }
        const slug = /^\/([a-z0-9][a-z0-9-]{1,39})\/?$/.exec(pathname)?.[1];
        if (slug && await db.prepare('SELECT 1 FROM shops WHERE slug = ? AND active = 1').get(slug)) {
          res.writeHead(302, { Location: `/app?shop=${slug}#book`, 'Cache-Control': 'no-store' }); return res.end();
        }
      }
      return notFound(res, pathname);
    }

    if (pathname === '/api/events' && req.method === 'GET') {
      if (!events.add(req, res, ip)) sendJson(res, 429, { error: 'Too many live connections.' });
      return;
    }

    if (config.adminOnly && isCustomerPath(req.method, pathname)) return sendJson(res, 404, { error: 'Not found.' });
    const hit = router.match(req.method, pathname);
    if (!hit) return sendJson(res, 404, { error: 'Not found.' });
    if (hit.notAllowed) return sendJson(res, 405, { error: 'Method not allowed.' });
    const { route, params } = hit;

    const global = limiter.take('api:' + ip, 600, MIN);
    if (!global.ok) { res.setHeader('Retry-After', global.retryAfter); return sendJson(res, 429, { error: 'Too many requests. Slow down a little.' }); }

    // Staff screens read the menu and free times from here; on the super admin nobody else may.
    if (config.adminOnly && pathname.startsWith('/api/public/') && !(await sessions.load(req, 'app') || await sessions.load(req, 'admin'))) return sendJson(res, 401, { error: 'Please sign in.' });

    const mutating = req.method !== 'GET' && req.method !== 'HEAD';
    if (mutating && !sameOrigin(req, onAdminHost)) return sendJson(res, 403, { error: 'Cross-site request refused.' });

    const ctx = { req, res, ip, params, query: url.searchParams, body: {}, user: null, session: null, app };
    if (route.opts.auth) {
      const s = await sessions.load(req, route.opts.auth);
      if (!s) return sendJson(res, 401, { error: 'Please sign in.' });
      if (route.opts.roles && !route.opts.roles.includes(s.user.role)) return sendJson(res, 403, { error: 'You do not have access to this.' });
      if (mutating && !safeEqual(req.headers['x-csrf-token'] || '', s.csrf)) return sendJson(res, 403, { error: 'Your session token is out of date. Reload the page.' });
      ctx.session = s; ctx.user = s.user;
      // Managers and receptionists do what the shop's owner has ticked for their role.
      if (route.opts.perm && (s.user.role === 'manager' || s.user.role === 'receptionist')) {
        const row = await db.prepare('SELECT perms FROM shops WHERE id = ?').get(s.user.shopId);
        if (!row?.perms?.[s.user.role]?.[route.opts.perm]) return sendJson(res, 403, { error: 'Your role does not include this. Ask the owner.' });
      }
      if (s.impersonator && mutating) {
        if (pathname === '/api/auth/password') return sendJson(res, 403, { error: 'A support session cannot change the owner\'s password.' });
        // Written before the change runs, so even a failed attempt is on record under the admin's name.
        await db.prepare('INSERT INTO audit (user_id, action, detail, ip) VALUES (?, ?, ?, ?)')
          .run(s.impersonator, 'support.action', `${req.method} ${pathname} as user #${s.user.id} shop #${s.user.shopId}`, ip);
      }
    }
    if (mutating) ctx.body = await readJson(req, route.opts.maxBody);
    // Owners and barbers act for one shop only: every query in their request is pinned to it, and row-level security
    // in the database refuses rows from any other shop. Everyone else (admin, customers, visitors) may span shops.
    const shop = ctx.user && ['owner', 'manager', 'receptionist', 'barber'].includes(ctx.user.role) ? ctx.user.shopId : null;
    const out = await db.scope(shop, () => route.handler(ctx));
    if (!res.headersSent) sendJson(res, 200, out ?? { ok: true });
  }

  const server = http.createServer((req, res) => {
    handle(req, res).catch((e) => {
      if (res.headersSent) { res.end(); return; }
      if (e instanceof HttpError) {
        if (e.extra?.retryAfter) res.setHeader('Retry-After', e.extra.retryAfter);
        return sendJson(res, e.status, { error: e.message });
      }
      // Two requests creating the same unique thing at once (an email, a code): the database kept one.
      if (e.code === '23505') return sendJson(res, 409, { error: 'That was just taken. Please try again.' });
      console.error(new Date().toISOString(), req.method, req.url, e);
      sendJson(res, 500, { error: 'Something went wrong on our side. Please try again.' });
    });
  });
  server.requestTimeout = 30_000;
  server.headersTimeout = 15_000;
  server.keepAliveTimeout = 5_000;
  app.server = server;
  return app;
}
