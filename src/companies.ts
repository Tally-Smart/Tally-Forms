// The companies in the Tally Solutions group. Each has its own copy of every client form under
// Forms & Links, and every submission records which company it belongs to (submissions.company).
//
// For now Amabutho and TS Networking use the Tally Solutions design (logo, colours, footer) with
// their own name. To give a company its own look later:
//   - its own form pages: put them in public/forms/<company id>/<page>.html (e.g.
//     public/forms/amabutho/signoff-handover.html). When the file exists it is used instead of the
//     Tally Solutions page; the form keeps posting to the same place.
//   - its own logo on PDFs and emails: set `logo` (a file under public/assets/) and `footer`.

export interface Company {
  /** Stored in submissions.company and used in links: /f/<id>/<form>. */
  id: string;
  /** "Amabutho": shown on group headings, pills, PDFs, emails and Excel. */
  name: string;
  /** Logo for PDFs (a light logo for the dark header), relative to public/. */
  logo: string;
  /** Round logo button on the company cards (Forms & Links, Choose a form), relative to public/. */
  badge: string;
  /** PDF footer line, left. */
  footer: string;
  /** Footer and sign-off name in client emails. */
  emailSignOff: { name: string; website: string };
}

export const DEFAULT_COMPANY = 'tally-solutions';

const TALLY_SOLUTIONS_LOOK = {
  logo: 'assets/tally-logo-light.png',
  emailSignOff: { name: 'Tally Solutions', website: 'www.tallysolutions.co.za' },
};

/** In the order they are shown on Forms & Links (Jandre, 11 Dec 2026: Tally Solutions, TS Networking, Amabutho). */
export const COMPANIES: Company[] = [
  { id: DEFAULT_COMPANY, name: 'Tally Solutions', ...TALLY_SOLUTIONS_LOOK, badge: 'assets/brand/companies/tally-solutions.png', footer: 'Tally Solutions (Pty) Ltd · www.tallysolutions.co.za' },
  // Same form design as Tally Solutions until their own is made (Jandre, 2026-12-11).
  { id: 'ts-networking', name: 'TS Networking', ...TALLY_SOLUTIONS_LOOK, badge: 'assets/brand/companies/ts-networking.png', emailSignOff: { name: 'TS Networking', website: 'www.tallysolutions.co.za' }, footer: 'TS Networking · Tally Solutions group' },
  { id: 'amabutho', name: 'Amabutho', ...TALLY_SOLUTIONS_LOOK, badge: 'assets/brand/companies/amabutho.png', emailSignOff: { name: 'Amabutho', website: 'www.tallysolutions.co.za' }, footer: 'Amabutho · Tally Solutions group' },
];

export function getCompany(id: unknown): Company | undefined {
  return COMPANIES.find((c) => c.id === id);
}

/** The company, falling back to Tally Solutions (old rows, missing values). */
export function companyOf(id: unknown): Company {
  return getCompany(id) ?? COMPANIES[0];
}

export const isDefaultCompany = (id: unknown) => companyOf(id).id === DEFAULT_COMPANY;

/** Public link path for a form: Tally Solutions keeps the old /f/<form> links. */
export function formPath(companyId: string, slug: string): string {
  return companyId === DEFAULT_COMPANY ? `/f/${slug}` : `/f/${companyId}/${slug}`;
}

/** Swap the Tally Solutions name in a form's own text (e.g. "Technician · Tally Solutions") for the company's. */
export function companyText(text: string, companyId: unknown): string {
  const c = companyOf(companyId);
  return c.id === DEFAULT_COMPANY ? text : text.replace(/Tally Solutions/g, c.name);
}
