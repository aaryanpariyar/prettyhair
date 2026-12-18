// All booking times are in the shop's own time zone, whatever the server's is.
const fmtCache = new Map();
function fmt(tz) {
  if (!fmtCache.has(tz)) {
    fmtCache.set(tz, new Intl.DateTimeFormat('en-GB', {
      timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    }));
  }
  return fmtCache.get(tz);
}

export function shopNow(tz, at = new Date()) {
  const p = {};
  for (const x of fmt(tz).formatToParts(at)) p[x.type] = x.value;
  return { date: `${p.year}-${p.month}-${p.day}`, min: Number(p.hour) * 60 + Number(p.minute) };
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
export function isDate(s) {
  if (typeof s !== 'string' || !DATE_RE.test(s)) return false;
  const d = new Date(s + 'T00:00:00Z');
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

export function addDays(s, n) {
  const d = new Date(s + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

export const dow = (s) => new Date(s + 'T00:00:00Z').getUTCDay();
export const hm = (m) => String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0');
export function toMin(t) {
  if (typeof t !== 'string' || !/^\d{2}:\d{2}$/.test(t)) return NaN;
  const [h, m] = t.split(':').map(Number);
  return h < 24 && m < 60 ? h * 60 + m : NaN;
}

// The UTC instant (ms) of a wall-clock time in a time zone, e.g. midnight in Kathmandu. Handles any zone, DST included.
export function zonedToUtc(date, min, tz) {
  const [y, m, d] = date.split('-').map(Number);
  const wall = Date.UTC(y, m - 1, d, 0, min);
  const offset = (t) => { const n = shopNow(tz, new Date(t)); const [yy, mm, dd] = n.date.split('-').map(Number); return Date.UTC(yy, mm - 1, dd, 0, n.min) - Math.floor(t / 60_000) * 60_000; };
  const first = wall - offset(wall);
  return wall - offset(first);
}

// Local days from..to (inclusive) in tz, as a half-open UTC range of ISO strings for comparing with stored UTC times.
export function utcRange(from, to, tz) {
  return [new Date(zonedToUtc(from, 0, tz)).toISOString(), new Date(zonedToUtc(addDays(to, 1), 0, tz)).toISOString()];
}
