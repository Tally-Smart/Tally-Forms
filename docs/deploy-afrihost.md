# Putting Tally Forms on the Afrihost server

Tally Forms runs on the same Afrihost VPS as Tally Building Monitoring (AlmaLinux 8, nginx +
Let's Encrypt on the host). It is set up the same way as the Moxa platform, but kept separate:

|                 | Moxa platform               | Tally Forms                         |
|-----------------|-----------------------------|-------------------------------------|
| Address         | monitor.tallysmart.co.za    | **forms.tallysmart.co.za**      |
| Code            | /opt/tbm                    | **/opt/tally-forms**                |
| Settings        | /opt/tbm/.env.prod          | **/opt/tally-forms/.env.prod**      |
| Listens on      | 127.0.0.1:8081              | **127.0.0.1:8090**                  |
| Deploy          | ./deploy/deploy.sh vX.Y.Z   | **./deploy/deploy.sh vX.Y.Z**       |
| Backups         | /opt/tbm-backups            | **/opt/tally-forms-backups**        |

Own containers, own database, own logins. The two never touch each other.

Server commands are run over SSH as a user with sudo.

## 1. Quick checks

```bash
sudo ss -ltnp | grep ':8090 '            # should print nothing (port free)
free -h                                   # Chromium for PDFs needs ~300 MB while rendering
getsebool httpd_can_network_connect       # must be "on" so nginx may forward (already on for the Moxa site)
```

If 8090 is taken, use another port and set `APP_PORT` in `.env.prod` and in the nginx file below.
If the SELinux setting is off: `sudo setsebool -P httpd_can_network_connect 1`.

## 2. DNS

In GoDaddy, DNS for **tallysmart.co.za** (next to the `monitor`, `iot` and `wwdc` records), add:

| Type | Name    | Value          |
|------|---------|----------------|
| A    | `forms` | `165.73.1.221` |

Check from your PC after a few minutes: `nslookup forms.tallysmart.co.za`

## 3. Code and settings

The repository is private, so the server gets a read-only deploy key, like `/opt/tbm`:

```bash
sudo ssh-keygen -t ed25519 -f /root/.ssh/tally_forms_deploy -N "" -C "tally-forms deploy"
sudo cat /root/.ssh/tally_forms_deploy.pub
```

In GitHub: the Tally-Forms repo → Settings → Deploy keys → Add (read-only), paste the key. Then:

```bash
sudo GIT_SSH_COMMAND="ssh -i /root/.ssh/tally_forms_deploy" \
  git clone git@github.com:Tally-Smart/Tally-Forms.git /opt/tally-forms
cd /opt/tally-forms
sudo git config core.sshCommand "ssh -i /root/.ssh/tally_forms_deploy"
sudo cp .env.example .env.prod
sudo chmod 600 .env.prod
sudo nano .env.prod
```

Fill in `.env.prod`:

- `DB_PASSWORD` – `openssl rand -base64 24`
- `PUBLIC_URL=https://forms.tallysmart.co.za`
- `COOKIE_SECURE=true`
- `ADMIN_EMAIL` / `ADMIN_PASSWORD` – your first backend login (10+ characters). Remove the password after the first start.
- `SMTP_…` / `M365_…` – leave empty until the sender mailbox is set up (step 7).

## 4. First deploy

```bash
cd /opt/tally-forms
sudo chmod +x deploy/*.sh
sudo ./deploy/deploy.sh v0.1.0       # first build takes a few minutes (downloads Chromium)
```

It prints `Tally Forms v0.1.0 is up.` when ready.

## 5. nginx + HTTPS

Create `/etc/nginx/conf.d/forms.tallysmart.co.za.conf` (same folder as the Moxa site's file):

```nginx
server {
    listen 80;
    server_name forms.tallysmart.co.za;

    client_max_body_size 15m;          # signatures from up to 20 attendees

    location / {
        proxy_pass http://127.0.0.1:8090;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        # Overwrite, don't append: the app trusts exactly one proxy hop.
        proxy_set_header X-Forwarded-For $remote_addr;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_read_timeout 120s;
    }
}
```

```bash
sudo nginx -t && sudo systemctl reload nginx
sudo certbot --nginx -d forms.tallysmart.co.za
```

Certbot adds the HTTPS part and the redirect, and renews it with the Moxa certificate.

## 6. Check it

- https://forms.tallysmart.co.za – the forms
- https://forms.tallysmart.co.za/admin – sign in with the `.env.prod` login
- Submit a test form; check **Submissions**, open the PDF, download **⬇ Excel workbook**
- **Forms & links** → add the project managers' emails for each form type
- **Users** → add the team

Nightly backup (14 days kept):

```bash
sudo crontab -e
# add:
45 2 * * * /opt/tally-forms/deploy/backup.sh nightly >> /var/log/tally-forms-backup.log 2>&1
```

## 7. Email (Microsoft 365 sender mailbox)

Emails go out from `forms@tallysolutions.co.za` on Microsoft 365. Microsoft switches off
password ("Basic") SMTP AUTH by default at the end of December 2026, so the app signs in as an
Entra app (OAuth client credentials) instead of with a mailbox password.

**a. Mailbox.** Microsoft 365 admin centre → Teams & groups → Shared mailboxes → Add
`forms@tallysolutions.co.za` (display name "Tally Forms"). A shared mailbox needs no licence.

**b. Entra app.** entra.microsoft.com → App registrations → New registration, name "Tally Forms mailer",
"Accounts in this organizational directory only", no redirect URI. Then:
- API permissions → Add → APIs my organization uses → *Office 365 Exchange Online* →
  Application permissions → `SMTP.SendAsApp` → Add, then **Grant admin consent**.
- Certificates & secrets → New client secret (24 months). Copy the **Value** once; it is shown only now.
- Note the **Directory (tenant) ID** and **Application (client) ID** from the Overview page.
- Enterprise applications → "Tally Forms mailer" → note its **Object ID** (this one, not the App registration's).

**c. Exchange permissions** (PowerShell, as an Exchange admin):

```powershell
Install-Module ExchangeOnlineManagement   # once
Connect-ExchangeOnline
New-ServicePrincipal -AppId <client id> -ObjectId <enterprise app object id> -DisplayName "Tally Forms mailer"
$sp = Get-ServicePrincipal -Identity "Tally Forms mailer"
Add-MailboxPermission -Identity forms@tallysolutions.co.za -User $sp.Identity -AccessRights FullAccess
Set-CASMailbox -Identity forms@tallysolutions.co.za -SmtpClientAuthenticationDisabled $false
```

**d. Server `.env.prod`:**

```
SMTP_HOST=smtp.office365.com
SMTP_PORT=587
SMTP_SECURE=false
SMTP_USER=forms@tallysolutions.co.za
SMTP_AUTH=oauth
M365_TENANT_ID=<directory (tenant) id>
M365_CLIENT_ID=<application (client) id>
M365_CLIENT_SECRET=<client secret value>
MAIL_FROM="Tally Forms <forms@tallysolutions.co.za>"
```

Then `sudo ./deploy/deploy.sh vX.Y.Z` (the current version) to restart with the new settings.
In the backend: **Settings → Send test**, then **Send all unsent now**.
The client secret expires: put a reminder in the calendar to make a new one before it does.

**e. DNS for tallysolutions.co.za** (SPF already includes `spf.protection.outlook.com`):
- DKIM: Microsoft Defender portal → Email & collaboration → Policies → Email authentication settings →
  DKIM → tallysolutions.co.za. Add the two `selector1._domainkey` / `selector2._domainkey` CNAME records
  it shows, then turn signing on.
- DMARC: TXT record `_dmarc` = `v=DMARC1; p=none; rua=mailto:<a mailbox you read>` to start. Tighten to
  `p=quarantine` once reports look clean.

Without OAuth (e.g. a Gmail sender with an app password): leave `SMTP_AUTH=password` and fill
`SMTP_USER` / `SMTP_PASS` instead of the `M365_…` lines.

## Releases and rollback

Same as the Moxa platform: code goes to `main`; a release is a branch `release/vX.Y.Z`.

```bash
cd /opt/tally-forms && sudo ./deploy/deploy.sh v0.1.1     # update
cd /opt/tally-forms && sudo ./deploy/deploy.sh v0.1.0     # roll back (database is backed up first)
```

Restore a database backup (only if needed):

```bash
cd /opt/tally-forms
gunzip -c /opt/tally-forms-backups/db-<date>-<label>.sql.gz | \
  sudo docker compose --env-file .env.prod exec -T db psql -U forms -d forms
```
