import { companyOf, type Company } from '../companies.js';
import { FORMS } from '../forms/registry.js';
import { VIEW_AS_LABEL, type SessionUser } from '../auth.js';
import { config } from '../config.js';
import { html, raw, type Raw } from '../lib/html.js';
import { addonEntriesFor, addonTabsFor, isPortalAddon } from '../addons/state.js';

// Small outline icons (24px grid, drawn with currentColor), like the Tally Smart console.
const ICON: Record<string, string> = {
  filter: '<path d="M4 5h16l-6 7.5V19l-4 1.5v-8z"/>',
  sort: '<path d="M7 4v16"/><path d="M3.5 16.5 7 20l3.5-3.5"/><path d="M17 20V4"/><path d="M13.5 7.5 17 4l3.5 3.5"/>',
  submissions: '<path d="M4 13h4l2 3h4l2-3h4"/><path d="M4 13V6a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v7v5a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2z"/>',
  forms: '<path d="M10 14a3.5 3.5 0 0 0 5 0l3-3a3.5 3.5 0 0 0-5-5l-.5.5"/><path d="M14 10a3.5 3.5 0 0 0-5 0l-3 3a3.5 3.5 0 0 0 5 5l.5-.5"/>',
  users: '<circle cx="9" cy="8" r="3.5"/><path d="M3 20c.6-3.4 3-5.5 6-5.5s5.4 2.1 6 5.5"/><path d="M16 4.5a3.5 3.5 0 0 1 0 7"/><path d="M18 14.8c1.7.7 2.7 2.6 3 5.2"/>',
  refresh: '<path d="M20 11a8 8 0 1 0-2.3 5.7"/><path d="M20 4v7h-7"/>',
  settings: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>',
  audit: '<path d="M9 5H7a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-2"/><rect x="9" y="3" width="6" height="4" rx="1.5"/><path d="M9 12h6M9 16h4"/>',
  suggestions: '<path d="M9 18h6M10 21h4"/><path d="M12 3a6 6 0 0 0-3.6 10.8c.7.5 1.1 1.3 1.1 2.2h5c0-.9.4-1.7 1.1-2.2A6 6 0 0 0 12 3z"/>',
  callouts: '<path d="M14.7 6.3a4 4 0 0 0-5.4 5.2L3.6 17.2a1.9 1.9 0 1 0 2.7 2.7l5.7-5.7a4 4 0 0 0 5.2-5.4l-2.5 2.5-2.4-.6-.6-2.4z"/>',
  'site-reports': '<path d="M3 6l6-2 6 2 6-2v14l-6 2-6-2-6 2z"/><path d="M9 4v14M15 6v14"/>',
  leave: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4"/><path d="M9 15l2 2 4-4"/>',
  overtime: '<circle cx="12" cy="13" r="8"/><path d="M12 9v4l2.5 2.5"/><path d="M9.5 2.5h5M12 2.5V5"/>',
  manager: '<path d="M12 3l8 3v6c0 4.5-3.4 8.2-8 9-4.6-.8-8-4.5-8-9V6z"/><path d="M9 12l2 2 4-4"/>',
  subcontractor: '<rect x="3" y="7" width="18" height="13" rx="2"/><path d="M9 7V5a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2v2"/><path d="M8 13h8M12 11v4"/>',
  docs: '<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5M9 13h6M9 17h4"/>',
  passport: '<rect x="5" y="3" width="14" height="18" rx="2"/><circle cx="12" cy="10" r="3.2"/><path d="M8.8 10h6.4M12 6.8c-1 .9-1.4 2-1.4 3.2s.4 2.3 1.4 3.2c1-.9 1.4-2 1.4-3.2s-.4-2.3-1.4-3.2z"/><path d="M9 17h6"/>',
  medical: '<rect x="3" y="3" width="18" height="18" rx="4"/><path d="M12 7.5v9M7.5 12h9"/>',
  cert: '<circle cx="12" cy="9" r="5"/><path d="M9 13.5 8 21l4-2 4 2-1-7.5"/><path d="m10 9 1.5 1.5L14 8"/>',
  portal: '<rect x="3" y="7" width="18" height="13" rx="2"/><path d="M9 7V5a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2v2"/><path d="M3 13h18"/>',
  employees: '<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="9" cy="10" r="2.5"/><path d="M5.5 17c.5-2 1.9-3 3.5-3s3 1 3.5 3"/><path d="M15 9h3M15 13h3"/>',
  profile: '<circle cx="12" cy="8" r="4"/><path d="M4 21c.8-4 4-6.5 8-6.5s7.2 2.5 8 6.5"/>',
  box: '<path d="M4 9h16v10a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2z"/><path d="M3 5h18v4H3z"/><path d="M10 13h4"/><path d="M12 3v4"/>',
  cake: '<path d="M4 21V13a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v8"/><path d="M4 16c1.3 1 2.7 1 4 0s2.7-1 4 0 2.7 1 4 0 2.7-1 4 0"/><path d="M3 21h18M12 11V8"/><path d="M12 3.5c.8 1 1 1.8 0 3-1-1.2-.8-2 0-3z"/>',
  edit: '<path d="M4 20h4L19 9a2.8 2.8 0 0 0-4-4L4 16z"/><path d="M13.5 6.5l4 4"/>',
  key: '<circle cx="8" cy="15" r="4"/><path d="M11 12l9-9M17 6l3 3M15 8l2 2"/>',
  trash: '<path d="M4 7h16M10 11v6M14 11v6"/><path d="M6 7l1 13a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1l1-13"/><path d="M9 7V4h6v3"/>',
  projects: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 9h18M8 13h3M8 16h6M15 13h1"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  card: '<rect x="2.5" y="5" width="19" height="14" rx="2"/><path d="M2.5 10h19M6.5 15h4"/>',
  check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
  fuel: '<path d="M4 21V5a2 2 0 0 1 2-2h6a2 2 0 0 1 2 2v16"/><path d="M3 21h12M4 10h10"/><path d="M14 8h2a2 2 0 0 1 2 2v6a1.5 1.5 0 0 0 3 0V8l-3-3"/>',
  wallet: '<path d="M4 7a2 2 0 0 1 2-2h11v4"/><rect x="3" y="7" width="18" height="13" rx="2"/><path d="M16 13.5h2"/>',
  download: '<path d="M12 4v11M7 10l5 5 5-5M5 20h14"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
  moon: '<path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z"/>',
  monitor: '<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4"/>',
  news: '<path d="M3 10v4a1 1 0 0 0 1 1h3l6 4V5L7 9H4a1 1 0 0 0-1 1z"/><path d="M16.5 8.5a5 5 0 0 1 0 7M19.5 5.5a9 9 0 0 1 0 13"/>',
  image: '<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="9" cy="10" r="2"/><path d="M21 16l-5-5-9 9"/>',
  mail: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M3 7l9 6 9-6"/>',
  bell: '<path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10.3 21a1.9 1.9 0 0 0 3.4 0"/>',
};
export function icon(name: string): Raw {
  return raw(`<svg class="ico" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICON[name] ?? ''}</svg>`);
}

