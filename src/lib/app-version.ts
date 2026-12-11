import { one, query } from '../db.js';

// The release this copy of the app was built from. deploy/deploy.sh passes it in as a Docker
// build argument (APP_VERSION=v0.1.68, APP_COMMIT=abc1234), so the image itself carries it.
// Built any other way (npm run dev, a plain `docker compose up --build`) it is empty.
export const appVersion = (process.env.APP_VERSION ?? '').trim();
export const appCommit = (process.env.APP_COMMIT ?? '').trim();

const SETTING_KEY = 'app.version';

/** "v0.1.68" -> [0, 1, 68]; anything that is not vX.Y.Z (e.g. "main") gives null. */
export function parseVersion(v: string): number[] | null {
  const m = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(v.trim());
  return m ? m.slice(1).map(Number) : null;
}

/** Negative when a is older than b, positive when newer, 0 when equal or not comparable. */
export function compareVersions(a: string, b: string): number {
  const pa = parseVersion(a);
  const pb = parseVersion(b);
  if (!pa || !pb) return 0;
  for (let i = 0; i < 3; i++) if (pa[i] !== pb[i]) return pa[i]! - pb[i]!;
  return 0;
}

const label = (v: string, commit: string) => (commit ? `${v} (${commit})` : v);

/** The audit-log sentence for a change from one recorded version to another. */
export function versionChangeSummary(from: { version: string; commit: string } | null, to: { version: string; commit: string }): string {
  if (!from) return `Portal is running ${label(to.version, to.commit)} (first version recorded)`;
  if (from.version === to.version) return `Portal ${to.version} redeployed (${from.commit || '?'} -> ${to.commit || '?'})`;
  const cmp = compareVersions(to.version, from.version);
  if (cmp < 0) return `Portal rolled back from ${from.version} to ${to.version}`;
  return `Portal updated from ${from.version} to ${to.version}`;
}

/**
 * On startup: compare the running version with the last one recorded and, when it changed,
 * write a "System" entry in the audit log. Plain restarts of the same build write nothing.
 */
export async function recordVersionChange(log: (m: string) => void, version = appVersion, commit = appCommit): Promise<void> {
  if (!version) {
    log('App version unknown (not deployed with deploy/deploy.sh); version change not recorded');
    return;
  }
  const row = await one<{ value: { version: string; commit?: string } }>('SELECT value FROM settings WHERE key = $1', [SETTING_KEY]);
  const prev = row ? { version: row.value.version, commit: row.value.commit ?? '' } : null;
  if (prev && prev.version === version && (prev.commit === commit || !commit || !prev.commit)) return;
  const summary = versionChangeSummary(prev, { version, commit });
  const action = !prev ? 'app.version' : compareVersions(version, prev.version) < 0 ? 'app.rollback' : 'app.update';
  await query(`INSERT INTO audit_log (user_name, action, summary, detail) VALUES ('System', $1, $2, $3)`, [
    action,
    summary,
    JSON.stringify({ from: prev, to: { version, commit } }),
  ]);
  await query(
    `INSERT INTO settings (key, value) VALUES ($1, $2::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
    [SETTING_KEY, JSON.stringify({ version, commit })],
  );
  log(summary);
}
