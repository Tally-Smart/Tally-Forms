// The companies in the Tally Solutions group. Each has its own copy of every client form under
// Forms & Links, and every submission records which company it belongs to (submissions.company).
//
// Each company has its own look on the client side (Jandre, 2026-12-12): its own logo, colours
// taken from that logo, name and footer on the job-card PDFs, the public form pages and the
// client emails. The form layout itself is shared. To change a company's look:
//   - `logo` (PDF header, light-on-dark), `badge` (round logo), `theme` (colours) and `footer`.
//   - a completely own form page: public/forms/<company id>/<page>.html wins when it exists.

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
  /** Colours taken from the company's logo, used on PDFs, form pages and client emails. */
  theme: CompanyTheme;
}

export interface CompanyTheme {
  /** Dark header and table heads behind the light logo. */
  head: string;
  /** Main colour: section numbers, panel edges, buttons, links. */
  accent: string;
  /** Accent when hovered / pressed (form pages). */
  accentDark: string;
  /** Pale accent for chosen items on the form pages. */
  accentSoft: string;
  /** Small spaced-out company name above the PDF title. */
  kicker: string;
  /** The stripe under the PDF header (a colour or a CSS gradient). */
  bar: string;
  /** "DRAFT" watermark colour. */
  watermark: string;
}

/** Tally Solutions: charcoal and red (the look every form had before 12 Dec 2026). */
const TALLY_THEME: CompanyTheme = {
  head: '#1E1E21', accent: '#D60000', accentDark: '#B80000', accentSoft: '#FDECEC', kicker: '#FF1A1A', bar: '#D60000', watermark: 'rgba(214,0,0,.07)',
};
/** TS Networking logo: red nodes on black inside a grey ring. */
const TSN_THEME: CompanyTheme = {
  head: '#0B0B0C', accent: '#E10600', accentDark: '#B30500', accentSoft: '#FDEBEA', kicker: '#FF2A1F',
  bar: 'linear-gradient(#FF0000 0 66%,#6D6E71 66%)', watermark: 'rgba(225,6,0,.07)',
};
/** Amabutho logo: green, red, yellow and blue strokes on black, grey name, red "IT GROUP".
 *  Red accents like the rest of the group (Jandre, 2026-12-12); the logo's colours only in the stripe. */
const AMABUTHO_THEME: CompanyTheme = {
  head: '#0B0B0C', accent: '#D60000', accentDark: '#B80000', accentSoft: '#FDECEC', kicker: '#FF2A2A',
  bar: 'linear-gradient(90deg,#34C734 0 25%,#FF1A1A 25% 50%,#FFE000 50% 75%,#1D3BDB 75%)', watermark: 'rgba(214,0,0,.07)',
};

export const DEFAULT_COMPANY = 'tally-solutions';

/** In the order they are shown on Forms & Links (Jandre, 11 Dec 2026: Tally Solutions, TS Networking, Amabutho). */
export const COMPANIES: Company[] = [
  {
    id: DEFAULT_COMPANY, name: 'Tally Solutions', logo: 'assets/tally-logo-light.png', badge: 'assets/brand/companies/tally-solutions.png',
    footer: 'Tally Solutions (Pty) Ltd · www.tallysolutions.co.za', emailSignOff: { name: 'Tally Solutions', website: 'www.tallysolutions.co.za' }, theme: TALLY_THEME,
  },
  // Header logos made from Jandre's round logos (mark beside the name, black taken out).
  {
    id: 'ts-networking', name: 'TS Networking', logo: 'assets/brand/companies/ts-networking-header.png', badge: 'assets/brand/companies/ts-networking.png',
    footer: 'TS Networking · Tally Solutions group', emailSignOff: { name: 'TS Networking', website: 'www.tallysolutions.co.za' }, theme: TSN_THEME,
  },
  {
    id: 'amabutho', name: 'Amabutho', logo: 'assets/brand/companies/amabutho-header.png', badge: 'assets/brand/companies/amabutho.png',
    footer: 'Amabutho IT Group · Tally Solutions group', emailSignOff: { name: 'Amabutho IT Group', website: 'www.tallysolutions.co.za' }, theme: AMABUTHO_THEME,
  },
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
