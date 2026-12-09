import nodemailer, { type Transporter } from 'nodemailer';
import type SMTPTransport from 'nodemailer/lib/smtp-transport/index.js';
import { config } from '../config.js';

let transport: Transporter | null = null;

export function mailConfigured(): boolean {
  return Boolean(config.smtp.host);
}

export function useOAuth(): boolean {
  return config.smtp.auth === 'oauth';
}

/**
 * Gets an app-only token for Exchange Online SMTP (client credentials flow).
 * Microsoft is switching off password SMTP AUTH, so this is the long-term way to send
 * from a Microsoft 365 mailbox.
 */
export async function fetchM365Token(fetchFn: typeof fetch = fetch): Promise<{ accessToken: string; expires: number }> {
  const { tenantId, clientId, clientSecret } = config.m365;
  if (!tenantId || !clientId || !clientSecret) {
    throw new Error('SMTP_AUTH=oauth needs M365_TENANT_ID, M365_CLIENT_ID and M365_CLIENT_SECRET');
  }
  const res = await fetchFn(`https://login.microsoftonline.com/${encodeURIComponent(tenantId)}/oauth2/v2.0/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'client_credentials',
      client_id: clientId,
      client_secret: clientSecret,
      scope: 'https://outlook.office365.com/.default',
    }),
  });
  const body = (await res.json().catch(() => ({}))) as { access_token?: string; expires_in?: number; error?: string; error_description?: string };
  if (!res.ok || !body.access_token) {
    const why = body.error_description?.split('\n')[0] || body.error || `HTTP ${res.status}`;
    throw new Error(`Microsoft 365 sign-in failed: ${why}`);
  }
  // Renew five minutes early.
  const expires = Date.now() + Math.max(60, (body.expires_in ?? 3600) - 300) * 1000;
  return { accessToken: body.access_token, expires };
}

function getTransport(): Transporter {
  if (!transport) {
    const auth: SMTPTransport.Options['auth'] = useOAuth()
      ? {
          type: 'OAuth2' as const,
          user: config.smtp.user,
          provisionCallback: (_user, _renew, cb) => {
            fetchM365Token().then(
              (t) => cb(null, t.accessToken, t.expires),
              (err: Error) => cb(err, '', 0),
            );
          },
        }
      : config.smtp.user
        ? { user: config.smtp.user, pass: config.smtp.pass }
        : undefined;
    const options: SMTPTransport.Options = {
      host: config.smtp.host,
      port: config.smtp.port,
      secure: config.smtp.secure,
      auth,
    };
    transport = nodemailer.createTransport(options);
  }
  return transport;
}

export interface Mail {
  to: string[];
  subject: string;
  text: string;
  html: string;
  attachments?: { filename: string; content: Buffer; contentType: string }[];
}

export async function sendMail(m: Mail): Promise<void> {
  if (!mailConfigured()) throw new Error('Outgoing email is not set up yet (SMTP_HOST is empty)');
  await getTransport().sendMail({ from: config.smtp.from, ...m });
}

export function parseEmailList(text: string): { emails: string[]; bad: string[] } {
  const parts = text.split(/[\s,;]+/).map((s) => s.trim().toLowerCase()).filter(Boolean);
  const emails: string[] = [];
  const bad: string[] = [];
  for (const p of parts) {
    if (/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(p)) {
      if (!emails.includes(p)) emails.push(p);
    } else bad.push(p);
  }
  return { emails, bad };
}
