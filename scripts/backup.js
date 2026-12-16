// Usage: node scripts/backup.js [target-dir]   Safe to run while the server is up.
import path from 'node:path';
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

const src = process.env.DB_FILE || path.resolve('data', 'barber.db');
const dir = path.resolve(process.argv[2] || path.join(path.dirname(src), 'backups'));
fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
const out = path.join(dir, `barber-${new Date().toISOString().replace(/[:.]/g, '-')}.db`);
const db = new DatabaseSync(src);
db.prepare('VACUUM INTO ?').run(out);
db.close();
fs.chmodSync(out, 0o600);
console.log('Backup written to', out);
