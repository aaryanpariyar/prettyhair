// Usage: node scripts/create-admin.js you@example.com
// Creates an admin, or resets that admin's password. Prompts for the password without echoing it.
import readline from 'node:readline';
import { openDb } from '../src/db.js';
import { hashPassword, email as checkEmail, password as checkPassword } from '../src/security.js';
import path from 'node:path';

const email = checkEmail(process.argv[2] || '');
const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
rl._writeToOutput = (s) => { if (s.includes('Password')) process.stdout.write(s); };
const pw = await new Promise((res) => rl.question('Password (10+ chars, letters and numbers): ', res));
rl.close(); process.stdout.write('\n');
checkPassword(pw);
const db = openDb(process.env.DB_FILE || path.resolve('data', 'barber.db'));
const hash = await hashPassword(pw);
const u = db.prepare('SELECT id, role FROM users WHERE email = ?').get(email);
if (u) {
  db.prepare("UPDATE users SET role = 'admin', active = 1, password_hash = ?, failed_logins = 0, locked_until = 0, must_change_password = 0 WHERE id = ?").run(hash, u.id);
  db.prepare('DELETE FROM sessions WHERE user_id = ?').run(u.id);
  console.log(`Updated ${email}: now an admin with the new password.`);
} else {
  db.prepare("INSERT INTO users (role, name, email, password_hash) VALUES ('admin', 'Administrator', ?, ?)").run(email, hash);
  console.log(`Created admin ${email}.`);
}
db.close();
