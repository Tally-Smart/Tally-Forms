import assert from 'node:assert/strict';
import { test } from 'node:test';
import { addDays, todaySA } from '../src/leave/model.js';
import { cleanSlip, filterSql, fmtRand, parseCards, parseRand, readFilter, reference, sniffFile, talqFor, randRing } from '../src/card-slips/model.js';

const today = todaySA();
const JPEG = `data:image/jpeg;base64,${Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(40)]).toString('base64')}`;
const PDF = `data:application/pdf;base64,${Buffer.from('%PDF-1.4 hello world').toString('base64')}`;
const base = {
  card_last4: '5040', tx_date: today, job_ref: 'TALQ 8518', project: 'Keyes Retail', amount: 'R176,10', supplier: 'Main Electric Wholesalers',
  kind: 'other', items: 'Fish tape', invoice_files: [{ name: 'inv.jpg', data: JPEG }], slip_files: [{ name: 'slip.pdf', data: PDF }],
};

test('references are CS-001 style; Rand amounts format with spaces', () => {
  assert.equal(reference(7), 'CS-007');
  assert.equal(fmtRand(17610), 'R 176.10');
  assert.equal(fmtRand(123456789), 'R 1 234 567.89');
});

test('Rand values: decimal comma, decimal point, thousands, R prefix', () => {
  assert.equal(parseRand('R176,10'), 17610);
  assert.equal(parseRand('176.1'), 17610);
  assert.equal(parseRand('1 176.10'), 117610);
  assert.equal(parseRand('R 2,500.00'), 250000);
  assert.equal(parseRand('2,500'), 250000);
  assert.equal(parseRand('99'), 9900);
  assert.equal(parseRand('abc'), null);
  assert.equal(parseRand('1.234'), null);
  assert.equal(parseRand(''), null);
});

test('card digits: last 4 only, several allowed', () => {
  assert.deepEqual(parseCards('5040'), ['5040']);
  assert.deepEqual(parseCards('5040, 1234 5040'), ['5040', '1234']);
  assert.deepEqual(parseCards(''), []);
  assert.equal(parseCards('50401'), null);
});

test('files are checked by their bytes', () => {
  assert.equal(sniffFile(Buffer.from('%PDF-1.7 xxxxxxxx'))?.mime, 'application/pdf');
  assert.equal(sniffFile(Buffer.from('<html><script>x</script>')), null);
});

test('a good slip passes; invoice required, card machine slip optional', () => {
  const ok = cleanSlip(base, ['5040']);
  assert.ok('slip' in ok);
  if ('slip' in ok) {
    assert.equal(ok.slip.amount_cents, 17610);
    assert.deepEqual(ok.slip.files.map((f) => [f.kind, f.mime]), [['invoice', 'image/jpeg'], ['slip', 'application/pdf']]);
  }
  const noInv = cleanSlip({ ...base, invoice_files: [] }, ['5040']);
  assert.ok('errors' in noInv && noInv.errors.some((e) => /invoice/i.test(e)));
  assert.ok('slip' in cleanSlip({ ...base, slip_files: [] }, ['5040']), 'no card slip is fine');
  assert.ok('slip' in cleanSlip({ ...base, invoice_files: [] }, ['5040'], today, { invoice: 1, slip: 0 }), 'an edit may keep the saved invoice');
});

test('personal claims: no card; several cards means choose one', () => {
  const c = cleanSlip({ ...base, card_last4: '' }, 'claim');
  assert.ok('slip' in c && c.slip.card_last4 === null);
  const r = cleanSlip({ ...base, card_last4: '' }, ['5040', '8812']);
  assert.ok('errors' in r && r.errors[0] === 'Choose the card you used');
});

test('claims references and edit rules', async () => {
  const { refOf, editable } = await import('../src/card-slips/model.js');
  assert.equal(refOf({ record_type: 'claim', number: 3 }), 'PC-003');
  assert.equal(refOf({ record_type: 'card', number: 3 }), 'CS-003');
  const row = { record_type: 'card', checked: false, status: null } as never as Parameters<typeof editable>[0];
  assert.equal(editable(row), true);
  assert.equal(editable({ ...row, checked: true }), false);
  assert.equal(editable({ ...row, record_type: 'claim', status: 'in_review' }), true);
  assert.equal(editable({ ...row, record_type: 'claim', status: 'approved' }), false);
});

