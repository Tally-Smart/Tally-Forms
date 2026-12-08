import nodemailer, { type Transporter } from 'nodemailer';
import { config } from '../config.js';

let transport: Transporter | null = null;

export function mailConfigured(): boolean {
  return Boolean(config.smtp.host);
}

function getTransport(): Transporter {
  if (!transport) {
    transport = nodemailer.createTransport({
      host: config.smtp.host,
      port: config.smtp.port,
      secure: config.smtp.secure,
      auth: config.smtp.user ? { user: config.smtp.user, pass: config.smtp.pass } : undefined,
    });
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