// Tab order (Jandre, 2026-12-11; Callouts back as a top tab 2026-12-14; Tasks moved into the Employee portal as its first tile in v0.1.121): Employee portal, Projects,
// Forms & Links, Submissions, Callouts, Manager portal (manager only), then the Settings gear. Development suggestions is a card in the
// Employee portal; Users and Audit log are cards in the Manager portal.
const NAV = [
  { id: 'portal', href: '/admin/portal', label: 'Employee portal' },
  { id: 'projects', href: '/admin/my-projects', label: 'Projects' },
  { id: 'forms', href: '/admin/forms', label: 'Forms & Links' },
  { id: 'submissions', href: '/admin/submissions', label: 'Submissions' },
  { id: 'callouts', href: '/admin/callouts', label: 'Callouts' },
  { id: 'manager', href: '/admin/manager', label: 'Manager portal' },
  // Settings shows as a gear only (the label stays as the tooltip and for screen readers).
  { id: 'settings', href: '/admin/settings', label: 'Settings', iconOnly: true },
];

/** Tabs only the manager sees. Leave, overtime, employees, form settings, users and the audit log are cards inside the Manager portal. */
const MANAGER_ONLY = new Set(['manager']);

/**
 * Service providers (technicians), in Jandre's order (v0.1.117): their portal, their own submissions of
 * every form (site reports included), the callouts they were added to, the projects they are on, and
 * Forms & Links like employees, then the Settings gear.
 */
