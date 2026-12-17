// End-to-end API tests against a throwaway in-memory database.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import http from 'node:http';
import { createApp, loadConfig } from '../src/app.js';
import { hashPassword } from '../src/security.js';
import { shopNow, addDays } from '../src/time.js';

let app, base;
const cfg = { port: 0, host: '127.0.0.1', dbFile: ':memory:', publicDir: path.resolve('public'), secure: false, trustProxy: false, origin: '', production: false, rateFactor: 100 };

before(async () => {
  app = createApp(cfg);
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${app.server.address().port}`;
  const add = async (role, email) => app.db.prepare('INSERT INTO users (role, name, email, phone, password_hash) VALUES (?, ?, ?, ?, ?)').run(role, role + ' user', email, '9800000000', await hashPassword('correct-horse-1'));
  await add('admin', 'admin@t.local');
  await add('owner', 'owner@t.local');
  const b = await add('barber', 'barber@t.local');
  app.db.prepare('UPDATE barbers SET user_id = ? WHERE id = 1').run(Number(b.lastInsertRowid));
});
after(() => { app.server.close(); app.server.closeAllConnections?.(); });

// A tiny cookie-keeping client.
function client() {
  let cookie = '', csrf = '';
  const call = async (method, url, body, headers = {}) => {
    const h = { 'Content-Type': 'application/json', Origin: base, ...headers };
    if (cookie) h.Cookie = cookie;
    if (csrf && method !== 'GET') h['X-CSRF-Token'] = csrf;
    const r = await fetch(base + url, { method, headers: h, body: body ? JSON.stringify(body) : undefined });
    const set = r.headers.getSetCookie?.() || [];
    for (const c of set) { const kv = c.split(';')[0]; if (kv.endsWith('=')) cookie = ''; else cookie = kv; }
    let data = {}; try { data = await r.json(); } catch { /* none */ }
    return { status: r.status, data, headers: r.headers };
  };
  return {
    call,
    async login(email, scope = 'auth') { const r = await call('POST', `/api/${scope}/login`, { email, password: 'correct-horse-1' }); const me = await call('GET', `/api/${scope}/me`); csrf = me.data.csrf; return r; },
    async register(email) { const r = await call('POST', '/api/auth/register', { name: 'Test Person', email, phone: '9811111111', password: 'secret-pass-99' }); csrf = (await call('GET', '/api/auth/me')).data.csrf; return r; },
    get csrf() { return csrf; }, set csrf(v) { csrf = v; },
  };
}
const tomorrow = () => addDays(shopNow('Asia/Kathmandu').date, 1);

test('security headers are sent', async () => {
  const r = await fetch(base + '/');
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-security-policy'), /script-src 'self'/);
  assert.equal(r.headers.get('x-frame-options'), 'DENY');
  assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
});

test('static files cannot escape the public folder', async () => {
  for (const p of ['/../package.json', '/%2e%2e/package.json', '/..%2fsrc/app.js']) {
    const r = await fetch(base + p);
    assert.notEqual(r.status, 200, p);
  }
});

test('registration validates input and hides the password', async () => {
  const c = client();
  assert.equal((await c.call('POST', '/api/auth/register', { name: 'A', email: 'bad', phone: '1', password: 'short' })).status, 400);
  const r = await c.register('cust1@t.local');
  assert.equal(r.status, 200);
  assert.equal(r.data.user.role, 'customer');
  assert.equal(r.data.user.password_hash, undefined);
  const row = app.db.prepare('SELECT password_hash FROM users WHERE email = ?').get('cust1@t.local');
  assert.match(row.password_hash, /^scrypt\$/);
  assert.equal((await client().call('POST', '/api/auth/register', { name: 'Dup', email: 'CUST1@t.local', phone: '9811111111', password: 'secret-pass-99' })).status, 409);
});

test('wrong passwords lock the account', async () => {
  await client().register('lock@t.local');
  const c = client();
  for (let i = 0; i < 5; i++) assert.equal((await c.call('POST', '/api/auth/login', { email: 'lock@t.local', password: 'nope-nope-1' })).status, 401);
  assert.equal((await c.call('POST', '/api/auth/login', { email: 'lock@t.local', password: 'secret-pass-99' })).status, 423);
});

test('admins cannot sign in on the shop site, and others cannot sign in to admin', async () => {
  assert.equal((await client().login('admin@t.local')).status, 401);
  assert.equal((await client().login('owner@t.local', 'admin')).status, 401);
  assert.equal((await client().login('admin@t.local', 'admin')).status, 200);
});

test('CSRF token and same-origin are required for changes', async () => {
  const c = client();
  await c.register('csrf@t.local');
  const tok = c.csrf;
  c.csrf = '';
  assert.equal((await c.call('PATCH', '/api/auth/profile', { name: 'X Y', phone: '9800000001' })).status, 403);
  c.csrf = tok;
  assert.equal((await c.call('PATCH', '/api/auth/profile', { name: 'X Y', phone: '9800000001' }, { Origin: 'https://evil.example' })).status, 403);
  assert.equal((await c.call('PATCH', '/api/auth/profile', { name: 'X Y', phone: '9800000001' })).status, 200);
});

test('a slot can only be booked once, and others see it as booked', async () => {
  const a = client(), b = client();
  await a.register('book-a@t.local'); await b.register('book-b@t.local');
  const date = tomorrow();
  const body = { barberId: 1, serviceId: 3, date, start: 600 }; // 60 min: 10:00 and 10:30
  const [r1, r2] = await Promise.all([a.call('POST', '/api/bookings', body), b.call('POST', '/api/bookings', body)]);
  assert.deepEqual([r1.status, r2.status].sort(), [200, 409]);
  const overlap = await b.call('POST', '/api/bookings', { ...body, serviceId: 1, start: 630 });
  assert.equal(overlap.status, 409);
  const { data } = await client().call('GET', `/api/public/slots?barber=1&date=${date}`);
  const st = Object.fromEntries(data.slots.map((x) => [x.m, x.s]));
  assert.equal(st[600], 'booked'); assert.equal(st[630], 'booked'); assert.equal(st[660], 'free');
  assert.ok(!JSON.stringify(data).includes('book-a'), 'no customer data in public slots');
});

test('bookings outside hours or in the past are refused', async () => {
  const c = client(); await c.register('hours@t.local');
  assert.equal((await c.call('POST', '/api/bookings', { barberId: 1, serviceId: 1, date: tomorrow(), start: 1140 })).status, 409);
  assert.equal((await c.call('POST', '/api/bookings', { barberId: 1, serviceId: 1, date: tomorrow(), start: 615 })).status, 400);
  assert.equal((await c.call('POST', '/api/bookings', { barberId: 1, serviceId: 1, date: '2020-01-01', start: 600 })).status, 409);
});

test('customers cannot see or cancel other people\'s bookings or staff screens', async () => {
  const a = client(), b = client();
  await a.register('own-a@t.local'); await b.register('own-b@t.local');
  const r = await a.call('POST', '/api/bookings', { barberId: 2, serviceId: 1, date: tomorrow(), start: 720 });
  assert.equal(r.status, 200);
  assert.equal((await b.call('POST', `/api/bookings/${r.data.booking.id}/cancel`)).status, 404);
  assert.equal((await b.call('GET', '/api/staff/day')).status, 403);
  assert.equal((await b.call('GET', '/api/owner/customers')).status, 403);
  assert.equal((await b.call('GET', '/api/admin/users')).status, 401);
  assert.equal((await a.call('POST', `/api/bookings/${r.data.booking.id}/cancel`)).status, 200);
  const { data } = await client().call('GET', `/api/public/slots?barber=2&date=${tomorrow()}`);
  assert.equal(data.slots.find((x) => x.m === 720).s, 'free', 'cancel frees the slot');
});

test('barbers only touch their own chair', async () => {
  const c = client(); await c.register('barb-c@t.local');
  const mine = await c.call('POST', '/api/bookings', { barberId: 1, serviceId: 1, date: tomorrow(), start: 900 });
  const other = await c.call('POST', '/api/bookings', { barberId: 3, serviceId: 1, date: tomorrow(), start: 900 });
  const barber = client(); await barber.login('barber@t.local');
  const day = await barber.call('GET', `/api/staff/day?date=${tomorrow()}`);
  assert.equal(day.status, 200);
  assert.ok(day.data.bookings.every((b) => b.barberId === 1));
  assert.equal((await barber.call('POST', `/api/bookings/${other.data.booking.id}/cancel`)).status, 403);
  assert.equal((await barber.call('POST', '/api/blocks', { barberId: 3, date: tomorrow(), start: 960 })).status, 403);
  assert.equal((await barber.call('POST', `/api/bookings/${mine.data.booking.id}/status`, { status: 'completed' })).status, 409, 'cannot close a future booking');
});

test('points come from completed visits and rewards need enough of them', async () => {
  const c = client(); await c.register('pts@t.local');
  const uid = app.db.prepare('SELECT id FROM users WHERE email = ?').get('pts@t.local').id;
  const today = shopNow('Asia/Kathmandu').date;
  const bid = Number(app.db.prepare(`INSERT INTO bookings (ref, customer_id, barber_id, service_id, service, date, start_min, mins, price, points) VALUES ('TST001', ?, 1, 3, 'Haircut and beard', ?, 0, 60, 700, 200)`).run(uid, addDays(today, -1)).lastInsertRowid);
  assert.equal((await c.call('POST', '/api/redemptions', { rewardId: 1 })).status, 409);
  const owner = client(); await owner.login('owner@t.local');
  assert.equal((await owner.call('POST', `/api/bookings/${bid}/status`, { status: 'completed' })).status, 200);
  assert.equal((await owner.call('POST', `/api/bookings/${bid}/status`, { status: 'completed' })).status, 409, 'no double points');
  const red = await c.call('POST', '/api/redemptions', { rewardId: 1 });
  assert.equal(red.status, 200);
  assert.equal((await c.call('POST', '/api/redemptions', { rewardId: 1 })).status, 409, 'points are reserved');
  const list = await owner.call('GET', '/api/owner/redemptions');
  const x = list.data.redemptions.find((y) => y.code === red.data.code);
  assert.equal((await owner.call('POST', `/api/owner/redemptions/${x.id}/grant`)).status, 200);
  const sum = await c.call('GET', '/api/my/summary');
  assert.equal(sum.data.points.balance, 50);
});

test('admin manages users and every action is audited', async () => {
  const a = client(); await a.login('admin@t.local', 'admin');
  const r = await a.call('POST', '/api/admin/users', { role: 'barber', name: 'New Barber', email: 'nb@t.local', password: 'temp-pass-123' });
  assert.equal(r.status, 200);
  assert.ok(app.db.prepare('SELECT 1 FROM barbers WHERE user_id = ?').get(r.data.id), 'barber profile created');
  const me = (await a.call('GET', '/api/admin/me')).data.user;
  assert.equal((await a.call('PATCH', `/api/admin/users/${me.id}`, { role: 'customer' })).status, 409, 'cannot demote self');
  assert.equal((await a.call('POST', `/api/admin/users/${r.data.id}/delete`)).status, 200);
  const gone = app.db.prepare('SELECT * FROM users WHERE id = ?').get(r.data.id);
  assert.equal(gone.active, 0); assert.match(gone.email, /@invalid$/);
  const log = await a.call('GET', '/api/admin/audit');
  assert.ok(log.data.audit.some((x) => x.action === 'user.created'));
});

test('session cookie is HttpOnly and SameSite, logout ends it', async () => {
  const c = client();
  const r = await c.call('POST', '/api/auth/register', { name: 'Cookie Test', email: 'cookie@t.local', phone: '9811111111', password: 'secret-pass-99' });
  const set = r.headers.get('set-cookie');
  assert.match(set, /HttpOnly/); assert.match(set, /SameSite=Strict/);
  c.csrf = (await c.call('GET', '/api/auth/me')).data.csrf;
  await c.call('POST', '/api/auth/logout');
  assert.equal((await c.call('GET', '/api/auth/me')).data.user, null);
});

test('origin check works behind a hosting proxy and still blocks other sites', async () => {
  const cfg2 = { ...loadConfig({ PUBLIC_ORIGIN: 'irisbarber-production.up.railway.app', TRUST_PROXY: '1', DB_FILE: ':memory:', PUBLIC_DIR: 'public' }), rateFactor: 100 };
  assert.equal(cfg2.origin, 'irisbarber-production.up.railway.app');
  const app2 = createApp(cfg2);
  await new Promise((r) => app2.server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${app2.server.address().port}/api/auth/register`;
  const send = (origin, extra = {}) => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin, Host: 'internal:3000', ...extra },
    body: JSON.stringify({ name: 'Proxy Test', email: `p${Math.random()}@t.local`, phone: '9800000000', password: 'proxy-pass-123' }) });
  try {
    assert.equal((await send('https://irisbarber-production.up.railway.app')).status, 200, 'PUBLIC_ORIGIN without https:// still matches');
    assert.equal((await send('https://shop.example.com', { 'X-Forwarded-Host': 'shop.example.com' })).status, 200, 'forwarded host matches');
    assert.equal((await send('https://evil.example')).status, 403, 'other sites are refused');
  } finally { app2.server.close(); app2.server.closeAllConnections?.(); }
});

