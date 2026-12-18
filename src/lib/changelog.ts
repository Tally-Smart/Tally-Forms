import { compareVersions } from './app-version.js';

/**
 * One line per release: what changed in that version, in plain words. The audit log shows these
 * under "Portal updated from vX to vY" (every version in between, oldest first).
 *
 * EVERY RELEASE ADDS ITS LINE HERE (same wording as the developer notes changelog heading).
 * test/changelog.test.ts fails if a version is skipped.
 */
export const CHANGELOG: Readonly<Record<string, string>> = {
  'v0.1.0': 'First release: public forms, PDF, Excel, email, backend',
  'v0.1.1': 'TALQ number and SO-TALQ8250-01 references',
  'v0.1.2': 'TALQ number on the Training Register',
  'v0.1.3': 'Backend restyled in the Tally Smart look (option B)',
  'v0.1.4': 'Public forms restyled (option A) with a section list',
  'v0.1.5': 'Sign-off & Handover reviewed by a project manager before PDF and email',
  'v0.1.6': 'Saved drafts can be cleared; bigger signature blocks',
  'v0.1.7': 'Signature pads level with each other',
  'v0.1.8': 'Training Register reviewed by a project manager; working sign-off name fields; one attendee to start',
  'v0.1.9': 'Install Tally Forms as a desktop app; Share button on the form list',
  'v0.1.10': 'Sign out of the backend after 5 minutes without activity',
  'v0.1.11': 'Suggestions form with a developer tracker',
  'v0.1.12': 'Site Report form with photos marked on drawings',
  'v0.1.13': 'Site Report reviewed by a project manager before the final submit',
  'v0.1.14': 'Callout form for clients with a backend tracker',
  'v0.1.15': 'Settings keeps submissions, clear by date range with password, dark mode',
  'v0.1.16': 'Technicians get a DRAFT copy on submit and the final copy with Email now',
  'v0.1.17': 'Technician login for Site Reports',
  'v0.1.18': 'Time and GPS location on Site Report photos',
  'v0.1.19': 'Save and continue later on Site Reports',
  'v0.1.20': 'Photo location opens OpenStreetMap',
  'v0.1.21': 'Leave application form and the Manager role',
  'v0.1.22': 'Filter and Sort on the Submissions list',
  'v0.1.23': 'Employee portal, manager-only Leave tab, SA public holidays',
  'v0.1.24': 'Confirm password box and show-password eye',
  'v0.1.25': 'Review-only Leave tab, personal information, Employees tab',
  'v0.1.26': 'Developer has all manager rights (switchable)',
  'v0.1.27': 'Employees tab redesign (no overlapping)',
  'v0.1.28': 'Overtime request form and the Manager portal',
  'v0.1.29': 'Subcontractor portal and certificates',
  'v0.1.30': 'Leave dates and days-left countdown, employee documents, user admin for Manager/Developer only',
  'v0.1.31': 'Suggestion box (anonymous option) and Upcoming birthdays',
  'v0.1.32': 'Edit user page and tidier Users buttons',
  'v0.1.33': 'Tasks add-on: private to-dos and assigned tasks with a discussion',
  'v0.1.34': 'Microphone (voice dictation) in Tasks text boxes',
  'v0.1.35': 'Push notifications for Tasks',
  'v0.1.36': 'Personalised task notifications',
  'v0.1.37': 'Projects and small jobs',
  'v0.1.38': 'Project page read-only; edits only in the Manager portal',
  'v0.1.39': 'Passport copies in My documents',
  'v0.1.40': 'Subcontractor / Tally Employee names, medicals, Tally Portal',
  'v0.1.41': 'Code clean-up and optimisation (no behaviour change)',
  'v0.1.42': 'Landing page says Tally Portal',
  'v0.1.43': 'Red Portal Login button',
  'v0.1.44': 'Tab tidy-up: admin moves into the Manager portal',
  'v0.1.45': 'Softer tab buttons',
  'v0.1.46': 'Fractional leave days (e.g. 21.75)',
  'v0.1.47': 'Tab order; Development suggestions in the Employee portal',
  'v0.1.48': 'Monthly leave top-up (+1.75 days)',
  'v0.1.49': 'Callouts only under Submissions; summary wheels per form',
  'v0.1.50': 'Credit card slips (Employee portal) + Credit cards (Manager portal)',
  'v0.1.51': 'Developer "View as" switch (preview as Manager, Tally Employee, Subcontractor)',
  'v0.1.52': 'Credit cards: several cards, optional slip, edit until checked, project type-ahead; Personal claims',
  'v0.1.53': 'Fuel slips booked as "Fuel"; loose-search project dropdown',
  'v0.1.54': 'News of the week; Employee portal card order; "Forms & Links"',
  'v0.1.55': 'Leave: first and last day of leave; old requests converted and recounted; employees can edit their leave',
  'v0.1.56': 'Manager fills in employees\' personal information; News of the week pictures (banner or picture)',
  'v0.1.57': 'Up to 3 managers',
  'v0.1.58': 'Manager can edit (correct) an employee\'s leave request',
  'v0.1.59': 'Tally Smart Portal; forms for Amabutho and TS Networking',
  'v0.1.60': 'Company cards with logos on Forms & Links and Choose a form',
  'v0.1.61': 'Back to the list after Accept/Deny; no double decisions',
  'v0.1.62': 'Tasks: Acknowledged and Past due tabs',
  'v0.1.63': 'All birthdays page; Quick add stands out; Group of Companies wording',
  'v0.1.64': 'Tasks: Quick add is a button that opens the box',
  'v0.1.65': 'Bigger, bolder top tabs',
  'v0.1.66': 'Manager + Portal Admins with Manager Portal Rights',
  'v0.1.67': 'Emails go to: nobody by default, Add a user',
  'v0.1.68': 'Taller top banner with circuit-trace background',
  'v0.1.69': 'Audit log notes portal version updates',
  'v0.1.70': 'Amabutho and TS Networking forms in their own logo',
  'v0.1.71': 'Passwords expire every 30 days',
  'v0.1.72': 'Clear submissions removed',
  'v0.1.73': 'Overtime is asked for ahead of time only',
  'v0.1.74': 'Audit log says what changed in each new version',
  'v0.1.75': 'Callouts back as its own top tab, next to Submissions',
  'v0.1.76': 'Tasks: changing a status goes straight back to the Tasks list',
  'v0.1.77': 'Callouts: no emails, status buttons, updates and a discussion like Tasks',
  'v0.1.78': 'Link a job card (Sign-off & Handover) to a callout, with its PDF',
  'v0.1.79': 'Callouts: the Job card box moves to the very bottom',
  'v0.1.80': 'Sign-off & Handover: Add work days (pick days on a calendar, times for each day, total hours)',
  'v0.1.81': 'Employee portal "News of the week" card is now just "News"',
  'v0.1.82': 'Refresh button on the top bar, after the Settings gear (reloads the page, handy in the installed app)',
  'v0.1.83': 'Projects tab split into two sub-tabs: Projects and Small jobs (only the ones you are on)',
  'v0.1.84': 'Back button when a PDF or picture opens in the installed app (in-app viewer)',
  'v0.1.85': 'Tasks: "Remind me" on a task; when it goes off everyone on it is notified and it gets a red dot again',
  'v0.1.86': 'Tasks: Quick add box narrower with Add underneath; Tasks page no longer scrolls sideways on phones',
  'v0.1.87': 'Employee name box removed from the credit card slip and claim forms (name still saved from the login)',
  'v0.1.88': 'Credit card slip form tidied for phones: Fuel/Normal and Card/Date side by side, readable project list, TALQ number filled in from the project (no box)',
  'v0.1.89': 'Intro line removed from the top of the Employee and Subcontractor portals',
  'v0.1.90': 'Tasks: Reminders tab, "Reminder set" status while a reminder waits; completing a task marks it read (no red dot or count)',
  'v0.1.91': 'Employee portal cards renamed and reordered: Credit Card, Personal Claim, Apply for Leave, Request Overtime',
  'v0.1.92': 'Credit card slip form: Card used and Date boxes the same size on phones',
  'v0.1.93': 'Tasks: "Reminder set" is a status button that opens the reminder date and time picker',
  'v0.1.94': 'Employee portal: Personal Claim button says Apply, birthday notes removed, My leave / overtime / credit card slips / claims are dropdowns (closed until tapped)',
  'v0.1.95': 'Employee portal: News is a dropdown (closed until tapped), Upcoming birthdays is a small box above it, card titles in Title Case',
  'v0.1.96': 'Top tabs are square tiles like the FNB app: icon on top, name underneath (Settings and Refresh too)',
  'v0.1.97': 'News: "New" shows only on posts you haven\'t seen yet; opening the News dropdown or All news marks them read',
  'v0.1.98': 'Refresh is a small round icon beside your name instead of a top tab',
  'v0.1.99': 'Employee and Manager portal cards are square tiles (Employee: open a new form; Manager: open the lists, red number for what waits), dropdowns renamed Leave / Overtime / Credit Card / Claims + Suggestion Box; Tally Smart Portal label and Manager portal intro removed',
  'v0.1.100': 'Manager portal: tiles have a red outline; a tile with something waiting has a stronger outline and the red number',
  'v0.1.101': 'Manager portal: red outline only on tiles with something waiting',
  'v0.1.102': 'The top bar stays on top while you scroll down; on phones the tabs are one row of small icons',
  'v0.1.103': 'Phones: name, refresh and Sign out in the top right; tabs as two rows of small tiles with their names',
  'v0.1.104': 'Employee portal: one Summary dropdown with a summary card, the Leave / Overtime / Credit Card / Claims / Suggestion Box dropdowns inside it',
  'v0.1.105': 'Employee name box removed from the Leave and Overtime forms (name still saved from the login)',
  'v0.1.106': 'Employee portal: no summary text on the Leave / Overtime / Credit Card / Claims / Suggestion Box dropdown bars (it is in the Summary card)',
  'v0.1.107': 'Rand amounts in the stat rings shortened (e.g. R26k) with the full amount beside them, so they no longer wrap',
  'v0.1.108': 'Overtime form: Project or job searches Projects & small jobs like the credit card slip form; TALQ number filled in from the project (no box)',
  'v0.1.109': 'The top banner background is now the Tally team photo; the Tasks tab count is a red badge in the top-right corner',
  'v0.1.110': 'Employee portal tiles 3 per row on phones, bigger icons and text',
  'v0.1.111': 'Top banner back to the circuit graphic and its earlier size (team photo removed); Tasks badge kept',
  'v0.1.112': 'Icons and names centred in every tile (top tabs, Employee and Manager portal)',
  'v0.1.113': 'Task notifications stay on: renewed device addresses are kept, lost devices come back, and signing out keeps them on',
  'v0.1.114': 'Tasks list sorted by latest activity by default (any update, message, status change or file moves a task to the top); Set reminder goes back to the Tasks list',
  'v0.1.115': 'Callouts: red count on the Callouts tab, phone notifications for new callouts and any change (subcontractors too), same statuses as Tasks with Remind me (Scheduled removed), notification settings on the Settings tab',
  'v0.1.116': 'Subcontractor role renamed to Service Provider everywhere (tabs, pages, labels, messages); old addresses redirect',
  'v0.1.117': 'Service Provider login: tabs Service Provider portal, Submissions (only their own, every form), Callouts, My projects, Forms & Links; name picker in the Technician/Trainer boxes (public links too)',
  'v0.1.118': 'Leave requests: Add Leave Request button so the Manager and Portal Admins can add leave for an employee who can’t use the portal (search to pick the employee, sign on their behalf, optionally accept straight away)',
  'v0.1.119': 'Settings: Submissions are kept and Add-ons cards removed (Tasks add-on now switched in development only); Notifications button removed from Tasks and Callouts, notification choices live only under the Settings tab, which service providers now get too',
  'v0.1.120': 'Service Provider portal looks like the Employee portal: square tiles (Personal Information, Certification, Passport, Medicals), one Summary dropdown with a summary card and the Certification / Passport / Medicals dropdowns inside',
  'v0.1.121': 'Tasks moved from the top tabs into the Employee portal as the first tile (works the same, count on the tile); Save details / Save resolution red; New task and Quick add buttons bigger',
};

/** The changelog line for one release, or '' when none was written. */
export function changeLine(version: string): string {
  return CHANGELOG[version.startsWith('v') ? version : `v${version}`] ?? '';
}

/**
 * The releases between two versions with their lines, oldest first: (from, to] for an update,
 * (to, from] for a rollback (the releases being undone). Non-numbered versions give nothing.
 */
export function changesBetween(from: string | null | undefined, to: string): { version: string; line: string }[] {
  if (!from) {
    const line = changeLine(to);
    return line ? [{ version: to, line }] : [];
  }
  const [lo, hi] = compareVersions(to, from) < 0 ? [to, from] : [from, to];
  return Object.keys(CHANGELOG)
    .filter((v) => compareVersions(v, lo) > 0 && compareVersions(v, hi) <= 0)
    .sort(compareVersions)
    .map((v) => ({ version: v, line: CHANGELOG[v]! }));
}
