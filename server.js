import fs from 'node:fs';
import { createApp, loadConfig } from './src/app.js';
import { ensureAdmin, seedDemo } from './src/bootstrap.js';

// Optional .env file, simple KEY=value lines. Real environment variables win.
if (fs.existsSync('.env')) {
  for (const line of fs.readFileSync('.env', 'utf8').split('\n')) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);
    if (m && !(m[1] in process.env)) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}

const config = loadConfig();
const app = createApp(config);
await ensureAdmin(app.db, process.env);
if (process.env.SEED_DEMO === '1') await seedDemo(app.db);
app.notifier.start();

app.server.listen(config.port, config.host, () => {
  console.log(`Iris Salon running on http://${config.host}:${config.port} (${config.production ? 'production' : 'development'})`);
  if (config.production && !config.secure) console.warn('WARNING: cookies are not marked Secure. Serve over HTTPS and set COOKIE_SECURE=1.');
  if (config.production && !config.origin) console.warn('WARNING: PUBLIC_ORIGIN is not set. Set it to your https address.');
});

const stop = () => { app.server.close(() => { app.db.close(); process.exit(0); }); setTimeout(() => process.exit(0), 5000).unref(); };
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
