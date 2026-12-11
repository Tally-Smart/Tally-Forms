import assert from 'node:assert/strict';
import { test } from 'node:test';
import { can, roleFlags } from '../src/auth.js';
import { CARD_IDS, MANAGER_CARDS, cardsFrom, sendsEmail } from '../src/managers/rights.js';

const row = (o: Partial<Parameters<typeof roleFlags>[0]>) => ({ is_developer: false, is_manager: false, is_super_manager: false, role: 'user' as const, cards_off: [], ...o });

test('the rights table lists the 12 Manager portal cards in portal order', () => {
  assert.deepEqual(MANAGER_CARDS.map((c) => c.label), [
    'Projects & small jobs', 'Employees', 'Subcontractors', 'Leave requests', 'Overtime requests', 'Credit cards',
    'Personal claims', 'Suggestion box', 'News of the week', 'Form settings', 'Users', 'Audit log',
  ]);
});

test('the Super Manager has every card, whatever is stored', () => {
  const f = roleFlags(row({ is_super_manager: true, cards_off: ['leave'] }));
  assert.equal(f.isSuperManager, true);
  assert.equal(f.isManager, true);
  assert.deepEqual(f.cards, CARD_IDS);
});

test('a manager gets every card except the ones unticked', () => {
  assert.deepEqual(roleFlags(row({ is_manager: true })).cards, CARD_IDS);
  const f = roleFlags(row({ is_manager: true, cards_off: ['leave', 'audit'] }));
  assert.equal(can({ ...f }, 'leave'), false);
  assert.equal(can({ ...f }, 'audit'), false);
  assert.equal(can({ ...f }, 'overtime'), true);
  assert.equal(f.isManager, true); // still sees the Manager portal tab
});

test('ordinary employees and subcontractors get no cards', () => {
  assert.deepEqual(roleFlags(row({})).cards, []);
  assert.deepEqual(roleFlags(row({ role: 'technician', is_manager: true })).cards, []);
  assert.equal(roleFlags(row({ role: 'technician', is_super_manager: true })).isSuperManager, false);
});

test('unknown stored card names are ignored', () => {
  assert.deepEqual(cardsFrom(['nonsense']), CARD_IDS);
});

test('only leave, overtime, claims and the suggestion box send manager emails', () => {
  assert.deepEqual(CARD_IDS.filter(sendsEmail), ['leave', 'overtime', 'claims', 'suggestion_box']);
});
