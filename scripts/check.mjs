// Runs after each build: fails on broken images or a half-translated text, and lists what is still TODO.
import { readFileSync, existsSync, statSync } from 'node:fs';

const salon = JSON.parse(readFileSync('src/data/salon.json', 'utf8'));
const todos = [], errors = [], warnings = [];

(function walk(v, path) {
  if (v === null) return todos.push(path);
  if (typeof v !== 'object') return;
  if ('en' in v !== 'ne' in v || ('en' in v && !v.en !== !v.ne)) errors.push(`${path}: needs both "en" and "ne"`);
  for (const [k, x] of Object.entries(v)) walk(x, path ? `${path}.${k}` : k);
})(salon, '');

for (const src of [salon.shareImage, salon.hero.src, ...salon.gallery.map((p) => p.src)].filter(Boolean)) {
  const file = `public${src}`;
  if (!existsSync(file)) errors.push(`${file} does not exist`);
  else if (statSync(file).size > 250_000) warnings.push(`${file} is ${Math.round(statSync(file).size / 1000)} KB; compress it below 250 KB`);
}

for (const w of warnings) console.warn(`WARNING  ${w}`);
for (const e of errors) console.error(`ERROR    ${e}`);
console.log(todos.length ? `\n${todos.length} TODOs left in src/data/salon.json:\n${todos.map((x) => `  ${x}`).join('\n')}` : '\nNo TODOs left.');
if (errors.length) process.exit(1);