test('admin adds, edits, removes and restores barbers', async () => {
  const a = client(); await a.login('admin@t.local', 'admin');
  const owner = client(); await owner.login('owner@t.local');
  assert.equal((await owner.call('POST', '/api/admin/barbers', { name: 'Nope' })).status, 401, 'owner cannot use admin routes');

  // Add with a login, then edit.
  const add = await a.call('POST', '/api/admin/barbers', { name: 'Kiran', bio: 'Fades', email: 'kiran@t.local', password: 'kiran-pass-123' });
  assert.equal(add.status, 200);
  const kid = add.data.id;
  assert.equal((await a.call('PATCH', `/api/admin/barbers/${kid}`, { name: 'Kiran T', bio: 'Fades and beards', active: true, sort: 0 })).status, 200);
  let pub = (await client().call('GET', '/api/public/shop')).data;
  assert.ok(pub.barbers.some((b) => b.name === 'Kiran T'));

  // A customer books Kiran; removing needs explicit consent to cancel it.
  const c = client(); await c.register('kiran-cust@t.local');
  const bk = await c.call('POST', '/api/bookings', { barberId: kid, serviceId: 1, date: tomorrow(), start: 600 });
  assert.equal(bk.status, 200);
  assert.equal((await a.call('POST', `/api/admin/barbers/${kid}/remove`, {})).status, 409);
  const rm = await a.call('POST', `/api/admin/barbers/${kid}/remove`, { cancelUpcoming: true, disableLogin: true });
  assert.equal(rm.status, 200);
  assert.equal(rm.data.cancelled, 1);
  assert.equal(rm.data.deleted, false, 'kept because it has booking history');
  assert.equal(app.db.prepare('SELECT status FROM bookings WHERE id = ?').get(bk.data.booking.id).status, 'cancelled');
  assert.ok((await c.call('GET', '/api/notes')).data.items.some((n) => n.title === 'Your booking was cancelled'), 'customer told');
  assert.equal((await client().login('kiran@t.local')).status, 401, 'login disabled');
  pub = (await client().call('GET', '/api/public/shop')).data;
  assert.ok(!pub.barbers.some((b) => b.id === kid), 'gone from the website');
  assert.ok(!(await owner.call('GET', '/api/owner/catalog')).data.barbers.some((b) => b.id === kid), 'gone from the owner list');
  assert.equal((await c.call('POST', '/api/bookings', { barberId: kid, serviceId: 1, date: tomorrow(), start: 660 })).status, 404);

  // Restore comes back on leave; history still points at the right name.
  assert.equal((await a.call('POST', `/api/admin/barbers/${kid}/restore`)).status, 200);
  const row = (await a.call('GET', '/api/admin/barbers')).data.barbers.find((b) => b.id === kid);
  assert.equal(row.removed, 0); assert.equal(row.active, 0);

  // A barber with no history is deleted outright.
  const temp = await a.call('POST', '/api/admin/barbers', { name: 'Temp' });
  const rm2 = await a.call('POST', `/api/admin/barbers/${temp.data.id}/remove`, {});
  assert.equal(rm2.data.deleted, true);
  assert.equal(app.db.prepare('SELECT 1 FROM barbers WHERE id = ?').get(temp.data.id), undefined);
});

