import { buildApp } from './app.js';
import { config } from './config.js';
import { recordVersionChange } from './lib/app-version.js';
import { migrate, one, pool, query, waitForDb } from './db.js';
import { PASSWORD_MIN_LENGTH, hashPassword } from './lib/crypto.js';
import { closePdf } from './lib/pdf.js';
import { ensureDeveloper } from './suggestions/model.js';
import { ensureManager, recountLeave } from './leave/model.js';
import { processSubmission, refreshExcel, setLogger } from './lib/submissions.js';
import { processCallout } from './callouts/model.js';
import { startAddons } from './addons/registry.js';
import { initPush } from './lib/push.js';
import { startCalloutReminders } from './callouts/notify.js';
import { pruneSessions } from './auth.js';

async function ensureInitialAdmin(log: (m: string) => void): Promise<void> {
  const r = await one<{ n: number }>('SELECT count(*)::int AS n FROM users');
  if (r && r.n > 0) return;
  const { email, password, name } = config.initialAdmin;
  if (!email || !password) {
    log('No users exist yet. Set ADMIN_EMAIL and ADMIN_PASSWORD in .env and restart to create the first login.');
    return;
  }
  if (password.length < PASSWORD_MIN_LENGTH) {
    log(`ADMIN_PASSWORD must be at least ${PASSWORD_MIN_LENGTH} characters; first login not created.`);
    return;
  }
  await query('INSERT INTO users (email, name, password_hash) VALUES ($1, $2, $3)', [email, name, await hashPassword(password)]);
  await query(`INSERT INTO audit_log (user_name, action, summary) VALUES ('System', 'user.create', $1)`, [`Created first login "${name}" (${email}) from .env`]);
  log(`Created first login ${email}. You can remove ADMIN_PASSWORD from .env now.`);
}

async function main() {
  if (!config.databaseUrl) throw new Error('DATABASE_URL is not set');
  const app = await buildApp();
  setLogger({ info: (m) => app.log.info(m), error: (o, m) => app.log.error(o, m) });
  const log = (m: string) => app.log.info(m);
  await waitForDb(log);
  await migrate(log);
  await initPush(log);
  startCalloutReminders(log);
  await startAddons(log);
  await ensureInitialAdmin(log);
  await ensureDeveloper(log);
  await ensureManager(log);
  await recountLeave(log);
  await recordVersionChange(log);
  await app.listen({ port: config.port, host: config.host });

  // Finish anything interrupted by a restart, then keep the Excel file current.
  const pending = await query<{ id: string; form_slug: string }>(`SELECT id, form_slug FROM submissions WHERE email_status = 'pending' ORDER BY created_at`);
  for (const p of pending.rows) await (p.form_slug === 'callout' ? processCallout(p.id) : processSubmission(p.id));
  await refreshExcel();

  // Submissions are kept forever: no automatic clean-up and no bulk clear (removed v0.1.72).

  // Clear out sign-ins that have ended (expired or idle) now and every 6 hours.
  const prune = () => pruneSessions().catch((e) => app.log.error(e, 'Session clean-up failed'));
  await prune();
  setInterval(prune, 6 * 3600_000).unref();

  const shutdown = async (sig: string) => {
    app.log.info(`${sig} received, shutting down`);
    await app.close();
    await closePdf();
    await pool.end();
    process.exit(0);
  };
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
