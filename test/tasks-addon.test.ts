import assert from 'node:assert/strict';
import { test } from 'node:test';
import { technicianMay } from '../src/auth.js';
import { envInstalled } from '../src/addons/registry.js';
import { addonEntriesFor, addonTabsFor, addonTilesFor, isAddonEnabled, isPortalAddon, setAddonEnabled, setAddonTab } from '../src/addons/state.js';
import {
  deadlineLabel, detailsSchema, entrySchema, fileKind, isOwner, listUrl, newTaskSchema, permissions, reference, SORTS, statusChoices, statusSchema,
} from '../src/addons/tasks/model.js';
import { REMOVE_SQL, migrations } from '../src/addons/tasks/migrations.js';

const ME = '11111111-1111-1111-1111-111111111111';
const HENK = '22222222-2222-2222-2222-222222222222';
const DEAN = '33333333-3333-3333-3333-333333333333';
const priv = { owner_id: ME, assignee_id: null, assignee_name: null };
const fromHenk = { owner_id: HENK, assignee_id: ME, assignee_name: 'Jandre' };

test('task references are TK-0001 style', () => {
  assert.equal(reference(1), 'TK-0001');
  assert.equal(reference(12345), 'TK-12345');
});

test('private to-dos: only the owner may do anything, and there is no discussion', () => {
  const p = permissions(priv, ME);
  assert.equal(p.owner, true);
  assert.equal(p.comment, false);
  assert.equal(p.invite, false);
  assert.deepEqual(statusChoices(priv), ['open', 'in_progress', 'done']);
});

test('assigned tasks: creator and assignee change status; invited people only comment', () => {
  const owner = permissions(fromHenk, HENK);
  const assignee = permissions(fromHenk, ME);
  const invited = permissions(fromHenk, DEAN);
  assert.equal(owner.changeStatus && owner.invite && owner.assign && owner.remove && owner.editDetails, true);
  assert.equal(assignee.changeStatus && assignee.resolve && assignee.addUpdate && assignee.comment, true);
  assert.equal(assignee.invite || assignee.assign || assignee.remove || assignee.editDetails, false);
  assert.equal(invited.comment, true);
  assert.equal(invited.changeStatus || invited.addUpdate || invited.invite || invited.remove, false);
  assert.deepEqual(statusChoices(fromHenk), ['acknowledged', 'in_progress', 'feedback', 'completed']);
});

test('if the creator’s account is deleted, the assignee takes over the creator’s rights', () => {
  assert.equal(isOwner({ owner_id: null, assignee_id: ME }, ME), true);
  assert.equal(isOwner({ owner_id: null, assignee_id: ME }, DEAN), false);
});

test('status must be a known one; "new" is allowed by the schema but not offered as a choice', () => {
  assert.equal(statusSchema.safeParse({ status: 'waiting' }).success, false);
  assert.equal(statusSchema.safeParse({ status: 'feedback' }).success, true);
  assert.ok(!statusChoices(fromHenk).includes('new'));
});

test('new task: only the title is required, everything else is optional', () => {
  assert.equal(newTaskSchema.safeParse({ title: '  ' }).success, false);
  const t = newTaskSchema.parse({ title: ' Call client ' });
  assert.equal(t.title, 'Call client');
  assert.equal(t.deadline, null);
  assert.equal(t.priority, 'normal');
  assert.equal(t.assign_to, '');
  assert.equal(newTaskSchema.parse({ title: 'x', deadline: '' }).deadline, null);
  assert.equal(newTaskSchema.parse({ title: 'x', deadline: '2026-12-31' }).deadline, '2026-12-31');
  assert.equal(newTaskSchema.safeParse({ title: 'x', deadline: '31/12/2026' }).success, false);
  assert.equal(detailsSchema.safeParse({ title: 'x', priority: 'urgent' }).success, false);
  assert.equal(entrySchema.safeParse({ kind: 'event', body: 'hi' }).success, false, 'events are only written by the server');
});

test('deadline labels: late, today, tomorrow, and no warning once completed', () => {
  assert.deepEqual(deadlineLabel(null, 'open', '2026-12-10'), { text: 'No deadline', tone: '' });
  assert.equal(deadlineLabel('2026-12-09', 'open', '2026-12-10').tone, 'late');
  assert.equal(deadlineLabel('2026-12-09', 'open', '2026-12-10').text, 'Yesterday');
  assert.equal(deadlineLabel('2026-12-10', 'in_progress', '2026-12-10').text, 'Today');
  assert.equal(deadlineLabel('2026-12-11', 'new', '2026-12-10').text, 'Tomorrow');
  assert.equal(deadlineLabel('2026-12-01', 'completed', '2026-12-10').tone, '');
});

test('attachments: allowed types only, with a cleaned name', () => {
  assert.deepEqual(fileKind('Reeds as-built.PDF'), { name: 'Reeds as-built.PDF', mime: 'application/pdf' });
  assert.equal(fileKind('photo.jpg')?.mime, 'image/jpeg');
  assert.equal(fileKind('evil.html'), null);
  assert.equal(fileKind('script.svg'), null);
  assert.equal(fileKind('noext'), null);
  assert.equal(fileKind('C:\\fakepath\\a"b<c>.xlsx')?.name, 'abc.xlsx');
});

