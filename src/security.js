import crypto from 'node:crypto';
import { promisify } from 'node:util';

const scrypt = promisify(crypto.scrypt);
const N = 2 ** 15, R = 8, P = 1, KEYLEN = 64;
const MAXMEM = 128 * N * R * 2;

export async function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  const key = await scrypt(pw.normalize('NFKC'), salt, KEYLEN, { N, r: R, p: P, maxmem: MAXMEM });
  return `scrypt$${N}$${R}$${P}$${salt.toString('base64')}$${key.toString('base64')}`;
}

export async function verifyPassword(pw, stored) {
  const parts = String(stored).split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const [, n, r, p, saltB64, keyB64] = parts;
  const expected = Buffer.from(keyB64, 'base64');
  const key = await scrypt(String(pw).normalize('NFKC'), Buffer.from(saltB64, 'base64'), expected.length,
    { N: Number(n), r: Number(r), p: Number(p), maxmem: 128 * Number(n) * Number(r) * 2 });
  return crypto.timingSafeEqual(key, expected);
}

// Used when no account matches, so a wrong email takes as long as a wrong password.
let dummy;
export async function burnPasswordCheck(pw) {
  dummy ??= await hashPassword('not-a-real-password-' + crypto.randomUUID());
  await verifyPassword(pw, dummy);
}

export const newToken = () => crypto.randomBytes(32).toString('base64url');
export const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');
export const safeEqual = (a, b) => {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};

const CODE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export function shortCode(len = 6) {
  const bytes = crypto.randomBytes(len);
  let s = '';
  for (const b of bytes) s += CODE_CHARS[b % CODE_CHARS.length];
  return s;
}

// Fixed-window limiter kept in memory. Enough for one server process.
export class RateLimiter {
  constructor() { this.hits = new Map(); setInterval(() => this.sweep(), 60_000).unref(); }
  take(key, limit, windowMs) {
    const now = Date.now();
    let e = this.hits.get(key);
    if (!e || e.reset <= now) { e = { count: 0, reset: now + windowMs }; this.hits.set(key, e); }
    e.count++;
    return { ok: e.count <= limit, retryAfter: Math.ceil((e.reset - now) / 1000) };
  }
  sweep() { const now = Date.now(); for (const [k, e] of this.hits) if (e.reset <= now) this.hits.delete(k); }
}

// ---------- input checks ----------
export class HttpError extends Error {
  constructor(status, message, extra) { super(message); this.status = status; this.extra = extra; }
}
export const bad = (msg) => new HttpError(400, msg);

const CTRL = /[\u0000-\u001f\u007f]/g;
export function str(v, name, { min = 0, max = 200, required = true } = {}) {
  if (v === undefined || v === null) v = '';
  if (typeof v !== 'string') throw bad(`${name} must be text.`);
  v = v.replace(CTRL, ' ').trim();
  if (required && !v) throw bad(`${name} is required.`);
  if (v.length < min) throw bad(`${name} must be at least ${min} characters.`);
  if (v.length > max) throw bad(`${name} must be at most ${max} characters.`);
  return v;
}
export function int(v, name, { min = -1e9, max = 1e9 } = {}) {
  const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
  if (!Number.isInteger(n)) throw bad(`${name} must be a whole number.`);
  if (n < min || n > max) throw bad(`${name} must be between ${min} and ${max}.`);
  return n;
}
export const bool = (v) => v === true || v === 1 || v === '1' || v === 'true';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
export function email(v) {
  const e = str(v, 'Email', { max: 254 }).toLowerCase();
  if (!EMAIL_RE.test(e)) throw bad('Enter a valid email address.');
  return e;
}
// What someone signs in with: an email, or a username (kept with an address that is never mailed).
export function loginId(v) {
  const s = str(v, 'Username or email', { max: 254 }).toLowerCase();
  if (s.includes('@')) return { email: email(s), username: null };
  if (!/^[a-z0-9][a-z0-9._-]{2,29}$/.test(s)) throw bad('Enter an email address, or a username of 3 to 30 letters and numbers.');
  return { email: `${s}@invalid`, username: s };
}
// A site address as "https://host", or '' for none.
export function website(v) {
  const s = str(v, 'Website', { max: 200, required: false });
  if (!s) return '';
  let u;
  try { u = new URL(/^https?:\/\//i.test(s) ? s : 'https://' + s); } catch { throw bad('Enter a website like www.example.com.'); }
  return u.origin;
}
export function phone(v, required = true) {
  const p = str(v, 'Phone', { max: 20, required });
  if (p && !/^\+?[0-9][0-9\s-]{6,18}$/.test(p)) throw bad('Enter a valid phone number.');
  return p;
}
export function password(v) {
  if (typeof v !== 'string') throw bad('Password is required.');
  if (v.length < 10) throw bad('Password must be at least 10 characters.');
  if (v.length > 200) throw bad('Password is too long.');
  if (!/[a-zA-Z]/.test(v) || !/[0-9]/.test(v)) throw bad('Password needs at least one letter and one number.');
  return v;
}
