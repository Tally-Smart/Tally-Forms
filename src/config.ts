import { fileURLToPath } from 'node:url';

// All configuration comes from environment variables (see .env.example).

function str(name: string, fallback: string): string {
  const v = process.env[name];
  return v !== undefined && v !== '' ? v : fallback;
}

function int(name: string, fallback: number): number {
  const v = process.env[name];
  if (v === undefined || v === '') return fallback;
  const n = Number.parseInt(v, 10);
  if (!Number.isFinite(n)) throw new Error(`Environment variable ${name} must be a number`);
  return n;
}

function bool(name: string, fallback: boolean): boolean {
  const v = process.env[name];
  if (v === undefined || v === '') return fallback;
  return ['1', 'true', 'yes', 'on'].includes(v.toLowerCase());
}

const root = (p: string) => fileURLToPath(new URL(`../${p}`, import.meta.url));

export const config = {
  port: int('PORT', 8080),
  host: str('HOST', '0.0.0.0'),
  databaseUrl: str('DATABASE_URL', ''),
  /** The address people open, without a trailing slash. Used in emails and Excel links. */
  publicUrl: str('PUBLIC_URL', 'http://localhost:8080').replace(/\/+$/, ''),
  cookieSecure: bool('COOKIE_SECURE', false),
  sessionTtlHours: int('SESSION_TTL_HOURS', 168),
  /** Backend users are signed out after this many minutes without activity. 0 turns it off. */
  sessionIdleMinutes: Math.max(0, int('SESSION_IDLE_MINUTES', 5)),
  /** Everyone must choose a new password at sign-in once theirs is this many days old (and at the first sign-in after it is turned on). 0 turns it off. */
  passwordMaxAgeDays: Math.max(0, int('PASSWORD_MAX_AGE_DAYS', 30)),
  initialAdmin: {
    email: process.env.ADMIN_EMAIL?.trim().toLowerCase() || '',
    password: process.env.ADMIN_PASSWORD || '',
    name: process.env.ADMIN_NAME?.trim() || 'Administrator',
  },
  /** The one backend user who tracks suggestions (sets their status). Used only while nobody is the developer. */
  developerEmail: str('DEVELOPER_EMAIL', 'jandre@tallysolutions.co.za').trim().toLowerCase(),
  /** The one backend user who accepts or denies leave. Used only while nobody is the manager. */
  managerEmail: str('MANAGER_EMAIL', 'jandre@tallysolutions.co.za').trim().toLowerCase(),
  logLevel: str('LOG_LEVEL', 'info'),
  /** PDFs and the Excel workbook. A Docker volume in production. */
  dataDir: str('DATA_DIR', root('data/')),
  publicDir: str('PUBLIC_DIR', root('public/')),
  migrationsDir: root('migrations/'),
  /** Chromium/Chrome/Edge used to render PDFs. */
  chromePath: str('CHROME_PATH', '/usr/bin/chromium'),
  smtp: {
    host: str('SMTP_HOST', ''),
    port: int('SMTP_PORT', 587),
    secure: bool('SMTP_SECURE', false),
    user: str('SMTP_USER', ''),
    pass: str('SMTP_PASS', ''),
    from: str('MAIL_FROM', 'Tally Forms <forms@tallysolutions.co.za>'),
  },
  /** Public submissions allowed per IP address per hour. */
  submitPerHour: int('SUBMIT_PER_HOUR', 30),
};