test('add-on switch: ADDON_TASKS=off leaves it out; anything else keeps it', () => {
  assert.equal(envInstalled('tasks', {}), true);
  assert.equal(envInstalled('tasks', { ADDON_TASKS: 'on' }), true);
  for (const v of ['off', 'OFF', 'false', '0', 'removed']) assert.equal(envInstalled('tasks', { ADDON_TASKS: v }), false, v);
});

test('the Tasks tab shows only while switched on, and never for technicians', () => {
  setAddonTab({ id: 'tasks', href: '/admin/tasks', label: 'Tasks', icon: '', scripts: ['/addons/tasks/tasks.js'], forUser: () => true });
  const staff = { id: ME, email: 'a@b', name: 'A', isDeveloper: false, isManager: false, isTechnician: false, viewAs: null, realDeveloper: false };
  setAddonEnabled('tasks', true);
  assert.equal(addonTabsFor(staff).length, 1);
  assert.equal(addonTabsFor({ ...staff, isTechnician: true }).length, 0);
  setAddonEnabled('tasks', false);
  assert.equal(isAddonEnabled('tasks'), false);
  assert.equal(addonTabsFor(staff).length, 0);
});

test('Tasks as an Employee portal tile: no top tab, a tile, scripts still load, pages light up Employee portal', () => {
  setAddonTab({ id: 'tasks', href: '/admin/tasks', label: 'Tasks', icon: '', scripts: ['/addons/tasks/tasks.js'], forUser: () => true, inPortal: true });
  const staff = { id: ME, email: 'a@b', name: 'A', isDeveloper: false, isManager: false, isTechnician: false, viewAs: null, realDeveloper: false };
  setAddonEnabled('tasks', true);
  assert.equal(addonTabsFor(staff).length, 0);
  assert.equal(addonTilesFor(staff).length, 1);
  assert.equal(addonEntriesFor(staff).length, 1);
  assert.equal(addonTilesFor({ ...staff, isTechnician: true }).length, 0);
  assert.equal(isPortalAddon('tasks'), true);
  setAddonEnabled('tasks', false);
  assert.equal(addonTilesFor(staff).length, 0);
});

test('technicians cannot reach any Tasks page or API', () => {
  assert.equal(technicianMay('GET', '/admin/tasks'), false);
  assert.equal(technicianMay('POST', '/api/admin/tasks'), false);
});

test('the add-on keeps to its own tables, and its remove script only touches those', () => {
  for (const m of migrations) {
    const created = [...m.sql.matchAll(/CREATE (?:TABLE|SEQUENCE|INDEX) (\w+)/g)].map((x) => x[1]);
    for (const name of created) assert.match(name, /^tasks_/, name);
    assert.doesNotMatch(m.sql, /ALTER TABLE (?!tasks_)/, 'must not change core tables');
  }
  const dropped = /DROP TABLE IF EXISTS ([^;]+?) CASCADE/.exec(REMOVE_SQL)![1].split(',').map((x) => x.trim());
  for (const name of dropped) assert.match(name, /^tasks_/, name);
});

test('status change returns to the Tasks list the user came from', () => {
  assert.equal(listUrl(undefined), '/admin/tasks');
  assert.equal(listUrl('https://forms.tallysmart.co.za/admin/tasks'), '/admin/tasks');
  assert.equal(listUrl('https://forms.tallysmart.co.za/admin/tasks?view=pastdue&sort=deadline&x=1'), '/admin/tasks?view=pastdue&sort=deadline');
  assert.equal(listUrl('https://forms.tallysmart.co.za/admin/tasks/abc'), '/admin/tasks');
  assert.equal(listUrl('https://forms.tallysmart.co.za/admin/submissions'), '/admin/tasks');
  assert.equal(listUrl('not a url'), '/admin/tasks');
});

test('reminders: the picked time is South African time, must be in the future and within a year', async () => {
  const { reminderMoment, reminderSchema, saLocalToDate, toSaLocal } = await import('../src/addons/tasks/model.js');
  assert.equal(saLocalToDate('2026-12-18T08:00')!.toISOString(), '2026-12-18T06:00:00.000Z');
  assert.equal(toSaLocal(new Date('2026-12-18T06:00:00Z')), '2026-12-18T08:00');
  const now = new Date('2026-12-17T06:00:00Z'); // 08:00 in SA
  assert.equal(reminderMoment('2026-12-17T09:00', now).toISOString(), '2026-12-17T07:00:00.000Z');
  assert.throws(() => reminderMoment('2026-12-17T07:30', now), /already passed/);
  assert.throws(() => reminderMoment('2028-01-01T08:00', now), /within the next year/);
  assert.equal(reminderSchema.safeParse({ remind_at: '' }).success, false);
  assert.equal(reminderSchema.safeParse({ remind_at: '18/12/2026 08:00' }).success, false);
});

test('Reminders tab comes last and sorts by reminder time', async () => {
  const { VIEWS, SORTS } = await import('../src/addons/tasks/model.js');
  assert.equal(Object.keys(VIEWS).at(-1), 'reminders');
  assert.equal(VIEWS.reminders, 'Reminders');
  assert.ok('reminder' in SORTS);
});

test('Tasks list defaults to latest activity first (Jandre)', () => {
  assert.equal(Object.keys(SORTS)[0], 'updated');
  assert.equal(SORTS.updated, 'Latest activity first');
});
