# Tally Forms

Field forms for Tally Solutions at **forms.tallysmart.co.za**: public shareable form links,
job-card style PDFs, one Excel workbook of all submissions, and email to the project managers.

## What it does

- **Public form links** – `/f/signoff-handover`, `/f/training-register`, `/f/callout`. No sign-in needed; send by WhatsApp or email.
  Technicians can press **Share link** on a form to send the client a link with the job details already filled in.
- **Every submission** is saved, turned into a PDF in the Tally job-card layout, added as a row to the Excel
  workbook (one sheet per form type, with a link to the PDF), and emailed with the PDF to the people set for that form type.
- **Sign-off & Handover and Training Register are reviewed first.** A technician's submit only saves it, with a provisional reference
  (`SO-DRAFT-261209-AB12`, `TR-DRAFT-…`) and the TALQ number as a number or `TBC`. No PDF, Excel row or email yet.
  A project manager opens it in the backend (**Review, edit & submit**), corrects it, fills in the TALQ number and
  presses **Final submit**: it gets its reference (`SO-TALQ8250-01`), PDF and Excel row. They check the PDF and press
  **Email now** to send it to the form's recipients. Signatures can't be edited; attendees can be corrected but not added or removed.
- **Site Report** (backend only, sign-in needed since v0.1.17; old `/f/site-report` links go to the sign-in).
  **Technicians** have their own login (Users → Access: Technician) and only see **My site reports** (`/admin/site-reports`):
  the reports they started, never anyone else's. They press **New site report**, enter the site, client, name and date,
  then add drawings (PDF, each page turned into a picture with pdf.js, or a picture) and photos (**Take photo**, tap where on
  the drawing they are standing, describe it). Everything saves as they go (status `draft`, reference `SR-DRAFT-…`), so they can
  sign in the next day and carry on. **Submit** sends it to the project managers (status `review`); the technician can still
  change it until a project manager makes the final submit. Project managers (normal users) can also start one (**New site
  report** under Submissions) and open any report (**Review, edit & submit**, `/admin/site-reports/<id>`, the same editor), and
  make the **Final submit**: reference `SR-261209-AB12`, the PDF and the Excel row. **Email now** sends it, as for the other
  forms. The technician then sees it as Final and can open the PDF. If the 5-minute idle sign-out hits while a report is open,
  the editor asks for the password again on the spot and nothing on screen is lost.
  **Photo time and location** (v0.1.18): each photo keeps when and where it was taken, shown under it in the editor and
  the PDF (the location opens OpenStreetMap with a marker on the spot). Read from the photo's EXIF data where present; otherwise the phone's clock and GPS when
  the photo is added (Take photo, or a gallery photo from the last 30 minutes). Location blocked or no fix: the photo
  is still added and shows "Location not available".
  Drawings and photos are kept in the database (`submission_files`). The backend shows unsubmitted reports as **In progress**.
- **Callout** (`/f/callout`, for clients). A client logs a fault or service request: company, contact, site, system,
  urgency (Low / Normal / Urgent, no response time promised), where on site, what's wrong and up to 6 photos (shrunk on the
  phone to 1600 px JPEG, kept in `submission_files`). It gets its reference straight away (`CO-261210-AB12`), the PDF, the
  Excel row, and no one is emailed. Callouts send no emails at all, to the client or the team (v0.1.77). Their details are
  remembered on that device for the next callout. In the backend, the **Callouts** top tab (`/admin/callouts`) opens each one as a
  Tasks-style card: status buttons New → Acknowledged / Scheduled / In progress / Completed, progress updates, a discussion,
  optional visit details (date, time, technician) and a status history. Every office user sees every callout; service providers
  see only the callouts they are added to (their own Callouts tab) and can change the status, add updates and send messages.
  Office users can link one or more submitted Sign-off & Handover forms (job cards) to a callout by searching their reference
  (v0.1.78); the callout then shows each job card with its PDF.
  Callouts are kept like every other submission, until someone deletes them.
