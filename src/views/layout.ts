import type { SessionUser } from '../auth.js';
import { html, type Raw } from '../lib/html.js';

const NAV = [
  { id: 'submissions', href: '/admin/submissions', label: 'Submissions' },
  { id: 'forms', href: '/admin/forms', label: 'Forms & links' },
  { id: 'users', href: '/admin/users', label: 'Users' },
  { id: 'settings', href: '/admin/settings', label: 'Settings' },
  { id: 'audit', href: '/admin/audit', label: 'Audit log' },
];

const HEAD = (title: string) => html`<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title} – Tally Forms</title>
<link rel="icon" href="/assets/tally-icon.png">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link href="https://fonts.googleapis.com/css2?family=Manrope:wght@500;600;700;800&family=Inter:wght@400;500;600;700&display=swap" rel="stylesheet">
<link rel="stylesheet" href="/assets/admin.css">`;

export function adminPage(opts: { title: string; active: string; user: SessionUser; body: Raw; kicker?: string }): string {
  return html`<!DOCTYPE html><html lang="en"><head>${HEAD(opts.title)}</head><body>
<header class="bar-top">
  <a class="logo" href="/admin"><img src="/assets/tally-logo-light.png" alt="Tally Solutions"><span>FORMS</span></a>
  <nav class="nav">${NAV.map((n) => html`<a href="${n.href}" class="${n.id === opts.active ? 'on' : ''}">${n.label}</a>`)}</nav>
  <div class="me">
    <a href="/admin/account" title="Your account">${opts.user.name}</a>
    <button type="button" class="link" data-api="/api/auth/logout" data-done="/admin/login">Sign out</button>
  </div>
</header>
<div class="redbar"></div>
<main class="main">
  <div class="page-h"><div><span class="kicker">${opts.kicker ?? 'Tally Forms'}</span><h1>${opts.title}</h1></div></div>
  ${opts.body}
</main>
<div class="toast" id="toast"></div>
<script src="/assets/admin.js"></script>
</body></html>`.value;
}

export function loginPage(next: string): string {
  return html`<!DOCTYPE html><html lang="en"><head>${HEAD('Sign in')}</head><body class="login-body">
<div class="login">
  <div class="login-head"><img src="/assets/tally-logo-light.png" alt="Tally Solutions"><span class="kicker">TALLY SOLUTIONS</span><h1>Forms backend</h1></div>
  <div class="redbar"></div>
  <form class="login-form" data-api="/api/auth/login" data-done="${next}">
    <label class="fld"><span>Email</span><input name="email" type="email" autocomplete="username" required autofocus></label>
    <label class="fld"><span>Password</span><input name="password" type="password" autocomplete="current-password" required></label>
    <p class="form-msg"></p>
    <button class="btn btn-primary" type="submit">Sign in</button>
  </form>
</div>
<div class="toast" id="toast"></div>
<script src="/assets/admin.js"></script>
</body></html>`.value;
}

export function badge(status: string): Raw {
  const map: Record<string, [string, string]> = {
    sent: ['ok', 'Emailed'],
    pending: ['wait', 'Sending'],
    failed: ['bad', 'Email failed'],
    no_recipients: ['warn', 'No recipients'],
    not_configured: ['warn', 'Email not set up'],
  };
  const [cls, label] = map[status] ?? ['warn', status];
  return html`<span class="pill ${cls}">${label}</span>`;
}

export function fmtDateTime(d: Date | null | undefined): string {
  if (!d) return '—';
  return d.toLocaleString('en-ZA', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Africa/Johannesburg' });
}
