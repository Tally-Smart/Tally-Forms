import { test } from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { COMPANIES, companyOf, companyText, formPath, getCompany } from '../src/companies.js';
import { formPage } from '../src/forms/company-page.js';
import { FORMS, getForm } from '../src/forms/registry.js';
import { documentHtml } from '../src/views/document.js';
import { clientMail } from '../src/callouts/model.js';

test("companies: the three in the Tally Solutions group, in Jandre's order", () => {
  assert.deepEqual(COMPANIES.map((c) => c.name), ['Tally Solutions', 'TS Networking', 'Amabutho']);
  assert.equal(getCompany('nope'), undefined);
  assert.equal(companyOf(undefined).id, 'tally-solutions'); // old rows
});

test('companies: Tally Solutions keeps the old links, the others get their own', () => {
  assert.equal(formPath('tally-solutions', 'signoff-handover'), '/f/signoff-handover');
  assert.equal(formPath('amabutho', 'signoff-handover'), '/f/amabutho/signoff-handover');
  assert.equal(formPath('ts-networking', 'callout'), '/f/ts-networking/callout');
});

test('companies: form text names the company', () => {
  assert.equal(companyText('Technician · Tally Solutions', 'amabutho'), 'Technician · Amabutho');
  assert.equal(companyText('Technician · Tally Solutions', 'tally-solutions'), 'Technician · Tally Solutions');
});

test('companies: every form page works for every company (own name)', async () => {
  for (const def of FORMS) {
    for (const co of COMPANIES) {
      const page = await formPage(def, co);
      assert.ok(page.includes('<!--FORM_CONFIG-->'), `${co.id}/${def.slug}`);
      if (co.id !== 'tally-solutions') {
        assert.ok(page.includes(`<span class="crumb">${co.name} · `), `${co.id}/${def.slug} crumb`);
        assert.ok(!/· Tally Solutions</.test(page), `${co.id}/${def.slug} panels`);
      }
    }
  }
});

test('companies: PDF header and sign-off panels use the company name', () => {
  const def = getForm('signoff-handover')!;
  const doc = documentHtml(def, { reference: 'SO-TALQ1-01', created_at: new Date(), data: {}, status: 'final', company: 'ts-networking' } as never);
  assert.ok(doc.includes('<span class="kicker">TS NETWORKING</span>'));
  assert.ok(doc.includes('Technician · TS Networking'));
  const old = documentHtml(def, { reference: 'SO-TALQ1-01', created_at: new Date(), data: {}, status: 'final' } as never);
  assert.ok(old.includes('<span class="kicker">TALLY SOLUTIONS</span>'));
});

test('companies: callout client emails are signed by the company', () => {
  const m = clientMail({ reference: 'CO-1', data: { contact_name: 'Sam' }, company: 'amabutho' }, 'received', null, '');
  assert.ok(m.text.includes('Kind regards\nAmabutho'));
  assert.ok(m.html.includes('AMABUTHO'));
  const t = clientMail({ reference: 'CO-1', data: { contact_name: 'Sam' } }, 'received', null, '');
  assert.ok(t.text.includes('Kind regards\nTally Solutions'));
});

test('companies: each has its round logo for the company cards', () => {
  for (const c of COMPANIES) assert.ok(fs.existsSync(path.join('public', c.badge)), c.badge);
  for (const c of COMPANIES) assert.ok(!getForm(c.id), `${c.id} must not clash with a form slug (/f/<company> is the company page)`);
});

test("companies: each company's own logo and colours on PDFs, form pages and client emails (12 Dec 2026)", async () => {
  const def = getForm('signoff-handover')!;
  for (const c of COMPANIES) assert.ok(fs.existsSync(path.join('public', c.logo)), c.logo);
  const ama = documentHtml(def, { reference: 'SO-1', created_at: new Date(), data: {}, company: 'amabutho' } as never);
  assert.ok(ama.includes('--accent:#D60000'), 'Amabutho keeps the red theme (Jandre)');
  assert.ok(ama.includes('--bar:#D60000'), 'Amabutho stripe red only (Jandre)');
  const tally = documentHtml(def, { reference: 'SO-1', created_at: new Date(), data: {} } as never);
  assert.ok(tally.includes('--accent:#D60000'), 'Tally Solutions keeps its red');
  const page = await formPage(def, getCompany('ts-networking')!);
  assert.ok(page.includes('src="/assets/brand/companies/ts-networking-header.png"'), 'TSN logo in the top bar');
  assert.ok(page.includes('TS Networking · Tally Solutions group</span>'), 'TSN footer');
  assert.ok(!page.includes('<b>Tally</b> Forms'));
  assert.ok((await formPage(def, COMPANIES[0])).includes('<b>Tally</b> Forms'), 'Tally Solutions page unchanged');
  const m = clientMail({ reference: 'CO-1', data: { contact_name: 'Sam' }, company: 'amabutho' }, 'received', null, '');
  assert.ok(m.html.includes('#0B0B0C'));
});
