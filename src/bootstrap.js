import crypto from 'node:crypto';
import { hashPassword, email as checkEmail, password as checkPassword } from './security.js';

const genPassword = () => crypto.randomBytes(12).toString('base64url') + '7a';

// First run: make sure someone can get into /admin.
export async function ensureAdmin(db, env) {
  if (await db.prepare("SELECT 1 FROM users WHERE role = 'admin' AND active = 1").get()) return;
  let email = env.ADMIN_EMAIL, pw = env.ADMIN_PASSWORD, generated = false;
  if (email) email = checkEmail(email); else email = 'admin@prettyhair.local';
  if (pw) checkPassword(pw); else { pw = genPassword(); generated = true; }
  await db.prepare("INSERT INTO users (role, name, email, password_hash, must_change_password) VALUES ('admin', 'Administrator', ?, ?, ?)")
    .run(email, await hashPassword(pw), generated ? 1 : 0);
  console.log('\n=== Admin account created ===');
  console.log(`  Sign in at /admin with ${email}`);
  if (generated) console.log(`  One-time password: ${pw}\n  You will be asked to change it. This is shown only once.`);
  console.log('=============================\n');
}

// Demo logins for trying the app locally. Never enable in production.
export async function seedDemo(db) {
  if (await db.prepare("SELECT 1 FROM users WHERE email = 'owner@demo.local'").get()) return;
  const add = async (role, name, email, phone) => {
    const pw = genPassword();
    const id = Number((await db.prepare('INSERT INTO users (role, name, email, phone, password_hash) VALUES (?, ?, ?, ?, ?)')
      .run(role, name, email, phone, await hashPassword(pw))).lastInsertRowid);
    console.log(`  ${role.padEnd(9)} ${email.padEnd(22)} ${pw}`);
    return id;
  };
  console.log('\n=== Demo accounts (SEED_DEMO=1) ===');
  await add('owner', 'Shop Owner', 'owner@demo.local', '9800000001');
  const raju = await add('barber', 'Raju Khan', 'raju@demo.local', '9800000002');
  await db.prepare("UPDATE barbers SET user_id = ? WHERE name = 'Raju Khan' AND user_id IS NULL").run(raju);
  await add('customer', 'Demo Customer', 'customer@demo.local', '9800000003');
  console.log('===================================\n');
}