test('card must be one of theirs; date not in the future; fuel needs vehicle and ODO', () => {
  const r1 = cleanSlip({ ...base, card_last4: '9999' }, ['5040']);
  assert.ok('errors' in r1 && r1.errors[0].includes('company cards'));
  const r2 = cleanSlip({ ...base, tx_date: addDays(today, 1) }, ['5040']);
  assert.ok('errors' in r2 && r2.errors[0].includes('future'));
  const r3 = cleanSlip({ ...base, kind: 'fuel', items: '' }, ['5040']);
  assert.ok('errors' in r3 && r3.errors.length === 2);
  const r4 = cleanSlip({ ...base, kind: 'fuel', vehicle: 'Toyota Hilux CA 123', odo: '154 320' }, ['5040']);
  assert.ok('slip' in r4 && r4.slip.odo === 154320);
});

test('filter: unknown values are dropped, own slips come first', () => {
  const f = readFilter({ sort: 'nope', card: '12', kind: 'fuel', checked: 'no', from: '2026-11-01', q: 'keyes 50%' });
  assert.equal(f.sort, 'newest');
  assert.equal(f.card, '');
  const { where, params } = filterSql(f, { userId: '00000000-0000-0000-0000-000000000001' });
  assert.match(where, /s\.record_type = \$1/);
  assert.match(where, /s\.user_id = \$2/);
  assert.match(where, /NOT s\.checked/);
  assert.deepEqual(params.at(-1), ['%keyes%', '%50\\%%']);
});

test('card holders form: several card boxes per employee; shared cards', async () => {
  const { cardsFromForm, cardUsers } = await import('../src/card-slips/model.js');
  assert.deepEqual(cardsFromForm({ cards_u1_0: '5040', cards_u1_1: '', cards_u1_2: '1234', cards_u1_3: '5040' }, 'u1'), ['5040', '1234']);
  assert.deepEqual(cardsFromForm({}, 'u1'), []);
  assert.equal(cardsFromForm({ cards_u1_1: '123' }, 'u1'), null);
  const m = cardUsers([{ id: 'a', name: 'Chris', cards: ['5040', '1234'] }, { id: 'b', name: 'Thabo', cards: ['5040'] }, { id: 'c', name: 'Nobody', cards: null }]);
  assert.deepEqual(m.get('5040')?.map((u) => u.name), ['Chris', 'Thabo']);
  assert.deepEqual(m.get('1234')?.map((u) => u.name), ['Chris']);
});

test('fuel slips and claims book project and TALQ as "Fuel"', () => {
  const r = cleanSlip({ ...base, kind: 'fuel', vehicle: 'Toyota Hilux', odo: '123456', project: '', job_ref: '' }, ['5040']);
  assert.ok('slip' in r, JSON.stringify(r));
  if ('slip' in r) { assert.equal(r.slip.project, 'Fuel'); assert.equal(r.slip.job_ref, 'Fuel'); }
  const c = cleanSlip({ ...base, card_last4: '', kind: 'fuel', vehicle: 'Polo', odo: '1000', project: 'X job', job_ref: 'TALQ 1' }, 'claim');
  if ('slip' in c) assert.equal(c.slip.project, 'Fuel'); else assert.fail(JSON.stringify(c));
  const n = cleanSlip({ ...base, kind: 'other', project: '', job_ref: '' }, ['5040']);
  assert.ok('errors' in n || !('slip' in n), 'a normal transaction still needs project + TALQ');
});

test('TALQ / TS number is optional and comes from the picked project (v0.1.88)', () => {
  const r = cleanSlip({ ...base, kind: 'other', project: 'Hand typed job', job_ref: '' }, ['5040']);
  assert.ok('slip' in r, JSON.stringify(r));
  if ('slip' in r) assert.equal(r.slip.job_ref, '');
  const list = [{ name: '155 West Access Control', job_ref: 'TALQ8339' }, { name: 'No ref yet', job_ref: '' }];
  assert.equal(talqFor(list, ' 155 west access control '), 'TALQ8339');
  assert.equal(talqFor(list, 'No ref yet'), '');
  assert.equal(talqFor(list, 'Something else'), null);
  assert.equal(talqFor(list, ''), null);
});

test('randRing: short Rand amounts that fit a stat ring (v0.1.107)', () => {
  assert.equal(randRing(0), 'R0');
  assert.equal(randRing(95_049), 'R950');
  assert.equal(randRing(950_000), 'R9.5k');
  assert.equal(randRing(2_596_640), 'R26k');
  assert.equal(randRing(99_960_000), 'R1m');
  assert.equal(randRing(996_000), 'R10k');
  assert.equal(randRing(123_456_789), 'R1.2m');
  for (const c of [0, 99_999, 2_596_640, 50_000_000, 123_456_789]) assert.ok(randRing(c).length <= 5, randRing(c));
});
