// A full, consistent copy of the database with pg_dump (custom format: restore with pg_restore).
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

export async function dumpDb(url, dir) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const name = `bookflow-${new Date().toISOString().replace(/[:.]/g, '-')}.dump`;
  const file = path.join(dir, name);
  try {
    await promisify(execFile)('pg_dump', ['--format=custom', '--no-owner', '--file', file, '--dbname', url], { timeout: 10 * 60_000 });
  } catch (e) {
    fs.rmSync(file, { force: true });
    throw new Error(e.code === 'ENOENT' ? 'pg_dump is not installed on this server.' : `pg_dump failed: ${String(e.stderr || e.message).split('\n')[0]}`);
  }
  fs.chmodSync(file, 0o600);
  return { name, file };
}