const TECH_NAV = [
  { id: 'subcontractor', href: '/admin/service-provider', label: 'Service Provider portal' },
  { id: 'submissions', href: '/admin/submissions', label: 'Submissions' },
  { id: 'callouts', href: '/admin/callouts', label: 'Callouts' },
  { id: 'projects', href: '/admin/my-projects', label: 'My projects' },
  { id: 'forms', href: '/admin/forms', label: 'Forms & Links' },
  // Same Settings gear as office users (v0.1.119): appearance + their callout notifications.
  { id: 'settings', href: '/admin/settings', label: 'Settings', iconOnly: true },
];

type NavItem = { id: string; href: string; label: string; svg?: string; iconOnly?: boolean };

/** The tabs for this user. Add-on tabs (switched on, for office users, e.g. Tasks) go straight after Employee portal. */
function navFor(u: SessionUser): NavItem[] {
  if (u.isTechnician) return TECH_NAV;
  const core: NavItem[] = NAV.filter((n) => !MANAGER_ONLY.has(n.id) || u.isManager);
  const extra: NavItem[] = addonTabsFor(u).map((t) => ({ id: t.id, href: t.href, label: t.label, svg: t.icon }));
  const at = core.findIndex((n) => n.id === 'portal') + 1 || core.length;
  return [...core.slice(0, at), ...extra, ...core.slice(at)];
}

export const addonIcon = (svg: string): Raw =>
  raw(`<svg class="ico" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${svg}</svg>`);

/** The form sub-tabs under Submissions. Callouts are not here: they have their own top tab (the callouts tracker). */
export function formTabs(forms: { slug: string; title: string; kind?: string }[], active: string, counts: Map<string, number>): Raw {
  return html`<div class="tabs">${forms.filter((f) => f.kind !== 'callout').map(
    (f) => html`<a href="/admin/submissions?form=${f.slug}" class="${f.slug === active ? 'on' : ''}">${f.title}<i>${counts.get(f.slug) ?? 0}</i></a>`,
  )}</div>`;
}

/** Summary card with a ring gauge, like the Tally Smart overview. part/whole fill the ring; colour is the ring's stroke. */
export function statCard(opts: { value: number | string; label: string; sub: string; part?: number; whole?: number; tone?: 'red' | 'green' | 'amber' | 'grey' }): Raw {
  const pct = opts.whole ? Math.max(0, Math.min(100, Math.round(((opts.part ?? Number(opts.value)) / opts.whole) * 100))) : 100;
  const long = String(opts.value).length > 3; // e.g. 21.75: smaller digits so they fit the ring
  return html`<div class="stat"><div class="ring ${opts.tone ?? 'red'}" style="--p:${pct}"><span${long ? raw(' class="long"') : ''}>${opts.value}</span></div>
    <div><b>${opts.label}</b><small>${opts.sub}</small></div></div>`;
}

// Applies the Light/Dark choice from Settings before the page is drawn, so there is no white flash.
const THEME_SCRIPT = raw(
  `<script>(function(){var t='light';try{t=localStorage.getItem('tf_theme')||'light'}catch(e){}` +
    `if(t==='system')t=matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light';` +
    `document.documentElement.dataset.theme=t})()</script>`,
);

const HEAD = (title: string) => html`<meta charset="utf-8">
${THEME_SCRIPT}
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title} – Tally Smart Portal</title>
<link rel="icon" href="/assets/app/icon.svg" type="image/svg+xml">
<link rel="manifest" href="/manifest.webmanifest">
<meta name="theme-color" content="#141416">
<link rel="apple-touch-icon" href="/assets/app/apple-touch-icon.png">
<script src="/assets/app/app.js" defer></script>
<script src="/assets/app/viewer.js" defer></script>
<link rel="preconnect" href="https://fonts.googleapis.com">
<link href="https://fonts.googleapis.com/css2?family=Manrope:wght@500;600;700;800&family=Inter:wght@400;500;600;700&display=swap" rel="stylesheet">
<link rel="stylesheet" href="/assets/admin.css">`;

