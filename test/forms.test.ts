import { test } from 'node:test';
import assert from 'node:assert/strict';
import { changedFields, mergeEdits, normalizeSubmission, searchText } from '../src/forms/validate.js';
import { hasTalqNumber, talqDigits } from '../src/forms/talq.js';
import { signoffHandover, hoursOnSite, normalizeTalq } from '../src/forms/signoff-handover.js';
import { draftReference, isDraftReference, numberedReference } from '../src/lib/submissions.js';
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
  client: 'Acme Logistics', talq_number: 'talq 8250', site_address_1: 'Acme DC Midrand',
  handover_date: '2026-12-08', client_reference: 'Gate 3', invoicing_details: 'Acme HO',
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
    ...goodSignoff, talq_number: '', km_travelled: '-5', client_email: 'nope', sales_person: 'Someone else',
    handover_date: '2026-02-30', client_signature: { type: 'drawn', image: 'data:text/html;base64,AAAA' },
  });
  assert.ok(errors.includes('TALQ number is required'));
  assert.ok(errors.some((e) => e.startsWith("Km's travelled must be between 0 and")));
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

test('sign-off TALQ number: kept as just the number, or TBC', () => {
  for (const typed of ['TALQ8250', 'talq8250', 'TALQ 8250', 'talq-8250', '8250', ' 8250 ']) {
    const { data, errors } = normalizeSubmission(signoffHandover, { ...goodSignoff, talq_number: typed });
    assert.deepEqual(errors, [], typed);
    assert.equal(data.talq_number, '8250', typed);
  }
  for (const typed of ['TBC', 'tbc', ' Tbc ']) {
    const { data, errors } = normalizeSubmission(signoffHandover, { ...goodSignoff, talq_number: typed });
    assert.deepEqual(errors, [], typed);
    assert.equal(data.talq_number, 'TBC', typed);
  }
  for (const bad of ['TS-1042', 'TALQ', 'QUOTE8250', 'TALQ82A0', 'TBA', '12']) {
    const { errors } = normalizeSubmission(signoffHandover, { ...goodSignoff, talq_number: bad });
    assert.ok(errors.some((e) => e.startsWith('TALQ number must be a number')), bad);
  }
  assert.equal(talqDigits('TALQ 8250'), '8250');
  assert.equal(hasTalqNumber('8250'), true);
  assert.equal(hasTalqNumber('TBC'), false);
  assert.equal(signoffHandover.referenceKey!('8250'), 'TALQ8250'); // reference stays SO-TALQ8250-01
  assert.equal(signoffHandover.review, true);
  assert.equal(trainingRegister.review, true);
  assert.equal(trainingRegister.referenceKey!('8250'), 'TALQ8250'); // TR-TALQ8250-01
});

test('training register TALQ number: number or TBC, like the sign-off', () => {
  assert.equal(normalizeSubmission(trainingRegister, { talq_number: 'TBC' }).data.talq_number, 'TBC');
  assert.equal(normalizeSubmission(trainingRegister, { talq_number: 'TALQ 8250' }).data.talq_number, '8250');
  assert.equal(normalizeTalq('12'), '12'); // shared helper: too short, left for the check to refuse
});

test('training register: sign-off names are kept', () => {
  const { data, errors } = normalizeSubmission(trainingRegister, { talq_number: '8250', trainer_name: 'Jan', client_rep_name: 'Sam', client_rep_company: 'Acme' });
  assert.deepEqual(errors, []);
  assert.deepEqual([data.trainer_name, data.client_rep_name, data.client_rep_company], ['Jan', 'Sam', 'Acme']);
});

test('project manager edits attendees in place, signatures kept', () => {
  const { data: current } = normalizeSubmission(trainingRegister, {
    talq_number: 'TBC', attendee_1_name: 'Al', attendee_1_signature: { type: 'drawn', image: PNG }, attendee_2_name: 'Bea',
  });
  const { data, errors } = mergeEdits(trainingRegister, current, {
    talq_number: '9001', attendee_2_name: 'Bea Smith', attendee_1_signature: { type: 'typed', text: 'Forged' },
  });
  assert.deepEqual(errors, []);
  const list = data.attendees as Record<string, unknown>[];
  assert.deepEqual(list.map((a) => a.name), ['Al', 'Bea Smith']);
  assert.deepEqual(list[0].signature, { type: 'drawn', image: PNG });
  assert.deepEqual(changedFields(trainingRegister, current, data), ['TALQ number', 'Attendees']);
});

