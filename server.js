import fs from 'node:fs';
import { createApp, loadConfig } from './src/app.js';
import { runBilling } from './src/billing.js';
import { ensureAdmin, seedDemo } from './src/bootstrap.js';

// Optional .env file, simple KEY=value lines. Real environment variables win.
if (fs.existsSync('.env')) {
  for (const line of fs.readFileSync('.env', 'utf8').split('\n')) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);
    if (m && !(m[1] in process.env)) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}

const config = loadConfig();
// One-time move from SQLite: copy the old database into PostgreSQL before anything else touches it. An old database
// left on disk with no IMPORT_SQLITE stops the start, so live data is never silently left behind for an empty shop.
const importFile = process.env.IMPORT_SQLITE || '', oldFile = process.env.DB_FILE || '/data/barber.db';
if (importFile && importFile !== 'skip') {
  const { importOnce } = await import('./scripts/sqlite-to-pg.js');
  await importOnce(importFile, config.databaseUrl);
} else if (!importFile && fs.existsSync(oldFile)) {
  const { pgIsEmpty } = await import('./scripts/sqlite-to-pg.js');
  if (await pgIsEmpty(config.databaseUrl)) {
    console.error(`Found the old SQLite database at ${oldFile}, and PostgreSQL is empty. Set IMPORT_SQLITE=${oldFile} to copy it across, or IMPORT_SQLITE=skip to start with an empty database.`);
    process.exit(1);
  }
}
const app = await createApp(config);
if (!config.siteShop) await ensureAdmin(app.db, process.env); // a salon's own site has no panel to sign in to
if (process.env.SEED_DEMO === '1') await seedDemo(app.db);
app.notifier.start();
// Invoices each subscription period once it starts. Hourly is plenty, and running twice never bills twice.
const bill = () => runBilling(app.db).then((n) => { if (n) console.log(`Billing: made ${n} invoice(s).`); }).catch((e) => console.error('Billing', e));
setTimeout(bill, 10_000).unref();
setInterval(bill, 60 * 60_000).unref();
// Monthly expenses, goal alerts and repeating goals. Safe to run any number of times.
const money = () => app.moneyJobs().catch((e) => console.error('Money jobs', e));
setTimeout(money, 20_000).unref();
setInterval(money, 60 * 60_000).unref();
// Reminders, thank-yous, birthday texts and the owner's day summary. Each goes once, so the interval only sets how late it can be.
const texts = () => app.textJobs().catch((e) => console.error('Text jobs', e));
setInterval(texts, 60_000).unref();

app.server.listen(config.port, config.host, () => {
  console.log(`Pretty Hair Unisex Salon running on http://${config.host}:${config.port} (${config.production ? 'production' : 'development'})`);
  if (config.production && !config.secure) console.warn('WARNING: cookies are not marked Secure. Serve over HTTPS and set COOKIE_SECURE=1.');
  if (config.production && !config.origin) console.warn('WARNING: PUBLIC_ORIGIN is not set. Set it to your https address.');
});

const stop = () => { app.server.close(() => { app.db.close().finally(() => process.exit(0)); }); setTimeout(() => process.exit(0), 5000).unref(); };
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
