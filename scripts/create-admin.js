// Usage: node scripts/create-admin.js you@example.com (or a username)
// Creates an admin, or resets that admin's password. Prompts for the password without echoing it.
import readline from 'node:readline';
import { openDb } from '../src/db.js';
import { hashPassword, loginId, password as checkPassword } from '../src/security.js';

const { email, username } = loginId(process.argv[2]);
const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
rl._writeToOutput = (s) => { if (s.includes('Password')) process.stdout.write(s); };
const pw = await new Promise((res) => rl.question('Password (10+ chars, letters and numbers): ', res));
rl.close(); process.stdout.write('\n');
checkPassword(pw);
const db = await openDb(process.env.DATABASE_URL);
const hash = await hashPassword(pw);
const u = await db.prepare('SELECT id, role FROM users WHERE email = ?').get(email);
if (u) {
  await db.prepare("UPDATE users SET role = 'admin', active = 1, password_hash = ?, failed_logins = 0, locked_until = 0, must_change_password = 0 WHERE id = ?").run(hash, u.id);
  await db.prepare('DELETE FROM sessions WHERE user_id = ?').run(u.id);
  console.log(`Updated ${username ?? email}: now an admin with the new password.`);
} else {
  await db.prepare("INSERT INTO users (role, name, email, username, password_hash) VALUES ('admin', 'Administrator', ?, ?, ?)").run(email, username, hash);
  console.log(`Created admin ${username ?? email}.`);
}
await db.close();
