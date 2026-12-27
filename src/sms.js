// Text messages: the wording (built in, then the platform's, then the shop's own), and the provider behind an adapter.
// With SPARROW_TOKEN set, texts go out through Sparrow SMS; without it nothing leaves the server: each text is
// logged as "test" and kept in a short in-memory outbox, which is what development and the tests read.

export const SMS_KINDS = ['otp', 'confirm', 'reminder', 'moved', 'cancelled', 'thanks', 'birthday'];
export const SMS_FIELDS = ['name', 'business', 'service', 'staff', 'date', 'time', 'ref', 'link', 'review', 'code', 'phone'];

// Built-in wording. {field} is filled in when sent; an empty field is dropped with the space before it.
export const SMS_DEFAULTS = {
  otp: { en: '{code} is your {business} sign-in code. It works for 10 minutes. Never share it.', ne: '{business} मा साइन इन गर्ने कोड {code} हो। १० मिनेटसम्म मात्र चल्छ। कसैलाई नदिनुहोस्।' },
  confirm: { en: 'Hi {name}, you are booked at {business}: {service} with {staff}, {date} at {time}. Ref {ref}. Change or cancel: {link}', ne: 'नमस्ते {name}, {business} मा {date} {time} बजे {staff} सँग {service} बुक भयो। Ref {ref}। परिवर्तन वा रद्द: {link}' },
  reminder: { en: 'Reminder: {service} at {business}, {date} at {time} with {staff}. Can\'t make it? {link}', ne: 'सम्झना: {business} मा {date} {time} बजे {staff} सँग {service}। आउन नसक्ने भए: {link}' },
  moved: { en: 'Hi {name}, your {service} at {business} is now {date} at {time} with {staff}. Ref {ref}. {link}', ne: 'नमस्ते {name}, {business} मा तपाईंको {service} अब {date} {time} बजे {staff} सँग छ। Ref {ref}। {link}' },
  cancelled: { en: 'Hi {name}, your {service} at {business} on {date} at {time} is cancelled. Book again: {link}', ne: 'नमस्ते {name}, {business} मा {date} {time} को {service} रद्द भयो। फेरि बुक गर्न: {link}' },
  thanks: { en: 'Thanks for visiting {business}, {name}! How did we do? {review}', ne: '{business} आउनुभएकोमा धन्यवाद {name}! हाम्रो सेवा कस्तो लाग्यो? {review}' },
  birthday: { en: 'Happy birthday, {name}! Everyone at {business} wishes you a great year. {link}', ne: 'जन्मदिनको शुभकामना {name}! {business} परिवारबाट सुखद वर्षको शुभकामना। {link}' },
};

// Nepali mobile numbers as Sparrow takes them: ten digits starting 97 or 98 (any +977, 977 or 0 in front is dropped).
export function mobile(v) {
  let d = String(v ?? '').replace(/\D/g, '');
  if (d.startsWith('977') && d.length === 13) d = d.slice(3);
  if (d.startsWith('0') && d.length === 11) d = d.slice(1);
  return /^9[678]\d{8}$/.test(d) ? d : null;
}

// Texts are billed per part: 160 plain characters (153 when split), or 70 when any Nepali or other non-plain character
// is in it (67 when split).
export function segments(text) {
  const t = String(text);
  const unicode = /[^\n\r\x20-\x7E£¥èéùìòÇØøÅå_ÆæßÉ¡ÄÖÑÜ§¿äöñüà]/.test(t);
  const one = unicode ? 70 : 160, part = unicode ? 67 : 153, n = [...t].length;
  return n <= one ? 1 : Math.ceil(n / part);
}

export function render(template, vars) {
  // With no link to give, the sentence that offers it goes too.
  return (vars.link === '' ? String(template).replace(/[^.!?।]*\{link\}/g, '') : String(template))
    .replace(/ ?\{(\w+)\}/g, (m, k) => (vars[k] == null || vars[k] === '' ? '' : m.startsWith(' ') ? ' ' + vars[k] : String(vars[k])))
    .replace(/\s+([.,!?।])/g, '$1').trim().slice(0, 612);
}

// The provider. Swap by adding another object with the same send().
function sparrow(token, from) {
  return {
    name: 'sparrow',
    async send(to, text) {
      const res = await fetch('https://api.sparrowsms.com/v2/sms/', {
        method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ token, from, to, text }), signal: AbortSignal.timeout(10_000),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || (data.response_code && data.response_code !== 200)) throw new Error(`Sparrow ${res.status} ${data.response || ''}`.trim());
      return String(data.message_id ?? data.id ?? '');
    },
  };
}
const testProvider = { name: 'test', async send() { return ''; } };

export function createSms({ db, env = process.env, echo = false }) {
  const q = (sql) => db.prepare(sql);
  const provider = env.SPARROW_TOKEN ? sparrow(env.SPARROW_TOKEN, env.SMS_FROM || 'SalonAdmin') : testProvider;
  const outbox = []; // test mode only: the last texts, newest last

  // Wording for one kind of text in one language: the shop's, the platform's, or the built-in one.
  async function wording(shopId, kind, lang) {
    const own = await q('SELECT body FROM sms_templates WHERE shop_id = ? AND kind = ? AND lang = ?').get(shopId, kind, lang);
    if (own) return own.body;
    const platform = JSON.parse((await q("SELECT v FROM kv WHERE k = 'sms_templates'").get())?.v || '{}');
    return platform[kind]?.[lang] || SMS_DEFAULTS[kind][lang] || SMS_DEFAULTS[kind].en;
  }

  // Sends one text and records it. Never throws: a failed text must not undo the booking that caused it.
  async function send({ shopId, to, kind, vars, lang = 'en', userId = null, bookingId = null }) {
    const phone = mobile(to);
    if (!phone) return { status: 'skipped' };
    const body = render(await wording(shopId, kind, lang), vars);
    let status = provider.name === 'test' ? 'test' : 'sent', providerId = null, error = null;
    try { providerId = await provider.send(phone, body); } catch (e) { status = 'failed'; error = e.message.slice(0, 200); console.warn('SMS failed', e.message); }
    if (provider.name === 'test') {
      outbox.push({ to: phone, kind, body, shopId }); if (outbox.length > 200) outbox.shift();
      // Local development only (never in production): show the text, so sign-in codes can be used.
      if (echo) console.log(`[test SMS to ${phone}] ${body}`);
    }
    await q('INSERT INTO sms_log (shop_id, user_id, booking_id, phone, kind, body, segments, status, provider_id, error) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(shopId, userId, bookingId, phone, kind, kind === 'otp' ? body.replace(/\d{6}/g, '••••••') : body, segments(body), status, providerId, error);
    return { status, body };
  }

  return { send, wording, outbox, provider: provider.name };
}
