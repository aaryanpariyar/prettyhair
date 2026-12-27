// Business presets: what a new business starts with. The presets live in the database so the platform admin can
// edit them without a release; applying one copies its rules and menu into the shop, which then owns them.

// The client's business type, from the preset picked for it.
export const PRESET_KIND = {
  barbershop: 'barbershop', salon: 'salon', nails: 'salon', spa: 'spa', dental: 'clinic', physio: 'clinic',
  skin: 'clinic', gym: 'gym', studio: 'gym', tutor: 'tutor', custom: 'other',
};
export const WORDS = ['customer', 'client', 'patient', 'member', 'student'];
export const TEAM_MODES = ['solo', 'reception', 'team'];

// Checks a preset's data before it is saved, so a bad edit cannot break new clients. Returns the cleaned data.
export function checkPreset(d) {
  const fail = (m) => { throw Object.assign(new Error(m), { status: 400 }); };
  if (!d || typeof d !== 'object' || Array.isArray(d)) fail('The preset must be a JSON object.');
  if (!WORDS.includes(d.word)) fail(`word must be one of ${WORDS.join(', ')}.`);
  if (!TEAM_MODES.includes(d.teamMode)) fail(`teamMode must be one of ${TEAM_MODES.join(', ')}.`);
  const r = d.rules || {};
  if (![15, 30].includes(r.step)) fail('rules.step must be 15 or 30.');
  if (!Number.isInteger(r.buffer) || r.buffer < 0 || r.buffer > 120) fail('rules.buffer must be 0 to 120 minutes.');
  if (!Number.isInteger(r.cancelHours) || r.cancelHours < 0 || r.cancelHours > 72) fail('rules.cancelHours must be 0 to 72.');
  if (!Number.isInteger(d.reminderHours) || d.reminderHours < 0 || d.reminderHours > 72) fail('reminderHours must be 0 to 72.');
  if (!Array.isArray(d.modules) || d.modules.some((m) => typeof m !== 'string')) fail('modules must be a list of names.');
  if (!Array.isArray(d.categories)) fail('categories must be a list.');
  for (const c of d.categories) {
    if (!c?.name || typeof c.name !== 'string') fail('Every category needs a name.');
    if (!Array.isArray(c.services)) fail(`Category ${c.name} needs a services list.`);
    for (const s of c.services) {
      if (!s?.name || typeof s.name !== 'string') fail(`A service in ${c.name} has no name.`);
      if (!Number.isInteger(s.mins) || s.mins < 5 || s.mins > 480 || s.mins % 5) fail(`${s.name}: mins must be 5 to 480, in fives.`);
      if (!Number.isInteger(s.price) || s.price < 0) fail(`${s.name}: price must be whole paisa (Rs 500 is 50000).`);
    }
  }
  return d;
}

// Copies a preset into a shop that has just been created (inside the caller's transaction).
export async function applyPreset(q, shopId, code) {
  const p = await q('SELECT code, data FROM presets WHERE code = ?').get(code);
  if (!p) throw Object.assign(new Error('Unknown preset.'), { status: 400 });
  const d = p.data;
  await q(`UPDATE shops SET preset = ?, word = ?, team_mode = ?, modules = ?, step_min = ?, buffer_min = ?, cancel_hours = ?, reminder_hours = ?,
      ref_points = ? WHERE id = ?`)
    .run(p.code, d.word, d.teamMode, d.modules, d.rules.step, d.rules.buffer, d.rules.cancelHours, d.reminderHours,
      d.referral?.on ? d.referral.points ?? 0 : 0, shopId);
  let sort = 0;
  for (const [i, c] of d.categories.entries()) {
    const cid = (await q('INSERT INTO service_categories (shop_id, name, sort) VALUES (?, ?, ?)').run(shopId, c.name, i)).lastInsertRowid;
    for (const s of c.services) {
      // Prices are a starting guess: the owner is asked to confirm them (price_set = false until they do).
      await q('INSERT INTO services (shop_id, category_id, name, mins, price, points, sort, price_set) VALUES (?, ?, ?, ?, ?, ?, ?, false)')
        .run(shopId, cid, s.name, s.mins, s.price, d.loyalty?.on ? Math.round(s.price / 1000) : 0, sort++);
    }
  }
  for (const rw of d.loyalty?.on ? d.loyalty.rewards || [] : []) await q('INSERT INTO rewards (shop_id, name, cost) VALUES (?, ?, ?)').run(shopId, rw.name, rw.cost);
  return p.code;
}
