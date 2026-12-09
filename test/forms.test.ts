import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeSubmission, searchText } from '../src/forms/validate.js';
import { signoffHandover, hoursOnSite, normalizeTalq } from '../src/forms/signoff-handover.js';
import { numberedReference } from '../src/lib/submissions.js';
import { trainingRegister } from '../src/forms/training-register.js';
import { FORMS } from '../src/forms/registry.js';
import { html, raw } from '../src/lib/html.js';
import { buildWorkbook } from '../src/lib/excel.js';
import { documentHtml } from '../src/views/document.js';
import { parseEmailList } from '../src/lib/mailer.js';
import fs from 'node:fs';
import path from 'node:path';

const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

const goodSignoff = {
  client: 'Acme Logistics', talq_number: 'talq 8250', site_address_1: '12 Main Rd', site_address_2: '',
  handover_date: '2026-12-08', client_reference: 'Gate 3', invoicing_details: 'Acme HO', service: 'CCTV',
  km_travelled: '48', time_arrival: '08:15', time_departure: '13:40',
  work_description: 'Installed 4 cameras', materials_used: '4 x dome', invoice_agreed: 'Yes', client_comments: '',
  technician_name: 'Tech One', sales_person: 'Cobus', technician_signature: { type: 'typed', text: 'Tech One' },
  client_rep_name: 'Sam', client_email: 'Sam@Acme.co.za', client_phone: '082 123 4567',
  client_signature: { type: 'drawn', image: PNG },
  sneaky_extra: '<script>',
};

test('a complete sign-off passes, is cleaned and gets hours on site', () => {
  const { data, errors } = normalizeSubmission(signoffHandover, goodSignoff);
  assert.deepEqual(errors, []);
  assert.equal(data.km_travelled, 48);
  assert.equal(data.client_email, 'sam@acme.co.za');
  assert.equal(data.hours_on_site, '5h 25m');
  assert.equal('sneaky_extra' in data, false);
});

test('missing and bad values are reported in plain words', () => {
  const { errors } = normalizeSubmission(signoffHandover, {
    ...goodSignoff, talq_number: '', km_travelled: '150', client_email: 'nope', sales_person: 'Someone else',
    handover_date: '2026-02-30', client_signature: { type: 'drawn', image: 'data:text/html;base64,AAAA' },
  });
  assert.ok(errors.includes('TALQ number is required'));
  assert.ok(errors.some((e) => e.startsWith("Km's travelled must be between 0 and 99")));
  assert.ok(errors.some((e) => e.includes('not a valid email')));
  assert.ok(errors.some((e) => e.startsWith('Sales person')));
  assert.ok(errors.some((e) => e.includes('not a valid date')));
  assert.ok(errors.some((e) => e.startsWith('Client signature')));
});

test('non-object input is handled', () => {
  const { errors } = normalizeSubmission(signoffHandover, 'hello');
  assert.ok(errors.length > 5);
});

test('training attendees: blank rows dropped, order kept, max enforced', () => {
  const { data, errors } = normalizeSubmission(trainingRegister, {
    talq_number: '8250', company_name: 'Acme', attendee_3_name: 'Bea', attendee_1_name: 'Al', attendee_1_signature: { type: 'drawn', image: PNG },
    attendee_2_name: '', attendee_2_position: '', attendee_7_company: 'X',
  });
  assert.deepEqual(errors, []);
  const list = data.attendees as Record<string, unknown>[];
  assert.deepEqual(list.map((a) => a.name || a.company), ['Al', 'Bea', 'X']);
  const many: Record<string, string> = {};
  for (let i = 1; i <= 21; i++) many[`attendee_${i}_name`] = `P${i}`;
  assert.ok(normalizeSubmission(trainingRegister, many).errors.some((e) => e.includes('No more than 20')));
});

test('search text holds searchable fields and attendee names', () => {
  const { data } = normalizeSubmission(trainingRegister, { company_name: 'Acme', site: 'Midrand', attendee_1_name: 'Bea Smith' });
  const s = searchText(trainingRegister, data, 'TR-261208-ABCD');
  assert.ok(s.includes('acme') && s.includes('midrand') && s.includes('bea smith') && s.includes('tr-261208-abcd'));
});

test('TALQ number is tidied and checked', () => {
  for (const typed of ['TALQ8250', 'talq8250', 'TALQ 8250', 'talq-8250', '8250', ' 8250 ']) {
    const { data, errors } = normalizeSubmission(signoffHandover, { ...goodSignoff, talq_number: typed });
    assert.deepEqual(errors, [], typed);
    assert.equal(data.talq_number, 'TALQ8250', typed);
  }
  for (const bad of ['TS-1042', 'TALQ', 'QUOTE8250', 'TALQ82A0']) {
    const { errors } = normalizeSubmission(signoffHandover, { ...goodSignoff, talq_number: bad });
    assert.ok(errors.includes('TALQ number must look like TALQ8250'), bad);
  }
  assert.equal(normalizeTalq('12'), '12'); // too short to be a quote number: left for the check to refuse
});

