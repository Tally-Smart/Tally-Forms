import fs from 'node:fs/promises';
import path from 'node:path';
import { config } from '../config.js';
import { DEFAULT_COMPANY, type Company } from '../companies.js';
import type { FormDef } from './types.js';

/**
 * The form page for a company. A company's own page (public/forms/<company>/<page>) wins when it
 * exists; otherwise the Tally Solutions page is used with the company's name in its title, crumb
 * and sign-off panels ("Technician · Amabutho"). The Tally Solutions logo and footer stay until
 * that company's own design is made.
 */
export async function formPage(def: FormDef, company: Company): Promise<string> {
  if (company.id !== DEFAULT_COMPANY) {
    try {
      return await fs.readFile(path.join(config.publicDir, 'forms', company.id, def.page), 'utf8');
    } catch {
      /* no own design yet */
    }
  }
  const page = await fs.readFile(path.join(config.publicDir, 'forms', def.page), 'utf8');
  if (company.id === DEFAULT_COMPANY) return page;
  return page
    .replace(/ – Tally Solutions<\/title>/, ` – ${company.name}</title>`)
    .replace(/<span class="crumb">/, `<span class="crumb">${company.name} · `)
    .replace(/· Tally Solutions</g, `· ${company.name}<`);
}
