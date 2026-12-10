# Tally Forms

Field forms for Tally Solutions at **forms.tallysmart.co.za**: public shareable form links,
job-card style PDFs, one Excel workbook of all submissions, and email to the project managers.

## What it does

- **Public form links** – `/f/signoff-handover`, `/f/training-register`, `/f/site-report`, `/f/callout`. No sign-in needed; send by WhatsApp or email.
  Technicians can press **Share link** on a form to send the client a link with the job details already filled in.
- **Every submission** is saved, turned into a PDF in the Tally job-card layout, added as a row to the Excel
  workbook (one sheet per form type, with a link to the PDF), and emailed with the PDF to the people set for that form type.
- **Sign-off & Handover and Training Register are reviewed first.** A technician's submit only saves it, with a provisional reference
  (`SO-DRAFT-261209-AB12`, `TR-DRAFT-…`) and the TALQ number as a number or `TBC`. No PDF, Excel row or email yet.
  A project manager opens it in the backend (**Review, edit & submit**), corrects it, fills in the TALQ number and
  presses **Final submit**: it gets its reference (`SO-TALQ8250-01`), PDF and Excel row. They check the PDF and press
  **Email now** to send it to the form's recipients. Signatures can't be edited; attendees can be corrected but not added or removed.
- **Site Report** (`/f/site-report`). A technician enters the site, client, their name and date and presses **Start report**;
  the report gets a private link (`/f/site-report/<token>`, the **Report link** button) so drawings can be added on a computer
  and photos on a phone. Drawings: PDF (each page becomes a drawing, turned into a picture in the browser with pdf.js) or a picture.
  Photos: **Take photo** opens the camera, then the technician taps where on the drawing they are standing and describes the photo.
  Everything saves as they go (status `draft`, reference `SR-DRAFT-…`) and stays editable until the technician presses **Submit**:
  it then goes to the project managers as a first draft (status `review`) and the technician's link can no longer change it.
  A project manager opens it in the backend (**Review, edit & submit**, `/admin/site-reports/<id>`, the same editor), corrects
  drawings, photos, marks and descriptions, and makes the **Final submit**: reference `SR-261209-AB12`, the PDF (drawings with
  every photo's numbered marker, then each numbered photo with its description and a close-up of the drawing where it was
  taken) and the Excel row. **Email now** sends it, as for the other forms. The technician's link then shows the PDF.
  Drawings and photos are kept in the database (`submission_files`). The backend shows unsubmitted reports as **In progress**.
- **Callout** (`/f/callout`, for clients). A client logs a fault or service request: company, contact, site, system,
  urgency (Low / Normal / Urgent, no response time promised), where on site, what's wrong and up to 6 photos (shrunk on the
  phone to 1600 px JPEG, kept in `submission_files`). It gets its reference straight away (`CO-261210-AB12`), the PDF, the
  Excel row, and is emailed to the people set under Forms & links. The client gets a confirmation email. Their details are
  remembered on that device for the next callout. In the backend, **Callouts** (`/admin/callouts`) tracks each one:
  New → Scheduled (date, optional time, technician) → In progress → Completed, or Cancelled, with internal notes and a
  history. The client is emailed when it is scheduled (or rescheduled) and completed, with an optional message.
  Callouts are kept like every other submission, until someone deletes them.
- **Backend** (`/admin`, sign-in needed, everyone has the same rights):
  - Submissions per form type, with a search box (TALQ number, client, site, technician, sales person…), date filter, PDF and Excel download
  - Forms & links – public links, pre-filled link builder, email recipients per form type
  - Suggestions (`/admin/suggestions`, backend only, never emailed) – any signed-in user suggests a **new form** or a
    **change to an existing form**, with a title, description, priority and up to 6 screenshots (choose, drag or paste).
    The tracker shows each one's status: New, Under review, Planned, In progress, Implemented or Declined, with a
    developer note and the version it was released in. Only the **developer** (one user; `DEVELOPER_EMAIL` the first
    time, then handed over under Users) can change a status. **Excel** downloads every suggestion. Suggestions and their
    screenshots live in the database and are not removed when submissions are cleared.
  - Users, Settings, Audit log. Settings has **Appearance** (Light, Dark or Same as device; remembered per device)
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
