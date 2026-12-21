// Usage: node scripts/backup.js [target-dir]   Safe to run while the server is up. Needs pg_dump and DATABASE_URL.
// Restore into an empty database with: pg_restore --no-owner --dbname "$DATABASE_URL" <file>
import path from 'node:path';
import { dumpDb } from '../src/backup.js';

const dir = path.resolve(process.argv[2] || process.env.BACKUP_DIR || path.join('data', 'backups'));
if (!process.env.DATABASE_URL) { console.error('Set DATABASE_URL.'); process.exit(1); }
const { file } = await dumpDb(process.env.DATABASE_URL, dir);
console.log('Backup written to', file);
