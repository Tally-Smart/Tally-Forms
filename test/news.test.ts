import assert from 'node:assert/strict';
import { test } from 'node:test';
import { technicianMay } from '../src/auth.js';
import { CARD_MAX, cardNews, isThisWeek, newsSchema, type NewsRow } from '../src/news/model.js';

const now = new Date('2026-12-11T08:00:00Z');
const post = (daysAgo: number, title = `p${daysAgo}`): NewsRow => {
  const at = new Date(now.getTime() - daysAgo * 86_400_000);
  return { id: title, title, body: 'x', posted_by: null, posted_by_name: 'Cobus', created_at: at, updated_at: at, edited_by_name: '' };
};

test('news: title and text are required and trimmed', () => {
  assert.equal(newsSchema.safeParse({ title: ' ', body: 'x' }).success, false);
  assert.equal(newsSchema.safeParse({ title: 'x', body: '' }).success, false);
  assert.deepEqual(newsSchema.parse({ title: ' Year-end ', body: ' Closed 16 Dec ' }), { title: 'Year-end', body: 'Closed 16 Dec' });
  assert.equal(newsSchema.safeParse({ title: 'x'.repeat(151), body: 'y' }).success, false);
});

test('news card: this week\'s posts (at most 3), else the latest one', () => {
  assert.equal(isThisWeek(post(6.9), now), true);
  assert.equal(isThisWeek(post(7.1), now), false);
  const week = cardNews([post(0), post(1), post(2), post(3), post(10)], now);
  assert.equal(week.thisWeek, true);
  assert.equal(week.posts.length, CARD_MAX);
  assert.deepEqual(cardNews([post(1), post(10)], now).posts.map((p) => p.title), ['p1']);
  const old = cardNews([post(9), post(20)], now);
  assert.equal(old.thisWeek, false);
  assert.deepEqual(old.posts.map((p) => p.title), ['p9']);
  assert.deepEqual(cardNews([], now), { posts: [], thisWeek: false });
});

test('subcontractors cannot reach news', () => {
  assert.equal(technicianMay('GET', '/admin/portal/news'), false);
  assert.equal(technicianMay('GET', '/admin/news'), false);
  assert.equal(technicianMay('POST', '/api/admin/news'), false);
});
