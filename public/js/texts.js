// The owner's text messages: on or off, the reminder time, the review link, the wording in English and Nepali,
// this month's use against the plan, a test send and the last texts sent.
import { $, $$, esc, api, toast, busy, formData, when } from './ui.js';

const KIND = { confirm: 'Booking made', reminder: 'Reminder', moved: 'Booking moved', cancelled: 'Booking cancelled', thanks: 'Thank you (with review link)', birthday: 'Birthday wish' };

export async function textsPanel(el) {
  const t = await api('GET', '/api/owner/texts');
  const mine = t.templates.filter((x) => KIND[x.kind]);
  el.innerHTML = `<form class="card stack" id="fTexts"><h2>Text messages</h2>
    <p class="small mute">${t.provider === 'test' ? 'Test mode: texts are recorded here but not sent. They go out once the platform sets up its SMS account.' : 'Sent through the platform\'s SMS account.'}</p>
    <div class="figs"><div class="fig"><b class="num">${t.usage.texts}</b><span>texts this month</span></div><div class="fig ${t.usage.included != null && t.usage.parts > t.usage.included ? 'hot' : ''}"><b class="num">${t.usage.parts}${t.usage.included != null ? ` / ${t.usage.included}` : ''}</b><span>SMS used${t.usage.included != null ? ' of your plan' : ''}</span></div></div>
    <label class="check"><input type="checkbox" name="on" ${t.on ? 'checked' : ''}> Send texts to customers</label>
    <p class="small mute">${t.reminderHours ? `Reminders go ${t.reminderHours} hour(s) before; change that under How you work.` : 'Reminders are off (set the hours under How you work).'}</p>
    <label class="field">Review link <span class="hint">for the thank-you text; leave empty for none</span><input name="reviewUrl" type="url" placeholder="https://g.page/r/…" value="${esc(t.reviewUrl)}"></label>
    <div class="two"><label class="field">Message<select id="tKind">${mine.filter((x) => x.lang === 'en').map((x) => `<option value="${x.kind}">${KIND[x.kind]}</option>`).join('')}</select></label>
      <label class="field">Language<select id="tLang"><option value="en">English</option><option value="ne">नेपाली</option></select></label></div>
    <label class="field"><span id="tState"></span><textarea id="tBody" rows="3" maxlength="480"></textarea></label>
    <p class="small mute">Fields: ${t.fields.filter((f) => f !== 'code').map((f) => `<code>{${f}}</code>`).join(' ')} · <span id="tParts"></span></p>
    <div class="row"><button type="button" class="btn ghost sm" id="tReset">Use the standard wording</button><input class="input sm" id="tPhone" type="tel" placeholder="98XXXXXXXX" maxlength="16"><button type="button" class="btn ghost sm" id="tTest">Send a test</button></div>
    <button class="btn go">Save</button>
    <details><summary class="small">Last texts</summary><div class="list">${t.recent.map((x) => `<div class="item small"><span class="grow">${esc(KIND[x.kind] || 'Sign-in code')} · ${esc(x.phone)}</span><span class="tag ${x.status === 'failed' ? 'warn' : ''}">${esc(x.status)}</span><span class="mute">${esc(when(x.at))}</span></div>`).join('') || '<p class="mute small">None yet.</p>'}</div></details>
  </form>`;
  const f = $('#fTexts', el), edits = new Map();
  const cur = () => `${$('#tKind', el).value}:${$('#tLang', el).value}`;
  const tpl = () => mine.find((x) => `${x.kind}:${x.lang}` === cur());
  const parts = (v) => { const uni = /[^\x20-\x7E\n]/.test(v), n = [...v].length; return n <= (uni ? 70 : 160) ? 1 : Math.ceil(n / (uni ? 67 : 153)); };
  const show = () => {
    const x = tpl(), body = edits.get(cur()) ?? x.body;
    $('#tBody', el).value = body;
    $('#tState', el).textContent = edits.has(cur()) ? 'Changed (not saved yet)' : x.own ? 'Your wording' : 'Standard wording';
    $('#tParts', el).textContent = `about ${parts(body)} SMS each (names and dates make it longer)`;
  };
  $('#tKind', el).addEventListener('change', show);
  $('#tLang', el).addEventListener('change', show);
  $('#tBody', el).addEventListener('input', (e) => { edits.set(cur(), e.target.value); $('#tState', el).textContent = 'Changed (not saved yet)'; $('#tParts', el).textContent = `about ${parts(e.target.value)} SMS each`; });
  $('#tReset', el).addEventListener('click', () => { edits.set(cur(), tpl().builtIn); show(); });
  $('#tTest', el).addEventListener('click', (e) => busy(e.target, async () => {
    const [kind, lang] = cur().split(':');
    const r = await api('POST', '/api/owner/texts/test', { kind, lang, phone: $('#tPhone', el).value });
    toast(r.status === 'test' ? 'Recorded (test mode, not sent).' : r.status === 'sent' ? 'Sent.' : 'The text could not be sent.', r.status === 'failed');
  }).catch((x) => toast(x.message, true)));
  f.addEventListener('submit', (e) => {
    e.preventDefault();
    const d = formData(f);
    busy(f.querySelector('button.go'), async () => {
      await api('PUT', '/api/owner/texts', { on: d.on, reviewUrl: d.reviewUrl,
        templates: [...edits].map(([k, body]) => { const [kind, lang] = k.split(':'); return { kind, lang, body }; }) });
      toast('Saved.');
      await textsPanel(el);
    }).catch((x) => toast(x.message, true));
  });
  show();
  $$('textarea', el).forEach((x) => { x.style.width = '100%'; });
}