test('admin runs the shop: desk, blocks, check-off, menu, rewards, points and reward requests', async () => {
  const a = client(); await a.login('admin@t.local', 'admin');
  const owner = client(); await owner.login('owner@t.local');
  assert.equal((await owner.call('GET', '/api/admin/day')).status, 401, 'owner cookie does not open admin routes');
  assert.equal((await a.call('GET', '/api/owner/catalog')).status, 401, 'admin cookie does not open owner routes');

  const day = await a.call('GET', `/api/admin/day?date=${tomorrow()}`);
  assert.equal(day.status, 200);
  assert.ok(day.data.barbers.length >= 1);
  const free = day.data.barbers.find((b) => b.id === 1).slots.find((x) => x.s === 'free').m;
  const blk = await a.call('POST', '/api/admin/blocks', { barberId: 1, date: tomorrow(), start: free, mins: 30 });
  assert.equal(blk.status, 200, JSON.stringify(blk.data));
  const st = Object.fromEntries((await client().call('GET', `/api/public/slots?barber=1&date=${tomorrow()}`)).data.slots.map((x) => [x.m, x.s]));
  assert.equal(st[free], 'booked');
  assert.equal((await a.call('DELETE', `/api/admin/blocks/${blk.data.id}`)).status, 200);

  const svc = await a.call('POST', '/api/admin/services', { name: 'Hot towel', mins: 30, price: 300, points: 30 });
  assert.equal(svc.status, 200);
  assert.equal((await a.call('PATCH', `/api/admin/services/${svc.data.id}`, { price: 350, active: false })).status, 200);
  const rw = await a.call('POST', '/api/admin/rewards', { name: 'Free wash', cost: 20 });
  assert.equal(rw.status, 200);
  const cat = (await a.call('GET', '/api/admin/catalog')).data;
  assert.equal(cat.services.find((x) => x.id === svc.data.id).price, 350);

  const c = client(); await c.register('adm-pts@t.local');
  const uid = app.db.prepare('SELECT id FROM users WHERE email = ?').get('adm-pts@t.local').id;
  const bid = Number(app.db.prepare(`INSERT INTO bookings (ref, customer_id, barber_id, service_id, service, date, start_min, mins, price, points) VALUES ('ADM001', ?, 1, 1, 'Haircut', ?, 0, 30, 400, 40)`).run(uid, addDays(shopNow('Asia/Kathmandu').date, -1)).lastInsertRowid);
  assert.equal((await a.call('POST', `/api/admin/bookings/${bid}/status`, { status: 'completed' })).status, 200);
  const adj = await a.call('POST', `/api/admin/customers/${uid}/points`, { delta: 5, reason: 'Sorry for the wait' });
  assert.equal(adj.data.balance, 45);
  assert.equal((await a.call('GET', `/api/admin/customers?q=adm-pts`)).data.customers.length, 1);
  const red = await c.call('POST', '/api/redemptions', { rewardId: rw.data.id });
  assert.equal(red.status, 200);
  const x = (await a.call('GET', '/api/admin/redemptions')).data.redemptions.find((y) => y.code === red.data.code);
  assert.equal((await a.call('POST', `/api/admin/redemptions/${x.id}/grant`)).status, 200);
  assert.equal((await a.call('GET', `/api/admin/customers/${uid}`)).data.customer.balance, 25);
  assert.equal((await a.call('GET', '/api/admin/today')).status, 200);
});