test('numbered references: SO-TALQ8250-01', () => {
  assert.equal(numberedReference('SO-TALQ8250', 1), 'SO-TALQ8250-01');
  assert.equal(numberedReference('SO-TALQ8250', 12), 'SO-TALQ8250-12');
  assert.equal(numberedReference('SO-TALQ8250', 104), 'SO-TALQ8250-104');
  assert.equal(signoffHandover.referenceField, 'talq_number');
  assert.equal(trainingRegister.referenceField, 'talq_number');
});

test('training register needs a TALQ number too', () => {
  assert.ok(normalizeSubmission(trainingRegister, { company_name: 'Acme' }).errors.includes('TALQ number is required'));
  const { data, errors } = normalizeSubmission(trainingRegister, { talq_number: 'talq 9001' });
  assert.deepEqual(errors, []);
  assert.equal(data.talq_number, 'TALQ9001');
});

test('hours on site handles past midnight and bad input', () => {
  assert.equal(hoursOnSite('22:30', '01:15'), '2h 45m');
  assert.equal(hoursOnSite('', '01:15'), null);
});

test('html escapes values but not raw()', () => {
  assert.equal(html`<b>${'<i>&"'}</b>${raw('<br>')}`.value, '<b>&lt;i&gt;&amp;&quot;</b><br>');
});

test('document escapes what people typed', () => {
  const { data } = normalizeSubmission(signoffHandover, { ...goodSignoff, client: '<img src=x onerror=alert(1)>' });
  const doc = documentHtml(signoffHandover, { reference: 'SO-1', created_at: new Date(), data });
  assert.ok(!doc.includes('<img src=x'));
  assert.ok(doc.includes('&lt;img src=x'));
});

test('excel: one sheet per form, row with PDF link', () => {
  const { data } = normalizeSubmission(signoffHandover, goodSignoff);
  const wb = buildWorkbook([{ id: '00000000-0000-0000-0000-000000000001', form_slug: 'signoff-handover', reference: 'SO-261208-ABCD', created_at: new Date(), data, email_status: 'sent' }]);
  assert.deepEqual(wb.worksheets.map((w) => w.name), FORMS.map((f) => f.title));
  const ws = wb.getWorksheet('Sign-off & Handover')!;
  assert.equal(ws.rowCount, 2);
  const link = ws.getRow(2).getCell(2).value as { hyperlink: string };
  assert.ok(link.hyperlink.endsWith('/admin/submissions/00000000-0000-0000-0000-000000000001/pdf'));
  const headers = (ws.getRow(1).values as string[]).filter(Boolean);
  assert.ok(headers.includes('TALQ number') && headers.includes('Hours on site'));
});

test('recipient list parsing', () => {
  assert.deepEqual(parseEmailList('a@x.co.za, B@x.co.za\na@x.co.za'), { emails: ['a@x.co.za', 'b@x.co.za'], bad: [] });
  assert.deepEqual(parseEmailList('nope').bad, ['nope']);
});

test('every form page has an input for every field', () => {
  for (const def of FORMS) {
    const page = fs.readFileSync(path.join('public/forms', def.page), 'utf8');
    assert.ok(page.includes('<!--FORM_CONFIG-->'), `${def.page} needs the FORM_CONFIG marker`);
    for (const f of def.fields) {
      const ok = f.type === 'signature' ? page.includes(`data-sig="${f.name}"`) : page.includes(`name="${f.name}"`);
      assert.ok(ok, `${def.page} is missing ${f.name}`);
    }
  }
});

test('fetchM365Token asks Microsoft for an Exchange SMTP token with client credentials', async () => {
  const { config } = await import('../src/config.js');
  const { fetchM365Token } = await import('../src/lib/mailer.js');
  const saved = { ...config.m365 };
  Object.assign(config.m365, { tenantId: 'tenant-1', clientId: 'client-1', clientSecret: 'secret-1' });
  try {
    let url = '';
    let body = '';
    const fake = (async (u: string, init: RequestInit) => {
      url = u;
      body = String(init.body);
      return new Response(JSON.stringify({ access_token: 'tok', expires_in: 3599 }), { status: 200 });
    }) as unknown as typeof fetch;
    const t = await fetchM365Token(fake);
    assert.equal(t.accessToken, 'tok');
    assert.ok(t.expires > Date.now() + 3000 * 1000);
    assert.equal(url, 'https://login.microsoftonline.com/tenant-1/oauth2/v2.0/token');
    const p = new URLSearchParams(body);
    assert.equal(p.get('grant_type'), 'client_credentials');
    assert.equal(p.get('scope'), 'https://outlook.office365.com/.default');

    const failing = (async () =>
      new Response(JSON.stringify({ error: 'invalid_client', error_description: 'AADSTS7000215: Invalid client secret.\nTrace' }), { status: 401 })) as unknown as typeof fetch;
    await assert.rejects(fetchM365Token(failing), /Microsoft 365 sign-in failed: AADSTS7000215: Invalid client secret\.$/);
  } finally {
    Object.assign(config.m365, saved);
  }
});