- **Backend** (`/admin`, sign-in needed, everyone has the same rights):
  - Submissions per form type, with a search box (TALQ number, client, site, technician, sales person…), date filter, PDF and Excel download
  - Forms & links – the same form cards as the public landing page (open or copy a link), for everyone
  - Manager portal › Form settings (manager only) – public links, pre-filled link builder, email recipients per form type
  - Development suggestions (Employee portal card, `/admin/suggestions`, backend only, never emailed) – any signed-in user suggests a **new form** or a
    **change to an existing form**, with a title, description, priority and up to 6 screenshots (choose, drag or paste).
    The tracker shows each one's status: New, Under review, Planned, In progress, Implemented or Declined, with a
    developer note and the version it was released in. Only the **developer** (one user; `DEVELOPER_EMAIL` the first
    time, then handed over under Users) can change a status. **Excel** downloads every suggestion. Suggestions and their
    screenshots live in the database and are not removed when submissions are cleared.
  - Leave (`/admin/leave`, backend only, not for technicians) – staff apply for leave: type (Sick, Vacation, Family
    Responsibility, Unpaid, Other), **last day at work** and **back at work on** dates (neither is a leave day: the days off are
    the working days in between, weekdays less SA public holidays, counted automatically), reason (required
    for Other) and a signature. Non-sick leave less than 2 days ahead is allowed with a warning and flagged. Requests wait
    **In review** until the **manager** (one user; `MANAGER_EMAIL` the first time, then handed over under Users > Make
    manager) accepts or denies them. The manager is emailed each new request and each cancellation; the employee is
    emailed the decision (PDF attached). Employees can cancel their own request while it is in review. Staff apply and see
    only their own requests in the **Employee portal** (`/admin/portal`); **Leave requests** (all requests, Accept/Deny,
    Excel) is in the manager-only **Manager portal**. **Leave days left**: the manager sets a balance per employee under
    Employees; accepted Vacation and Other leave is taken off it automatically (saving a new number restarts the count). **Excel report**: accepted days per person per year by type, and every request.
  - Overtime (`/admin/portal/overtime/new`, backend only) – staff ask for overtime, or claim overtime already worked: project
    or job, optional TALQ/job number, work done, one line per day (date, start, end, break; a shift may run past midnight),
    hours counted automatically, and a signature. Each day shows its rate for information (2x on Sundays and SA public
    holidays, 1.5x otherwise). Same review as leave: In review until the manager accepts or denies, emails both ways, the
    employee can cancel while in review. References OT-001. **Excel report**: hours per person per month by rate, every
    request and every day.
  - Employee documents (`/admin/portal/documents`): the employee uploads their CV (PDF or Word; a new one replaces the
    old). The manager uploads the employment contract and adds official warnings (verbal, written, final written; date,
    what for, details, optional signed PDF) on the Employees page. The employee sees their own contract and warnings
    read-only. Personal information has separate ID and passport numbers and an employment start date (length shown).
    Passport copies: the employee uploads a scan or photo (PDF, JPG or PNG) of each passport they travel on (up to 5),
    with its expiry date, so management can book flights. The manager sees them on the Employees page (expiry flagged
    6 months ahead; "No passport" pill). Only the employee and the manager/developer can open them.
    Medicals: employees upload theirs under Personal information (`/admin/portal/profile`), shown to the manager on the
    Employees page. In the backend the role names are **Tally Employee** (internal role `user`) and **Service Provider**
    (internal role `technician`), and the staff side is branded **Tally Smart Portal** (v0.1.59, Tally Smart logo; client forms, their PDFs and emails keep the company branding).
  - Users: only the manager and the developer add users or change access. Each user has an **Edit** page (`/admin/users/<id>/edit`):
    name, email (login), job title, hard password reset (no old password needed), access, disable and delete. Users change
    their own password under their name, which needs their current password. Others see the list only.
  - Suggestion box (`/admin/portal/suggestion-box`): employees post an idea or concern (category, title, text), optionally
    **anonymously**. Only the manager reads them (Manager portal card, `/admin/suggestion-box`), sets a status (New, Under
    consideration, Planned, Done, Not taken further) and comments back; the employee is emailed and sees the comments in
    their portal. Anonymous suggestions never show the sender's name to the manager (pages, emails, search, audit log).
  - Projects & small jobs (Manager portal card, `/admin/projects`): the manager adds projects and small jobs (name, TALQ/job
    number, client, site, status Active/On hold/Completed, start and due dates, notes), puts one user in charge and ticks
    contributors (users and technicians). Everyone on one sees it under the **Projects** tab (`/admin/my-projects`;
    "My projects" for technicians), only what they are on, read-only. No emails. Refs PRJ-001 / SJ-001.
  - Upcoming birthdays (Employee portal card): employees and technicians with a birthday in the next 30 days, from the
    date of birth they entered under Personal information. Name and day/month only, never the year or age.
  - Manager portal (`/admin/manager`, the Manager, Portal Admins (cards ticked under Manager Portal Rights) and the developer, who always has every right) – cards
    for **Employees**, **Service Providers**, **Leave requests**, **Overtime requests** and **Suggestion box**, with how many are waiting.
  - Service Provider portal (`/admin/service-provider`, technicians only, instead of the Employee portal: no leave or overtime) –
    **Personal information** (same card as employees) and **Certification**: upload PDF certificates (10 MB each, up to 50)
    with an optional expiry date. Only the technician and the manager see them; the manager's **Service Providers** page lists
    every technician with their details and certificates, flagging expired ones and those expiring within 30 days.
    Service Providers also upload **Passport** copies (same as employees) and **Medicals** (separate card: PDF, JPG or PNG,
    optional valid-until date flagged 30 days ahead, up to 10); the manager sees both on the Service Providers page.
  - Service Provider tabs (v0.1.117): **Service Provider portal**, **Submissions** (only their own, every form: the ones they
    sent while signed in, and the ones naming them as Technician/Trainer; look and PDF only, site reports they started open in
    the editor), **Callouts** (only the ones they are added to), **My projects**, **Forms & Links** (same cards as employees).
    When a form is opened by someone signed in, the Technician/Trainer boxes offer the names of everyone with a portal login
    (`/api/people`, signed-in only); any other name can still be typed.
  - **Tasks** add-on (`/admin/tasks`, office users only, its own tab after Employee portal): private to-dos that nobody
    else sees (not the manager or developer either) with optional deadline, priority, TALQ ref, original instruction,
    updates, files and resolution (how and when). Assigning one to a colleague adds a discussion on the card; the creator
    can invite others. Assigned statuses: New, Acknowledged, In progress, Feedback required, Completed (private: Open,
    In progress, Done). No emails; a count on the tab shows new tasks and unread messages. All of it lives in
    `src/addons/tasks/` with its own `tasks_` tables. The developer switches it off under **Settings > Add-ons** (hidden,
    data kept); `ADDON_TASKS=off` in `.env` leaves it out entirely; `node dist/addons/tasks/remove.js --yes` drops its tables.
    **Push notifications** (Tasks > Notifications): each person switches them on per device (Android Chrome/Edge,
    desktop Chrome/Edge, iPhone iOS 16.4+ only from the Home Screen icon). Events: assigned/reassigned, invited, a
    discussion message, a status change on a task you created, and deadlines (due tomorrow / overdue, checked daily at
    06:00 SA time). Each can be switched off, or all muted. Notifications show who, the task ref + title and the start
    of a message ("New task from Chris" / "TK-0012 · Replace NVR") for everyone. Private to-dos and your own actions never notify. Pressing Sign out removes that device; the
    idle sign-out doesn't. The server's push keys are made automatically on first start (settings `addon.tasks.vapid`);
    nothing to set in `.env`. Switching Tasks off stops all sending.
  - Manager portal › Users and › Audit log (manager/developer only). Settings (gear icon tab) has **Appearance** (Light, Dark or Same as device; remembered per device)
    and **Clear submissions**: pick a From and To date, check how many submissions (per form) that is, then enter
    your password again to delete them with their PDFs and Excel rows. Five wrong passwords sign you out. Each clear
    is written to the audit log with the references deleted.
  - Signed out automatically after 5 minutes without activity (`SESSION_IDLE_MINUTES`, 0 = never). A countdown
    warning shows for the last minute, and unsaved edits on the page are put back after signing in again.