/** Developer only: the "View as" switch beside their name (Developer, Manager, Tally Employee, Service Provider). */
function viewAsSwitch(u: SessionUser): Raw | string {
  if (!u.realDeveloper) return '';
  const current = u.viewAs ?? 'developer';
  return html`<label class="view-as${u.viewAs ? ' on' : ''}" title="See the portal as each role sees it (preview only)"><span>View as</span>
    <select data-view-as aria-label="View the portal as">${(['developer', 'manager', 'employee', 'subcontractor'] as const).map(
      (v) => html`<option value="${v}"${v === current ? raw(' selected') : ''}>${VIEW_AS_LABEL[v]}</option>`,
    )}</select></label>`;
}

/** Shown under the top bar while the developer previews another role. */
function viewAsBanner(u: SessionUser): Raw | string {
  if (!u.viewAs) return '';
  return html`<div class="view-as-banner" role="status"><span><b>Preview: ${VIEW_AS_LABEL[u.viewAs]} view.</b> You see the portal as a ${VIEW_AS_LABEL[u.viewAs]} would, with your own records. Nothing can be submitted or changed.</span>
    <button type="button" class="btn btn-quiet sm" data-view-as-back>Back to Developer</button></div>`;
}

export function adminPage(opts: { title: string; active: string; user: SessionUser; body: Raw; kicker?: string; scripts?: string[] }): string {
  // An add-on that lives in the Employee portal (e.g. Tasks) lights up the Employee portal tab on its pages.
  if (isPortalAddon(opts.active)) opts = { ...opts, active: 'portal' };
  // data-idle-minutes switches on the idle sign-out in admin.js (warning first, then sign out).
  return html`<!DOCTYPE html><html lang="en"><head>${HEAD(opts.title)}</head><body data-idle-minutes="${config.sessionIdleMinutes}"${opts.user.viewAs ? raw(` data-preview="${opts.user.viewAs}"`) : ''}>
<header class="bar-top">
  <a class="logo" href="${opts.user.isTechnician ? '/admin/site-reports' : '/admin'}"><img src="/assets/brand/tally-smart-mark.svg" alt=""><span><b>Tally <em>Smart</em></b> Portal</span></a>
  <nav class="nav">${navFor(opts.user).map((n) => n.iconOnly
      ? html`<a href="${n.href}" class="ico-only ${n.id === opts.active ? 'on' : ''}" title="${n.label}" aria-label="${n.label}">${icon(n.id)}</a>`
      : html`<a href="${n.href}" class="${n.id === opts.active ? 'on' : ''}" aria-label="${n.label}">${n.svg ? addonIcon(n.svg) : icon(n.id)}${n.label}</a>`)}</nav>
  <div class="me">
    ${viewAsSwitch(opts.user)}
    <a class="who" href="/admin/account" title="Your account"><span class="av">${opts.user.name.trim().charAt(0).toUpperCase()}</span>${opts.user.name}${opts.user.isTechnician ? html` <span class="pill tech">Service Provider</span>` : ''}</a>
    <a href="#" role="button" class="refresh-btn" data-refresh title="Refresh page" aria-label="Refresh page">${icon('refresh')}</a>
    <button type="button" class="btn btn-quiet sm" data-install hidden title="Install Tally Smart Portal as an app on this computer">Install app</button>
    <button type="button" class="btn btn-quiet sm" data-api="/api/auth/logout" data-done="/admin/login">Sign out</button>
  </div>
</header>
${viewAsBanner(opts.user)}
<main class="main">
  <div class="page-h">${opts.kicker ? html`<span class="kicker">${opts.kicker}</span>` : ''}<h1>${opts.title}</h1></div>
  ${opts.body}
</main>
<div class="toast" id="toast"></div>
<script src="/assets/admin.js"></script>
<script src="/assets/push.js?v=2"></script>
${[...addonEntriesFor(opts.user).flatMap((t) => t.scripts), ...(opts.scripts ?? [])].map((src) => html`<script src="${src}"></script>`)}
</body></html>`.value;
}