test('sign-off: site name only, no service field, km not capped', () => {
  assert.equal(signoffHandover.fields.find((f) => f.name === 'site_address_1')!.label, 'Site name');
  assert.equal(signoffHandover.fields.some((f) => f.name === 'site_address_2' || f.name === 'service'), false);
  const { data, errors } = normalizeSubmission(signoffHandover, { ...goodSignoff, km_travelled: '1450.5' });
  assert.deepEqual(errors, []);
  assert.equal(data.km_travelled, 1450.5);
});

test('project manager edits keep the signatures and are checked', () => {
  const { data: current } = normalizeSubmission(signoffHandover, { ...goodSignoff, talq_number: 'TBC' });
  const { data, errors } = mergeEdits(signoffHandover, current, {
    talq_number: 'TALQ9001', client: 'Acme Ltd', time_departure: '14:40',
    client_signature: { type: 'typed', text: 'Forged' }, technician_signature: null,
  });
  assert.deepEqual(errors, []);
  assert.equal(data.talq_number, '9001');
  assert.equal(data.client, 'Acme Ltd');
  assert.equal(data.site_address_1, 'Acme DC Midrand'); // not sent: kept
  assert.equal(data.hours_on_site, '6h 25m'); // worked out again
  assert.deepEqual(data.client_signature, current.client_signature);
  assert.deepEqual(data.technician_signature, current.technician_signature);
  assert.deepEqual(changedFields(signoffHandover, current, data), ['Client', 'TALQ number', 'Time out']);
  assert.ok(mergeEdits(signoffHandover, current, { client_email: 'nope' }).errors.some((e) => e.includes('not a valid email')));
});

test('draft references look provisional', () => {
  const ref = draftReference(signoffHandover);
  assert.match(ref, /^SO-DRAFT-\d{6}-[A-Z2-9]{4}$/);
  assert.equal(isDraftReference(ref), true);
  assert.equal(isDraftReference('SO-TALQ8250-01'), false);
});