- Submissions are kept until someone deletes them (one at a time, or by date range under Settings). Nothing is deleted automatically.

## Stack

Same as Tally Building Monitoring: Node.js 22 + TypeScript (Fastify), PostgreSQL 16, Docker Compose.
PDFs are rendered with Chromium; Excel with ExcelJS; email over SMTP with Nodemailer.

| Path | What |
|---|---|
| `src/forms/` | Form definitions (fields, sections, search, pre-fill) – **add new forms here** |
| `public/forms/` | The form pages people fill in |
| `public/assets/` | Styling, form script, logos |
| `src/views/document.ts` | The job-card PDF / record layout |
| `src/routes/` | Public pages, sign-in, backend pages and actions |
| `src/lib/` | Submissions, PDF, Excel, email, settings |
| `migrations/` | Database tables |
| `docs/deploy-afrihost.md` | **How to put it on the server** |

## Run it locally

Needs Docker Desktop.

```
copy .env.example .env      # then edit: DB_PASSWORD, ADMIN_EMAIL, ADMIN_PASSWORD, COOKIE_SECURE=false, PUBLIC_URL=http://localhost:8090
docker compose -f docker-compose.yml -f docker-compose.dev.yml up -d --build
```

- Forms: http://localhost:8090 · Backend: http://localhost:8090/admin
- Emails are caught (not really sent) at http://localhost:8025

Tests: `npm install` then `npm test`.

## Adding a new form

1. Copy `src/forms/training-register.ts` to a new file and describe the fields and sections.
2. Copy a page in `public/forms/` and give every input the same `name` as its field.
3. Add the form to `FORMS` in `src/forms/registry.ts`.
4. `npm test` checks that the page has an input for every field.

It then gets its own public link, Excel sheet, PDF layout, search and email recipients automatically.

## Group companies (Tally Solutions, TS Networking, Amabutho)

Every client form has a copy for each company in the Tally Solutions group (`src/companies.ts`, in that order).
Forms & Links (`/admin/forms`) and "Choose a form" (`/`) first show one card per company with its round logo
(`public/assets/brand/companies/`); the card opens that company's forms (`/admin/forms/<company>`, `/f/<company>`).
Tally Solutions keeps the old links (`/f/<form>`); the others are `/f/<company>/<form>` (Site Report:
`/admin/site-reports/new?company=<company>`). Each submission records its company (`submissions.company`), shown
as a pill and filter on Submissions and Callouts, a "Group company" column in Excel, and the name on the PDF and emails.
References and email recipients are shared across companies. For now the copies use the Tally Solutions design.
To give a company its own design later, put its pages in `public/forms/<company>/` (same file names) and set its
`logo` and `footer` in `src/companies.ts`.