test('with ADMIN_HOST set, the admin panel lives only on its own domain', async () => {
  const sep = createApp({ ...cfg, origin: 'shop.test', adminHost: 'admin.shop.test' });
  await new Promise((r) => sep.server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${sep.server.address().port}`;
  await sep.db.prepare('INSERT INTO users (role, name, email, phone, password_hash) VALUES (?, ?, ?, ?, ?)').run('admin', 'Admin', 'sep@t.local', '', await hashPassword('correct-horse-1'));
  const req = (host, p, opt = {}) => new Promise((resolve, reject) => {
    const r = http.request(url + p, { method: opt.method || 'GET', headers: { Host: host, ...(opt.headers || {}) } }, (res) => {
      let b = ''; res.on('data', (c) => { b += c; }); res.on('end', () => resolve({ status: res.statusCode, body: b, headers: res.headers }));
    });
    r.on('error', reject); r.end(opt.body);
  });
  const login = { method: 'POST', body: JSON.stringify({ email: 'sep@t.local', password: 'correct-horse-1' }), headers: { 'Content-Type': 'application/json' } };
  try {
    // Public site: no trace of the admin panel.
    assert.equal((await req('shop.test', '/admin')).status, 404);
    assert.equal((await req('shop.test', '/js/admin.js')).status, 404);
    assert.equal((await req('shop.test', '/api/admin/me')).status, 404);
    assert.equal((await req('shop.test', '/api/admin/login', { ...login, headers: { ...login.headers, Origin: 'http://shop.test' } })).status, 404);
    assert.equal((await req('shop.test', '/')).status, 200);
    // Without TRUST_PROXY, X-Forwarded-Host cannot smuggle admin onto the public site.
    assert.equal((await req('shop.test', '/api/admin/me', { headers: { 'X-Forwarded-Host': 'admin.shop.test' } })).status, 404);
    // Admin domain: the panel at /, admin API only, nothing from the shop app.
    const home = await req('admin.shop.test', '/');
    assert.equal(home.status, 200); assert.match(home.body, /Admin panel/);
    assert.equal((await req('admin.shop.test', '/admin')).status, 301);
    assert.equal((await req('admin.shop.test', '/js/admin.js')).status, 200);
    assert.equal((await req('admin.shop.test', '/css/app.css')).status, 200);
    assert.equal((await req('admin.shop.test', '/app')).status, 404);
    assert.equal((await req('admin.shop.test', '/api/auth/login', login)).status, 404);
    assert.equal((await req('admin.shop.test', '/api/public/shop')).status, 404);
    assert.match((await req('admin.shop.test', '/robots.txt')).body, /Disallow: \//);
    // Changes on the admin domain must come from the admin domain, not the public site.
    assert.equal((await req('admin.shop.test', '/api/admin/login', { ...login, headers: { ...login.headers, Origin: 'http://shop.test' } })).status, 403);
    assert.equal((await req('admin.shop.test', '/api/admin/login', { ...login, headers: { ...login.headers, Origin: 'http://admin.shop.test' } })).status, 200);
  } finally { sep.server.close(); sep.server.closeAllConnections?.(); }
});

test('behind a proxy that rewrites Host (like Railway), the forwarded host picks the admin domain', async () => {
  const sep = createApp({ ...cfg, origin: 'shop.test', adminHost: 'admin.shop.test', trustProxy: true });
  await new Promise((r) => sep.server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${sep.server.address().port}`;
  const get = (p, xfh) => new Promise((resolve, reject) => {
    const r = http.request(url + p, { headers: { Host: 'internal:8080', 'X-Forwarded-Host': xfh } }, (res) => { res.resume(); resolve(res.statusCode); });
    r.on('error', reject); r.end();
  });
  try {
    assert.equal(await get('/api/admin/me', 'admin.shop.test'), 200);
    assert.equal(await get('/api/admin/me', 'shop.test'), 404);
    assert.equal(await get('/api/admin/me', 'admin.shop.test, shop.test'), 404, 'only the proxy-added last entry counts');
    assert.equal(await get('/', 'shop.test'), 200);
  } finally { sep.server.close(); sep.server.closeAllConnections?.(); }
});