test('a draft document says it is not final', () => {
  const { data } = normalizeSubmission(signoffHandover, goodSignoff);
  assert.ok(documentHtml(signoffHandover, { reference: 'SO-DRAFT-261209-ABCD', created_at: new Date(), data, status: 'review' }).includes('not final'));
  assert.ok(!documentHtml(signoffHandover, { reference: 'SO-TALQ8250-01', created_at: new Date(), data, status: 'final' }).includes('not final'));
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
  assert.equal(data.talq_number, '9001');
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
  assert.equal(ws.getRow(2).getCell(2).value, 'Tally Solutions'); // Group company: missing = Tally Solutions
  const link = ws.getRow(2).getCell(3).value as { hyperlink: string };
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

test('the technician email is optional on Sign-off and Training Register, and checked when given', async () => {
  const { technicianEmail } = await import('../src/lib/submissions.js');
  for (const def of [signoffHandover, trainingRegister]) {
    const f = def.fields.find((x) => x.name === 'technician_email');
    assert.ok(f, `${def.slug} has technician_email`);
    assert.equal(f!.required, undefined);
    assert.equal(f!.type, 'email');
  }
  const none = normalizeSubmission(signoffHandover, goodSignoff);
  assert.deepEqual(none.errors, []);
  assert.equal(technicianEmail(none), null);
  const given = normalizeSubmission(signoffHandover, { ...goodSignoff, technician_email: ' Tech@TallySolutions.co.za ' });
  assert.deepEqual(given.errors, []);
  assert.equal(technicianEmail(given), 'tech@tallysolutions.co.za');
  const bad = normalizeSubmission(signoffHandover, { ...goodSignoff, technician_email: 'not-an-email' });
  assert.equal(bad.errors.length, 1);
});

test('a document waiting for review carries the DRAFT watermark; a final one does not', () => {
  const { data } = normalizeSubmission(signoffHandover, goodSignoff);
  const base = { reference: 'SO-DRAFT-261210-AB12', data, created_at: new Date() };
  assert.match(documentHtml(signoffHandover, { ...base, status: 'review' }), /class="wm">DRAFT</);
  assert.doesNotMatch(documentHtml(signoffHandover, { ...base, status: 'final' }), /class="wm"/);
});

test('sign-off: extra work days, each with its hours, and the total adds up', () => {
  const { data, errors } = normalizeSubmission(signoffHandover, {
    ...goodSignoff, // handover day 08:15-13:40 = 5h 25m
    wd_1_work_date: '2026-12-05', wd_1_time_in: '07:00', wd_1_time_out: '15:30',
    wd_2_work_date: '2026-12-06', wd_2_time_in: '08:00', wd_2_time_out: '12:00',
  });
  assert.deepEqual(errors, []);
  const days = data.work_days as Record<string, unknown>[];
  assert.equal(days.length, 2);
  assert.equal(days[0].hours, '8h 30m');
  assert.equal(days[1].hours, '4h 00m');
  assert.equal(data.hours_on_site, '17h 55m');
  // Without extra days, hours on site is the handover day's, as before.
  assert.equal(normalizeSubmission(signoffHandover, goodSignoff).data.hours_on_site, '5h 25m');
});

test('sign-off: work days need times, no repeats and not the handover date', () => {
  const { errors } = normalizeSubmission(signoffHandover, {
    ...goodSignoff,
    wd_1_work_date: '2026-12-05',
    wd_2_work_date: '2026-12-05', wd_2_time_in: '07:00', wd_2_time_out: '09:00',
    wd_3_work_date: '2026-12-08', wd_3_time_in: '07:00', wd_3_time_out: '09:00',
  });
  assert.ok(errors.includes('Work day 1: Time in is required'));
  assert.ok(errors.some((e) => e.startsWith('Work day 2: that date is already listed')));
  assert.ok(errors.some((e) => e.startsWith('Work day 3 is the handover action date')));
});

test('sign-off review: the project manager adds and removes work days', () => {
  const current = normalizeSubmission(signoffHandover, { ...goodSignoff, wd_1_work_date: '2026-12-05', wd_1_time_in: '07:00', wd_1_time_out: '15:30' }).data;
  // Editing other fields only keeps the work days.
  assert.equal((mergeEdits(signoffHandover, current, { client: 'Beta' }).data.work_days as unknown[]).length, 1);
  // Rows sent with the marker replace them: one removed, two added (row numbers may have gaps).
  const { data, errors } = mergeEdits(signoffHandover, current, {
    wd__rows: '1',
    wd_2_work_date: '2026-12-03', wd_2_time_in: '09:00', wd_2_time_out: '10:00',
    wd_7_work_date: '2026-12-04', wd_7_time_in: '09:00', wd_7_time_out: '11:00',
  });
  assert.deepEqual(errors, []);
  assert.deepEqual((data.work_days as Record<string, unknown>[]).map((w) => w.work_date), ['2026-12-03', '2026-12-04']);
  assert.equal(data.hours_on_site, '8h 25m');
  assert.ok(changedFields(signoffHandover, current, data).includes('Extra work days'));
  // Removing every row.
  assert.deepEqual(mergeEdits(signoffHandover, current, { wd__rows: '1' }).data.work_days, []);
});

test('sign-off PDF and Excel show every work day', () => {
  const { data } = normalizeSubmission(signoffHandover, { ...goodSignoff, wd_1_work_date: '2026-12-05', wd_1_time_in: '07:00', wd_1_time_out: '15:30' });
  const doc = documentHtml(signoffHandover, { reference: 'SO-1', created_at: new Date(), data });
  assert.ok(doc.includes('Days on site'));
  assert.ok(doc.includes('Handover day'));
  assert.ok(doc.includes('8h 30m'));
  assert.ok(doc.includes('13h 55m'));
  const days = doc.slice(doc.indexOf('tbl days'));
  assert.ok(days.indexOf('05 Dec 2026') < days.indexOf('08 Dec 2026')); // date order
  const single = documentHtml(signoffHandover, { reference: 'SO-1', created_at: new Date(), data: normalizeSubmission(signoffHandover, goodSignoff).data });
  assert.ok(!single.includes('Days on site'));
  const wb = buildWorkbook([{ id: '00000000-0000-0000-0000-000000000001', form_slug: 'signoff-handover', reference: 'SO-1', created_at: new Date(), data, email_status: 'sent' }]);
  const ws = wb.getWorksheet('Sign-off & Handover')!;
  const head = (ws.getRow(1).values as unknown[]).map(String);
  const at = (h: string) => head.indexOf(h);
  assert.equal(ws.getRow(2).getCell(at('Extra work days (count)')).value, 1);
  assert.equal(ws.getRow(2).getCell(at('Extra work days: Hours')).value, '8h 30m');
  assert.equal(ws.getRow(2).getCell(at('Hours on site')).value, '13h 55m');
});
