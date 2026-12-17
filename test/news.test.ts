import assert from 'node:assert/strict';
import { test } from 'node:test';
import { technicianMay } from '../src/auth.js';
import { CARD_MAX, MAX_IMAGE_BYTES, cardNews, imageChange, isNewFor, isThisWeek, newsSchema, type NewsRow } from '../src/news/model.js';

const now = new Date('2026-12-11T08:00:00Z');
const post = (daysAgo: number, title = `p${daysAgo}`): NewsRow => {
  const at = new Date(now.getTime() - daysAgo * 86_400_000);
  return { id: title, title, body: 'x', posted_by: null, posted_by_name: 'Cobus', created_at: at, updated_at: at, edited_by_name: '', has_image: false, image_style: 'picture', image_updated_at: null };
};

test('news: title and text are required and trimmed', () => {
  assert.equal(newsSchema.safeParse({ title: ' ', body: 'x' }).success, false);
  assert.equal(newsSchema.safeParse({ title: 'x', body: '' }).success, false);
  assert.deepEqual(newsSchema.parse({ title: ' Year-end ', body: ' Closed 16 Dec ' }), { title: 'Year-end', body: 'Closed 16 Dec', image_style: 'picture' });
  assert.equal(newsSchema.parse({ title: 'x', body: 'y', image_style: 'banner' }).image_style, 'banner');
  assert.equal(newsSchema.parse({ title: 'x', body: 'y', image_style: 'huge' }).image_style, 'picture');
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

test('service providers cannot reach news', () => {
  assert.equal(technicianMay('GET', '/admin/portal/news'), false);
  assert.equal(technicianMay('GET', '/admin/news'), false);
  assert.equal(technicianMay('POST', '/api/admin/news'), false);
});

test('news picture: JPG/PNG data URLs only, checked by their bytes, size-capped; remove and keep', () => {
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const r = imageChange({ image: `data:image/jpeg;base64,${jpeg.toString('base64')}` });
  assert.equal('kind' in r && r.kind, 'set');
  assert.equal((imageChange({ image: `data:image/png;base64,${png.toString('base64')}` }) as { kind: string }).kind, 'set');
  assert.ok('error' in imageChange({ image: `data:image/png;base64,${jpeg.toString('base64')}` }), 'PNG label on JPEG bytes');
  assert.ok('error' in imageChange({ image: `data:image/gif;base64,R0lGOD` }));
  assert.ok('error' in imageChange({ image: `data:image/svg+xml;base64,PHN2Zz4=` }));
  const big = Buffer.concat([jpeg, Buffer.alloc(MAX_IMAGE_BYTES)]);
  assert.ok('error' in imageChange({ image: `data:image/jpeg;base64,${big.toString('base64')}` }));
  assert.deepEqual(imageChange({ image: '', image_remove: '1' }), { kind: 'remove' });
  assert.deepEqual(imageChange({ title: 'x' }), { kind: 'keep' });
});

test('news "New": only this week\'s posts the person has not seen yet', () => {
  const fresh = post(1, '11111111-1111-1111-1111-111111111111'), old = post(10, '22222222-2222-2222-2222-222222222222');
  assert.equal(isNewFor(fresh, new Set(), now), true);
  assert.equal(isNewFor(fresh, new Set([fresh.id]), now), false, 'read by this person');
  assert.equal(isNewFor(old, new Set(), now), false, 'older than a week is never New');
});

test('service providers cannot mark news read', () => {
  assert.equal(technicianMay('POST', '/api/admin/portal/news/read'), false);
});
