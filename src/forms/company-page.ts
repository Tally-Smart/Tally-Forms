import fs from 'node:fs/promises';
import path from 'node:path';
import { config } from '../config.js';
import { DEFAULT_COMPANY, type Company } from '../companies.js';
import { html } from '../lib/html.js';
import type { FormDef } from './types.js';

/**
 * The form page for a company. A company's own page (public/forms/<company>/<page>) wins when it
 * exists; otherwise the Tally Solutions page is used in the company's own look: its logo in the top
 * bar, colours taken from its logo, its footer, and its name in the title, crumb and
 * sign-off panels ("Technician · Amabutho").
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
  const t = company.theme;
  const style = `<style>:root{--bar:${t.head};--red:${t.accent};--red-hover:${t.accentDark};--red-bright:${t.kicker};--red-soft:${t.accentSoft}}
.brand img.co{height:34px;width:auto;border-radius:0;background:none}</style>`;
  return page
    .replace('</head>', `${style}\n</head>`)
    .replace(/<img src="\/assets\/tally-icon\.png" alt=""><span><b>Tally<\/b> Forms<\/span>/, html`<img class="co" src="/${company.logo}" alt="${company.name}">`.value)
    .replace(/<footer class="foot"><span>Tally Solutions \(Pty\) Ltd · Irene, Pretoria<\/span><span>www\.tallysolutions\.co\.za<\/span><\/footer>/, html`<footer class="foot"><span>${company.footer}</span><span>${company.emailSignOff.website}</span></footer>`.value)
    .replace(/ – Tally Solutions<\/title>/, ` – ${company.name}</title>`)
    .replace(/<span class="crumb">/, `<span class="crumb">${company.name} · `)
    .replace(/· Tally Solutions</g, `· ${company.name}<`);
}