export function loginPage(next: string, notice = ''): string {
  return html`<!DOCTYPE html><html lang="en"><head>${HEAD('Sign in')}</head><body class="login-body">
<div class="login">
  <div class="login-head">
    <img class="login-mark" src="/assets/brand/tally-smart-mark.svg" alt="">
    <div class="wordmark"><b>Tally <em>Smart</em></b><small>count on experience</small></div>
    <hr class="login-rule">
    <h1>Tally Smart Portal</h1><span>Staff and service provider sign-in</span>
  </div>
  <form class="login-form" data-api="/api/auth/login" data-done="${next}">
    <label class="fld"><span>Email</span><input name="email" type="email" autocomplete="username" required autofocus></label>
    <label class="fld"><span>Password</span><input name="password" type="password" autocomplete="current-password" required></label>
    ${notice ? html`<p class="login-notice" role="status">${notice}</p>` : ''}
    <p class="form-msg"></p>
    <button class="btn btn-primary" type="submit">Sign in</button>
  </form>
</div>
<div class="toast" id="toast"></div>
<script src="/assets/admin.js"></script>
</body></html>`.value;
}

/**
 * The page a user whose password is due must use before anything else (same look as the sign-in page, no tabs).
 * With done set, it shows that the password was changed and when the next change is due.
 */
export function changePasswordPage(o: { name: string; email: string; next: string; days: string; due?: string; done?: string; firstTime: boolean }): string {
  const head = html`<div class="login-head">
    <img class="login-mark" src="/assets/brand/tally-smart-mark.svg" alt="">
    <div class="wordmark"><b>Tally <em>Smart</em></b><small>count on experience</small></div>
    <hr class="login-rule">
    <h1>${o.done ? 'Password changed' : 'Choose a new password'}</h1><span>${o.name} · ${o.email}</span>
  </div>`;
  const body = o.done
    ? html`<div class="login-form">
        <p class="login-done" role="status"><b>Your password has been changed.</b> ${o.due ? html`For security, you will be required to change it again in ${o.days}, on <b>${o.due}</b>, when you sign in.` : ''}</p>
        <a class="btn btn-primary" href="${o.next}">Continue</a>
      </div>`
    : html`<form class="login-form" data-api="/api/auth/password" data-done="/admin/change-password?done=1&amp;next=${encodeURIComponent(o.next)}">
        <p class="login-notice" role="status">${o.firstTime
          ? `For security, everyone must now choose a new password. After this you will be asked to change it every ${o.days}.`
          : `Your password is more than ${o.days} old. For security, choose a new one to carry on. You will be asked again in ${o.days}.`}</p>
        <label class="fld"><span>Current password</span><input name="current" type="password" required autocomplete="current-password"></label>
        <label class="fld"><span>New password</span><input name="next" type="password" required minlength="10" autocomplete="new-password"></label>
        <label class="fld"><span>Confirm new password</span><input type="password" data-match="next" required autocomplete="new-password"></label>
        <p class="login-hint">At least 10 characters, and different from your current password. Your other devices are signed out.</p>
        <p class="form-msg"></p>
        <button class="btn btn-primary" type="submit">Change password</button>
        <button class="btn btn-quiet login-out" type="button" data-api="/api/auth/logout" data-done="/admin/login">Sign out instead</button>
      </form>`;
  return html`<!DOCTYPE html><html lang="en"><head>${HEAD(o.done ? 'Password changed' : 'Choose a new password')}</head><body class="login-body">
<div class="login">${head}${body}</div>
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
    awaiting_review: ['wait', 'Awaiting review'],
    draft: ['wait', 'In progress'],
    not_sent: ['warn', 'Not emailed yet'],
    off: ['', 'No email'], // callouts send no emails (v0.1.77)
  };
  const [cls, label] = map[status] ?? ['warn', status];
  return html`<span class="pill ${cls}">${label}</span>`;
}

export function fmtDateTime(d: Date | null | undefined): string {
  if (!d) return '—';
  return d.toLocaleString('en-ZA', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Africa/Johannesburg' });
}

/** Which group company a submission belongs to (Tally Solutions, Amabutho, TS Networking), as a small pill. */
export function companyPill(id: unknown): Raw {
  const c = companyOf(id);
  return html`<span class="pill co co-${c.id}">${c.name}</span>`;
}

/** A company in the group as a big card with its round logo; opens that company's forms. Also used on "Choose a form". */
export function companyCard(co: Company, href: string): Raw {
  return html`<a class="co-card" href="${href}">
    <img src="/${co.badge}" alt="${co.name} logo">
    <h2>${co.name}</h2>
    <ul>${FORMS.map((f) => html`<li>${f.title}</li>`)}</ul>
    <span class="btn btn-primary go">Choose a form →</span></a>`;
}
